import fs from "node:fs";
import path from "node:path";
import {
  MONK_SKILL_API_URL,
  getMonkHomeDir,
  getMonkSkillCatalogCacheFile,
} from "./constants";

export const SKILL_SLUG_RX = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const SKILL_MAX_BUNDLE = 40;
export const SKILL_MAX_PACK_BYTES = 50 * 1024 * 1024;
const DEFAULT_CATALOG_TTL_MS = 120_000;

export interface SkillCatalogCategory {
  id: string;
  name: string;
  count: number;
}

export interface SkillCatalogAgent {
  id: string;
  name: string;
  project: boolean;
}

export interface SkillCatalogItem {
  slug: string;
  name: string;
  title: string;
  summary: string;
  descriptionEn?: string;
  category: string;
  tags: string[];
  source?: string;
  repo?: string | null;
  repoUrl?: string | null;
  sourceUrl?: string | null;
  license?: string | null;
  author?: string | null;
  files: number;
  bytes: number;
  scripts: number;
  featured: number;
  installs: number;
  priceCny: number;
  addedAt: number;
  updatedAt: number;
  contentUpdatedAt?: number | null;
}

export interface SkillCatalog {
  success: boolean;
  updatedAt: number;
  total: number;
  categories: SkillCatalogCategory[];
  agents: SkillCatalogAgent[];
  skills: SkillCatalogItem[];
}

export interface SkillPreview {
  success: boolean;
  slug: string;
  preview: string;
  moreLines: number;
  files: Array<{ path: string; size: number }>;
}

export interface SkillAccess {
  available: boolean;
  ok: boolean;
  via: string | null;
  until?: number;
  owned: string[];
  wallet?: { balance: number; status: string } | null;
  email?: string;
  statusCode?: number;
  code?: string;
  error?: string;
}

export interface UserSkillItem {
  id: string;
  slug: string;
  title: string;
  summary: string;
  category: string;
  status: string;
  files: number;
  bytes: number;
  createdAt: number;
  updatedAt: number;
}

export interface MySkillsResult {
  available: boolean;
  items: UserSkillItem[];
  used: number;
  limit: number;
  statusCode?: number;
  code?: string;
  error?: string;
}

export class SkillApiError extends Error {
  readonly statusCode: number;
  readonly code?: string;
  readonly lockedSlugs?: string[];

  constructor(message: string, statusCode: number, code?: string) {
    super(message);
    this.name = "SkillApiError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface SkillRequestOptions {
  baseUrl?: string;
  timeoutMs?: number;
}

function normalizeBaseUrl(baseUrl?: string): string {
  return (baseUrl || MONK_SKILL_API_URL).replace(/\/+$/, "");
}

function isTrustedSkillOrigin(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    if (u.protocol === "https:") return u.hostname === "monk.party" || u.hostname.endsWith(".monk.party");
    // Allow explicit local test servers only when callers override baseUrl to loopback
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
  } catch {
    return false;
  }
}

function buildAuthHeaders(apiKey?: string, baseUrl: string = MONK_SKILL_API_URL): Record<string, string> {
  const trimmed = apiKey?.trim();
  if (!trimmed) return {};
  if (!isTrustedSkillOrigin(baseUrl)) {
    throw new SkillApiError(`拒绝向非受信域名发送 Monk API Key: ${baseUrl}`, 400, "untrusted_origin");
  }
  return { Authorization: `Bearer ${trimmed}` };
}

async function skillFetch(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  hasAuth: boolean
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      // Never follow redirects while carrying Authorization: Bearer sk-monk-*
      redirect: hasAuth ? "manual" : "follow",
      signal: controller.signal,
    });
    if (hasAuth && res.status >= 300 && res.status < 400) {
      throw new SkillApiError(`接口返回异常重定向 (HTTP ${res.status})，已中止以防密钥泄漏`, res.status, "unexpected_redirect");
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

let memoryCatalog: { url: string; at: number; data: SkillCatalog } | null = null;

function readDiskCatalogCache(): { url: string; at: number; data: SkillCatalog } | null {
  try {
    const file = getMonkSkillCatalogCacheFile();
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as {
      url?: string;
      at?: number;
      data?: SkillCatalog;
    };
    if (!parsed?.data || !Array.isArray(parsed.data.skills) || typeof parsed.at !== "number") return null;
    return { url: String(parsed.url || ""), at: parsed.at, data: parsed.data };
  } catch {
    return null;
  }
}

function writeDiskCatalogCache(url: string, data: SkillCatalog): void {
  try {
    const dir = getMonkHomeDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      getMonkSkillCatalogCacheFile(),
      JSON.stringify({ url, at: Date.now(), data }),
      "utf-8"
    );
  } catch {
    // Cache write failures are non-fatal
  }
}

