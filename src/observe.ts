// What a commander sees each turn: a fog-filtered text map plus lists.
// Commanders never see the raw GameState.

import { RULES, MAP, type PlayerId } from "./rules.ts";
import { type GameState, type Unit, type Building, adjacentOre, other, visibleSet } from "./sim.ts";

export interface View {
  player: PlayerId;
  turn: number;
  ore: number;
  cp: number;
  plan: string;
  myUnits: Unit[];
  myBuildings: Building[];
  enemyUnits: Unit[];
  enemyBuildings: Building[];
  oreNodes: { id: string; x: number; y: number; amount: number }[];
  enemyHqLastKnown: { x: number; y: number };
  newEvents: string[];
  orders: string[];
}

export function buildView(s: GameState, p: PlayerId, sinceEventIndex: number, orders: string[]): View {
  const vis = visibleSet(s, p);
  const seen = (o: { x: number; y: number }) => vis.has(`${o.x},${o.y}`);
  return {
    player: p,
    turn: s.turn,
    ore: s.players[p].ore,
    cp: s.players[p].cp,
    plan: s.players[p].plan,
    myUnits: s.units.filter((u) => u.owner === p),
    myBuildings: s.buildings.filter((b) => b.owner === p),
    enemyUnits: s.units.filter((u) => u.owner !== p && seen(u)),
    enemyBuildings: s.buildings.filter((b) => b.owner !== p && (seen(b) || b.kind === "hq")),
    oreNodes: s.ore.map((o) => ({ ...o })),
    enemyHqLastKnown: MAP.hq[other(p)],
    newEvents: s.events
      .slice(sinceEventIndex)
      .filter((e) => e.visibleTo.includes(p))
      .map((e) => `[turn ${e.turn}] ${e.player === p ? "you" : "enemy"}: ${e.text}`),
    orders,
  };
}

/** One character per tile. Uppercase = yours, lowercase = enemy. */
/** Map as player `p` sees it. With `all`, fog is lifted (for spectators and replays). */
export function renderMap(s: GameState, p: PlayerId, all = false): string {
  const vis = all
    ? new Set(Array.from({ length: RULES.width * RULES.height }, (_, i) => `${i % RULES.width},${Math.floor(i / RULES.width)}`))
    : visibleSet(s, p);
  const rows: string[] = [];
  rows.push("   " + Array.from({ length: RULES.width }, (_, x) => x).join(""));
  for (let y = 0; y < RULES.height; y++) {
    let row = `${String(y).padStart(2)} `;
    for (let x = 0; x < RULES.width; x++) {
      const k = `${x},${y}`;
      const seen = vis.has(k);
      const wall = s.walls.some((w) => w.x === x && w.y === y);
      const ore = s.ore.some((o) => o.x === x && o.y === y);
      const u = s.units.find((u) => u.x === x && u.y === y);
      const b = s.buildings.find((b) => b.x === x && b.y === y);
      let c = seen ? "." : ":";
      if (wall) c = "#";
      else if (ore) c = "*";
      else if (b && (b.owner === p || seen || b.kind === "hq")) c = b.kind === "hq" ? "H" : "K";
      else if (u && (u.owner === p || seen)) c = u.kind === "worker" ? "W" : "S";
      if ((b && b.owner !== p && c.match(/[HK]/)) || (u && !b && u.owner !== p && c.match(/[WS]/))) c = c.toLowerCase();
      row += c;
    }
    rows.push(row);
  }
  return rows.join("\n");
}

const fmt = (o: { id: string; x: number; y: number; hp?: number; kind?: string; acted?: boolean }) =>
  `${o.id} ${o.kind ?? ""} at (${o.x},${o.y})${o.hp !== undefined ? ` hp ${o.hp}` : ""}`.replace("  ", " ");

export function renderObservation(s: GameState, v: View, maxTurns: number = RULES.maxTurns, source:"runner"|"agent"="runner"): string {
  const lines: string[] = [];
  lines.push(`TURN ${v.turn} of ${maxTurns}. You are player ${v.player}. Ore: ${v.ore}. Command points: ${v.cp}/${RULES.cpMax}.`);
  if(source==="agent"){
    const first=v.turn%2===1?"A":"B";
    lines.push(`Round ${v.turn} initiative: ${first} then ${other(first)}. Each unit acts once. Command points are for owner orders only.`);
    const miners = v.myUnits.filter(u=>u.kind==="worker" && !u.acted && adjacentOre(v.oreNodes,u));
    lines.push(`Workers in gather range (one tile, including diagonals): ${miners.map(u=>u.id).join(", ")||"none"}.`);
  }
  lines.push("");
  lines.push("MAP (x across, y down). Uppercase = yours, lowercase = enemy.");
  lines.push("H hq, K barracks, W worker, S soldier, * ore, # wall, . visible, : fog (enemies may hide there)");
  lines.push(renderMap(s, v.player));
  lines.push("");
  lines.push("YOUR UNITS: " + (v.myUnits.length ? "" : "none"));
  for (const u of v.myUnits) lines.push("- " + fmt(u));
  lines.push("YOUR BUILDINGS:");
  for (const b of v.myBuildings) lines.push("- " + fmt(b));
  lines.push("ENEMIES YOU CAN SEE: " + (v.enemyUnits.length || v.enemyBuildings.length ? "" : "none"));
  for (const e of [...v.enemyUnits, ...v.enemyBuildings]) lines.push("- " + fmt(e));
  lines.push(`Enemy HQ is known to be at (${v.enemyHqLastKnown.x},${v.enemyHqLastKnown.y}).`);
  lines.push("ORE NODES:");
  for (const o of v.oreNodes) lines.push(`- ${o.id} at (${o.x},${o.y}) amount ${o.amount}`);
  lines.push("");
  lines.push(source==="agent"?"RECENT VISIBLE EVENTS:":"SINCE YOUR LAST TURN:");
  lines.push(v.newEvents.length ? v.newEvents.map((e) => "- " + e).join("\n") : "- nothing you could see");
  lines.push("");
  if(source==="runner")lines.push("YOUR PLAN FROM LAST TURN: " + (v.plan || "(none yet)"));
  if (v.orders.length) {
    lines.push("");
    lines.push("ORDERS FROM YOUR HUMAN PLAYER (they spent command points on these; follow them unless they are impossible):");
    for (const o of v.orders) lines.push(`- "${o}"`);
  }
  return lines.join("\n");
}
