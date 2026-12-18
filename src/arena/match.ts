// Shared, deterministic browser / private-room rules. The only source of
// truth for a turn is the sequence of legal actions applied by the sim.
import { MAP, RULES, type PlayerId } from "../rules.ts";
import {
  applyAction, decideOnTime, newGame, other, score, scoreBreakdown, snapshot, startTurn, visibleSet,
  type Action, type GameEvent, type GameState,
} from "../sim.ts";
import { buildView, renderObservation } from "../observe.ts";
import type { ActionLog } from "../commanders.ts";

const symmetric = (coords: [number, number][]) => coords.flatMap(([x, y]) => [{ x, y }, { x: 9 - x, y: 9 - y }]);

export const FIELDS = {
  valley: {
    name: "Crown Valley",
    hint: "Two rich mines in the center.",
    map: MAP,
  },
  pass: {
    name: "Iron Pass",
    hint: "A wall divides the field. Guard the gaps.",
    map: {
      ...MAP,
      walls: symmetric([[0, 5], [1, 5], [2, 5], [4, 5], [4, 4], [4, 2]]),
      ore: [...MAP.ore.slice(0, 4), ...symmetric([[3, 3], [1, 7]]).map(p => ({ ...p, amount: 22 }))],
    },
  },
  reach: {
    name: "Ember Reach",
    hint: "Short supply at home. Race for the flanks.",
    map: {
      ...MAP,
      walls: symmetric([[3, 3], [2, 7], [4, 2], [4, 6], [2, 4]]),
      ore: [...MAP.ore.slice(0, 4).map(p => ({ ...p, amount: 16 })),
        ...symmetric([[1, 5], [5, 2]]).map(p => ({ ...p, amount: 36 }))],
    },
  },
} satisfies Record<string, { name: string; hint: string; map: typeof MAP }>;

export const LIMITS = [15, 25, 40] as const;
export type Field = keyof typeof FIELDS;
export const FIELD_IDS = Object.keys(FIELDS) as Field[];
export const isField = (key:unknown):key is Field => typeof key==="string" && Object.hasOwn(FIELDS,key);
export interface Options { field: Field; rounds: number }
export interface Turn { actions: Action[]; ordered: boolean }
export interface Battle {
  options: Options;
  game: GameState;
  turns: Turn[];
}
export interface Position {
  game: GameState;
  index: number;
  options: Options;
  scores?: Record<PlayerId, number>;
  history?: Turn[];
}

export function parseOptions(input: unknown): Options | null {
  if (!object(input) || !isField(input.field) ||
      !LIMITS.some(n => n === input.rounds)) return null;
  return { field: input.field, rounds: input.rounds as number };
}

