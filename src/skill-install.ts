import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import {
  getMonkHomeDir,
  getMonkSkillsLockFile,
  getPiSkillsDir,
  getProjectSkillsDir,
} from "./constants";
import { SKILL_SLUG_RX } from "./skill-api";

export const MAX_TAR_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
export const MAX_TAR_ENTRIES = 500;

export type SkillScope = "user" | "project";

export interface SkillLockEntry {
  slug: string;
  scope: SkillScope;
  source: "catalog" | "mine";
  mineId?: string;
  dir: string;
  projectRoot?: string;
  contentUpdatedAt?: number | null;
  updatedAt?: number | null;
  installedAt: string;
  scripts: number;
}

export interface SkillsLockFile {
  version: 1;
  installed: Record<string, SkillLockEntry>;
}

export interface InstalledSkillInfo {
  slug: string;
  name: string;
  description: string;
  dir: string;
  location: "user" | "project" | "agents";
  lock?: SkillLockEntry;
  shadowedBy?: string;
}

export interface InstalledSkillResult {
  slug: string;
  destDir: string;
  backupDir?: string;
  files: number;
}

export function backupTimestamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function lockKeyFor(slug: string, scope: SkillScope, projectRoot?: string): string {
  if (scope === "project") {
    const resolved = path.resolve(projectRoot || process.cwd());
    return `project:${resolved}:${slug}`;
  }
  return `user:${slug}`;
}

export function loadSkillsLock(): SkillsLockFile {
  const file = getMonkSkillsLockFile();
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as Partial<SkillsLockFile>;
      if (parsed && parsed.installed && typeof parsed.installed === "object") {
        return { version: 1, installed: parsed.installed };
      }
    }
  } catch {
    // Ignore corrupt lock file
  }
  return { version: 1, installed: {} };
}

export function saveSkillsLock(lock: SkillsLockFile): void {
  const dir = getMonkHomeDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const file = getMonkSkillsLockFile();
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmp, JSON.stringify(lock, null, 2) + "\n", "utf-8");
  fs.renameSync(tmp, file);
}

export function recordSkillInstall(entry: SkillLockEntry): void {
  const lock = loadSkillsLock();
  const key = lockKeyFor(entry.slug, entry.scope, entry.projectRoot);
  lock.installed[key] = entry;
  saveSkillsLock(lock);
}

export function removeSkillLockEntry(slug: string, scope: SkillScope, projectRoot?: string): void {
  const lock = loadSkillsLock();
  const key = lockKeyFor(slug, scope, projectRoot);
  if (key in lock.installed) {
    delete lock.installed[key];
    saveSkillsLock(lock);
  }
}

export function resolveSkillsBaseDir(scope: SkillScope, cwd: string = process.cwd()): string {
  return scope === "project" ? getProjectSkillsDir(cwd) : getPiSkillsDir();
}

function readNullTerminatedAscii(buf: Buffer, start: number, len: number): string {
  let end = start;
  const max = Math.min(buf.length, start + len);
  while (end < max && buf[end] !== 0) end++;
  return buf.subarray(start, end).toString("utf8").trim();
}

function readOctal(buf: Buffer, start: number, len: number): number {
  const raw = readNullTerminatedAscii(buf, start, len);
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) {
    throw new Error(`tar 头部数值字段非法: "${raw}"`);
  }
  return parseInt(raw, 8);
}

function verifyTarChecksum(header: Buffer): boolean {
  const expected = readOctal(header, 148, 8);
  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += i >= 148 && i < 156 ? 0x20 : header[i];
  }
  return sum === expected;
}

export function validateTarEntryPath(rawPath: string, allowedSlugs?: Set<string>): { normalized: string; topSlug: string } {
  if (!rawPath || rawPath.includes("\0")) {
    throw new Error(`tar 路径包含非法空字节或为空`);
  }
  if (rawPath.includes("\\")) {
    throw new Error(`tar 路径包含非法反斜杠: "${rawPath}"`);
  }
  if (rawPath.startsWith("/") || /^[A-Za-z]:/.test(rawPath)) {
    throw new Error(`tar 路径拒绝绝对路径: "${rawPath}"`);
  }
  const segments = rawPath.split("/").filter((s) => s.length > 0);
  if (!segments.length) {
    throw new Error(`tar 路径为空: "${rawPath}"`);
  }
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      throw new Error(`tar 路径拒绝穿越段: "${rawPath}"`);
    }
  }
  const normalized = segments.join("/");
  const topSlug = segments[0];
  if (!SKILL_SLUG_RX.test(topSlug)) {
    throw new Error(`tar 顶层目录名非法: "${topSlug}"`);
  }
  if (allowedSlugs && !allowedSlugs.has(topSlug)) {
    throw new Error(`tar 路径超出允许的 skill 列表: "${rawPath}"`);
  }
  return { normalized, topSlug };
}

