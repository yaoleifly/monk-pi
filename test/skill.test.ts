import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import {
  clearSkillCatalogCache,
  downloadSkillPack,
  fetchMySkills,
  fetchSkillAccess,
  fetchSkillCatalog,
  fetchSkillFile,
  fetchSkillPreview,
  isSkillUnlocked,
  SkillApiError,
} from "../src/skill-api.ts";
import {
  installSkillPack,
  listLocalSkills,
  loadSkillsLock,
  lockKeyFor,
  parseTarGzSafe,
  recordSkillInstall,
  removeSkillDir,
  validateTarEntryPath,
} from "../src/skill-install.ts";

function buildUstarTarGz(
  entries: Array<{ name: string; data?: Buffer; type?: "0" | "2" | "5"; mode?: number }>
): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const hdr = Buffer.alloc(512, 0);
    const data = e.data ?? Buffer.alloc(0);
    const nameBuf = Buffer.from(e.name, "utf8");
    let namePart = e.name;
    let prefixPart = "";
    if (nameBuf.length > 100) {
      const idx = e.name.lastIndexOf("/", 155);
      prefixPart = e.name.slice(0, idx);
      namePart = e.name.slice(idx + 1);
    }
    const put = (str: string, off: number, len: number) => {
      hdr.write(str.slice(0, len), off, "utf8");
    };
    put(namePart, 0, 100);
    put((e.mode ?? (e.type === "5" ? 0o755 : 0o644)).toString(8).padStart(7, "0"), 100, 8);
    put("0000000", 108, 8);
    put("0000000", 116, 8);
    put((e.type === "5" || e.type === "2" ? 0 : data.length).toString(8).padStart(11, "0"), 124, 12);
    put(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0"), 136, 12);
    hdr.fill(0x20, 148, 156);
    put(e.type ?? "0", 156, 1);
    put("ustar", 257, 6);
    put("00", 263, 2);
    if (prefixPart) put(prefixPart, 345, 155);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += hdr[i];
    put(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
    blocks.push(hdr);
    if ((e.type ?? "0") === "0" && data.length > 0) {
      const pad = Math.ceil(data.length / 512) * 512 - data.length;
      blocks.push(data);
      if (pad > 0) blocks.push(Buffer.alloc(pad, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(blocks));
}

function setupTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "monk-pi-skill-"));
  process.env.MONK_PI_HOME = path.join(root, "monk-pi");
  process.env.PI_CODING_AGENT_DIR = path.join(root, "pi-agent");
  clearSkillCatalogCache();
  return root;
}

test("validateTarEntryPath rejects traversal, absolute paths, and unexpected slugs", () => {
  assert.deepEqual(validateTarEntryPath("demo-kit/SKILL.md", new Set(["demo-kit"])), {
    normalized: "demo-kit/SKILL.md",
    topSlug: "demo-kit",
  });
  assert.throws(() => validateTarEntryPath("../evil/SKILL.md"), /穿越/);
  assert.throws(() => validateTarEntryPath("demo-kit/../../etc/passwd"), /穿越/);
  assert.throws(() => validateTarEntryPath("/etc/passwd"), /绝对路径/);
  assert.throws(() => validateTarEntryPath("demo-kit\\evil.sh"), /反斜杠/);
  assert.throws(() => validateTarEntryPath("other/SKILL.md", new Set(["demo-kit"])), /允许/);
});

test("parseTarGzSafe blocks symlinks and strips setuid bits", () => {
  const symTgz = buildUstarTarGz([{ name: "demo-kit/link", type: "2" }]);
  assert.throws(() => parseTarGzSafe(symTgz, { allowedSlugs: ["demo-kit"] }), /非常规条目/);

  const okTgz = buildUstarTarGz([
    { name: "demo-kit/SKILL.md", data: Buffer.from("---\nname: demo-kit\ndescription: demo\n---\n# Hi\n") },
    { name: "demo-kit/scripts/run.sh", data: Buffer.from("#!/bin/sh\necho hi\n"), mode: 0o4755 },
  ]);
  const entries = parseTarGzSafe(okTgz, { allowedSlugs: ["demo-kit"] });
  assert.equal(entries.length, 2);
  assert.equal(entries[1].mode, 0o755);
});

test("installSkillPack installs atomically, backs up existing versions, and tracks global lock", () => {
  const root = setupTempEnv();
  const baseDir = path.join(root, "pi-agent", "skills");

  const v1 = buildUstarTarGz([
    { name: "demo-kit/SKILL.md", data: Buffer.from("---\nname: demo-kit\ndescription: v1 desc\n---\n# V1\n") },
    { name: "demo-kit/scripts/run.sh", data: Buffer.from("echo v1\n"), mode: 0o755 },
  ]);
  const r1 = installSkillPack(v1, baseDir, { allowedSlugs: ["demo-kit"] });
  assert.equal(r1.length, 1);
  assert.equal(r1[0].files, 2);
  assert.equal(r1[0].backupDir, undefined);
  assert.ok(fs.readFileSync(path.join(baseDir, "demo-kit", "SKILL.md"), "utf-8").includes("# V1"));

  const v2 = buildUstarTarGz([
    { name: "demo-kit/SKILL.md", data: Buffer.from("---\nname: demo-kit\ndescription: v2 desc\n---\n# V2\n") },
  ]);
  const r2 = installSkillPack(v2, baseDir, { allowedSlugs: ["demo-kit"] });
  assert.ok(r2[0].backupDir && fs.existsSync(r2[0].backupDir));
  assert.ok(fs.readFileSync(path.join(baseDir, "demo-kit", "SKILL.md"), "utf-8").includes("# V2"));

  recordSkillInstall({
    slug: "demo-kit",
    scope: "user",
    source: "catalog",
    dir: r2[0].destDir,
    contentUpdatedAt: 1000,
    updatedAt: 1000,
    installedAt: new Date().toISOString(),
    scripts: 0,
  });
  assert.ok(loadSkillsLock().installed[lockKeyFor("demo-kit", "user")]);

  const local = listLocalSkills(path.join(root, "proj")).filter((s) => s.location !== "agents");
  assert.equal(local.length, 1);
  assert.equal(local[0].slug, "demo-kit");
  assert.equal(local[0].description, "v2 desc");
  assert.equal(local[0].lock?.contentUpdatedAt, 1000);

  const removed = removeSkillDir("demo-kit", "user");
  assert.equal(removed.removed, true);
  assert.ok(removed.backupDir && fs.existsSync(removed.backupDir));
  assert.equal(loadSkillsLock().installed[lockKeyFor("demo-kit", "user")], undefined);
});

