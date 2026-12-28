import path from "node:path";
import pc from "picocolors";
import { confirm } from "@inquirer/prompts";
import { resolveApiKey } from "../config";
import { MONK_SKILL_WEB_URL } from "../constants";
import {
  SKILL_MAX_BUNDLE,
  SkillApiError,
  SkillCatalogItem,
  downloadSkillPack,
  fetchMySkills,
  fetchSkillAccess,
  fetchSkillCatalog,
  fetchSkillFile,
  fetchSkillPreview,
  isSkillUnlocked,
} from "../skill-api";
import {
  SkillScope,
  installSkillPack,
  listLocalSkills,
  loadSkillsLock,
  lockKeyFor,
  recordSkillInstall,
  removeSkillDir,
  resolveSkillsBaseDir,
} from "../skill-install";
import { logError, logInfo, logSuccess, logWarn, printBanner } from "../ui";

function fmtSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function parseFlags(args: string[]) {
  const positionals: string[] = [];
  const flags = {
    project: false,
    mine: false,
    remote: false,
    free: false,
    yes: false,
    force: false,
    purge: false,
    dryRun: false,
    full: false,
    json: false,
    category: "",
    limit: 20,
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-p" || a === "--project") flags.project = true;
    else if (a === "--mine") flags.mine = true;
    else if (a === "--remote") flags.remote = true;
    else if (a === "--free") flags.free = true;
    else if (a === "-y" || a === "--yes") flags.yes = true;
    else if (a === "-f" || a === "--force") flags.force = true;
    else if (a === "--purge") flags.purge = true;
    else if (a === "--dry-run") flags.dryRun = true;
    else if (a === "--full") flags.full = true;
    else if (a === "--json") flags.json = true;
    else if ((a === "-c" || a === "--category") && args[i + 1]) {
      flags.category = args[++i].trim().toLowerCase();
    } else if (a.startsWith("--category=")) {
      flags.category = a.slice("--category=".length).trim().toLowerCase();
    } else if (a === "--limit" && args[i + 1]) {
      const n = Number(args[++i]);
      if (Number.isFinite(n) && n > 0) flags.limit = Math.floor(n);
    } else if (a.startsWith("--limit=")) {
      const n = Number(a.slice("--limit=".length));
      if (Number.isFinite(n) && n > 0) flags.limit = Math.floor(n);
    } else if (a === "-h" || a === "--help") {
      positionals.unshift("__help__");
    } else if (!a.startsWith("-")) {
      positionals.push(a);
    }
  }

  return { positionals, flags };
}

function printSkillHelp(): void {
  printBanner();
  console.log(`  ${pc.bold("用法: mp skill <子命令> [参数]")}`);
  console.log();
  console.log(`    ${pc.yellow("mp skill")} (或 ${pc.yellow("ls")})              列出本地已装 Skill（扫描 ~/.pi/agent/skills、.pi/skills、~/.agents/skills）`);
  console.log(`    ${pc.yellow("mp skill ls --remote")}           查看 Monk 商店在线目录`);
  console.log(`    ${pc.yellow("mp skill ls --mine")}             查看「资料转 skill」自建列表（需 API Key）`);
  console.log(`    ${pc.yellow("mp skill search [关键词]")}       搜索目录（-c <分类> · --free · --limit <n> · --json）`);
  console.log(`    ${pc.yellow("mp skill info <slug>")}           查看 Skill 详情、文件列表与预览（--full 读取全文）`);
  console.log(`    ${pc.yellow("mp skill add <slug...>")}         安全下载并解包安装（-p 装到项目 .pi/skills · --mine · -y）`);
  console.log(`    ${pc.yellow("mp skill rm <slug>")}             移除已装 Skill（默认备份为 .slug.bak-时间；--purge 彻底删除）`);
  console.log(`    ${pc.yellow("mp skill sync")}                  按全局 lock 增量同步有更新的 Skill（-p · --dry-run · -y）`);
  console.log();
  console.log(`  ${pc.dim("提示: 付费 Skill 自动使用当前 Monk API Key (sk-monk-*) 鉴权；在 Pi 会话内可用 /skills 或 /reload。")}`);
  console.log(`  ${pc.dim(`网页浏览与单买: ${MONK_SKILL_WEB_URL}`)}`);
  console.log();
}

