// Headless, deterministic game simulation. No rendering, no model calls.
// Every action goes through `applyAction`, which validates it and returns a
// plain-text result the commander sees as its tool result.

import { MAP, RULES, type BuildingKind, type PlayerId, type UnitKind } from "./rules.ts";

export interface Pos {
  x: number;
  y: number;
}
export interface Unit extends Pos {
  id: string;
  owner: PlayerId;
  kind: UnitKind;
  hp: number;
  acted: boolean;
}
export interface Building extends Pos {
  id: string;
  owner: PlayerId;
  kind: BuildingKind;
  hp: number;
  acted: boolean;
}
export interface OreNode extends Pos {
  id: string;
  amount: number;
}
export interface PlayerState {
  ore: number;
  cp: number;
  plan: string;
}
export interface GameEvent {
  turn: number;
  player: PlayerId;
  text: string;
  /** Which players can see this event (fog of war). */
  visibleTo: PlayerId[];
}
export interface GameState {
  turn: number;
  units: Unit[];
  buildings: Building[];
  ore: OreNode[];
  walls: Pos[];
  players: Record<PlayerId, PlayerState>;
  events: GameEvent[];
  winner: PlayerId | "draw" | null;
  winReason: string | null;
  nextId: number;
}

export type Action =
  | { type: "move"; unit_id: string; x: number; y: number }
  | { type: "gather"; unit_id: string }
  | { type: "build_barracks"; unit_id: string; x: number; y: number }
  | { type: "train"; building_id: string; unit_kind: UnitKind }
  | { type: "attack"; unit_id: string; target_id: string };

export const other = (p: PlayerId): PlayerId => (p === "A" ? "B" : "A");
export const dist = (a: Pos, b: Pos) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)); // Chebyshev
export const adjacentOre = (nodes:readonly OreNode[], unit:Pos) =>
  nodes.find(node => node.amount > 0 && dist(node,unit) <= 1);
const inBounds = (p: Pos) => Number.isInteger(p.x) && Number.isInteger(p.y) &&
  p.x >= 0 && p.y >= 0 && p.x < RULES.width && p.y < RULES.height;
const posStr = (p: Pos) => `(${p.x},${p.y})`;

export function newGame(map: typeof MAP = MAP): GameState {
  const s: GameState = {
    turn: 1,
    units: [],
    buildings: [],
    ore: map.ore.map((o, i) => ({ id: `ore${i + 1}`, ...o })),
    walls: map.walls.map((w) => ({ ...w })),
    players: {
      A: { ore: RULES.startOre, cp: 0, plan: "" },
      B: { ore: RULES.startOre, cp: 0, plan: "" },
    },
    events: [],
    winner: null,
    winReason: null,
    nextId: 1,
  };
  for (const p of ["A", "B"] as PlayerId[]) {
    addBuilding(s, p, "hq", map.hq[p]);
    for (const w of map.workers[p]) addUnit(s, p, "worker", w);
  }
  return s;
}

function addUnit(s: GameState, owner: PlayerId, kind: UnitKind, at: Pos): Unit {
  const u: Unit = { id: `${owner}${kind[0]}${s.nextId++}`, owner, kind, x: at.x, y: at.y, hp: RULES.units[kind].hp, acted: true };
  s.units.push(u);
  return u;
}
function addBuilding(s: GameState, owner: PlayerId, kind: BuildingKind, at: Pos): Building {
  const b: Building = { id: `${owner}${kind === "hq" ? "hq" : "bk"}${s.nextId++}`, owner, kind, x: at.x, y: at.y, hp: RULES.buildings[kind].hp, acted: true };
  s.buildings.push(b);
  return b;
}

export function occupant(s: GameState, p: Pos): string | null {
  if (s.walls.some((w) => w.x === p.x && w.y === p.y)) return "wall";
  if (s.ore.some((o) => o.x === p.x && o.y === p.y)) return "ore";
  const u = s.units.find((u) => u.x === p.x && u.y === p.y);
  if (u) return u.id;
  const b = s.buildings.find((b) => b.x === p.x && b.y === p.y);
  if (b) return b.id;
  return null;
}

/** Tiles player `p` can currently see. */
export function visibleSet(s: GameState, p: PlayerId): Set<string> {
  const vis = new Set<string>();
  const eyes: Pos[] = [...s.units.filter((u) => u.owner === p), ...s.buildings.filter((b) => b.owner === p)];
  for (const e of eyes)
    for (let dx = -RULES.visionRadius; dx <= RULES.visionRadius; dx++)
      for (let dy = -RULES.visionRadius; dy <= RULES.visionRadius; dy++) {
        const q = { x: e.x + dx, y: e.y + dy };
        if (inBounds(q)) vis.add(`${q.x},${q.y}`);
      }
  return vis;
}