test("skill-api refuses untrusted Authorization origins and handles Bearer/403/401", async () => {
  setupTempEnv();

  await assert.rejects(
    () => fetchSkillFile("demo-kit", "SKILL.md", "sk-monk-secret", { baseUrl: "https://evil.example/api" }),
    (err) => err instanceof SkillApiError && err.code === "untrusted_origin"
  );

  const freeTgz = buildUstarTarGz([
    { name: "free-kit/SKILL.md", data: Buffer.from("---\nname: free-kit\ndescription: Free\n---\n") },
  ]);
  const paidTgz = buildUstarTarGz([
    { name: "paid-kit/SKILL.md", data: Buffer.from("---\nname: paid-kit\ndescription: Paid\n---\n") },
  ]);

  const srv = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const auth = req.headers.authorization || "";
    if (url.pathname === "/catalog") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          success: true,
          updatedAt: 100,
          total: 2,
          categories: [{ id: "dev", name: "编程开发", count: 2 }],
          agents: [{ id: "monk-pi", name: "Monk-Pi / Pi", project: true }],
          skills: [
            { slug: "free-kit", name: "free-kit", title: "Free", summary: "free", category: "dev", tags: [], files: 1, bytes: 10, scripts: 0, featured: 0, installs: 5, priceCny: 0, addedAt: 100, updatedAt: 100 },
            { slug: "paid-kit", name: "paid-kit", title: "Paid", summary: "paid", category: "dev", tags: [], files: 1, bytes: 10, scripts: 1, featured: 1, installs: 2, priceCny: 9.9, addedAt: 100, updatedAt: 100 },
          ],
        })
      );
      return;
    }
    if (url.pathname === "/preview") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ success: true, slug: url.searchParams.get("s"), preview: "hello", moreLines: 5, files: [{ path: "SKILL.md", size: 20 }] }));
      return;
    }
    if (url.pathname === "/access") {
      if (auth === "Bearer sk-monk-good") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ success: true, ok: true, via: "sub", owned: [], wallet: { balance: 20, status: "active" } }));
      } else {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ success: false, error: "Monk API Key 无效", code: "invalid_api_key" }));
      }
      return;
    }
    if (url.pathname === "/mine") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ success: true, used: 1, limit: 30, items: [{ id: "m1", slug: "my-doc", title: "我的规范", summary: "", category: "workflow", status: "private", files: 1, bytes: 10, createdAt: 1, updatedAt: 2 }] }));
      return;
    }
    if (url.pathname === "/pack.tgz") {
      const s = url.searchParams.get("s");
      if (s === "paid-kit") {
        if (auth === "Bearer sk-monk-good") {
          res.writeHead(200, { "content-type": "application/gzip" });
          res.end(paidTgz);
        } else if (auth) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ success: false, error: "无效", code: "invalid_api_key" }));
        } else {
          res.writeHead(403, { "content-type": "application/json" });
          res.end(JSON.stringify({ success: false, error: "付费 skill", code: "paid" }));
        }
        return;
      }
      res.writeHead(200, { "content-type": "application/gzip" });
      res.end(freeTgz);
      return;
    }
    if (url.pathname === "/redirect-leak") {
      res.writeHead(302, { location: "https://other.example/" });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const baseUrl = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  try {
    const cat = await fetchSkillCatalog({ baseUrl, forceRefresh: true });
    assert.equal(cat.total, 2);
    const pv = await fetchSkillPreview("free-kit", { baseUrl });
    assert.equal(pv.preview, "hello");

    const acc = await fetchSkillAccess("sk-monk-good", { baseUrl });
    assert.equal(acc.ok, true);
    assert.equal(isSkillUnlocked(cat.skills[0], null), true);
    assert.equal(isSkillUnlocked(cat.skills[1], null), false);
    assert.equal(isSkillUnlocked(cat.skills[1], acc), true);

    const badAcc = await fetchSkillAccess("sk-monk-bad", { baseUrl });
    assert.equal(badAcc.available, false);
    assert.equal(badAcc.code, "invalid_api_key");

    const mine = await fetchMySkills("sk-monk-good", { baseUrl });
    assert.equal(mine.items[0].slug, "my-doc");

    await assert.rejects(
      () => downloadSkillPack({ slugs: ["paid-kit"], baseUrl }),
      (err) => err instanceof SkillApiError && err.statusCode === 403 && err.code === "paid"
    );
    await assert.rejects(
      () => downloadSkillPack({ slugs: ["paid-kit"], apiKey: "sk-monk-bad", baseUrl }),
      (err) => err instanceof SkillApiError && err.statusCode === 401 && err.code === "invalid_api_key"
    );
    const paidBuf = await downloadSkillPack({ slugs: ["paid-kit"], apiKey: "sk-monk-good", baseUrl });
    assert.ok(paidBuf.length > 0);
  } finally {
    srv.close();
  }
});
