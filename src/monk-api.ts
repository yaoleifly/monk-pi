import {
  MONK_BASE_URL,
  MONK_PRO_PUBLIC_URL,
  MONK_PRO_TOPUP_URL,
  MonkModelCost,
} from "./constants";

export interface OpusKeyInfo {
  available: boolean;
  hasWallet: boolean;
  keyKind?: string;
  balance: number;
  todayCharged: number;
  dailyLimit: number;
  low: boolean;
  error?: string;
}

export interface MonkMePlan {
  status: string;
  expiresAt?: string | null;
  daysLeft: number;
  renewUrl?: string;
}

export interface MonkMeLimits {
  dailyCostUsed?: number;
  dailyCostLimit?: number;
  promptTokensUsed?: number;
  promptTokensLimit?: number;
}

export interface MonkMeProWallet {
  balance: number;
  held: number;
  dailyLimit: number;
  todayCharged: number;
  topUpUrl: string;
  low: boolean;
}

export interface MonkMeModelStatus {
  id: string;
  status: string;
}

export interface MonkMeNotice {
  code: string;
  message: string;
  actionUrl?: string;
}

export interface MonkMeInfo {
  available: boolean;
  hasWallet: boolean;
  keyKind?: string;
  active?: boolean;
  plan?: MonkMePlan;
  limits?: MonkMeLimits;
  pro?: MonkMeProWallet;
  models: MonkMeModelStatus[];
  notices: MonkMeNotice[];
  error?: string;
}

export interface ProPublicModel {
  id: string;
  label: string;
  vendor?: string;
  tagline?: string;
  enabled: boolean;
  available: boolean;
  ready: boolean;
  officialRatio?: number;
  usd: MonkModelCost;
  cny: MonkModelCost;
}

export interface ProPublicResult {
  available: boolean;
  enabled: boolean;
  lowBalanceCny: number;
  minTopupCny: number;
  models: ProPublicModel[];
  fetchedAt?: string;
  error?: string;
}

function toFiniteCost(raw: unknown): MonkModelCost {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };
  return {
    input: num(o.input),
    output: num(o.output),
    cacheRead: num(o.cacheRead),
    cacheWrite: num(o.cacheWrite),
  };
}

/**
 * Fetches live Monk Pro model availability, pricing (USD/CNY per 1M tokens), and thresholds
 * from the unauthenticated GET /me/api/pro/public endpoint. Never throws.
 */
