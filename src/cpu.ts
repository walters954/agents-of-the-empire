// Rule-based computer players: the game's built-in opponents, like the CPU in a normal strategy game.
// No model calls. They get exactly what an AI commander gets (the fogged view and the same tools),
// so a match against them is a fair test of an AI commander.
//
// Three levels:
//   easy    three workers, sends soldiers in pairs, trains slowly and slips up now and then
//   medium  four workers, one barracks, attacks once it has a group of three
//   hard    attacks in pairs, times charges around the initiative swap,
//           spreads workers over safe ore and defends the HQ
//
// Small choices (ties, which build site to try) use a seeded random number, so different seeds
// give different games while any one match still replays exactly.

import { RULES } from "./rules.ts";
import { dist, type Pos, type Unit, type Building } from "./sim.ts";
import type { Commander, CommanderConfig, TurnContext, TurnRecord } from "./commanders.ts";

export type CpuLevel = "easy" | "medium" | "hard";

export const CPU_LEVELS: Record<CpuLevel, { title: string; summary: string }> = {
  easy: { title: "Easy", summary: "Three workers, sends soldiers in pairs, trains slowly and slips up now and then." },
  medium: { title: "Medium", summary: "Four workers, one barracks, attacks once it has a group of three." },
  hard: { title: "Hard", summary: "Opens with a pair of soldiers, plans for consecutive turns, spreads workers over safe ore and guards the HQ." },
};

interface Tuning {
  workers: number;
  barracks: number;
  /** Ore needed before the first barracks. */
  barracksAt: number;
  /** Fixed attack group size, or 0 to attack when it outnumbers what it can see. */
  attackWith: number;
  /** Chance per worker per turn of doing nothing (easy only). */
  slip: number;
  focusFire: boolean;
  defendHq: boolean;
  spreadWorkers: boolean;
}

const TUNING: Record<CpuLevel, Tuning> = {
  easy: { workers: 3, barracks: 1, barracksAt: 15, attackWith: 2, slip: 0.15, focusFire: false, defendHq: false, spreadWorkers: false },
  medium: { workers: 4, barracks: 1, barracksAt: 15, attackWith: 3, slip: 0, focusFire: true, defendHq: false, spreadWorkers: false },
  hard: { workers: 4, barracks: 2, barracksAt: 15, attackWith: 2, slip: 0, focusFire: true, defendHq: true, spreadWorkers: true },
};

/** Small seeded random number generator (mulberry32). */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NEIGHBORS: [number, number][] = [[1, 1], [1, 0], [0, 1], [-1, 1], [1, -1], [-1, 0], [0, -1], [-1, -1]];
const KIND_PRIORITY: Record<string, number> = { soldier: 0, worker: 1, barracks: 2, hq: 3 };

export class CpuCommander implements Commander {
  label: string;
  private level: CpuLevel;
  /** Once an attack starts it keeps going until the army is down to one soldier. */
  private committed = false;
  /** The player's last order. It stands until they send a new one. */
  private standingOrder = "";

  constructor(private cfg: CommanderConfig) {
    this.level = cfg.level ?? "medium";
    if (!Object.hasOwn(TUNING,this.level)) throw new Error(`Unknown computer level "${this.level}". Pick easy, medium or hard.`);
    this.label = `${cfg.name} [cpu:${this.level}]`;
  }