function handleSkillApiError(err: unknown, slugs: string[] = []): number {
  if (err instanceof SkillApiError) {
    if (err.statusCode === 401 || err.code === "invalid_api_key") {
      logError(err.message || "Monk API Key 无效或已停用");
      logInfo("请运行 `mp login` 更新密钥后重试。");
      return 1;
    }
    if (err.statusCode === 403 && err.code === "paid") {
      logWarn(err.message || "该 Skill 为付费项，当前账号尚未解锁。");
      const first = slugs[0];
      logInfo("解锁方式 1: 订阅 Monk API 月卡（包含全部付费 Skill）");
      logInfo(`解锁方式 2: 前往网页端用 Monk Pro 钱包单买: ${pc.cyan(first ? `${MONK_SKILL_WEB_URL}?s=${encodeURIComponent(first)}` : MONK_SKILL_WEB_URL)}`);
      return 1;
    }
    logError(err.message);
    return 1;
  }
  logError(err instanceof Error ? err.message : String(err));
  return 1;
}

function matchesQuery(item: SkillCatalogItem, query: string): boolean {
  if (!query) return true;
  const hay = [item.slug, item.name, item.title, item.summary, item.descriptionEn || "", item.category, ...(item.tags || [])]
    .join(" ")
    .toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((tok) => hay.includes(tok));
}

function isRemoteNewer(remote: SkillCatalogItem, lock?: { contentUpdatedAt?: number | null; updatedAt?: number | null }): boolean {
  if (!lock) return false;
  const rTs = Number(remote.contentUpdatedAt || remote.updatedAt || 0);
  const lTs = Number(lock.contentUpdatedAt || lock.updatedAt || 0);
  return rTs > 0 && rTs > lTs;
}

async function confirmScripts(items: Array<{ slug: string; scripts: number; author?: string | null; repoUrl?: string | null }>, yes: boolean): Promise<boolean> {
  const risky = items.filter((i) => i.scripts > 0);
  if (!risky.length) return true;

  console.log();
  logWarn(`以下 ${risky.length} 个 Skill 包含脚本文件（agent 使用时可能会运行它们；安装过程本身绝不会执行脚本）：`);
  for (const r of risky) {
    console.log(`    ${pc.yellow("•")} ${pc.bold(r.slug)}: ${r.scripts} 个脚本${r.author ? ` · 作者 ${r.author}` : ""}${r.repoUrl ? ` · ${pc.dim(r.repoUrl)}` : ""}`);
  }
  console.log(`    ${pc.dim("可先用 `mp skill info <slug>` 查看文件清单与内容。")}`);

  if (yes) return true;
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    logError("非交互终端下安装含脚本 Skill 必须显式传入 --yes (-y)。");
    return false;
  }
  return await confirm({ message: "确认继续安装这些含脚本的 Skill？", default: false });
}