export async function fetchProPublic(
  url: string = MONK_PRO_PUBLIC_URL,
  timeoutMs: number = 6000
): Promise<ProPublicResult> {
  const empty: ProPublicResult = {
    available: false,
    enabled: false,
    lowBalanceCny: 5,
    minTopupCny: 50,
    models: [],
  };

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const response = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    const body = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      enabled?: boolean;
      available?: boolean;
      lowBalanceCny?: number;
      minTopupCny?: number;
      models?: Array<Record<string, unknown>>;
      prices?: Array<Record<string, unknown>>;
      error?: string;
    };

    if (!response.ok || body.success === false) {
      return { ...empty, error: body.error || `HTTP ${response.status}` };
    }

    const rawList = Array.isArray(body.models)
      ? body.models
      : Array.isArray(body.prices)
        ? body.prices
        : [];
    const models: ProPublicModel[] = [];
    for (const item of rawList) {
      const id = typeof item?.id === "string" ? item.id.trim() : "";
      if (!id) continue;
      models.push({
        id,
        label: typeof item.label === "string" ? item.label : typeof item.model === "string" ? item.model : id,
        vendor: typeof item.vendor === "string" ? item.vendor : undefined,
        tagline: typeof item.tagline === "string" ? item.tagline : undefined,
        enabled: item.enabled !== false,
        available: item.available !== false,
        ready: item.ready !== false,
        officialRatio: typeof item.officialRatio === "number" ? item.officialRatio : undefined,
        usd: toFiniteCost(item.usd),
        cny: toFiniteCost(item),
      });
    }

    const lowBalanceCny =
      typeof body.lowBalanceCny === "number" && Number.isFinite(body.lowBalanceCny)
        ? body.lowBalanceCny
        : 5;
    const minTopupCny =
      typeof body.minTopupCny === "number" && Number.isFinite(body.minTopupCny)
        ? body.minTopupCny
        : 50;

    return {
      available: true,
      enabled: body.enabled !== false && body.available !== false,
      lowBalanceCny,
      minTopupCny,
      models,
      fetchedAt: new Date().toISOString(),
    };
  } catch (err: unknown) {
    return { ...empty, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Fetches unified account, plan, limits, Pro wallet, and 15m model health from GET /v1/me.
 * Never throws; on network/API failure returns { available: false }.
 */
export async function fetchMonkMe(
  apiKey: string,
  baseUrl: string = MONK_BASE_URL,
  lowBalanceCny: number = 5
): Promise<MonkMeInfo> {
  const empty: MonkMeInfo = {
    available: false,
    hasWallet: false,
    models: [],
    notices: [],
  };
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) return { ...empty, error: "API Key 不能为空" };

  const endpoint = `${baseUrl.replace(/\/+$/, "")}/me`;
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    const response = await fetch(endpoint, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${trimmedKey}`,
        Accept: "application/json",
      },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    const body = (await response.json().catch(() => ({}))) as {
      object?: string;
      key?: { kind?: string; active?: boolean };
      plan?: { status?: string; expires_at?: string | null; days_left?: number; renew_url?: string };
      limits?: {
        daily_cost_cny?: { used?: number; limit?: number };
        prompt_tokens_today?: { used?: number; limit?: number } | null;
      };
      opus?: {
        balance_cny?: number;
        held_cny?: number;
        daily_limit_cny?: number;
        today_charged_cny?: number;
        top_up_url?: string;
      } | null;
      models?: Array<{ id?: string; status?: string }>;
      notices?: Array<{ code?: string; message?: string; action_url?: string }>;
      error?: { message?: string } | string;
    };

    if (!response.ok || (body.object && body.object !== "monk.me")) {
      const errMsg =
        typeof body.error === "string"
          ? body.error
          : body.error?.message || `HTTP ${response.status}`;
      return { ...empty, error: errMsg };
    }

    const plan: MonkMePlan | undefined = body.plan
      ? {
          status: String(body.plan.status || "unknown"),
          expiresAt: body.plan.expires_at ?? null,
          daysLeft: Number(body.plan.days_left) || 0,
          renewUrl: body.plan.renew_url,
        }
      : undefined;

    const limits: MonkMeLimits | undefined = body.limits
      ? {
          dailyCostUsed: Number(body.limits.daily_cost_cny?.used ?? 0),
          dailyCostLimit:
            body.limits.daily_cost_cny?.limit != null
              ? Number(body.limits.daily_cost_cny.limit)
              : undefined,
          promptTokensUsed:
            body.limits.prompt_tokens_today?.used != null
              ? Number(body.limits.prompt_tokens_today.used)
              : undefined,
          promptTokensLimit:
            body.limits.prompt_tokens_today?.limit != null
              ? Number(body.limits.prompt_tokens_today.limit)
              : undefined,
        }
      : undefined;

    const hasWallet = Boolean(body.opus);
    const pro: MonkMeProWallet | undefined = body.opus
      ? (() => {
          const balance = Number(body.opus.balance_cny) || 0;
          return {
            balance,
            held: Number(body.opus.held_cny) || 0,
            dailyLimit: Number(body.opus.daily_limit_cny) || 0,
            todayCharged: Number(body.opus.today_charged_cny) || 0,
            topUpUrl: body.opus.top_up_url || MONK_PRO_TOPUP_URL,
            low: balance < lowBalanceCny,
          };
        })()
      : undefined;

    const models = Array.isArray(body.models)
      ? body.models
          .filter((m) => typeof m?.id === "string")
          .map((m) => ({ id: String(m.id), status: String(m.status || "unknown") }))
      : [];

    const notices = Array.isArray(body.notices)
      ? body.notices
          .filter((n) => typeof n?.code === "string" && typeof n?.message === "string")
          .map((n) => ({
            code: String(n.code),
            message: String(n.message),
            actionUrl: typeof n.action_url === "string" ? n.action_url : undefined,
          }))
      : [];

    return {
      available: true,
      hasWallet,
      keyKind: body.key?.kind,
      active: body.key?.active,
      plan,
      limits,
      pro,
      models,
      notices,
    };
  } catch (err: unknown) {
    return { ...empty, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Fetches the Pro wallet state bound to the key via GET /v1/me (kept for backwards compatibility).
 * Never throws; on network/API failure returns { available: false }.
 */
export async function fetchOpusKeyInfo(
  apiKey: string,
  baseUrl: string = MONK_BASE_URL,
  lowBalanceCny: number = 5
): Promise<OpusKeyInfo> {
  const me = await fetchMonkMe(apiKey, baseUrl, lowBalanceCny);
  if (!me.available) {
    return {
      available: false,
      hasWallet: false,
      balance: 0,
      todayCharged: 0,
      dailyLimit: 0,
      low: false,
      error: me.error,
    };
  }
  if (!me.pro) {
    return {
      available: true,
      hasWallet: false,
      keyKind: me.keyKind,
      balance: 0,
      todayCharged: 0,
      dailyLimit: 0,
      low: false,
    };
  }
  return {
    available: true,
    hasWallet: true,
    keyKind: me.keyKind,
    balance: me.pro.balance,
    todayCharged: me.pro.todayCharged,
    dailyLimit: me.pro.dailyLimit,
    low: me.pro.low,
  };
}

export interface ValidateResult {
  valid: boolean;
  latencyMs: number;
  models: string[];
  error?: string;
  statusCode?: number;
}

export interface CompletionTestResult {
  success: boolean;
  latencyMs: number;
  reply?: string;
  error?: string;
}

/**
 * Validates the Monk API Key by checking GET /v1/models
 */
export async function validateApiKey(
  apiKey: string,
  baseUrl: string = MONK_BASE_URL
): Promise<ValidateResult> {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    return {
      valid: false,
      latencyMs: 0,
      models: [],
      error: "API Key 不能为空",
    };
  }

  const endpoint = `${baseUrl.replace(/\/+$/, "")}/models`;
  const startTime = Date.now();

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    const response = await fetch(endpoint, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${trimmedKey}`,
        Accept: "application/json",
      },
      signal: controller.signal,
    });

    clearTimeout(timeoutId);
    const latencyMs = Date.now() - startTime;

    if (response.status === 401 || response.status === 403) {
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      return {
        valid: false,
        latencyMs,
        models: [],
        statusCode: response.status,
        error: body.error?.message || "API Key 无效或已过期，请检查 monk.party 的订阅凭证",
      };
    }

    if (!response.ok) {
      return {
        valid: false,
        latencyMs,
        models: [],
        statusCode: response.status,
        error: `Monk API 响应异常 (HTTP ${response.status})`,
      };
    }

    const data = (await response.json().catch(() => ({}))) as {
      data?: Array<{ id: string }>;
    };

    const models = Array.isArray(data.data) ? data.data.map((m) => m.id) : [];

    return {
      valid: true,
      latencyMs,
      models,
      statusCode: response.status,
    };
  } catch (err: unknown) {
    const latencyMs = Date.now() - startTime;
    const isAbort = err instanceof Error && err.name === "AbortError";
    return {
      valid: false,
      latencyMs,
      models: [],
      error: isAbort
        ? "连接 Monk 服务超时（超过 8 秒），请检查网络连接"
        : `网络连接失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * 提取响应正文中的首个完整 JSON 对象。
 * Monk 上游即使对非流式请求也可能返回 text/event-stream，正文末尾粘连 `data: [DONE]`，
 * 直接 response.json() 会抛 "Unexpected non-whitespace character after JSON"。
 */
export function extractFirstJson(text: string): {
  choices?: Array<{ message?: { content?: string } }>;
  error?: { message?: string };
} {
  try {
    return JSON.parse(text);
  } catch {
    // 容错：去掉 SSE 帧前缀后按大括号边界截取
    const cleaned = text.replace(/^data:\s*/gm, "");
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start === -1 || end <= start) return {};
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return {};
    }
  }
}

/**
 * Tests an actual chat completion to ensure the model responds properly
 */
export async function testChatCompletion(
  apiKey: string,
  model: string = "monk-fast",
  baseUrl: string = MONK_BASE_URL
): Promise<CompletionTestResult> {
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const startTime = Date.now();

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000);

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "pong" }],
        max_tokens: 10,
        temperature: 0.1,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);
    const latencyMs = Date.now() - startTime;

    const payload = extractFirstJson(await response.text());

    if (!response.ok) {
      return {
        success: false,
        latencyMs,
        error: payload.error?.message || `HTTP ${response.status}`,
      };
    }

    const reply = (payload.choices?.[0]?.message?.content ?? "").trim();

    return {
      success: true,
      latencyMs,
      reply,
    };
  } catch (err: unknown) {
    const latencyMs = Date.now() - startTime;
    return {
      success: false,
      latencyMs,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
