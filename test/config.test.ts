import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ModelConfig } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/model-config.js";
import {
  getDefaultModel,
  isMonkProviderCurrent,
  loadMonkConfig,
  resolveMonkModels,
  saveMonkConfig,
  saveProPublicCache,
  syncPiModelsJson,
} from "../src/config.ts";
import { MONK_BASE_URL, MONK_MODEL_IDS, MONK_MODELS } from "../src/constants.ts";
import type { ProPublicResult } from "../src/monk-api.ts";

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "monk-pi-"));
}

test("sync writes a schema-valid OpenAI provider with all live models", async () => {
  const root = tempRoot();
  process.env.MONK_PI_HOME = path.join(root, "monk");
  process.env.PI_CODING_AGENT_DIR = path.join(root, "pi");

  saveMonkConfig({ apiKey: "sk-monk-test", defaultModel: "monk-astra" });
  assert.equal(loadMonkConfig().defaultModel, "monk-astra");

  const existingModels = path.join(process.env.PI_CODING_AGENT_DIR, "models.json");
  fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });
  fs.writeFileSync(
    existingModels,
    JSON.stringify({ providers: { other: { name: "Other", baseUrl: "https://example.test/v1" } } })
  );

  const synced = syncPiModelsJson("sk-monk-test", null);
  assert.equal(synced.success, true);

  const written = JSON.parse(fs.readFileSync(synced.path, "utf-8")) as {
    providers: { monk: unknown; other?: { name?: string } };
  };
  assert.equal(written.providers.other?.name, "Other");
  assert.equal(isMonkProviderCurrent(written.providers.monk, null), true);

  const monk = written.providers.monk as {
    api: string;
    baseUrl: string;
    apiKey: string;
    models: Array<{ id: string; input: string[] }>;
  };
  assert.equal(monk.api, "openai-completions");
  assert.equal(monk.baseUrl, MONK_BASE_URL);
  assert.equal(monk.apiKey, "sk-monk-test");
  assert.deepEqual(
    monk.models.map((model) => model.id),
    [...MONK_MODEL_IDS]
  );
  assert.ok(monk.models.every((model) => model.input.includes("image")));

  const loaded = await ModelConfig.load(synced.path);
  assert.equal(loaded.getError(), undefined);
  assert.ok(loaded.getProvider("monk"));
});

test("retired defaultModel falls back to monk-coding", () => {
  const root = tempRoot();
  process.env.MONK_PI_HOME = path.join(root, "monk");
  process.env.PI_CODING_AGENT_DIR = path.join(root, "pi");

  saveMonkConfig({ apiKey: "sk-monk-test", defaultModel: "monk-free" });
  assert.equal(getDefaultModel(null), "monk-coding");
});

test("live Pro catalog updates prices, hides disabled models, and appends new models", () => {
  const root = tempRoot();
  process.env.MONK_PI_HOME = path.join(root, "monk");
  process.env.PI_CODING_AGENT_DIR = path.join(root, "pi");

  const livePro: ProPublicResult = {
    available: true,
    enabled: true,
    lowBalanceCny: 5,
    minTopupCny: 50,
    models: [
      {
        id: "monk-opus",
        label: "Claude Opus 5.5",
        enabled: true,
        available: true,
        ready: true,
        officialRatio: 0.25,
        usd: { input: 1.0, output: 5.0, cacheRead: 0.08, cacheWrite: 1.25 },
        cny: { input: 7.0, output: 35.0, cacheRead: 0.56, cacheWrite: 8.75 },
      },
      {
        id: "monk-astra",
        label: "ChatGPT Astra",
        enabled: false,
        available: false,
        ready: false,
        usd: { input: 4.0, output: 20.0, cacheRead: 0.2, cacheWrite: 5.0 },
        cny: { input: 28, output: 140, cacheRead: 1.4, cacheWrite: 35 },
      },
      {
        id: "monk-omega",
        label: "Future Omega",
        enabled: true,
        available: true,
        ready: true,
        officialRatio: 0.5,
        usd: { input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 2.5 },
        cny: { input: 14, output: 70, cacheRead: 0.7, cacheWrite: 17.5 },
      },
    ],
  };

  saveProPublicCache(livePro);
  const resolved = resolveMonkModels();
  const ids = resolved.map((m) => m.id);
  assert.deepEqual(ids, ["monk-coding", "monk-fast", "monk", "monk-opus", "monk-neon", "monk-omega"]);
  assert.deepEqual(resolved.find((m) => m.id === "monk-opus")?.cost, {
    input: 1.0,
    output: 5.0,
    cacheRead: 0.08,
    cacheWrite: 1.25,
  });
  assert.equal(resolved.find((m) => m.id === "monk-omega")?.billing, "pro");
});

test("stale provider blocks and outdated pricing are detected", () => {
  assert.equal(
    isMonkProviderCurrent(
      {
        api: "anthropic-messages",
        baseUrl: MONK_BASE_URL,
        compat: { supportsDeveloperRole: false, maxTokensField: "max_tokens" },
        models: MONK_MODELS.map((m) => ({ id: m.id, input: ["text", "image"], cost: m.cost })),
      },
      null
    ),
    false
  );
  assert.equal(
    isMonkProviderCurrent(
      {
        api: "openai-completions",
        baseUrl: MONK_BASE_URL,
        compat: { supportsDeveloperRole: false, maxTokensField: "max_tokens" },
        models: MONK_MODELS.map((m) => ({
          id: m.id,
          input: ["text", "image"],
          cost: m.id === "monk-opus" ? { input: 1.2, output: 6, cacheRead: 1.2, cacheWrite: 1.2 } : m.cost,
        })),
      },
      null
    ),
    false
  );
  assert.equal(
    isMonkProviderCurrent(
      {
        api: "openai-completions",
        baseUrl: MONK_BASE_URL,
        compat: { supportsDeveloperRole: false, maxTokensField: "max_tokens" },
        models: [
          ...MONK_MODELS.map((m) => ({ id: m.id, input: ["text", "image"], cost: m.cost })),
          { id: "monk-free", input: ["text", "image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
        ],
      },
      null
    ),
    false
  );
});