export async function skillLsCommand(flags: ReturnType<typeof parseFlags>["flags"]): Promise<number> {
  if (flags.mine) {
    const { key } = resolveApiKey();
    if (!key) {
      logError("查看自建 Skill 需要先配置 Monk API Key，请运行 `mp login`。");
      return 1;
    }
    const mine = await fetchMySkills(key);
    if (!mine.available) {
      if (mine.statusCode === 401 || mine.code === "invalid_api_key") {
        logError(mine.error || "API Key 无效，请运行 `mp login` 更新。");
      } else {
        logError(`获取自建 Skill 失败: ${mine.error}`);
      }
      return 1;
    }
    if (flags.json) {
      console.log(JSON.stringify(mine, null, 2));
      return 0;
    }
    printBanner();
    console.log(`  ${pc.bold(`【我的自建 Skill】`)} ${pc.dim(`(${mine.used} / ${mine.limit})`)}`);
    console.log();
    if (!mine.items.length) {
      logInfo(`还没有自建 Skill。可在 ${pc.cyan("https://monk.party/skill/make/")} 把资料转成 Skill。`);
      return 0;
    }
    for (const it of mine.items) {
      console.log(`  ${pc.cyan(it.slug.padEnd(22))} ${pc.bold(it.title)} ${pc.dim(`· ${it.files} 文件 · ${fmtSize(it.bytes)}`)}`);
      if (it.summary) console.log(`    ${pc.dim(it.summary)}`);
    }
    console.log();
    logInfo(`安装命令: ${pc.cyan("mp skill add <slug> --mine")}`);
    console.log();
    return 0;
  }

  if (flags.remote) {
    return skillSearchCommand("", { ...flags, limit: flags.limit === 20 ? 50 : flags.limit });
  }

  const local = listLocalSkills();
  let remoteMap: Map<string, SkillCatalogItem> | null = null;
  try {
    const cat = await fetchSkillCatalog({ timeoutMs: 4000 });
    remoteMap = new Map(cat.skills.map((s) => [s.slug, s]));
  } catch {
    // Offline listing still works cleanly
  }

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          skills: local.map((s) => {
            const remote = remoteMap?.get(s.slug);
            return {
              ...s,
              hasUpdate: remote ? isRemoteNewer(remote, s.lock) : false,
            };
          }),
        },
        null,
        2
      )
    );
    return 0;
  }

  printBanner();
  console.log(`  ${pc.bold("【本地已装 Skill】")}`);
  console.log();
  if (!local.length) {
    logInfo("尚未安装任何 Skill。");
    console.log(`    ${pc.dim("试试:")} ${pc.cyan("mp skill search")}  ${pc.dim("或")}  ${pc.cyan("mp skill add <slug>")}`);
    console.log();
    return 0;
  }

  const tagMap = { user: pc.cyan("[user]"), project: pc.magenta("[proj]"), agents: pc.dim("[agents]") };
  for (const s of local) {
    const remote = remoteMap?.get(s.slug);
    const upd = remote && isRemoteNewer(remote, s.lock) ? ` ${pc.yellow("· 可更新")}` : "";
    const shadow = s.shadowedBy ? ` ${pc.yellow(`· 被 ${path.dirname(s.shadowedBy)} 同名覆盖`)}` : "";
    const src = s.lock ? pc.dim(` · ${s.lock.source === "mine" ? "自建" : "商店"}`) : "";
    console.log(`  ${tagMap[s.location]} ${pc.bold(s.slug)}${src}${upd}${shadow}`);
    if (s.description) console.log(`    ${pc.dim(s.description.slice(0, 96))}`);
  }
  console.log();
  logInfo(`使用 ${pc.cyan("mp skill sync")} 增量更新商店已装 Skill；在 Pi 会话内执行 ${pc.cyan("/reload")} 刷新。`);
  console.log();
  return 0;
}

export async function skillSearchCommand(
  query: string,
  flags: ReturnType<typeof parseFlags>["flags"]
): Promise<number> {
  let catalog;
  try {
    catalog = await fetchSkillCatalog({ forceRefresh: flags.force });
  } catch (err) {
    return handleSkillApiError(err);
  }

  const { key } = resolveApiKey();
  const access = key ? await fetchSkillAccess(key) : null;

  let list = catalog.skills.filter((s) => {
    if (flags.category && s.category !== flags.category) return false;
    if (flags.free && Number(s.priceCny) > 0) return false;
    return matchesQuery(s, query);
  });

  const totalMatched = list.length;
  list = list.slice(0, flags.limit);

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          total: totalMatched,
          skills: list.map((s) => ({ ...s, unlocked: isSkillUnlocked(s, access) })),
        },
        null,
        2
      )
    );
    return 0;
  }

  printBanner();
  const head = query ? `搜索「${query}」` : flags.category ? `分类: ${flags.category}` : "Monk Skill 目录";
  console.log(`  ${pc.bold(`【${head}】`)} ${pc.dim(`共命中 ${totalMatched} 个 · 展示前 ${list.length} 个`)}`);
  console.log();

  if (!list.length) {
    logInfo("没有匹配的 Skill，换个关键词试试。");
    return 0;
  }

  for (const s of list) {
    const unlocked = isSkillUnlocked(s, access);
    const priceBadge =
      Number(s.priceCny) > 0
        ? unlocked
          ? pc.green(`已解锁`)
          : pc.yellow(`付费 ¥${Number(s.priceCny).toFixed(2)}`)
        : pc.dim("免费");
    const scriptBadge = s.scripts > 0 ? pc.yellow(` · 含 ${s.scripts} 脚本`) : "";
    const featBadge = s.featured ? pc.magenta(" · 推荐") : "";
    console.log(`  ${pc.cyan(s.slug.padEnd(24))} ${pc.bold(s.title)}  ${priceBadge}${scriptBadge}${featBadge}`);
    if (s.summary) console.log(`    ${pc.dim(s.summary.slice(0, 96))}`);
  }
  console.log();
  logInfo(`查看详情: ${pc.cyan("mp skill info <slug>")} · 安装: ${pc.cyan("mp skill add <slug>")}`);
  console.log();
  return 0;
}

