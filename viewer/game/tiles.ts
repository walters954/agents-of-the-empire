import { RULES, type PlayerId } from "../../src/rules.ts";
import { dist, occupant, path, type Action, type Building, type GameState, type Pos, type Unit } from "../../src/sim.ts";
export type Piece = Unit | Building;
export const label = { worker: "Worker", soldier: "Soldier", hq: "HQ", barracks: "Barracks" };
export const maxHp = (u: Piece) => ({ ...RULES.units, ...RULES.buildings })[u.kind].hp;
export const keyOf = (p: Pos) => p.y*RULES.width + p.x;
export const cellName = (p: Pos) => String.fromCharCode(65+p.x) + (p.y+1);
export const pointOf = (k: number) => ({ x: k % RULES.width, y: Math.floor(k / RULES.width) });
export const pieces = (s: GameState) => [...s.units, ...s.buildings];
export const pieceAt = (s: GameState, k: number) => pieces(s).find(u => keyOf(u) === k);
export const info = (u: Piece) => `${label[u.kind]} · ${u.hp}/${maxHp(u)} HP`;
export const readyUnits = (s: GameState, p: PlayerId) => s.units.filter(u => u.owner === p && !u.acted);
export const canGather = (s: GameState, u: Piece) => u.kind === "worker" && s.ore.find(o => dist(u,o)<=1 && o.amount>0);

export function targets(s: GameState, p: PlayerId, selected: Piece | undefined, building = false) {
  const map = new Map<number,Action>();
  if (!selected || selected.owner !== p || selected.acted ||
      (selected.kind !== "worker" && selected.kind !== "soldier")) return map;
  const unit_id = selected.id;
  const node = canGather(s,selected);
  const speed = RULES.units[selected.kind].speed;
  for (let y = Math.max(0,selected.y-speed); y <= Math.min(9,selected.y+speed); y++) {
    for (let x = Math.max(0,selected.x-speed); x <= Math.min(9,selected.x+speed); x++) {
      const at = { x,y }, k = keyOf(at);
      const adjacent = dist(at, selected) === 1;
      if (building) {
        if (adjacent && !occupant(s,at) && s.players[p].ore >= RULES.buildings.barracks.cost && selected.kind === "worker")
          map.set(k, { type: "build_barracks", unit_id, x,y });
        continue;
      }
      if (node && keyOf(node) === k) map.set(k,{ type: "gather", unit_id });
      else if (!occupant(s,at)) {
        const way = path(s,selected,at);
        if (way && way.length <= speed && keyOf(way.at(-1)!) === k) map.set(k, { type: "move", unit_id, x,y });
      } else if (adjacent) {
        const foe = pieceAt(s,k);
        if (foe && foe.owner !== p) map.set(k, { type: "attack", unit_id, target_id: foe.id });
      }
    }
  }
  return map;
}

export function actionTitle(a: Action) {
  switch (a.type) {
    case "train": return "Train " + a.unit_kind;
    case "build_barracks": return "Build barracks";
    case "gather": return "Gather ore";
    case "attack": return "Attack";
    case "move": return "Move";
  }
}