export function clearSkillCatalogCache(): void {
  memoryCatalog = null;
}

export async function fetchSkillCatalog(
  opts: SkillRequestOptions & { cacheTtlMs?: number; forceRefresh?: boolean } = {}
): Promise<SkillCatalog> {
  const base = normalizeBaseUrl(opts.baseUrl);
  const url = `${base}/catalog`;
  const ttl = opts.cacheTtlMs ?? DEFAULT_CATALOG_TTL_MS;
  const now = Date.now();

  if (!opts.forceRefresh) {
    if (memoryCatalog && memoryCatalog.url === url && now - memoryCatalog.at < ttl) {
      return memoryCatalog.data;
    }
    const disk = readDiskCatalogCache();
    if (disk && disk.url === url && now - disk.at < ttl) {
      memoryCatalog = disk;
      return disk.data;
    }
  }

  try {
    const res = await skillFetch(url, { method: "GET", headers: { Accept: "application/json" } }, opts.timeoutMs ?? 8000, false);
    const body = (await res.json().catch(() => ({}))) as Partial<SkillCatalog> & { error?: string };
    if (!res.ok || body.success === false || !Array.isArray(body.skills)) {
      throw new SkillApiError(body.error || `拉取 Skill 目录失败 (HTTP ${res.status})`, res.status);
    }
    const catalog: SkillCatalog = {
      success: true,
      updatedAt: Number(body.updatedAt) || 0,
      total: Number(body.total) || body.skills.length,
      categories: Array.isArray(body.categories) ? body.categories : [],
      agents: Array.isArray(body.agents) ? body.agents : [],
      skills: body.skills,
    };
    memoryCatalog = { url, at: now, data: catalog };
    writeDiskCatalogCache(url, catalog);
    return catalog;
  } catch (err) {
    const stale = readDiskCatalogCache();
    if (!opts.forceRefresh && stale && stale.url === url) {
      return stale.data;
    }
    throw err;
  }
}

export async function fetchSkillPreview(
  slug: string,
  opts: SkillRequestOptions = {}
): Promise<SkillPreview> {
  const clean = slug.trim().toLowerCase();
  if (!SKILL_SLUG_RX.test(clean)) {
    throw new SkillApiError(`无效的 skill 名称: ${slug}`, 400, "invalid_slug");
  }
  const base = normalizeBaseUrl(opts.baseUrl);
  const url = `${base}/preview?s=${encodeURIComponent(clean)}`;
  const res = await skillFetch(url, { method: "GET", headers: { Accept: "application/json" } }, opts.timeoutMs ?? 8000, false);
  const body = (await res.json().catch(() => ({}))) as Partial<SkillPreview> & { error?: string };
  if (!res.ok || body.success === false) {
    throw new SkillApiError(body.error || `读取预览失败 (HTTP ${res.status})`, res.status);
  }
  return {
    success: true,
    slug: clean,
    preview: String(body.preview || ""),
    moreLines: Number(body.moreLines) || 0,
    files: Array.isArray(body.files) ? body.files : [],
  };
}

export async function fetchSkillFile(
  slug: string,
  relPath: string = "SKILL.md",
  apiKey?: string,
  opts: SkillRequestOptions = {}
): Promise<{ path: string; text: string }> {
  const clean = slug.trim().toLowerCase();
  if (!SKILL_SLUG_RX.test(clean)) {
    throw new SkillApiError(`无效的 skill 名称: ${slug}`, 400, "invalid_slug");
  }
  const base = normalizeBaseUrl(opts.baseUrl);
  const auth = buildAuthHeaders(apiKey, base);
  const url = `${base}/file?s=${encodeURIComponent(clean)}&path=${encodeURIComponent(relPath)}`;
  const res = await skillFetch(
    url,
    { method: "GET", headers: { Accept: "application/json", ...auth } },
    opts.timeoutMs ?? 8000,
    Boolean(auth.Authorization)
  );
  const body = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    path?: string;
    text?: string;
    code?: string;
    error?: string;
  };
  if (!res.ok || body.success === false) {
    throw new SkillApiError(body.error || `读取文件失败 (HTTP ${res.status})`, res.status, body.code);
  }
  return { path: String(body.path || relPath), text: String(body.text || "") };
}