export async function skillInfoCommand(
  slug: string,
  flags: ReturnType<typeof parseFlags>["flags"]
): Promise<number> {
  if (!slug) {
    logError("请指定 Skill 名称，例如: mp skill info <slug>");
    return 1;
  }

  try {
    const [catalog, preview] = await Promise.all([
      fetchSkillCatalog().catch(() => null),
      fetchSkillPreview(slug),
    ]);
    const meta = catalog?.skills.find((s) => s.slug === slug.trim().toLowerCase());
    const { key } = resolveApiKey();
    let content = preview.preview;
    let showingFull = false;

    if (flags.full) {
      try {
        const full = await fetchSkillFile(slug, "SKILL.md", key || undefined);
        content = full.text;
        showingFull = true;
      } catch (err) {
        if (err instanceof SkillApiError && (err.code === "paid" || err.statusCode === 401)) {
          return handleSkillApiError(err, [slug]);
        }
        throw err;
      }
    }

    if (flags.json) {
      console.log(JSON.stringify({ meta, preview, full: showingFull ? content : undefined }, null, 2));
      return 0;
    }

    printBanner();
    console.log(`  ${pc.bold(meta?.title || slug)} ${pc.dim(`(${preview.slug})`)}`);
    if (meta?.summary) console.log(`  ${meta.summary}`);
    console.log();
    if (meta) {
      const price = Number(meta.priceCny) > 0 ? pc.yellow(`¥${Number(meta.priceCny).toFixed(2)}`) : pc.green("免费");
      logInfo(`价格: ${price} · 分类: ${meta.category} · 文件: ${meta.files} (${fmtSize(meta.bytes)}) · 安装: ${meta.installs}`);
      if (meta.author || meta.license) {
        logInfo(`作者: ${meta.author || "—"} · 许可: ${meta.license || "—"}`);
      }
      if (meta.repoUrl) logInfo(`来源: ${pc.cyan(meta.repoUrl)}`);
      if (meta.scripts > 0) logWarn(`包含 ${meta.scripts} 个脚本文件，安装前建议先审阅文件列表。`);
    }
    if (preview.files.length > 0) {
      console.log();
      console.log(`  ${pc.bold("文件清单:")}`);
      for (const f of preview.files.slice(0, 20)) {
        console.log(`    ${pc.dim(f.path)} ${pc.dim(`(${fmtSize(f.size)})`)}`);
      }
      if (preview.files.length > 20) console.log(`    ${pc.dim(`… 其余 ${preview.files.length - 20} 个文件`)}`);
    }
    console.log();
    console.log(`  ${pc.bold(showingFull ? "SKILL.md 全文:" : "SKILL.md 预览:")}`);
    console.log(pc.dim("  ────────────────────────────────────────────"));
    console.log(content);
    if (!showingFull && preview.moreLines > 0) {
      console.log(pc.dim(`  … 还有 ${preview.moreLines} 行（传入 --full 查看全文）`));
    }
    console.log();
    logInfo(`安装: ${pc.cyan(`mp skill add ${preview.slug}`)} · 网页: ${pc.cyan(`${MONK_SKILL_WEB_URL}?s=${encodeURIComponent(preview.slug)}`)}`);
    console.log();
    return 0;
  } catch (err) {
    return handleSkillApiError(err, [slug]);
  }
}

