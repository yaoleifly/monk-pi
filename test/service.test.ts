import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  DEFAULT_MONK_MODEL,
  MONK_ACCOUNT_URL,
  MONK_BASE_URL,
  MONK_ME_URL,
  MONK_MODEL_IDS,
  MONK_MODELS,
  MONK_PI_VERSION,
  MONK_PRO_PUBLIC_URL,
  MONK_PRO_TOPUP_URL,
  isMonkApiKeyShape,
  isProModel,
  matchMonkModel,
} from "../src/constants.ts";
import { isMonkContextOverflow } from "../src/extension/monk-extension.ts";
import { compareVersions } from "../src/semver.ts";

test("catalog matches the live Monk monthly and Pro models", () => {
  assert.deepEqual(MONK_MODEL_IDS, [
    "monk-coding",
    "monk-fast",
    "monk",
    "monk-opus",
    "monk-astra",
    "monk-neon",
  ]);
  assert.equal(DEFAULT_MONK_MODEL, "monk-coding");
  assert.equal(MONK_BASE_URL, "https://monk.party/v1");
  assert.equal(MONK_ME_URL, "https://monk.party/v1/me");
  assert.equal(MONK_PRO_PUBLIC_URL, "https://monk.party/me/api/pro/public");
  assert.equal(MONK_PRO_TOPUP_URL, "https://monk.party/me/#pro");
  assert.equal(MONK_ACCOUNT_URL, "https://monk.party/account/");
  for (const model of MONK_MODELS) {
    assert.equal(model.contextWindow, 1_000_000);
    assert.equal(model.maxTokens, 64_000);
  }
  const opus = MONK_MODELS.find((m) => m.id === "monk-opus");
  assert.deepEqual(opus?.cost, { input: 1.2, output: 6.0, cacheRead: 0.1, cacheWrite: 1.5 });
  const astra = MONK_MODELS.find((m) => m.id === "monk-astra");
  assert.deepEqual(astra?.cost, { input: 4.0, output: 20.0, cacheRead: 0.2, cacheWrite: 5.0 });
  const neon = MONK_MODELS.find((m) => m.id === "monk-neon");
  assert.deepEqual(neon?.cost, { input: 3.0, output: 15.0, cacheRead: 0.15, cacheWrite: 3.0833 });
  assert.equal(isProModel("monk-opus"), true);
  assert.equal(isProModel("monk-astra"), true);
  assert.equal(isProModel("monk-neon"), true);
  assert.equal(isProModel("monk-coding"), false);
});

test("version constant matches package.json", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf-8")) as {
    version: string;
  };
  assert.equal(pkg.version, MONK_PI_VERSION);
});

test("model matching accepts ids and unique suffixes", () => {
  assert.equal(matchMonkModel("monk-astra")?.id, "monk-astra");
  assert.equal(matchMonkModel("NEON")?.id, "monk-neon");
  assert.equal(matchMonkModel("FAST")?.id, "monk-fast");
  assert.equal(matchMonkModel("monk")?.id, "monk");
  assert.equal(matchMonkModel("coding")?.id, "monk-coding");
  assert.equal(matchMonkModel("g"), undefined);
  assert.equal(matchMonkModel(""), undefined);
});

test("paid keys use the sk-monk- prefix", () => {
  assert.equal(isMonkApiKeyShape("sk-monk-abc"), true);
  assert.equal(isMonkApiKeyShape(" sk-monk-abc "), true);
  assert.equal(isMonkApiKeyShape("sk-abc"), false);
  assert.equal(isMonkApiKeyShape("sk-ant-xxx"), false);
});

test("version comparison ignores a leading v", () => {
  assert.equal(compareVersions("0.13.0", "0.12.0"), 1);
  assert.equal(compareVersions("v22.14.0", "22.19.0"), -1);
  assert.equal(compareVersions("22.19.0", "22.19.0"), 0);
  assert.equal(compareVersions("1.2.0", "1.2"), 0);
});

test("overflow recovery ignores rate limits", () => {
  assert.equal(isMonkContextOverflow("prompt is too long: 200000 tokens > 100000 maximum"), true);
  assert.equal(isMonkContextOverflow("Range of input length should be [1, 1000000]"), true);
  assert.equal(isMonkContextOverflow("HTTP 429 Too Many Requests. Retry-After: 8"), false);
  assert.equal(isMonkContextOverflow("rate limit exceeded"), false);
  assert.equal(isMonkContextOverflow("context_length_exceeded: already normalized"), false);
});

test("docs and extension stay aligned with the live service", () => {
  const readme = fs.readFileSync(new URL("../README.md", import.meta.url), "utf-8");
  assert.match(readme, /monk-opus/);
  assert.match(readme, /monk-astra/);
  assert.match(readme, /monk-neon/);
  assert.match(readme, /\/me\/#pro/);
  assert.match(readme, /\/v1\/me/);
  assert.match(readme, /\/me\/api\/pro\/public/);
  assert.match(readme, /openai-completions/);
  assert.match(readme, /¥30/);
  assert.match(readme, /\$5/);
  assert.match(readme, /教育邮箱 9 折/);
  assert.match(readme, /https:\/\/monk\.party\/account\//);
  assert.match(readme, /22\.19/);
  assert.doesNotMatch(readme, /tree\.ssgoo\.net/);
  assert.doesNotMatch(readme, /monk\.party\/opus\//);
  assert.doesNotMatch(readme, /baseUrl": "https:\/\/monk\.party\/anthropic/);
  const extension = fs.readFileSync(
    new URL("../src/extension/monk-extension.ts", import.meta.url),
    "utf-8"
  );
  for (const id of MONK_MODEL_IDS) {
    assert.match(extension, new RegExp(`id: "${id}"`));
  }
  assert.match(extension, /https:\/\/monk\.party\/v1\/me/);
  assert.match(extension, /https:\/\/monk\.party\/me\/api\/pro\/public/);
  assert.match(extension, /https:\/\/monk\.party\/me\/#pro/);
  assert.doesNotMatch(extension, /monk-free/);
  assert.doesNotMatch(extension, /opus\/key-info/);
  assert.doesNotMatch(extension, /\/me\/#opus/);
  // Never shadow Pi 1.12's native /skill:<name> command
  assert.doesNotMatch(extension, /registerCommand\("skill"/);
  assert.match(extension, /registerCommand\("skills"/);
  assert.match(extension, /sub === "skill"/);
});