function log(s: GameState, player: PlayerId, text: string, at: Pos[]) {
  const visibleTo: PlayerId[] = [player];
  const opp = other(player);
  const oppVis = visibleSet(s, opp);
  if (at.some((p) => oppVis.has(`${p.x},${p.y}`))) visibleTo.push(opp);
  s.events.push({ turn: s.turn, player, text, visibleTo });
}

/** Called at the start of a player's turn: refresh actions and command points. */
export function startTurn(s: GameState, p: PlayerId) {
  for (const u of s.units) if (u.owner === p) u.acted = false;
  for (const b of s.buildings) if (b.owner === p) b.acted = false;
  s.players[p].cp = Math.min(RULES.cpMax, s.players[p].cp + RULES.cpPerTurn);
}

/** Breadth-first path that avoids blocked tiles. Returns tiles after `from`. */
export function path(s: GameState, from: Pos & { owner?: PlayerId }, to: Pos): Pos[] | null {
  // Mirror tied routes and deployment sites for the opposite corner.
  const direction = from.owner === "B" ? -1 : 1;
  const key = (p: Pos) => `${p.x},${p.y}`;
  const prev = new Map<string, string | null>([[key(from), null]]);
  const queue: Pos[] = [from];
  let reached: Pos | null = null;
  // If the goal can't be reached, head for the reachable tile closest to it.
  let best: Pos = from;
  const far = (q: Pos) => Math.max(Math.abs(q.x - to.x), Math.abs(q.y - to.y));
  while (queue.length) {
    const cur = queue.shift()!;
    if (far(cur) < far(best)) best = cur;
    if (cur.x === to.x && cur.y === to.y) {
      reached = cur;
      break;
    }
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const n = { x: cur.x + dx * direction, y: cur.y + dy * direction };
      if (!inBounds(n) || prev.has(key(n))) continue;
      const isGoal = n.x === to.x && n.y === to.y;
      if (!isGoal && occupant(s, n)) continue;
      prev.set(key(n), key(cur));
      queue.push(n);
    }
  }
  if (!reached) reached = best;
  if (reached === from) return null;
  const out: Pos[] = [];
  let k: string | null = key(reached);
  while (k && k !== key(from)) {
    const [x, y] = k.split(",").map(Number);
    out.unshift({ x, y });
    k = prev.get(k) ?? null;
  }
  return out;
}

function findFreeAdjacent(s: GameState, at: Building): Pos | null {
  const direction = at.owner === "B" ? -1 : 1;
  for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
    const q = { x: at.x + dx * direction, y: at.y + dy * direction };
    if (inBounds(q) && !occupant(s, q)) return q;
  }
  return null;
}