export async function skillAddCommand(
  targets: string[],
  flags: ReturnType<typeof parseFlags>["flags"]
): Promise<number> {
  const unique = [...new Set(targets.map((s) => s.trim()).filter(Boolean))];
  if (!unique.length) {
    logError("请指定要安装的 Skill，例如: mp skill add <slug...>");
    return 1;
  }
  if (unique.length > SKILL_MAX_BUNDLE) {
    logError(`单次最多安装 ${SKILL_MAX_BUNDLE} 个 skill。`);
    return 1;
  }

  const scope: SkillScope = flags.project ? "project" : "user";
  const projectRoot = scope === "project" ? path.resolve(process.cwd()) : undefined;
  const targetBaseDir = resolveSkillsBaseDir(scope);
  const { key } = resolveApiKey();

  try {
    if (flags.mine) {
      if (!key) {
        logError("安装自建 Skill 需要先配置 Monk API Key，请运行 `mp login`。");
        return 1;
      }
      const mine = await fetchMySkills(key);
      if (!mine.available) {
        throw new SkillApiError(mine.error || "获取自建 Skill 列表失败", mine.statusCode || 500, mine.code);
      }
      const matched = unique.map((t) =>
        mine.items.find((it) => it.id === t || it.slug.toLowerCase() === t.toLowerCase())
      );
      const missing = unique.filter((_, i) => !matched[i]);
      if (missing.length) {
        logError(`未找到自建 Skill: ${missing.join(", ")}`);
        return 1;
      }
      const items = matched.filter((x): x is NonNullable<typeof x> => Boolean(x));
      logInfo(`正在下载 ${items.length} 个自建 Skill …`);
      const tgz = await downloadSkillPack({ mineIds: items.map((i) => i.id), apiKey: key });
      const installed = installSkillPack(tgz, targetBaseDir, {
        allowedSlugs: items.map((i) => i.slug),
      });
      const nowIso = new Date().toISOString();
      for (const r of installed) {
        const meta = items.find((i) => i.slug === r.slug);
        recordSkillInstall({
          slug: r.slug,
          scope,
          source: "mine",
          mineId: meta?.id,
          dir: r.destDir,
          projectRoot,
          updatedAt: meta?.updatedAt ?? null,
          installedAt: nowIso,
          scripts: 0,
        });
        logSuccess(`${r.slug} → ${pc.dim(r.destDir)}${r.backupDir ? pc.dim(`（旧版已备份至 ${path.basename(r.backupDir)}）`) : ""}`);
      }
      logInfo(`在当前 Pi 会话执行 ${pc.cyan("/reload")} 即可立即生效。`);
      return 0;
    }

    const slugs = unique.map((s) => s.toLowerCase());
    const catalog = await fetchSkillCatalog({ forceRefresh: flags.force }).catch(() => null);
    const metaMap = new Map((catalog?.skills || []).map((s) => [s.slug, s]));
    const metas = slugs.map((s) => metaMap.get(s)).filter((x): x is SkillCatalogItem => Boolean(x));

    // Confirm script-bearing skills before downloading/installing
    if (metas.length) {
      const ok = await confirmScripts(metas, flags.yes);
      if (!ok) {
        logWarn("已取消安装。");
        return 1;
      }
    }

    logInfo(`正在下载 ${slugs.length} 个 Skill 至 ${pc.dim(targetBaseDir)} …`);
    const tgz = await downloadSkillPack({ slugs, apiKey: key || undefined });
    const installed = installSkillPack(tgz, targetBaseDir, { allowedSlugs: slugs });
    if (!installed.length) {
      logError("下载包中未包含目标 Skill，请确认名称是否正确。");
      return 1;
    }

    const nowIso = new Date().toISOString();
    const localAfter = listLocalSkills();
    for (const r of installed) {
      const meta = metaMap.get(r.slug);
      recordSkillInstall({
        slug: r.slug,
        scope,
        source: "catalog",
        dir: r.destDir,
        projectRoot,
        contentUpdatedAt: meta?.contentUpdatedAt ?? null,
        updatedAt: meta?.updatedAt ?? null,
        installedAt: nowIso,
        scripts: meta?.scripts ?? 0,
      });
      logSuccess(`${pc.bold(r.slug)} → ${pc.dim(r.destDir)} (${r.files} 文件)${r.backupDir ? pc.dim(` · 旧版备份: ${path.basename(r.backupDir)}`) : ""}`);
      const dup = localAfter.find((l) => l.slug === r.slug && l.dir === r.destDir && l.shadowedBy);
      if (dup?.shadowedBy) {
        logWarn(`提示: ${dup.shadowedBy} 也存在同名 Skill，Pi 会优先加载先发现的一份。`);
      }
    }
    logInfo(`在当前 Pi 会话执行 ${pc.cyan("/reload")} 即可立即生效（或用 ${pc.cyan(`/skill:${installed[0].slug}`)} 显式调用）。`);
    return 0;
  } catch (err) {
    return handleSkillApiError(err, unique);
  }
}

