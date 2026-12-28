import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_MONK_MODEL,
  MONK_BASE_URL,
  MONK_MODELS,
  MonkModelSpec,
  getMonkConfigFile,
  getMonkHomeDir,
  getMonkProCacheFile,
  getPiExtensionsDir,
  getPiHomeDir,
  getPiModelsFile,
  getPiMonkExtensionFile,
} from "./constants";
import type { ProPublicModel, ProPublicResult } from "./monk-api";

export const PI_MODELS_SCHEMA = "https://pi.dev/schemas/models.schema.json";

export interface MonkLocalConfig {
  apiKey?: string;
  defaultModel?: string;
  baseUrl?: string;
  lastVerified?: string;
  email?: string;
  tradeNo?: string;
}

export function loadMonkConfig(): MonkLocalConfig {
  const configFile = getMonkConfigFile();
  try {
    if (fs.existsSync(configFile)) {
      const content = fs.readFileSync(configFile, "utf-8");
      return JSON.parse(content) as MonkLocalConfig;
    }
  } catch {
    // Ignore corrupt or unreadable files
  }
  return {};
}

export function saveMonkConfig(config: MonkLocalConfig): void {
  const homeDir = getMonkHomeDir();
  if (!fs.existsSync(homeDir)) {
    fs.mkdirSync(homeDir, { recursive: true });
  }
  const configFile = getMonkConfigFile();
  const existing = loadMonkConfig();
  const merged = { ...existing, ...config };
  fs.writeFileSync(configFile, JSON.stringify(merged, null, 2), "utf-8");
}

export function saveProPublicCache(info: ProPublicResult): void {
  if (!info.available) return;
  try {
    const homeDir = getMonkHomeDir();
    if (!fs.existsSync(homeDir)) {
      fs.mkdirSync(homeDir, { recursive: true });
    }
    fs.writeFileSync(getMonkProCacheFile(), JSON.stringify(info, null, 2), "utf-8");
  } catch {
    // Ignore cache write errors
  }
}