/** Validate and apply one action for player `p`. Returns a short result string. */
export function applyAction(s: GameState, p: PlayerId, a: Action): string {
  if (s.winner) return "error: the game is over";
  const myUnit = (id: string) => s.units.find((u) => u.id === id && u.owner === p);

  switch (a.type) {
    case "move": {
      const u = myUnit(a.unit_id);
      if (!u) return `error: you have no unit ${a.unit_id}`;
      if (u.acted) return `error: ${u.id} already acted this turn`;
      const target = { x: a.x, y: a.y };
      if (!inBounds(target)) return `error: ${posStr(target)} is off the map`;
      const route = path(s, u, target);
      if (!route || route.length === 0) return `error: ${u.id} has no clear route from ${posStr(u)} to ${posStr(target)} (walls, ore nodes, buildings, and units block movement)`;
      let steps = route.slice(0, RULES.units[u.kind].speed);
      // Don't step onto an occupied goal tile (e.g. moving "to" an enemy).
      while (steps.length && occupant(s, steps[steps.length - 1])) steps = steps.slice(0, -1);
      if (!steps.length) return `error: ${u.id} is blocked (walls, ore nodes, buildings, and units block movement)`;
      const from = { x: u.x, y: u.y };
      const end = steps[steps.length - 1];
      u.x = end.x;
      u.y = end.y;
      u.acted = true;
      log(s, p, `${u.id} moved ${posStr(from)} -> ${posStr(end)}`, [from, end]);
      return `ok: ${u.id} now at ${posStr(end)}${end.x === a.x && end.y === a.y ? "" : ` (heading for ${posStr(target)})`}`;
    }
    case "gather": {
      const u = myUnit(a.unit_id);
      if (!u) return `error: you have no unit ${a.unit_id}`;
      if (u.kind !== "worker") return `error: only workers gather`;
      if (u.acted) return `error: ${u.id} already acted this turn`;
      const node = adjacentOre(s.ore,u);
      if (!node) return `error: ${u.id} is not next to an ore node`;
      const got = Math.min(RULES.gatherAmount, node.amount);
      node.amount -= got;
      s.players[p].ore += got;
      u.acted = true;
      if (node.amount === 0) s.ore = s.ore.filter((o) => o !== node);
      log(s, p, `${u.id} gathered ${got} ore from ${node.id}`, [u]);
      return `ok: +${got} ore (you now have ${s.players[p].ore}; ${node.id} has ${node.amount} left)`;
    }
    case "build_barracks": {
      const u = myUnit(a.unit_id);
      if (!u) return `error: you have no unit ${a.unit_id}`;
      if (u.kind !== "worker") return `error: only workers build`;
      if (u.acted) return `error: ${u.id} already acted this turn`;
      const at = { x: a.x, y: a.y };
      if (!inBounds(at) || dist(u, at) !== 1) return `error: build site must be next to ${u.id}`;
      if (occupant(s, at)) return `error: ${posStr(at)} is not empty`;
      const cost = RULES.buildings.barracks.cost;
      if (s.players[p].ore < cost) return `error: barracks cost ${cost} ore, you have ${s.players[p].ore}`;
      s.players[p].ore -= cost;
      u.acted = true;
      const b = addBuilding(s, p, "barracks", at);
      log(s, p, `${u.id} built barracks ${b.id} at ${posStr(at)}`, [at]);
      return `ok: built ${b.id} at ${posStr(at)} (it can train next turn)`;
    }
    case "train": {
      const b = s.buildings.find((b) => b.id === a.building_id && b.owner === p);
      if (!b) return `error: you have no building ${a.building_id}`;
      const spec = RULES.units[a.unit_kind];
      if (!spec) return `error: unknown unit kind ${a.unit_kind}`;
      if (spec.trainedAt !== b.kind) return `error: ${a.unit_kind} is trained at a ${spec.trainedAt}, not a ${b.kind}`;
      if (b.acted) return `error: ${b.id} already trained this turn`;
      if (s.players[p].ore < spec.cost) return `error: ${a.unit_kind} costs ${spec.cost} ore, you have ${s.players[p].ore}`;
      const spot = findFreeAdjacent(s, b);
      if (!spot) return `error: no free tile next to ${b.id}`;
      s.players[p].ore -= spec.cost;
      b.acted = true;
      const u = addUnit(s, p, a.unit_kind, spot);
      log(s, p, `${b.id} trained ${u.kind} ${u.id} at ${posStr(spot)}`, [spot]);
      return `ok: trained ${u.id} at ${posStr(spot)} (it can act next turn)`;
    }
    case "attack": {
      const u = myUnit(a.unit_id);
      if (!u) return `error: you have no unit ${a.unit_id}`;
      if (u.acted) return `error: ${u.id} already acted this turn`;
      const tu = s.units.find((x) => x.id === a.target_id && x.owner !== p);
      const tb = s.buildings.find((x) => x.id === a.target_id && x.owner !== p);
      const t = tu ?? tb;
      if (!t) return `error: no enemy ${a.target_id} that you can see`;
      if (!visibleSet(s, p).has(`${t.x},${t.y}`)) return `error: no enemy ${a.target_id} that you can see`;
      if (dist(u, t) > 1) return `error: ${t.id} is not adjacent to ${u.id} (move next to it first)`;
      const dmg = RULES.units[u.kind].atk;
      t.hp -= dmg;
      u.acted = true;
      let text = `${u.id} hit ${t.id} for ${dmg}`;
      if (t.hp <= 0) {
        text += ` and destroyed it`;
        if (tu) s.units = s.units.filter((x) => x !== tu);
        if (tb) s.buildings = s.buildings.filter((x) => x !== tb);
        if (tb?.kind === "hq") {
          s.winner = p;
          s.winReason = `${p} destroyed the enemy HQ`;
        }
      } else text += ` (${t.hp} hp left)`;
      // Combat is always visible to both sides.
      s.events.push({ turn: s.turn, player: p, text, visibleTo: ["A", "B"] });
      return `ok: ${text}`;
    }
  }
}

export function scoreBreakdown(s: GameState, p: PlayerId) {
  const hq = s.buildings.find((b) => b.owner === p && b.kind === "hq");
  const units = s.units.filter((u) => u.owner === p).reduce((n, u) => n + RULES.units[u.kind].cost, 0);
  const barracks = s.buildings.filter((b) => b.owner === p && b.kind === "barracks").length * RULES.buildings.barracks.cost;
  const keep = (hq?.hp ?? 0) * 2;
  const ore = s.players[p].ore;
  return { keep, units, barracks, ore, total: keep + units + barracks + ore };
}

export function score(s: GameState, p: PlayerId): number {
  return scoreBreakdown(s,p).total;
}

/** Call after the last round. */
export function decideOnTime(s: GameState) {
  if (s.winner) return;
  const a = score(s, "A");
  const b = score(s, "B");
  s.winner = a === b ? "draw" : a > b ? "A" : "B";
  s.winReason = `turn limit reached; score A ${a} vs B ${b}`;
}

/** Deep copy for replays. */
export function snapshot(s: GameState) {
  return JSON.parse(JSON.stringify({ turn: s.turn, units: s.units, buildings: s.buildings, ore: s.ore, walls: s.walls, players: s.players }));
}
