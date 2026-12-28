import os from "node:os";
import path from "node:path";

export const MONK_BASE_URL = "https://monk.party/v1";
export const MONK_WEBSITE = "https://monk.party";
export const MONK_ACCOUNT_URL = "https://monk.party/account/";
export const MONK_USER_CENTER_URL = "https://monk.party/me/";
export const MONK_PRO_URL = "https://monk.party/pro/";
/** 统一账户与 Pro 钱包查询接口（Bearer sk-monk-*）。 */
export const MONK_ME_URL = "https://monk.party/v1/me";
/** 免鉴权的 Monk Pro 实时模型开关与定价接口。 */
export const MONK_PRO_PUBLIC_URL = "https://monk.party/me/api/pro/public";
/** Monk Pro 钱包充值入口（用户中心）。 */
export const MONK_PRO_TOPUP_URL = "https://monk.party/me/#pro";
/** Monk Skill 商店 API 与网页入口。 */
export const MONK_SKILL_API_URL = "https://monk.party/me/api/skill";
export const MONK_SKILL_WEB_URL = "https://monk.party/skill/";
/** @deprecated 旧路径别名，保留兼容；新代码请使用 MONK_ME_URL / MONK_PRO_TOPUP_URL。 */
export const MONK_OPUS_KEYINFO_URL = "https://monk.party/monk-api/opus/key-info";
/** @deprecated 旧路径别名，已指向 /me/#pro。 */
export const MONK_OPUS_TOPUP_URL = MONK_PRO_TOPUP_URL;
export const MONK_PI_VERSION = "0.16.0";

/** Pi 1.x declares this engine. Below it, the bundled runtime is unsupported. */
export const MIN_NODE_VERSION = "22.19.0";

/** Paid keys are `sk-monk-*`. Protocol is OpenAI Chat Completions, not Anthropic. */
export const MONK_KEY_PREFIX = "sk-monk-";

/** Alipay/WeChat Pay ¥30 / 30 days, or Stripe $5 / 30 days. Education-domain emails are 10% off. */
export const MONK_PRICE_SUMMARY = "支付宝/微信 ¥30 / 30 天，或 Stripe $5 / 30 天（教育邮箱 9 折）";

export interface MonkModelCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface MonkModelSpec {
  id: string;
  name: string;
  description: string;
  useCase: string;
  billing: "monthly" | "pro";
  reasoning: boolean;
  contextWindow: number;
  maxTokens: number;
  cost: MonkModelCost;
}

