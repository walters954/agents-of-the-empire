// Live updates, typed orders and presets, with scripted commanders only (no keys, no cost).
import assert from "node:assert/strict";
import { runMatch, type Replay } from "./match.ts";
import { applyPreset, PRESETS } from "./presets.ts";

// Presets: prompt filled in, an extra player prompt appended, scripted style picked.
const flanker = applyPreset({ name: "F", backend: "mock", preset: "flanker", prompt: "Stay away from the walls." });
assert.ok(flanker.prompt.startsWith(PRESETS.flanker.prompt) && flanker.prompt.endsWith("Stay away from the walls."));
assert.equal(flanker.style, "rusher");
assert.equal(applyPreset({ name: "C", backend: "mock", preset: "cautious", prompt: "" }).prompt, PRESETS.cautious.prompt);
assert.throws(() => applyPreset({ name: "X", backend: "mock", preset: "nope" as never, prompt: "" }));

// Live updates and typed orders.
const snapshots: { frames: number; finished: boolean }[] = [];
const pendingOrders = [
  { player: "B" as const, text: "Attack their HQ now." },
  { player: "A" as const, text: "first" },
  { player: "A" as const, text: "second" },
  { player: "A" as const, text: "third" },
  { player: "A" as const, text: "fourth, no points left" },
];
const replay = await runMatch(
  {
    title: "match test",
    maxTurns: 4,
    commanders: {
      A: { name: "Reckless", backend: "mock", preset: "reckless", prompt: "" },
      B: { name: "Economist", backend: "mock", preset: "economist", prompt: "" },
    },
  },
  { quiet: true, pendingOrders, onFrame: (r: Replay) => snapshots.push({ frames: r.frames.length, finished: r.finished }) },
);

assert.equal(snapshots.length, replay.frames.length + 1, "one update per turn, plus the final one");
assert.ok(snapshots.slice(0, -1).every((s, k) => s.frames === k + 1 && !s.finished), "updates arrive turn by turn, unfinished");
assert.ok(snapshots.at(-1)!.finished && replay.finished, "last update marks the match finished");
assert.deepEqual(replay.presets, { A: "reckless", B: "economist" });

const firstA = replay.frames.find((f) => f.player === "A")!;
const firstB = replay.frames.find((f) => f.player === "B")!;
assert.ok(firstB.observation.includes("Attack their HQ now."), "typed order reached B on its next turn");
// A starts with 1 command point, so only the first queued order fits; the rest wait or drop.
assert.ok(firstA.observation.includes('"first"') && !firstA.observation.includes('"second"'), "one order per command point");
assert.equal(pendingOrders.length, 0, "every typed order was used or dropped");
console.log("match test passed: presets, live updates, typed orders");