export function loadProPublicCache(): ProPublicResult | null {
  try {
    const file = getMonkProCacheFile();
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as ProPublicResult;
    if (!parsed || parsed.available !== true || !Array.isArray(parsed.models)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function formatProRatio(ratio?: number): string {
  if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) return "";
  const fold = Math.round(ratio * 100) / 10;
  return ` · 约官方 ${Number.isInteger(fold) ? fold : fold.toFixed(1)} 折`;
}

function proSpecFromLive(live: ProPublicModel, base?: MonkModelSpec): MonkModelSpec {
  const shortTitle = live.id.replace(/^monk-/, "").replace(/^./, (c) => c.toUpperCase());
  const ratioNote = formatProRatio(live.officialRatio);
  return {
    id: live.id,
    name: `Monk ${shortTitle} (${live.label} · Pro 按量)`,
    description: `${live.label} 旗舰模型，走 Monk Pro 钱包按量扣费${ratioNote}${live.tagline ? `，${live.tagline}` : ""}`,
    useCase: base?.useCase || "旗舰模型 · Pro",
    billing: "pro",
    reasoning: base?.reasoning ?? true,
    contextWindow: base?.contextWindow ?? 1000000,
    maxTokens: base?.maxTokens ?? 64000,
    cost: live.usd,
  };
}

/**
 * Merges static baseline models with live /me/api/pro/public catalog.
 * - Keeps all monthly models intact.
 * - Updates Pro pricing/labels in real time and appends newly launched enabled Pro models.
 * - Filters out Pro models disabled/unavailable on the server when live data is present.
 * - Falls back cleanly to static MONK_MODELS when offline.
 */
export function resolveMonkModels(livePro?: ProPublicResult | null): MonkModelSpec[] {
  const source = livePro === undefined ? loadProPublicCache() : livePro;
  if (!source || !source.available || !Array.isArray(source.models) || source.models.length === 0) {
    return MONK_MODELS.map((m) => ({ ...m, cost: { ...m.cost } }));
  }

  if (!source.enabled) {
    return MONK_MODELS.filter((m) => m.billing === "monthly").map((m) => ({
      ...m,
      cost: { ...m.cost },
    }));
  }

  const liveMap = new Map(source.models.map((m) => [m.id, m]));
  const result: MonkModelSpec[] = [];
  const seen = new Set<string>();

  for (const base of MONK_MODELS) {
    if (base.billing === "monthly") {
      result.push({ ...base, cost: { ...base.cost } });
      seen.add(base.id);
      continue;
    }
    const live = liveMap.get(base.id);
    if (!live) {
      result.push({ ...base, cost: { ...base.cost } });
      seen.add(base.id);
      continue;
    }
    if (!live.enabled || !live.available) {
      seen.add(base.id);
      continue;
    }
    result.push(proSpecFromLive(live, base));
    seen.add(base.id);
  }

  for (const live of source.models) {
    if (seen.has(live.id) || !live.enabled || !live.available) continue;
    result.push(proSpecFromLive(live));
  }

  return result;
}

/**
 * Resolves the Monk API Key by checking env -> local config -> pi models.json
 */
export function resolveApiKey(): { key: string; source: "env" | "local" | "pi" | "none" } {
  // 1. Environment variable
  const envKey = process.env.MONK_API_KEY?.trim();
  if (envKey) {
    return { key: envKey, source: "env" };
  }

  // 2. Local monk-pi config
  const localConfig = loadMonkConfig();
  if (localConfig.apiKey?.trim()) {
    return { key: localConfig.apiKey.trim(), source: "local" };
  }

  // 3. Pi models.json
  const piModelsFile = getPiModelsFile();
  try {
    if (fs.existsSync(piModelsFile)) {
      const data = JSON.parse(fs.readFileSync(piModelsFile, "utf-8"));
      const key = data?.providers?.monk?.apiKey;
      if (typeof key === "string" && key.trim() && !key.startsWith("$")) {
        return { key: key.trim(), source: "pi" };
      }
    }
  } catch {
    // Ignore
  }

  return { key: "", source: "none" };
}

/**
 * Safely updates or injects the Monk provider config into Pi's models.json
 */
export function syncPiModelsJson(
  apiKey?: string,
  livePro?: ProPublicResult | null
): { success: boolean; path: string; error?: string } {
  const piDir = getPiHomeDir();
  const piModelsFile = getPiModelsFile();

  try {
    if (!fs.existsSync(piDir)) {
      fs.mkdirSync(piDir, { recursive: true });
    }

    let modelsData: Record<string, any> = { providers: {} };
    if (fs.existsSync(piModelsFile)) {
      const raw = fs.readFileSync(piModelsFile, "utf-8");
      try {
        modelsData = JSON.parse(raw);
        if (!modelsData.providers) {
          modelsData.providers = {};
        }
      } catch {
        modelsData = { providers: {} };
      }
    }

    const monkProviderConfig = buildMonkProviderConfig(apiKey, livePro);

    if (typeof modelsData.$schema !== "string") {
      modelsData.$schema = PI_MODELS_SCHEMA;
    }
    modelsData.providers.monk = monkProviderConfig;

    fs.writeFileSync(piModelsFile, JSON.stringify(modelsData, null, 2), "utf-8");
    return { success: true, path: piModelsFile };
  } catch (err: unknown) {
    return {
      success: false,
      path: piModelsFile,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function buildMonkProviderConfig(apiKey?: string, livePro?: ProPublicResult | null) {
  const catalog = resolveMonkModels(livePro);
  return {
    name: "Monk",
    baseUrl: MONK_BASE_URL,
    api: "openai-completions",
    apiKey: apiKey && !apiKey.startsWith("$") ? apiKey : "$MONK_API_KEY",
    compat: {
      supportsDeveloperRole: false,
      maxTokensField: "max_tokens",
      requiresToolResultName: true,
    },
    models: catalog.map((m) => ({
      id: m.id,
      name: m.name,
      reasoning: m.reasoning,
      input: ["text", "image"] as const,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      cost: m.cost,
    })),
  };
}

function sameCost(a: unknown, b: MonkModelSpec["cost"]): boolean {
  if (!a || typeof a !== "object") return false;
  const o = a as Record<string, unknown>;
  return (
    Math.abs(Number(o.input) - b.input) < 1e-6 &&
    Math.abs(Number(o.output) - b.output) < 1e-6 &&
    Math.abs(Number(o.cacheRead) - b.cacheRead) < 1e-6 &&
    Math.abs(Number(o.cacheWrite) - b.cacheWrite) < 1e-6
  );
}

/**
 * True when an existing Pi provider block matches the current Monk service & pricing.
 */
export function isMonkProviderCurrent(
  provider: unknown,
  livePro?: ProPublicResult | null
): boolean {
  if (!provider || typeof provider !== "object") return false;
  const monk = provider as {
    api?: string;
    baseUrl?: string;
    compat?: { supportsDeveloperRole?: boolean; maxTokensField?: string };
    models?: Array<{ id?: string; input?: string[]; cost?: unknown }>;
  };
  const compatOk =
    monk.compat?.supportsDeveloperRole === false && monk.compat?.maxTokensField === "max_tokens";
  const endpointOk = monk.api === "openai-completions" && monk.baseUrl === MONK_BASE_URL;
  const expected = resolveMonkModels(livePro);
  const models = Array.isArray(monk.models) ? monk.models : [];
  const byId = new Map(models.map((m) => [m.id, m]));
  const modelsOk =
    models.length === expected.length &&
    expected.every((spec) => {
      const m = byId.get(spec.id);
      return (
        Boolean(m) &&
        Array.isArray(m!.input) &&
        m!.input.includes("text") &&
        m!.input.includes("image") &&
        sameCost(m!.cost, spec.cost)
      );
    });
  return compatOk && endpointOk && modelsOk;
}

/**
 * Resolves the raw source code of monk-extension.ts cleanly from dist or src
 */
export function getMonkExtensionRaw(): string {
  try {
    // 1. Check relative to current bundle (dist/monk-extension.ts)
    const distPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "monk-extension.ts"
    );
    if (fs.existsSync(distPath)) {
      return fs.readFileSync(distPath, "utf-8");
    }

    // 2. Check source file in src/extension/
    const srcPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../src/extension/monk-extension.ts"
    );
    if (fs.existsSync(srcPath)) {
      return fs.readFileSync(srcPath, "utf-8");
    }

    // 3. Fallback cwd
    const cwdPath = path.resolve(process.cwd(), "src/extension/monk-extension.ts");
    if (fs.existsSync(cwdPath)) {
      return fs.readFileSync(cwdPath, "utf-8");
    }
  } catch {}

  return "";
}

/**
 * Safely writes or updates the Monk native extension in ~/.pi/agent/extensions/monk.ts
 */
export function syncPiExtension(force: boolean = false): {
  success: boolean;
  path: string;
  updated: boolean;
  error?: string;
} {
  const extDir = getPiExtensionsDir();
  const extFile = getPiMonkExtensionFile();

  try {
    if (!fs.existsSync(extDir)) {
      fs.mkdirSync(extDir, { recursive: true });
    }

    const targetContent = getMonkExtensionRaw().trim() + "\n";
    if (!targetContent.trim()) {
      return {
        success: false,
        path: extFile,
        updated: false,
        error: "未找到扩展源文件 monk-extension.ts",
      };
    }

    if (fs.existsSync(extFile)) {
      const existing = fs.readFileSync(extFile, "utf-8");
      if (existing === targetContent && !force) {
        return { success: true, path: extFile, updated: false };
      }
    }

    fs.writeFileSync(extFile, targetContent, "utf-8");
    return { success: true, path: extFile, updated: true };
  } catch (err: unknown) {
    return {
      success: false,
      path: extFile,
      updated: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Gets the current default model; retired ids (such as monk-free) fall back to monk-coding.
 */
export function getDefaultModel(livePro?: ProPublicResult | null): string {
  const config = loadMonkConfig();
  const catalog = resolveMonkModels(livePro);
  if (config.defaultModel && catalog.some((m) => m.id === config.defaultModel)) {
    return config.defaultModel;
  }
  return DEFAULT_MONK_MODEL;
}
