// Tests the Claude Code and Codex CLI commanders against a stub CLI (no sign-in, no usage).
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runMatch, type MatchConfig } from "./match.ts";

const stub = fileURLToPath(new URL("../test/stubs/fake-cli.mjs", import.meta.url));
const log = "/tmp/agents-of-the-empire-stub.log";
process.env.CLAUDE_BIN = stub;
process.env.CODEX_BIN = stub;
process.env.STUB_LOG = log;
const pricing = "/tmp/agents-of-the-empire-pricing.json";
writeFileSync(pricing, JSON.stringify({ "gpt-test": { input: 1, output: 8, cacheRead: 0.1 } }));
process.env.PRICING_FILE = pricing;

const cfg = (): MatchConfig => ({
  title: "cli test",
  maxTurns: 3,
  commanders: {
    A: { name: "Claude", backend: "claude-cli", model: "sonnet", effort: "low", prompt: "Be bold." },
    B: { name: "Codex", backend: "codex-cli", model: "gpt-test", prompt: "Be careful." },
  },
  orders: [
    { turn: 2, player: "A", text: "Hold the line." },
    { turn: 2, player: "B", text: "Hold the line." },
  ],
});

// 1. Normal answers from both CLIs.
rmSync(log, { force: true });
process.env.STUB_MODE = "ok";
let r = await runMatch(cfg(), { quiet: true });
for (const p of ["A", "B"] as const) {
  const frames = r.frames.filter((f) => f.player === p);
  assert.equal(frames.length, 3, `${p} played 3 turns`);
  const first = frames[0].record;
  assert.ok(!first.error, `${p} no error: ${first.error}`);
  assert.ok(first.actions.some((a) => a.tool === "gather" && a.result.startsWith("ok")), `${p} gather applied`);
  assert.ok(first.actions.some((a) => a.tool === "train" && a.result.startsWith("ok")), `${p} train applied`);
  assert.ok(first.actions.some((a) => a.tool === "launch_nukes" && a.result.startsWith("error")), `${p} unknown tool rejected`);
  assert.ok(first.actions.some((a) => a.tool === "set_plan"), `${p} plan saved`);
  assert.ok(frames[1].record.thoughts[0].includes("got an order"), `${p} order delivered`);
}
const calls = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const claudeArgs = calls.find((c) => c.cli === "claude").args;
const codexArgs = calls.find((c) => c.cli === "codex").args;
assert.ok(claudeArgs.includes("-p") && claudeArgs.includes("--json-schema"), "claude: print mode with schema");
assert.equal(claudeArgs[claudeArgs.indexOf("--tools") + 1], "", "claude: built-in tools off");
assert.ok(claudeArgs.includes("--strict-mcp-config") && claudeArgs.includes("--no-session-persistence"));
assert.equal(claudeArgs[claudeArgs.indexOf("--model") + 1], "sonnet");
assert.ok(codexArgs.includes("--sandbox") && codexArgs[codexArgs.indexOf("--sandbox") + 1] === "read-only", "codex: read-only sandbox");
assert.ok(codexArgs.includes("--output-schema") && codexArgs.includes("-o") && codexArgs.at(-1) === "-", "codex: schema, output file, stdin prompt");
assert.equal(codexArgs[codexArgs.indexOf("-m") + 1], "gpt-test");
assert.ok(calls.every((c) => c.cwd.includes("agents-of-the-empire-")), "CLIs run in an empty temp folder");

// 1b. Cost tracking: Claude Code's reported cost, Codex tokens priced from the table (gpt-test has a price only via PRICING_FILE).
for (const f of r.frames.filter((f) => f.player === "A")) {
  assert.equal(f.record.usage?.costUsd, 0.0123, "claude: reported cost kept");
  assert.equal(f.record.usage?.costSource, "reported");
  assert.equal(f.record.usage?.cacheWrite, 400);
}
for (const f of r.frames.filter((f) => f.player === "B")) {
  const u = f.record.usage!;
  assert.deepEqual([u.input, u.cacheRead, u.output, u.reasoning], [2000, 1000, 200, 50], "codex: tokens from --json, cached split out of input");
  assert.ok(u.costUsd !== undefined && Math.abs(u.costUsd - (2000 * 1 + 1000 * 0.1 + 200 * 8) / 1e6) < 1e-12, `codex: estimated cost ${u.costUsd}`);
  assert.equal(u.costSource, "estimated");
}
assert.ok(Math.abs((r.usage.A.costUsd ?? 0) - 0.0369) < 1e-9, "match total for A");
assert.ok(codexArgs.includes("--json"), "codex: JSONL events for usage");

// 2. Answer wrapped in prose and a code fence still parses.
process.env.STUB_MODE = "prose";
r = await runMatch({ ...cfg(), maxTurns: 1 }, { quiet: true });
assert.ok(r.frames.every((f) => !f.record.error && f.record.actions.some((a) => a.result.startsWith("ok"))), "prose answer parsed");

// 3. Garbage, a failed CLI and a timeout each pass the turn instead of crashing the match.
for (const mode of ["garbage", "fail", "slow"]) {
  process.env.STUB_MODE = mode;
  process.env.CLI_TIMEOUT_MS = mode === "slow" ? "500" : "240000";
  r = await runMatch({ ...cfg(), maxTurns: 1 }, { quiet: true });
  assert.ok(r.frames.length === 2 && r.frames.every((f) => f.record.error?.includes("turn passed") && f.record.actions.length === 0), `${mode}: turn passed`);
}
console.log("cli test passed: Claude Code and Codex backends, bad output, CLI failure and timeout");