  async takeTurn(ctx: TurnContext): Promise<TurnRecord> {
    const v = ctx.view;
    const t = { ...TUNING[this.level] };
    // The free commander follows the same doctrines as the prompt presets.
    // Its behaviour is explicit. It never pretends to interpret free text.
    switch (this.cfg.preset) {
      case "reckless": Object.assign(t, { workers: 2, attackWith: 1, barracks: 1 }); break;
      case "cautious": Object.assign(t, { defendHq: true, attackWith: 4 }); break;
      case "economist": Object.assign(t, { workers: 5, attackWith: 5, barracks: 2 }); break;
      case "flanker": Object.assign(t, { attackWith: 2, focusFire: true }); break;
    }
    const rand = seeded((this.cfg.seed ?? 0) * 7919 + v.turn * 31 + (v.player === "A" ? 0 : 1));
    const rec: TurnRecord = { thoughts: [], actions: [] };
    /** Runs a tool and logs it. With `quiet`, a failed try is left out of the log (used when probing build sites). */
    let over = false;
    const act = (tool: string, input: Record<string, unknown>, quiet = false) => {
      if (over) return false;
      const result = ctx.act(tool, input);
      if (result.includes("the game is over")) {
        over = true;
        return false;
      }
      if (!(quiet && result.startsWith("error"))) rec.actions.push({ tool, input, result });
      return result.startsWith("ok");
    };
    /** Moves toward a goal. If the goal tile can't be reached (taken, or walled in), tries the tiles around it. */
    const moveToward = (u: { id: string; x: number; y: number }, goal: Pos) => {
      if (dist(goal, u) === 0) return;
      if (act("move", { unit_id: u.id, x: goal.x, y: goal.y }, true)) return;
      const around = NEIGHBORS.map(([dx, dy]) => ({ x: goal.x + dx, y: goal.y + dy }))
        .filter((p) => p.x >= 0 && p.y >= 0 && p.x < RULES.width && p.y < RULES.height && dist(p, u) > 0)
        .sort((a, b) => dist(a, u) - dist(b, u));
      for (const p of around) if (act("move", { unit_id: u.id, x: p.x, y: p.y }, true)) return;
    };

    const workers = v.myUnits.filter((u) => u.kind === "worker" && !u.acted);
    const allWorkers = v.myUnits.filter((u) => u.kind === "worker");
    const soldiers = v.myUnits.filter((u) => u.kind === "soldier" && !u.acted);
    const allSoldiers = v.myUnits.filter((u) => u.kind === "soldier");
    const hq = v.myBuildings.find((b) => b.kind === "hq");
    const barracks = v.myBuildings.filter((b) => b.kind === "barracks");
    const enemies: (Unit | Building)[] = [...v.enemyUnits, ...v.enemyBuildings];
    const enemySoldiers = v.enemyUnits.filter((u) => u.kind === "soldier");
    const offset = v.player === "B" ? 1 : 0;
    const center: Pos = { x: Math.floor(RULES.width / 2)-offset, y: Math.floor(RULES.height / 2)-offset };
    let ore = v.ore;

    // Human orders: the computer follows the simple ones, and keeps following the last one it got.
    if (v.orders.length) this.standingOrder = v.orders[0] === "auto" ? "" : v.orders.join(" ").toLowerCase();
    const order = this.standingOrder;
    const orderAttack = /attack|rush|all in|charge|push/.test(order);
    const orderHold = /hold|defend|guard|back/.test(order) && !orderAttack;

    // --- Economy -------------------------------------------------------------
    const used = new Set<string>();
    if (barracks.length < t.barracks && workers.length && ore >= (barracks.length ? 25 : t.barracksAt) && (barracks.length === 0 || allWorkers.length >= t.workers)) {
      // Build toward the middle of the map, trying the closest sites first.
      const builder = [...workers].sort((a, b) => dist(a, center) - dist(b, center))[0];
      const sites = NEIGHBORS.map(([dx, dy]) => ({ x: builder.x + dx, y: builder.y + dy }))
        .map((p) => ({ p, d: dist(p, center) + rand() * 0.5 }))
        .sort((a, b) => a.d - b.d);
      for (const { p } of sites) {
        if (act("build_barracks", { unit_id: builder.id, x: p.x, y: p.y }, true)) {
          ore -= RULES.buildings.barracks.cost;
          used.add(builder.id);
          break;
        }
      }
    }
    if (hq && allWorkers.length < t.workers && ore >= RULES.units.worker.cost) {
      if (act("train", { building_id: hq.id, unit_kind: "worker" }, true)) ore -= RULES.units.worker.cost;
    }
    const trainSoldiers = this.level !== "easy" || v.turn % 2 === 0; // easy only trains every other turn
    for (const b of barracks) {
      if (trainSoldiers && ore >= RULES.units.soldier.cost && act("train", { building_id: b.id, unit_kind: "soldier" }, true)) ore -= RULES.units.soldier.cost;
    }

    // --- Workers: gather, spread over the ore on hard ---------------------------
    const nodes = v.oreNodes.filter((o) => o.amount > 0);
    const assigned = new Map<string, number>();
    for (const w of workers) {
      if (used.has(w.id)) continue;
      if (t.slip && rand() < t.slip) continue;
      const adjacentEnemy = enemies.find((e) => e.hp > 0 && dist(e, w) <= 1 && e.owner !== v.player);
      if (t.defendHq && hq && adjacentEnemy && "acted" in adjacentEnemy && dist(adjacentEnemy, hq) <= 3 && act("attack", { unit_id: w.id, target_id: adjacentEnemy.id }, true)) continue;
      if (!nodes.length) {
        // Ore is gone: workers join the fight.
        if (adjacentEnemy) act("attack", { unit_id: w.id, target_id: adjacentEnemy.id });
        else moveToward(w, v.enemyHqLastKnown);
        continue;
      }
      // Use one tie-break per node. Drawing random numbers in a sort
      // comparator produces engine-dependent results.
      const ranked = nodes.map(node => {
        const crowd = t.spreadWorkers ? (assigned.get(node.id) ?? 0) * 2 : 0;
        const exposed = t.spreadWorkers && hq && dist(node, hq) > 4 ? 4 : 0;
        return { node, rank: dist(node,w) + crowd + exposed + rand() * .5 };
      }).sort((a,b)=>a.rank-b.rank).map(n=>n.node);
      const node = ranked[0];
      assigned.set(node.id, (assigned.get(node.id) ?? 0) + 1);
      // The view can show ore that has just run out, so if gathering fails, head for the next node.
      const canMineHere = dist(node,w) <= 1 || (t.spreadWorkers && nodes.some(n=>dist(n,w)<=1));
      if (canMineHere && act("gather", { unit_id: w.id }, true)) continue;
      moveToward(w, ranked.find((n) => dist(n, w) > 1) ?? node);
    }

    // --- Soldiers ---------------------------------------------------------------
    const hpLeft = new Map(enemies.map((e) => [e.id, e.hp]));
    const dmg = RULES.units.soldier.atk;
    const threats = hq ? v.enemyUnits.filter((e) => dist(e, hq) <= 3) : [];
    const groupSize = t.attackWith || Math.min(4, Math.max(3, enemySoldiers.length + 1));
    const lateGame = v.turn > (ctx.maxTurns ?? RULES.maxTurns) * 0.6;
    if (allSoldiers.length >= groupSize || (this.level === "hard" && lateGame && allSoldiers.length >= 2)) this.committed = true;
    if (allSoldiers.length <= 1 && allSoldiers.length < groupSize) this.committed = false;
    const attacking = orderAttack || (!orderHold && this.committed);
    const rally: Pos = hq ? { x: Math.round((hq.x + center.x) / 2), y: Math.round((hq.y + center.y) / 2) } : center;
    let decision = "";

    for (const s of soldiers) {
      const adjacent = enemies.filter((e) => dist(e, s) <= 1 && (hpLeft.get(e.id) ?? 0) > 0);
      if (adjacent.length) {
        const target = t.focusFire
          ? adjacent.sort(
              (a, b) =>
                Number((hpLeft.get(b.id) ?? 0) <= dmg) - Number((hpLeft.get(a.id) ?? 0) <= dmg) || // a kill this turn first
                (b.kind === "hq" ? 1 : 0) - (a.kind === "hq" ? 1 : 0) || // then the HQ if it's in reach
                KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind] ||
                (hpLeft.get(a.id) ?? 0) - (hpLeft.get(b.id) ?? 0),
            )[0]
          : adjacent[0];
        if (act("attack", { unit_id: s.id, target_id: target.id })) hpLeft.set(target.id, (hpLeft.get(target.id) ?? 0) - dmg);
        continue;
      }
      let goal: Pos;
      if ((t.defendHq || orderHold) && threats.length) {
        // Every soldier goes for the same raider (the one closest to the HQ), so they fight together.
        goal = threats.sort((a, b) => dist(a, hq!) - dist(b, hq!))[0];
        decision = `defending the HQ from ${threats.length} enemy unit${threats.length > 1 ? "s" : ""}`;
      } else if (attacking && this.cfg.preset === "flanker" && !orderAttack) {
        const raiderTarget = v.enemyUnits.filter(u => u.kind === "worker" && (hpLeft.get(u.id) ?? 0) > 0)
          .sort((a, b) => dist(a, s) - dist(b, s))[0];
        const wayPoint = { x: v.enemyHqLastKnown.x, y: hq?.y ?? s.y };
        goal = raiderTarget ?? (Math.abs(s.x - wayPoint.x) > 1 ? wayPoint : v.enemyHqLastKnown);
        decision ||= "raiding the flank to cut off ore";
      } else if (attacking && this.cfg.preset === "cautious" && !orderAttack && hq && allSoldiers.indexOf(s) < 2) {
        goal = hq;
        decision ||= "keeping a guard at the HQ";
      } else if (attacking) {
        const live = enemies.filter((e) => (hpLeft.get(e.id) ?? 0) > 0);
        goal = live.sort((a, b) => dist(a, s) - dist(b, s))[0] ?? v.enemyHqLastKnown;
        decision ||= orderAttack ? "attacking on the player's order" : `attacking with ${allSoldiers.length} soldiers`;
      } else if (orderHold && hq) {
        goal = hq;
        decision ||= "holding near the HQ on the player's order";
      } else {
        goal = rally;
        decision ||= `gathering soldiers (${allSoldiers.length} of ${groupSize}) before attacking`;
      }
      const waiting = goal === rally || goal === hq;
      if (waiting && dist(goal, s) <= 1) continue; // already there: hold position
      // Moving first means the opponent acts twice before we respond.
      // Stay outside melee until the initiative flips, unless ordered in.
      const goesFirst = (v.turn % 2 === 1) === (v.player === "A");
      if (this.level === "hard" && !orderAttack && !waiting && goesFirst &&
          enemySoldiers.some(e => e.hp > 0 && dist(s, e) <= 3)) continue;
      moveToward(s, goal);
    }

    const title = CPU_LEVELS[this.level].title;
    rec.thoughts.push(
      `${title} computer: ${allWorkers.length} workers, ${allSoldiers.length} soldiers, ${v.ore} ore, ${enemySoldiers.length} enemy soldiers in sight.` +
        (decision ? ` Now ${decision}.` : "") +
        (v.orders.length ? ` Order received: "${v.orders.join("; ")}".` : this.standingOrder ? ` Still following: "${this.standingOrder}".` : ""),
    );
    act("set_plan", { plan: `${title} computer: ${t.workers} workers, ${t.barracks} barracks, attack with ${t.attackWith || "a bigger army"}.` });
    act("end_turn", {});
    return rec;
  }
}
