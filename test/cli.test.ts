import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "dist", "cli.js");

function runCli(args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: "utf-8",
    env: { ...process.env, MONK_PI_HOME: path.join(root, ".monk-pi-test-home") },
  });
}

test("version flag prints the package version", () => {
  const pkg = JSON.parse(
    spawnSync("cat", [path.join(root, "package.json")], { encoding: "utf-8" }).stdout,
  );
  const result = runCli(["--version"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`monk-pi v${pkg.version.replace(/\./g, "\\.")}`));
});

test("help lists the live models and omits retired entries", () => {
  const result = runCli(["--help"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /monk-coding/);
  assert.match(result.stdout, /monk-astra/);
  assert.match(result.stdout, /monk-neon/);
  assert.match(result.stdout, /https:\/\/monk\.party\/account\//);
  assert.match(result.stdout, /https:\/\/monk\.party\/pro\//);
  assert.doesNotMatch(result.stdout, /monk-free/);
  assert.doesNotMatch(result.stdout, /tree\.ssgoo\.net/);
});

test("unknown model names are rejected", () => {
  const result = runCli(["model", "gpt-4o"]);
  assert.match(`${result.stdout}\n${result.stderr}`, /未知模型/);
  assert.match(`${result.stdout}\n${result.stderr}`, /monk-astra/);
});

test("skill help prints mp skill subcommands", () => {
  const result = runCli(["skill", "--help"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /mp skill search/);
  assert.match(result.stdout, /mp skill add/);
  assert.match(result.stdout, /mp skill sync/);
  assert.match(result.stdout, /mp skill rm/);
  assert.match(result.stdout, /全局 lock/);
});
