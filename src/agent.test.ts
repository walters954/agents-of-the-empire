// Bring-your-own-commander: commander cards and outside agents over JSON lines. No model calls.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runMatch, describeSeat } from "./match.ts";
import { loadCard, findCards } from "./cards.ts";
import { parseEntrant, compare } from "./compare.ts";

// Cards load, and bad ones say what's wrong.
const fortress = loadCard("commanders/examples/fortress/fortress.json");
assert.equal(fortress.backend, "agent");
assert.ok(fortress.cwd!.endsWith("commanders/examples/fortress"), "an agent runs in its card's folder");
assert.deepEqual(describeSeat(fortress), { type: "agent", text: "Own agent (node fortress.mjs)" });
assert.equal(parseEntrant("commanders/examples/iron-duke.json").backend, "claude-cli");
assert.equal(describeSeat(parseEntrant("commanders/examples/iron-duke.json")).type, "ai", "a prompt card on a model is an AI seat, so it needs --confirm");
assert.ok(findCards("commanders/examples").length >= 3);
const dir = mkdtempSync(join(tmpdir(), "agents-of-the-empire-cards-"));
const bad = (card: object) => { const p = join(dir, `${Math.random()}.json`); writeFileSync(p, JSON.stringify(card)); return () => loadCard(p); };
assert.throws(bad({ backend: "agent", command: ["node"] }), /"name" is required/);
assert.throws(bad({ name: "x", backend: "agent" }), /needs "command"/);
assert.throws(bad({ name: "x", backend: "claude-cli" }), /needs a "prompt"/);
assert.throws(bad({ name: "x", backend: "telepathy" }), /"backend" must be one of/);

// The example agent plays a whole match cleanly and beats the Easy computer from both seats.
for (const [A, B, me] of [[fortress, { name: "Easy", backend: "cpu", level: "easy", prompt: "" }, "A"], [{ name: "Easy", backend: "cpu", level: "easy", prompt: "" }, fortress, "B"]] as const) {
  const r = await runMatch({ seed: 3, title: "agent test", commanders: { A, B } as never }, { quiet: true });
  assert.equal(r.winner, me, `Fortress should beat Easy as ${me}`);
  const mine = r.frames.filter((f) => f.player === me);
  assert.ok(mine.every((f) => !f.record.error), "no agent errors");
  assert.ok(mine.some((f) => f.record.thoughts.length), "the agent's 'say' lines are kept as thoughts");
  assert.ok(mine.some((f) => f.record.actions.some((a) => a.tool === "train" && a.result.startsWith("ok"))));
}

// Agents that misbehave cost their side the turn, not the match.
const agent = (name: string, code: string, extra = {}) => ({ name, backend: "agent" as const, command: [process.execPath, "-e", code], prompt: "", ...extra });
const easy = { name: "Easy", backend: "cpu" as const, level: "easy" as const, prompt: "" };
const crash = await runMatch({ seed: 1, maxTurns: 4, commanders: { A: agent("Crash", "process.exit(3)"), B: easy } }, { quiet: true });
assert.match(crash.frames[0].record.error ?? "", /agent stopped/);
assert.ok(crash.finished, "the match still finishes");
const slow = await runMatch({ seed: 1, maxTurns: 2, commanders: { A: agent("Slow", "setInterval(() => {}, 1000)", { turnTimeoutMs: 300 }), B: easy } }, { quiet: true });
assert.match(slow.frames[0].record.error ?? "", /took longer than 0.3s/);
const chatty = await runMatch({
  seed: 1, maxTurns: 2,
  commanders: { A: agent("Chatty", `const rl = require("readline").createInterface({ input: process.stdin });
    rl.on("line", (l) => { const m = JSON.parse(l); if (m.type !== "turn") return;
      console.log("hello from a print statement");
      console.log(JSON.stringify({ type: "act", tool: "fly", input: {} }));
      console.log(JSON.stringify({ type: "dance" }));
      console.log(JSON.stringify({ type: "end" })); });`), B: easy },
}, { quiet: true });
const rec = chatty.frames[0].record;
assert.deepEqual(rec.thoughts, ["hello from a print statement"], "plain prints become thoughts");
assert.match(rec.actions[0].result, /unknown tool fly/);
assert.equal(rec.error, undefined);

// Cards work in comparisons.
const res = await compare(["commanders/examples/fortress/fortress.json", "cpu:easy"], { games: 2, turns: 25, live: false });
assert.equal(res.standings.find((s) => s.entrant === "Fortress")!.kind, "agent");
console.log("agent tests passed: commander cards, the example agent, and agents that crash, hang or send junk");
