#!/usr/bin/env node
// Fortress: an example of bring-your-own-commander. Plain Node, no packages.
// It reads one JSON message per line on stdin and writes one per line on stdout.
// The protocol is in docs/bring-your-own-commander.md.
//
// Strategy: four workers on the nearest gold, one barracks beside the keep, soldiers wait at home
// until there are five of them, then march on the enemy HQ together and hit whatever is in reach.

import { createInterface } from "node:readline";

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
async function receive() {
  const { value, done } = await lines.next();
  if (done) process.exit(0);
  return JSON.parse(value);
}
/** Ask the game to do something and wait for the result ("ok: ..." or "error: ..."). */
async function act(tool, input = {}) {
  send({ type: "act", tool, input });
  const reply = await receive();
  return reply.result ?? "";
}
const dist = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const nearest = (from, list) => list.slice().sort((p, q) => dist(from, p) - dist(from, q))[0];

let rules = null, walls = [];
let marching = false;

while (true) {
  const msg = await receive();
  if (msg.type === "hello") { rules = msg.rules; walls = msg.walls ?? []; continue; }
  if (msg.type === "game_over") process.exit(0);
  if (msg.type !== "turn") continue;

  const v = msg.view;
  const hq = v.myBuildings.find((b) => b.kind === "hq");
  const barracks = v.myBuildings.filter((b) => b.kind === "barracks");
  const workers = v.myUnits.filter((u) => u.kind === "worker");
  const soldiers = v.myUnits.filter((u) => u.kind === "soldier");
  const enemies = [...v.enemyUnits, ...v.enemyBuildings];
  const gold = v.oreNodes.filter((o) => o.amount > 0);
  let ore = v.ore;
  const used = new Set(), dead = new Set();
  // Tiles nothing can walk onto: walls, gold, buildings and units we can see.
  const blocked = new Set([...walls, ...v.oreNodes, ...v.myBuildings, ...v.enemyBuildings, ...v.myUnits, ...v.enemyUnits].map((t) => `${t.x},${t.y}`));
  /** Walk toward a goal: to the goal if it's free, else to the free tile beside it closest to us. */
  async function walk(u, goal) {
    const spots = [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]
      .map(([dx, dy]) => ({ x: goal.x + dx, y: goal.y + dy }))
      .filter((t) => t.x >= 0 && t.y >= 0 && t.x < rules.width && t.y < rules.height && !blocked.has(`${t.x},${t.y}`))
      .sort((p, q) => dist(u, p) - dist(u, q));
    for (const t of spots.slice(0, 3)) {
      const r = await act("move", { unit_id: u.id, x: t.x, y: t.y });
      if (r.startsWith("ok")) {
        const at = r.match(/now at \((\d+),\s*(\d+)\)/);
        blocked.delete(`${u.x},${u.y}`);
        if (at) blocked.add(`${at[1]},${at[2]}`);
        return;
      }
    }
  }

  // 1. Focus on the HQ when in reach. Otherwise finish the weakest foe.
  for (const u of v.myUnits) {
    const target = enemies.filter((e) => !dead.has(e.id) && dist(u, e) <= 1)
      .sort((a, b) => Number(b.kind === "hq") - Number(a.kind === "hq") || a.hp - b.hp)[0];
    if (!target) continue;
    const r = await act("attack", { unit_id: u.id, target_id: target.id });
    if (r.includes("destroyed")) dead.add(target.id);
    used.add(u.id);
  }

  // 2. The economy: build one barracks, keep four workers, train soldiers with the rest.
  if (!barracks.length && ore >= rules.buildings.barracks.cost && hq) {
    const builder = workers.filter((w) => !used.has(w.id)).sort((a, b) => dist(a, hq) - dist(b, hq))[0];
    if (builder) {
      for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const r = await act("build_barracks", { unit_id: builder.id, x: builder.x + dx, y: builder.y + dy });
        if (r.startsWith("ok")) { ore -= rules.buildings.barracks.cost; used.add(builder.id); break; }
      }
    }
  }
  if (hq && workers.length < 4 && ore >= rules.units.worker.cost) {
    if ((await act("train", { building_id: hq.id, unit_kind: "worker" })).startsWith("ok")) ore -= rules.units.worker.cost;
  }
  for (const b of barracks) {
    if (ore < rules.units.soldier.cost) break;
    if ((await act("train", { building_id: b.id, unit_kind: "soldier" })).startsWith("ok")) ore -= rules.units.soldier.cost;
  }

  // 3. Workers gather, or walk to the nearest gold.
  for (const w of workers) {
    if (used.has(w.id)) continue;
    const node = nearest(w, gold);
    if (!node) continue;
    if (dist(w, node) <= 1) await act("gather", { unit_id: w.id });
    else await walk(w, node);
  }

  // 4. Soldiers: hold by the keep until five are ready, then march together.
  if (soldiers.length >= 5) marching = true;
  if (soldiers.length <= 1) marching = false;
  const target = v.enemyBuildings.find((b) => b.kind === "hq") ?? v.enemyHqLastKnown;
  for (const s of soldiers) {
    if (used.has(s.id)) continue;
    const near = nearest(s, enemies.filter((e) => !dead.has(e.id) && dist(s, e) <= 3));
    const goal = marching && dist(s, target) <= 3 ? target : near ?? (marching ? target : hq);
    if (goal && dist(s, goal) > 1) await walk(s, goal);
  }

  send({ type: "say", text: marching ? `Marching on the enemy HQ with ${soldiers.length} soldiers.` : `Holding the keep: ${soldiers.length}/5 soldiers, ${workers.length} workers, ${ore} ore.` });
  send({ type: "end" });
}