export function object(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

const id = (x: unknown): x is string => typeof x === "string" && /^[AB](?:[ws]|hq|bk)[1-9]\d{0,3}$/.test(x);
const coord = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0 && x < RULES.width;

/** Whitelist every persisted property. Never log or store a raw request. */
export function parseAction(x: unknown): Action | null {
  if (!object(x)) return null;
  const { type, unit_id, building_id, target_id, unit_kind } = x;
  if (type === "train" && id(building_id) && (unit_kind === "worker" || unit_kind === "soldier"))
    return { type, building_id, unit_kind };
  if (!id(unit_id)) return null;
  if (type === "gather") return { type, unit_id };
  if (type === "attack" && id(target_id)) return { type, unit_id, target_id };
  if ((type === "move" || type === "build_barracks") && coord(x.x) && coord(x.y))
    return { type, unit_id, x: x.x, y: x.y };
  return null;
}

export function parseTurn(x: unknown): Turn | null {
  if (!object(x) || !Array.isArray(x.actions) || x.actions.length > 48 ||
      (x.ordered !== undefined && typeof x.ordered !== "boolean")) return null;
  const actions = x.actions.map(parseAction);
  if (!actions.every((a): a is Action => a !== null)) return null;
  return { actions, ordered: x.ordered === true };
}

/** Distant waypoints are resolved in the commander's own view. Commit
 * only the tile reached this turn so unseen pieces farther down the path
 * can't silently reroute the move or invalidate a later action. */
export function resolvedAction(game: GameState, action: Action): Action {
  if (action.type !== "move") return action;
  const u = game.units.find(unit => unit.id === action.unit_id)!;
  return { ...action, x:u.x, y:u.y };
}

// AB / BA / AB. A round is complete after both sides have had their turn.
export const activeSide = (index: number): PlayerId => index % 4 === 0 || index % 4 === 3 ? "A" : "B";

export function begin(options: Options): Battle {
  const game = newGame(FIELDS[options.field].map);
  startTurn(game, "A");
  return { options, game, turns: [] };
}

/** Apply an entire turn to a draft. One blocked action doesn't cancel the rest. */
export function applyTurn(game: GameState, p: PlayerId, turn: Turn): ActionLog[] {
  if (game.winner) throw new Error("Match already finished.");
  if (turn.ordered) {
    if (game.players[p].cp < RULES.cpPerOrder) throw new Error("Out of command points.");
    game.players[p].cp -= RULES.cpPerOrder;
  }
  const logs: ActionLog[] = [];
  for (const a of turn.actions) {
    const { type: tool, ...input } = a;
    logs.push({ tool, input, result: applyAction(game, p, a) });
    if (game.winner) break;
  }
  return logs;
}

export function advance(b: Battle, turn: Turn): ActionLog[] {
  const p = activeSide(b.turns.length);
  const logs = applyTurn(b.game, p, turn);
  // Save only moves that happened. Failed guesses about enemies stay private.
  b.turns.push({ ordered: turn.ordered, actions: turn.actions.filter((_, i) => logs[i]?.result.startsWith("ok")) });
  const s = b.game;
  if (!s.winner && b.turns.length % 2 === 0) {
    if (s.turn === b.options.rounds) decideOnTime(s);
    else s.turn++;
  }
  if (!s.winner) startTurn(s, activeSide(b.turns.length));
  return logs;
}

export function resign(b: Battle, p: PlayerId) {
  if (b.game.winner) throw new Error("Match already finished.");
  b.game.winner = other(p);
  b.game.winReason = `${p} resigned`;
}

/** Visibility is enforced before serialization, including events and resources.
 * Terrain, mines and both keeps are public, as in the CLI's observation.
 * Only players themselves see their stockpile, orders and event visibility. */
export function fogged(s: GameState, p: PlayerId): GameState {
  const vis = visibleSet(s, p);
  const seen = (o: { x: number; y: number }) => vis.has(`${o.x},${o.y}`);
  const units = s.units.filter(seen);
  const buildings = s.buildings.filter(x => x.kind === "hq" || seen(x))
    .map(x => seen(x) ? x : { ...x, acted: false });
  const events: GameEvent[] = [];
  for (const e of s.events) {
    if (!e.visibleTo.includes(p)) continue;
    // Moving out of sight must not disclose the final tile.
    let text = e.text;
    if (e.player !== p && text.includes(" moved ")) {
      text = text.replace(/\((\d+),(\d+)\)/g, (point, x, y) => vis.has(`${x},${y}`) ? point : "fog");
    }
    events.push({ turn: e.turn, player: e.player, text, visibleTo: [p] });
  }
  const players = { ...s.players, [other(p)]: { ore: 0, cp: 0, plan: "" } };
  // Local previews can mint temporary ids without exposing the actual counter.
  const nextId = 1 + Math.max(0, ...[...units, ...buildings].map(u => Number(u.id.replace(/\D/g, ""))));
  return structuredClone({ ...s, units, buildings, events: events.slice(-60), players, nextId });
}

export function position(b: Battle, seat: PlayerId): Position {
  const { game, options, turns } = b;
  const common = { options, index: turns.length };
  if (!game.winner) return { ...common, game: fogged(game, seat) };
  return { ...common, game: structuredClone(game), history: turns, scores: { A: score(game, "A"), B: score(game, "B") } };
}

/** Use only committed turns. Their costs include troops and buildings lost
 * in combat, even after the event log has been trimmed. */
export function matchBreakdown(game: GameState, turns: readonly Turn[]) {
  const spent = { A: 0, B: 0 };
  const trained = { A: 0, B: 0 };
  for (const [index, turn] of turns.entries()) {
    const p = activeSide(index);
    for (const action of turn.actions) {
      if (action.type === "train") {
        spent[p] += RULES.units[action.unit_kind].cost;
        trained[p]++;
      }
      if (action.type === "build_barracks") spent[p] += RULES.buildings.barracks.cost;
    }
  }
  const side = (p: PlayerId) => {
    const points = scoreBreakdown(game, p);
    const surviving = game.units.filter(u => u.owner === p).length;
    const unitsLost = Math.max(0, MAP.workers[p].length + trained[p] - surviving);
    return { ...points, gathered: points.ore + spent[p] - RULES.startOre, unitsLost };
  };
  return { A: side("A"), B: side("B") };
}

/** A completed match is small enough to keep locally as moves. Expand only
 * when viewing, into the same format as a CLI replay. No model calls. */
export interface Archive {
  names: Record<PlayerId, string>;
  controllers: Record<PlayerId, string>;
  options: Options;
  turns: Turn[];
  winner: NonNullable<GameState["winner"]>;
  reason: string;
  createdAt: string;
}

export function replayOf(archive: Archive) {
  const b = begin(archive.options);
  const seen = { A: 0, B: 0 };
  const frames = archive.turns.map(turn => {
    const p = activeSide(b.turns.length);
    const v = buildView(b.game, p, seen[p], turn.ordered ? ["Private order"] : []);
    seen[p] = b.game.events.length;
    const observation = renderObservation(b.game, v, b.options.rounds);
    const actions = advance(b, turn);
    const state = snapshot(b.game);
    state.turn = v.turn;
    return { turn: v.turn, player: p, observation, record: { thoughts: [] as string[], actions }, state };
  });
  if (!frames.length) frames.push({
    turn: 1, player: "A", observation: "", record: { thoughts: [], actions: [] }, state: snapshot(b.game),
  });
  const seat = (p: PlayerId) => {
    const text = archive.controllers[p];
    return { type: text === "Manual" ? "human" : text === "AI model" ? "ai" : text === "Built-in" ? "computer" : "agent", text };
  };
  return {
    title: FIELDS[b.options.field].name, field: b.options.field, rules: RULES, createdAt: archive.createdAt, commanders: archive.names,
    prompts: { A: "", B: "" }, seats: { A: seat("A"), B: seat("B") }, maxTurns: b.options.rounds,
    winner: archive.winner, winReason: archive.reason, finished: true, frames,
    scores: { A: score(b.game, "A"), B: score(b.game, "B") },
  };
}