export const MONK_MODELS = [
  {
    id: "monk-coding",
    name: "Monk Coding (代码主力 - 推荐)",
    description: "编码与 Agent 工作负载，工具调用优先",
    useCase: "写代码干活 · 推荐",
    billing: "monthly",
    reasoning: true,
    contextWindow: 1000000,
    maxTokens: 64000,
    // USD per 1M tokens shown in Pi's cost display. Subscription models are flat-rate → 0.
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
  {
    id: "monk-fast",
    name: "Monk Fast (极速推理)",
    description: "更短更快，适合日常问答、快速代码探索与单文件阅读",
    useCase: "日常问答 · 极速",
    billing: "monthly",
    reasoning: true,
    contextWindow: 1000000,
    maxTokens: 64000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
  {
    id: "monk",
    name: "Monk (质量优先)",
    description: "默认融合模型，综合质量与思考能力优先",
    useCase: "综合质量优先",
    billing: "monthly",
    reasoning: true,
    contextWindow: 1000000,
    maxTokens: 64000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
  {
    id: "monk-opus",
    name: "Monk Opus (Claude Opus 5.5 · Pro 按量)",
    description: "Claude Opus 5.5 旗舰模型，走 Monk Pro 钱包按量扣费（约官方 3 折），适合长程 Agent 编码与架构规划",
    useCase: "难题推理 · Pro",
    billing: "pro",
    reasoning: true,
    contextWindow: 1000000,
    maxTokens: 64000,
    // Default snapshot from https://monk.party/me/api/pro/public (USD per 1M tokens).
    cost: { input: 1.2, output: 6.0, cacheRead: 0.1, cacheWrite: 1.5 },
  },
  {
    id: "monk-astra",
    name: "Monk Astra (ChatGPT Astra · Pro 按量)",
    description: "ChatGPT Astra 旗舰模型，走 Monk Pro 钱包按量扣费（约官方 5 折），适合前沿推理与复杂任务",
    useCase: "前沿推理 · Pro",
    billing: "pro",
    reasoning: true,
    contextWindow: 1000000,
    maxTokens: 64000,
    cost: { input: 4.0, output: 20.0, cacheRead: 0.2, cacheWrite: 5.0 },
  },
  {
    id: "monk-neon",
    name: "Monk Neon (Google Gemini Neon · Pro 按量)",
    description: "Google Gemini Neon 旗舰模型，走 Monk Pro 钱包按量扣费，适合超长上下文与高速多模态任务",
    useCase: "长文多模态 · Pro",
    billing: "pro",
    reasoning: true,
    contextWindow: 1000000,
    maxTokens: 64000,
    cost: { input: 3.0, output: 15.0, cacheRead: 0.15, cacheWrite: 3.0833 },
  },
] as const satisfies readonly MonkModelSpec[];

export type MonkModelId = (typeof MONK_MODELS)[number]["id"];
export const DEFAULT_MONK_MODEL: MonkModelId = "monk-coding";

export const MONK_MODEL_IDS: readonly MonkModelId[] = MONK_MODELS.map((model) => model.id);
export const MONK_MONTHLY_MODEL_IDS: readonly MonkModelId[] = MONK_MODELS.filter(
  (model) => model.billing === "monthly"
).map((model) => model.id);
export const MONK_PRO_MODEL_IDS: readonly MonkModelId[] = MONK_MODELS.filter(
  (model) => model.billing === "pro"
).map((model) => model.id);

export function isProModel(id: string, catalog: readonly MonkModelSpec[] = MONK_MODELS): boolean {
  const found = catalog.find((model) => model.id === id);
  if (found) return found.billing === "pro";
  return MONK_PRO_MODEL_IDS.includes(id as MonkModelId);
}

/**
 * Match a user-supplied model name to a combo id.
 * Accepts the full id (`monk-fast`) or a unique short suffix (`fast`).
 */
export function matchMonkModel(
  target: string,
  catalog: readonly MonkModelSpec[] = MONK_MODELS
): MonkModelSpec | undefined {
  const query = target.trim().toLowerCase();
  if (!query) return undefined;

  const exact = catalog.find((model) => model.id === query);
  if (exact) return exact;

  const bySuffix = catalog.filter(
    (model) => model.id === `monk-${query}` || model.id.endsWith(`-${query}`)
  );
  return bySuffix.length === 1 ? bySuffix[0] : undefined;
}

export function isMonkApiKeyShape(key: string): boolean {
  return key.trim().startsWith(MONK_KEY_PREFIX);
}

// Path resolution
export function getMonkHomeDir(): string {
  const override = process.env.MONK_PI_HOME?.trim();
  if (override) return override;
  return path.join(os.homedir(), ".monk-pi");
}

export function getMonkConfigFile(): string {
  return path.join(getMonkHomeDir(), "config.json");
}

export function getMonkProCacheFile(): string {
  return path.join(getMonkHomeDir(), "pro-cache.json");
}

export function getMonkSkillsLockFile(): string {
  return path.join(getMonkHomeDir(), "skills-lock.json");
}

export function getMonkSkillCatalogCacheFile(): string {
  return path.join(getMonkHomeDir(), "skill-catalog-cache.json");
}

export function getPiHomeDir(): string {
  // Keep in step with Pi's getAgentDir(): ~/.pi/agent, overridden by PI_CODING_AGENT_DIR.
  return process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
}

export function getPiSkillsDir(): string {
  return path.join(getPiHomeDir(), "skills");
}

export function getProjectSkillsDir(cwd: string = process.cwd()): string {
  return path.join(path.resolve(cwd), ".pi", "skills");
}

export function getPiModelsFile(): string {
  return path.join(getPiHomeDir(), "models.json");
}

export function getPiSettingsFile(): string {
  return path.join(getPiHomeDir(), "settings.json");
}

export function getPiExtensionsDir(): string {
  return path.join(getPiHomeDir(), "extensions");
}

export function getPiMonkExtensionFile(): string {
  return path.join(getPiExtensionsDir(), "monk.ts");
}
