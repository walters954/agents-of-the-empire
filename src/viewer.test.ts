// The viewer's match story (events and end-screen stats) on a real computer-vs-computer match. No model calls.
import assert from "node:assert/strict";
import { runMatch } from "./match.ts";
// @ts-ignore: plain browser JavaScript, shared with the viewer
import { matchEvents, matchStats, ordersIn, sideName } from "../viewer/events.js";

const r = await runMatch(
  { seed: 4, title: "story test", commanders: { A: { name: "Hard", backend: "cpu", level: "hard", prompt: "" }, B: { name: "Easy", backend: "cpu", level: "easy", prompt: "" } } },
  { quiet: true, pendingOrders: [{ player: "A", text: "attack now" }] },
);
const ev = matchEvents(r) as { kind: string; level: number; frame: number; text: string }[];
const kinds = new Set(ev.map((e) => e.kind));
for (const k of ["start", "order", "build", "train", "contact", "firstblood", "end"]) assert.ok(kinds.has(k), `missing ${k} event`);
assert.ok(ev.every((e, k) => k === 0 || e.frame >= ev[k - 1].frame), "events are in order");
assert.equal(ev.filter((e) => e.kind === "firstblood").length, 1);
assert.equal(ev.filter((e) => e.kind === "contact").length, 1);
assert.equal(ev.at(-1)!.kind, "end");
assert.ok(ev.filter((e) => e.level === 3).length >= 3, "a match has key moments");

const s = matchStats(r);
assert.equal(s.sides.A.orders, 1);
assert.equal(s.sides.A.kills, s.sides.B.losses);
assert.equal(s.sides.B.kills, s.sides.A.losses);
assert.ok(s.sides[r.winner as "A" | "B"].damage > 0);
assert.equal(s.sides.A.turns + s.sides.B.turns, r.frames.length);

assert.deepEqual(ordersIn('ORDERS FROM YOUR HUMAN PLAYER\n- "hold"\n- "go"'), ["hold", "go"]);
assert.equal(sideName({ commanders: { A: "Claude [claude-cli:sonnet]" } }, "A"), "Claude");
console.log("viewer tests passed: match story and end-screen stats");