export async function fetchSkillAccess(
  apiKey: string,
  opts: SkillRequestOptions = {}
): Promise<SkillAccess> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return { available: false, ok: false, via: null, owned: [], error: "未配置 API Key" };
  }
  const base = normalizeBaseUrl(opts.baseUrl);
  try {
    const auth = buildAuthHeaders(trimmed, base);
    const res = await skillFetch(
      `${base}/access`,
      { method: "GET", headers: { Accept: "application/json", ...auth } },
      opts.timeoutMs ?? 6000,
      true
    );
    const body = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      ok?: boolean;
      via?: string | null;
      until?: number;
      owned?: string[];
      wallet?: { balance: number; status: string } | null;
      email?: string;
      code?: string;
      error?: string;
    };
    if (!res.ok || body.success === false) {
      return {
        available: false,
        ok: false,
        via: null,
        owned: [],
        statusCode: res.status,
        code: body.code,
        error: body.error || `HTTP ${res.status}`,
      };
    }
    return {
      available: true,
      ok: body.ok === true,
      via: body.via ?? null,
      until: typeof body.until === "number" ? body.until : undefined,
      owned: Array.isArray(body.owned) ? body.owned : [],
      wallet: body.wallet ?? null,
      email: body.email,
    };
  } catch (err) {
    return {
      available: false,
      ok: false,
      via: null,
      owned: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function fetchMySkills(
  apiKey: string,
  opts: SkillRequestOptions = {}
): Promise<MySkillsResult> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return { available: false, items: [], used: 0, limit: 0, error: "未配置 API Key" };
  }
  const base = normalizeBaseUrl(opts.baseUrl);
  try {
    const auth = buildAuthHeaders(trimmed, base);
    const res = await skillFetch(
      `${base}/mine`,
      { method: "GET", headers: { Accept: "application/json", ...auth } },
      opts.timeoutMs ?? 8000,
      true
    );
    const body = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      items?: UserSkillItem[];
      used?: number;
      limit?: number;
      code?: string;
      error?: string;
    };
    if (!res.ok || body.success === false) {
      return {
        available: false,
        items: [],
        used: 0,
        limit: 0,
        statusCode: res.status,
        code: body.code,
        error: body.error || `HTTP ${res.status}`,
      };
    }
    return {
      available: true,
      items: Array.isArray(body.items) ? body.items : [],
      used: Number(body.used) || 0,
      limit: Number(body.limit) || 0,
    };
  } catch (err) {
    return {
      available: false,
      items: [],
      used: 0,
      limit: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function downloadSkillPack(
  params: {
    slugs?: string[];
    mineIds?: string[];
    apiKey?: string;
    maxBytes?: number;
  } & SkillRequestOptions
): Promise<Buffer> {
  const slugs = (params.slugs || []).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const mineIds = (params.mineIds || []).map((s) => s.trim()).filter(Boolean);

  if (!slugs.length && !mineIds.length) {
    throw new SkillApiError("没有指定要下载的 skill", 400, "empty_selection");
  }
  if (slugs.length + mineIds.length > SKILL_MAX_BUNDLE) {
    throw new SkillApiError(`单次最多安装 ${SKILL_MAX_BUNDLE} 个 skill`, 400, "bundle_too_large");
  }
  for (const s of slugs) {
    if (!SKILL_SLUG_RX.test(s)) {
      throw new SkillApiError(`无效的 skill 名称: ${s}`, 400, "invalid_slug");
    }
  }

  const base = normalizeBaseUrl(params.baseUrl);
  const auth = buildAuthHeaders(params.apiKey, base);
  const qs = new URLSearchParams();
  if (slugs.length) qs.set("s", slugs.join(","));
  if (mineIds.length) qs.set("m", mineIds.join(","));

  const url = `${base}/pack.tgz?${qs.toString()}`;
  const res = await skillFetch(
    url,
    { method: "GET", headers: { Accept: "application/gzip, application/json", ...auth } },
    params.timeoutMs ?? 30_000,
    Boolean(auth.Authorization)
  );

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    throw new SkillApiError(
      body.error || `下载 skill 包失败 (HTTP ${res.status})`,
      res.status,
      body.code
    );
  }

  const maxBytes = params.maxBytes ?? SKILL_MAX_PACK_BYTES;
  const contentLen = Number(res.headers.get("content-length") || 0);
  if (contentLen > maxBytes) {
    throw new SkillApiError(`Skill 包体积超过上限 (${maxBytes} bytes)`, 413, "pack_too_large");
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) {
    throw new SkillApiError(`Skill 包体积超过上限 (${maxBytes} bytes)`, 413, "pack_too_large");
  }
  return buf;
}

export function isSkillUnlocked(item: SkillCatalogItem, access?: SkillAccess | null): boolean {
  if (!(Number(item.priceCny) > 0)) return true;
  if (!access?.available) return false;
  return access.ok || access.owned.includes(item.slug);
}
