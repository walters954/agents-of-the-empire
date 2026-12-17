// Price table and cost math (no model calls).
import assert from "node:assert/strict";
import { normalizeModel, estimateCost, withCost, CostTally } from "./pricing.ts";
import { parseCodexUsage } from "./cli-commander.ts";

assert.equal(normalizeModel("anthropic/claude-sonnet-5.5"), "claude-sonnet-5-5");
assert.equal(normalizeModel("opus"), "claude-opus-5-5");
assert.equal(normalizeModel("claude-opus-5-5[1m]"), "claude-opus-5-5");

// 1M uncached in + 1M out on Sonnet 5.5 = $2 + $10; cache read $0.10/M; 5-minute cache write $2.50/M.
assert.equal(estimateCost("claude-sonnet-5-5", { input: 1e6, output: 1e6, cacheRead: 0 }), 12);
assert.equal(estimateCost("sonnet", { input: 0, output: 0, cacheRead: 1e6, cacheWrite: 1e6 }), 2.6);
assert.equal(estimateCost("some-unpriced-model", { input: 1e6, output: 0, cacheRead: 0 }), undefined);

// A reported cost wins over the table; an unknown model gets no cost rather than a guess.
assert.equal(withCost("sonnet", { input: 1e6, output: 0, cacheRead: 0, costUsd: 0.5, costSource: "reported" }).costUsd, 0.5);
assert.equal(withCost("mystery", { input: 10, output: 10, cacheRead: 0 }).costUsd, undefined);

const t = new CostTally();
t.add({ input: 1, output: 1, cacheRead: 0, costUsd: 0.25, costSource: "reported" });
t.add({ input: 1, output: 1, cacheRead: 0 });
assert.match(t.summary(), /\$0\.25 \(reported, 1 of 2 turns unpriced\)/);
assert.equal(new CostTally().summary(), "no model calls");

const u = parseCodexUsage('noise\n{"type":"turn.completed","usage":{"input_tokens":500,"cached_input_tokens":200,"output_tokens":40}}\n');
assert.deepEqual([u?.input, u?.cacheRead, u?.output], [300, 200, 40]);
console.log("pricing test passed: price table, cost math, Codex usage parsing");