export interface SafeTarEntry {
  path: string;
  topSlug: string;
  type: "file" | "dir";
  mode: number;
  data: Buffer;
}

/**
 * Strictly parses a ustar .tar.gz buffer with zero external dependencies.
 * Rejects symlinks, hardlinks, device nodes, absolute paths, path traversal, and zip bombs.
 */
export function parseTarGzSafe(
  tgzBuffer: Buffer,
  opts: {
    allowedSlugs?: string[];
    maxBytes?: number;
    maxEntries?: number;
  } = {}
): SafeTarEntry[] {
  const maxBytes = opts.maxBytes ?? MAX_TAR_UNCOMPRESSED_BYTES;
  const maxEntries = opts.maxEntries ?? MAX_TAR_ENTRIES;
  const allowedSet = opts.allowedSlugs ? new Set(opts.allowedSlugs.map((s) => s.toLowerCase())) : undefined;

  const tar = zlib.gunzipSync(tgzBuffer, { maxOutputLength: maxBytes });
  const entries: SafeTarEntry[] = [];
  let offset = 0;
  let totalBytes = 0;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;

    // Two consecutive zero blocks mark end-of-archive
    if (header.every((b) => b === 0)) break;

    if (!verifyTarChecksum(header)) {
      throw new Error("tar 头部校验和不匹配，压缩包可能已损坏");
    }

    const namePart = readNullTerminatedAscii(header, 0, 100);
    const prefixPart = readNullTerminatedAscii(header, 345, 155);
    const fullName = prefixPart ? `${prefixPart}/${namePart}` : namePart;

    const typeByte = header[156];
    const typeFlag = typeByte === 0 ? "0" : String.fromCharCode(typeByte);
    const rawMode = readOctal(header, 100, 8);
    const size = readOctal(header, 124, 12);

    if (typeFlag !== "0" && typeFlag !== "5") {
      throw new Error(`出于安全原因拒绝解包非常规条目 (type=${typeFlag}, path=${fullName})`);
    }
    if (offset + size > tar.length) {
      throw new Error(`tar 文件数据截断: "${fullName}"`);
    }

    totalBytes += size;
    if (totalBytes > maxBytes) {
      throw new Error(`tar 解压总大小超过上限 (${maxBytes} bytes)`);
    }

    const { normalized, topSlug } = validateTarEntryPath(fullName, allowedSet);
    const data = typeFlag === "0" ? Buffer.from(tar.subarray(offset, offset + size)) : Buffer.alloc(0);
    const padded = Math.ceil(size / 512) * 512;
    offset += padded;

    if (entries.length >= maxEntries) {
      throw new Error(`tar 文件数量超过上限 (${maxEntries})`);
    }

    // Strip setuid/setgid/sticky; keep only standard 0755 or 0644
    const safeMode = typeFlag === "5" ? 0o755 : rawMode & 0o111 ? 0o755 : 0o644;
    entries.push({
      path: normalized,
      topSlug,
      type: typeFlag === "5" ? "dir" : "file",
      mode: safeMode,
      data,
    });
  }

  return entries;
}

function nextBackupPath(baseDir: string, slug: string): string {
  const ts = backupTimestamp();
  let candidate = path.join(baseDir, `.${slug}.bak-${ts}`);
  let n = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(baseDir, `.${slug}.bak-${ts}-${n++}`);
  }
  return candidate;
}

/**
 * Safely unpacks a .tar.gz skill pack into targetBaseDir, backing up any existing slug folder first.
 */
