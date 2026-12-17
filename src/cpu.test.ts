// Computer players and the comparison runner. No model calls.
import assert from "node:assert/strict";
import { runMatch, describeSeat } from "./match.ts";
import { compare, parseEntrant } from "./compare.ts";

const cpu = (level: "easy" | "medium" | "hard") => ({ name: level, backend: "cpu" as const, level, prompt: "" });

// Every level plays legal moves (failed build-site probes are kept out of the log).
for (const level of ["easy", "medium", "hard"] as const) {
  const r = await runMatch({ seed: 3, commanders: { A: cpu(level), B: { name: "bot", backend: "mock", style: "economist", prompt: "" } } }, { quiet: true });
  const errors = r.frames.filter((f) => f.player === "A").flatMap((f) => f.record.actions).filter((a) => a.result.startsWith("error"));
  // A soldier can bump into a friendly unit in a crowd; anything else is a bug.
  const bad = errors.filter((e) => !e.result.endsWith("is blocked"));
  assert.ok(errors.length <= 6, `${level} bumped into its own units ${errors.length} times`);
  assert.equal(bad.length, 0, `${level} made illegal moves: ${bad.map((e) => e.result).join("; ")}`);
  assert.deepEqual(r.seats.A, { type: "computer", text: `${level[0].toUpperCase()}${level.slice(1)} (rule-based)` });
}

// Same seed, same game. Different seed, a different game.
const once = await runMatch({ seed: 7, commanders: { A: cpu("medium"), B: cpu("hard") } }, { quiet: true });
const again = await runMatch({ seed: 7, commanders: { A: cpu("medium"), B: cpu("hard") } }, { quiet: true });
const other = await runMatch({ seed: 8, commanders: { A: cpu("medium"), B: cpu("hard") } }, { quiet: true });
assert.deepEqual(once.frames.map((f) => f.record.actions), again.frames.map((f) => f.record.actions));
assert.notDeepEqual(once.frames.map((f) => f.record.actions), other.frames.map((f) => f.record.actions));

// The levels are in order: hard beats easy from either seat.
for (const [A, B] of [["hard", "easy"], ["easy", "hard"]] as const) {
  const r = await runMatch({ seed: 1, commanders: { A: cpu(A), B: cpu(B) } }, { quiet: true });
  assert.equal(r.winner, A === "hard" ? "A" : "B");
}

// The computer follows a simple order from its player, and keeps following it.
const held = await runMatch(
  { seed: 2, maxTurns: 30, commanders: { A: cpu("medium"), B: cpu("easy") } },
  { quiet: true, pendingOrders: [{ player: "A", text: "hold the base" }] },
);
// One order, given on turn 1, still holds the army back later in the game.
assert.ok(held.frames.some((f) => f.player === "A" && f.turn > 8 && f.record.thoughts.join(" ").includes("holding near the HQ")));
assert.ok(!held.frames.some((f) => f.player === "A" && f.record.thoughts.join(" ").includes("attacking with")));

// Seat labels.
assert.equal(describeSeat({ name: "x", backend: "claude-cli", model: "sonnet", prompt: "" }).type, "ai");
assert.equal(describeSeat({ name: "x", backend: "mock", prompt: "" }).type, "computer");

// Entrant parsing.
assert.equal(parseEntrant("cpu:hard").level, "hard");
assert.equal(parseEntrant("codex-cli@flanker").preset, "flanker");
assert.throws(() => parseEntrant("cpu:impossible"), /cpu:easy/);
assert.throws(() => parseEntrant("chess-bot"), /Unknown entrant/);

// Round robin: every pair plays, seats swap, standings add up.
const out = await compare(["cpu:easy", "cpu:medium", "cpu:hard"], { games: 2, turns: 25 });
assert.equal(out.games.length, 6);
assert.ok(out.games.some((g) => g.a === "cpu:easy") && out.games.some((g) => g.b === "cpu:easy"));
for (const s of out.standings) assert.equal(s.wins + s.losses + s.draws, 4);
assert.equal(out.standings.at(-1)!.entrant, "cpu:easy");

// Live files: one per match, written whole, and kept after the match ends.
const { liveWriter } = await import("./live.ts");
const { mkdtempSync, readdirSync, readFileSync } = await import("node:fs");
const dir = mkdtempSync("/tmp/pc-live-");
const w1 = liveWriter("Game one", dir), w2 = liveWriter("Game two", dir);
w1.write({ finished: false, frames: [1] });
w2.write({ finished: true, frames: [1, 2] });
assert.equal(readdirSync(dir).filter((f) => f.endsWith(".json")).length, 2);
assert.equal(readdirSync(dir).filter((f) => f.endsWith(".tmp")).length, 0);
assert.deepEqual(JSON.parse(readFileSync(w2.file, "utf8")).frames, [1, 2]);
w1.discard();
assert.equal(readdirSync(dir).length, 1);

console.log("cpu tests passed (and live files)");
