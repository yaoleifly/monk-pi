import assert from "node:assert/strict";
import test from "node:test";
import {
  extractFirstJson,
  fetchMonkMe,
  fetchOpusKeyInfo,
  fetchProPublic,
  validateApiKey,
} from "../src/monk-api.ts";

test("extracts JSON glued to an SSE done frame", () => {
  const payload = extractFirstJson(
    'data: {"choices":[{"message":{"content":"pong"}}]}\n\ndata: [DONE]\n'
  );
  assert.equal(payload.choices?.[0]?.message?.content, "pong");
});

test("validateApiKey does not call the network for an empty key", async () => {
  let called = false;
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    called = true;
    throw new Error("network should not be used");
  }) as typeof fetch;
  try {
    const result = await validateApiKey("   ");
    assert.equal(result.valid, false);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = original;
  }
});

test("validateApiKey reads combo ids from a mocked /models response", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input) => {
    assert.match(String(input), /https:\/\/monk\.party\/v1\/models$/);
    return new Response(JSON.stringify({ data: [{ id: "monk" }, { id: "monk-opus" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const result = await validateApiKey("sk-monk-test");
    assert.equal(result.valid, true);
    assert.deepEqual(result.models, ["monk", "monk-opus"]);
  } finally {
    globalThis.fetch = original;
  }
});

test("fetchMonkMe parses plan, limits, Pro wallet, and health from /v1/me", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input) => {
    assert.equal(String(input), "https://monk.party/v1/me");
    return new Response(
      JSON.stringify({
        object: "monk.me",
        key: { tail: "abcdef", kind: "subscription", active: true },
        plan: { status: "active", expires_at: "2027-01-20T00:00:00.000Z", days_left: 22.5 },
        limits: { daily_cost_cny: { used: 3.25, limit: 100 } },
        opus: {
          balance_cny: 4.5,
          held_cny: 0,
          daily_limit_cny: 5000,
          today_charged_cny: 1.25,
          top_up_url: "https://monk.party/me/#pro",
        },
        models: [{ id: "monk-coding", status: "ok" }],
        notices: [{ code: "opus_low_balance", message: "low" }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;
  try {
    const me = await fetchMonkMe("sk-monk-test");
    assert.equal(me.available, true);
    assert.equal(me.hasWallet, true);
    assert.equal(me.plan?.status, "active");
    assert.equal(me.plan?.daysLeft, 22.5);
    assert.equal(me.limits?.dailyCostUsed, 3.25);
    assert.equal(me.pro?.balance, 4.5);
    assert.equal(me.pro?.low, true);
    assert.equal(me.pro?.topUpUrl, "https://monk.party/me/#pro");
    assert.deepEqual(me.models, [{ id: "monk-coding", status: "ok" }]);

    const compat = await fetchOpusKeyInfo("sk-monk-test");
    assert.equal(compat.available, true);
    assert.equal(compat.hasWallet, true);
    assert.equal(compat.balance, 4.5);
    assert.equal(compat.low, true);
  } finally {
    globalThis.fetch = original;
  }
});

test("fetchMonkMe treats omitted opus field as wallet not yet created", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        object: "monk.me",
        key: { kind: "subscription", active: true },
        plan: { status: "active", days_left: 10 },
        models: [],
        notices: [],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    )) as typeof fetch;
  try {
    const me = await fetchMonkMe("sk-monk-test");
    assert.equal(me.available, true);
    assert.equal(me.hasWallet, false);
    assert.equal(me.pro, undefined);
  } finally {
    globalThis.fetch = original;
  }
});

test("fetchProPublic parses live USD/CNY pricing and thresholds", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input) => {
    assert.equal(String(input), "https://monk.party/me/api/pro/public");
    return new Response(
      JSON.stringify({
        success: true,
        enabled: true,
        available: true,
        lowBalanceCny: 8,
        minTopupCny: 50,
        models: [
          {
            id: "monk-opus",
            label: "Claude Opus 5.5",
            vendor: "Anthropic",
            enabled: true,
            available: true,
            ready: true,
            officialRatio: 0.3,
            usd: { input: 1.2, output: 6, cacheRead: 0.1, cacheWrite: 1.5 },
            input: 8.4,
            output: 42,
            cacheRead: 0.7,
            cacheWrite: 10.5,
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;
  try {
    const pro = await fetchProPublic();
    assert.equal(pro.available, true);
    assert.equal(pro.lowBalanceCny, 8);
    assert.equal(pro.minTopupCny, 50);
    assert.equal(pro.models.length, 1);
    assert.deepEqual(pro.models[0].usd, { input: 1.2, output: 6, cacheRead: 0.1, cacheWrite: 1.5 });
  } finally {
    globalThis.fetch = original;
  }
});