export function installSkillPack(
  tgzBuffer: Buffer,
  targetBaseDir: string,
  opts: { allowedSlugs?: string[] } = {}
): InstalledSkillResult[] {
  const entries = parseTarGzSafe(tgzBuffer, { allowedSlugs: opts.allowedSlugs });
  if (!entries.length) {
    throw new Error("Skill 包为空，没有可安装的文件");
  }

  const resolvedBase = path.resolve(targetBaseDir);
  fs.mkdirSync(resolvedBase, { recursive: true });

  const tmpRoot = fs.mkdtempSync(path.join(resolvedBase, ".monkskill-tmp-"));
  const fileCounts = new Map<string, number>();

  try {
    for (const entry of entries) {
      const target = path.resolve(tmpRoot, entry.path);
      if (target !== tmpRoot && !target.startsWith(tmpRoot + path.sep)) {
        throw new Error(`解包路径越界: "${entry.path}"`);
      }
      if (entry.type === "dir") {
        fs.mkdirSync(target, { recursive: true, mode: 0o755 });
      } else {
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
        fs.writeFileSync(target, entry.data, { mode: entry.mode });
        // Ensure explicit mode regardless of umask on executable scripts
        if (process.platform !== "win32" && entry.mode === 0o755) {
          fs.chmodSync(target, 0o755);
        }
        fileCounts.set(entry.topSlug, (fileCounts.get(entry.topSlug) || 0) + 1);
      }
    }

    const slugs = [...fileCounts.keys()];
    const results: InstalledSkillResult[] = [];
    for (const slug of slugs) {
      const srcDir = path.join(tmpRoot, slug);
      const destDir = path.join(resolvedBase, slug);
      let backupDir: string | undefined;
      if (fs.existsSync(destDir)) {
        backupDir = nextBackupPath(resolvedBase, slug);
        fs.renameSync(destDir, backupDir);
      }
      fs.renameSync(srcDir, destDir);
      results.push({ slug, destDir, backupDir, files: fileCounts.get(slug) || 0 });
    }
    return results;
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

export function removeSkillDir(
  slug: string,
  scope: SkillScope,
  opts: { cwd?: string; purge?: boolean } = {}
): { removed: boolean; destDir: string; backupDir?: string } {
  const clean = slug.trim().toLowerCase();
  if (!SKILL_SLUG_RX.test(clean)) {
    throw new Error(`无效的 skill 名称: ${slug}`);
  }
  const baseDir = resolveSkillsBaseDir(scope, opts.cwd);
  const destDir = path.join(baseDir, clean);
  if (!fs.existsSync(destDir)) {
    return { removed: false, destDir };
  }
  if (opts.purge) {
    fs.rmSync(destDir, { recursive: true, force: true });
    removeSkillLockEntry(clean, scope, opts.cwd);
    return { removed: true, destDir };
  }
  const backupDir = nextBackupPath(baseDir, clean);
  fs.renameSync(destDir, backupDir);
  removeSkillLockEntry(clean, scope, opts.cwd);
  return { removed: true, destDir, backupDir };
}

function parseSimpleFrontmatter(skillMd: string): { name?: string; description?: string } {
  const m = skillMd.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out: { name?: string; description?: string } = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^(name|description):\s*(.+)$/);
    if (!kv) continue;
    let val = kv[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (kv[1] === "name") out.name = val;
    if (kv[1] === "description") out.description = val;
  }
  return out;
}

export function listLocalSkills(cwd: string = process.cwd()): InstalledSkillInfo[] {
  const lock = loadSkillsLock();
  const projectRoot = path.resolve(cwd);
  const scanRoots: Array<{ location: "user" | "project" | "agents"; dir: string }> = [
    { location: "user", dir: getPiSkillsDir() },
    { location: "project", dir: getProjectSkillsDir(projectRoot) },
    { location: "agents", dir: path.join(os.homedir(), ".agents", "skills") },
  ];

  const found: InstalledSkillInfo[] = [];
  const firstBySlug = new Map<string, string>();

  for (const root of scanRoots) {
    if (!fs.existsSync(root.dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (ent.name.startsWith(".") || !ent.isDirectory()) continue;
      const skillDir = path.join(root.dir, ent.name);
      const mdPath = path.join(skillDir, "SKILL.md");
      if (!fs.existsSync(mdPath)) continue;

      let fm: { name?: string; description?: string } = {};
      try {
        fm = parseSimpleFrontmatter(fs.readFileSync(mdPath, "utf-8"));
      } catch {
        // Unreadable SKILL.md
      }

      const lockEntry =
        root.location === "user"
          ? lock.installed[lockKeyFor(ent.name, "user")]
          : root.location === "project"
            ? lock.installed[lockKeyFor(ent.name, "project", projectRoot)]
            : undefined;

      const prev = firstBySlug.get(ent.name);
      if (!prev) firstBySlug.set(ent.name, skillDir);

      found.push({
        slug: ent.name,
        name: fm.name || ent.name,
        description: fm.description || "",
        dir: skillDir,
        location: root.location,
        lock: lockEntry,
        shadowedBy: prev,
      });
    }
  }

  return found;
}