export async function skillRmCommand(
  slug: string,
  flags: ReturnType<typeof parseFlags>["flags"]
): Promise<number> {
  if (!slug) {
    logError("请指定要移除的 Skill 名称，例如: mp skill rm <slug>");
    return 1;
  }
  const scope: SkillScope = flags.project ? "project" : "user";
  try {
    const res = removeSkillDir(slug, scope, { purge: flags.purge });
    if (!res.removed) {
      logWarn(`未在 ${scope === "project" ? ".pi/skills" : "~/.pi/agent/skills"} 中找到 ${slug}。`);
      return 1;
    }
    if (res.backupDir) {
      logSuccess(`已移除 ${pc.bold(slug)}，原目录已备份至 ${pc.dim(res.backupDir)}`);
    } else {
      logSuccess(`已彻底删除 ${pc.bold(slug)} (${pc.dim(res.destDir)})`);
    }
    logInfo(`在当前 Pi 会话执行 ${pc.cyan("/reload")} 刷新技能列表。`);
    return 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

export async function skillSyncCommand(flags: ReturnType<typeof parseFlags>["flags"]): Promise<number> {
  const scope: SkillScope = flags.project ? "project" : "user";
  const projectRoot = scope === "project" ? path.resolve(process.cwd()) : undefined;
  const lock = loadSkillsLock();
  const entries = Object.entries(lock.installed)
    .filter(([key, val]) => {
      if (scope === "user") return val.scope === "user" && val.source === "catalog";
      return key === lockKeyFor(val.slug, "project", projectRoot) && val.source === "catalog";
    })
    .map(([, val]) => val);

  if (!entries.length) {
    logInfo(`全局 lock 中暂无${scope === "project" ? "当前项目" : "用户级"}的商店 Skill 记录。`);
    return 0;
  }

  let catalog;
  try {
    catalog = await fetchSkillCatalog({ forceRefresh: true });
  } catch (err) {
    return handleSkillApiError(err);
  }
  const metaMap = new Map(catalog.skills.map((s) => [s.slug, s]));

  const outdated = entries.filter((e) => {
    const remote = metaMap.get(e.slug);
    return remote && isRemoteNewer(remote, e);
  });

  if (!outdated.length) {
    logSuccess(`已安装的 ${entries.length} 个商店 Skill 全部已是最新版本。`);
    return 0;
  }

  logInfo(`检测到 ${outdated.length} 个 Skill 有更新: ${outdated.map((e) => e.slug).join(", ")}`);
  if (flags.dryRun) {
    logInfo("（--dry-run 模式，未做任何写入）");
    return 0;
  }

  // Gate only when an update introduces new scripts relative to lock snapshot
  const newlyRisky = outdated
    .map((e) => {
      const r = metaMap.get(e.slug)!;
      return { ...r, oldScripts: e.scripts || 0 };
    })
    .filter((r) => r.scripts > r.oldScripts);

  if (newlyRisky.length) {
    const ok = await confirmScripts(newlyRisky, flags.yes);
    if (!ok) {
      logWarn("已取消同步。");
      return 1;
    }
  }

  const { key } = resolveApiKey();
  const targetBaseDir = resolveSkillsBaseDir(scope);
  try {
    const slugs = outdated.map((e) => e.slug);
    const tgz = await downloadSkillPack({ slugs, apiKey: key || undefined });
    const installed = installSkillPack(tgz, targetBaseDir, { allowedSlugs: slugs });
    const nowIso = new Date().toISOString();
    for (const r of installed) {
      const meta = metaMap.get(r.slug);
      recordSkillInstall({
        slug: r.slug,
        scope,
        source: "catalog",
        dir: r.destDir,
        projectRoot,
        contentUpdatedAt: meta?.contentUpdatedAt ?? null,
        updatedAt: meta?.updatedAt ?? null,
        installedAt: nowIso,
        scripts: meta?.scripts ?? 0,
      });
      logSuccess(`已更新 ${pc.bold(r.slug)}${r.backupDir ? pc.dim(`（旧版备份: ${path.basename(r.backupDir)}）`) : ""}`);
    }
    logInfo(`在当前 Pi 会话执行 ${pc.cyan("/reload")} 即可生效。`);
    return 0;
  } catch (err) {
    return handleSkillApiError(err, outdated.map((e) => e.slug));
  }
}

export async function skillCommand(args: string[]): Promise<number> {
  const { positionals, flags } = parseFlags(args);
  if (positionals[0] === "__help__" || positionals[0] === "help") {
    printSkillHelp();
    return 0;
  }

  const sub = (positionals[0] || "ls").toLowerCase();
  const rest = positionals.slice(1);

  switch (sub) {
    case "ls":
    case "list":
      return skillLsCommand(flags);
    case "search":
    case "find":
      return skillSearchCommand(rest.join(" "), flags);
    case "info":
    case "show":
      return skillInfoCommand(rest[0] || "", flags);
    case "add":
    case "install":
    case "i":
      return skillAddCommand(rest, flags);
    case "rm":
    case "remove":
    case "uninstall":
      return skillRmCommand(rest[0] || "", flags);
    case "sync":
    case "update":
      return skillSyncCommand(flags);
    default:
      logWarn(`未知子命令: "${sub}"`);
      printSkillHelp();
      return 1;
  }
}
