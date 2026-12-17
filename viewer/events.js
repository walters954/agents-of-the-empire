// The match story: turns a replay into events (for the battle log, highlights and announcer) and stats
// (for the end screen). No DOM here, so tests can run it in Node.
//
// An event: { frame, round, player, kind, text, level, at }
//   level 1 = routine (training, gathering), 2 = notable (a kill, a new building, an edict), 3 = key moment
//   (first contact, first blood, a building lost, the HQ under attack, the end). Key moments are the highlights.

const UNIT = { worker: "worker", soldier: "soldier" };
const BUILDING = { hq: "HQ", barracks: "barracks" };
const other = (p) => (p === "A" ? "B" : "A");

/** Short display name for a side: "Claude" from "Claude [claude-cli:sonnet]". */
export function sideName(replay, p) {
  return String(replay.commanders?.[p] ?? p).replace(/ \[.*\]$/, "");
}

/** Orders the human sent, read from the observation. */
export function ordersIn(obs = "") {
  const at = obs.indexOf("ORDERS FROM YOUR HUMAN PLAYER");
  if (at < 0) return [];
  return obs.slice(at).split("\n").slice(1).map((l) => l.match(/^- "(.*)"$/)?.[1]).filter(Boolean);
}

function sees(state, p, rules) {
  const r = rules?.visionRadius ?? 3, vis = new Set();
  for (const e of [...state.units, ...state.buildings].filter((x) => x.owner === p))
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) vis.add(`${e.x + dx},${e.y + dy}`);
  return vis;
}

/** Every event in the match, in order. */
export function matchEvents(replay) {
  const events = [];
  const add = (frame, player, kind, text, level, at) => events.push({ frame, round: replay.frames[frame].turn, player, kind, text, level, at: at ?? null });
  const name = (p) => sideName(replay, p);
  let contact = false, firstBlood = false;
  const hqHit = { A: false, B: false };
  let lead = null;

  replay.frames.forEach((f, k) => {
    const before = k > 0 ? replay.frames[k - 1].state : null;
    const st = f.state, p = f.player, foe = other(p);
    if (k === 0) add(0, p, "start", `${name("A")} and ${name("B")} take the field.`, 2);

    for (const o of ordersIn(f.observation)) add(k, p, "order", `${name(p)}'s player orders: "${o}"`, 2);

    for (const a of f.record.actions) {
      if (!a.result.startsWith("ok")) continue;
      if (a.tool === "build_barracks") add(k, p, "build", `${name(p)} raises a barracks.`, 2, { x: a.input.x, y: a.input.y });
      if (a.tool === "train") add(k, p, "train", `${name(p)} trains a ${UNIT[a.input.unit_kind] ?? a.input.unit_kind}.`, 1);
    }

    if (before) {
      const was = new Map([...before.units, ...before.buildings].map((x) => [x.id, x]));
      const now = new Map([...st.units, ...st.buildings].map((x) => [x.id, x]));
      // Losses this turn.
      for (const [id, x] of was) {
        if (now.has(id)) continue;
        const isBuilding = x.kind in BUILDING;
        const what = isBuilding ? BUILDING[x.kind] : UNIT[x.kind] ?? x.kind;
        if (!firstBlood && !isBuilding) {
          firstBlood = true;
          add(k, p, "firstblood", `First blood! ${name(p)} takes down ${name(x.owner)}'s ${what}.`, 3, x);
        } else if (isBuilding) add(k, p, "destroyed", `${name(p)} destroys ${name(x.owner)}'s ${what}!`, 3, x);
        else add(k, p, "kill", `${name(p)} takes down ${name(x.owner)}'s ${what}.`, 2, x);
      }
      // The HQ under attack for the first time.
      const hq = st.buildings.find((b) => b.owner === foe && b.kind === "hq");
      const hqBefore = before.buildings.find((b) => b.owner === foe && b.kind === "hq");
      if (hq && hqBefore && hq.hp < hqBefore.hp && !hqHit[foe]) {
        hqHit[foe] = true;
        add(k, p, "hqattack", `${name(foe)}'s HQ is under attack!`, 3, hq);
      }
    }

    // First contact: the first turn either side can see an enemy unit.
    if (!contact) {
      for (const side of ["A", "B"]) {
        const vis = sees(st, side, replay.rules);
        const spotted = st.units.find((u) => u.owner === other(side) && vis.has(`${u.x},${u.y}`));
        if (spotted) {
          contact = true;
          add(k, side, "contact", `First contact: ${name(side)} spots ${name(other(side))}'s forces.`, 3, spotted);
          break;
        }
      }
    }

    // Army lead changes (soldiers only, by two or more).
    const army = (s) => st.units.filter((u) => u.owner === s && u.kind === "soldier").length;
    const diff = army("A") - army("B");
    const leader = diff >= 2 ? "A" : diff <= -2 ? "B" : lead;
    if (leader && leader !== lead) {
      if (lead) add(k, leader, "lead", `${name(leader)} now has the bigger army (${army(leader)} soldiers to ${army(other(leader))}).`, 2);
      lead = leader;
    }
  });

  if (replay.finished !== false && replay.winner && replay.frames.length) {
    const k = replay.frames.length - 1;
    const text = replay.winner === "draw" ? `It's a draw (${replay.winReason}).` : `${name(replay.winner)} wins: ${replay.winReason}.`;
    add(k, replay.winner === "draw" ? "A" : replay.winner, "end", text, 3);
  }
  return events;
}

/** End-of-match numbers for each side. */
export function matchStats(replay) {
  const blank = () => ({ trained: { worker: 0, soldier: 0 }, built: 0, gathered: 0, kills: 0, losses: 0, buildingsDestroyed: 0, damage: 0, orders: 0, rejected: 0, peakArmy: 0, turns: 0, cost: null });
  const s = { A: blank(), B: blank() };
  const killsBy = new Map();
  replay.frames.forEach((f, k) => {
    const me = s[f.player], foe = s[other(f.player)];
    me.turns++;
    me.orders += ordersIn(f.observation).length;
    const before = k > 0 ? replay.frames[k - 1].state : null;
    const hpBefore = new Map(before ? [...before.units, ...before.buildings].map((x) => [x.id, x.hp]) : []);
    const hpNow = new Map([...f.state.units, ...f.state.buildings].map((x) => [x.id, x.hp]));
    for (const a of f.record.actions) {
      if (a.result.startsWith("error")) { if (!a.result.includes("game is over")) me.rejected++; continue; }
      if (a.tool === "train" && a.result.startsWith("ok")) me.trained[a.input.unit_kind] = (me.trained[a.input.unit_kind] ?? 0) + 1;
      if (a.tool === "build_barracks" && a.result.startsWith("ok")) me.built++;
      const got = a.tool === "gather" && a.result.match(/\+(\d+) ore/);
      if (got) me.gathered += Number(got[1]);
      if (a.tool === "attack" && a.result.startsWith("ok") && a.result.includes("destroyed it")) killsBy.set(a.input.unit_id, (killsBy.get(a.input.unit_id) ?? 0) + 1);
    }
    if (before) {
      for (const [id, hp] of hpBefore) {
        const x = [...before.units, ...before.buildings].find((y) => y.id === id);
        if (x.owner === f.player) continue;
        const after = hpNow.get(id) ?? 0;
        if (after < hp) me.damage += hp - after;
        if (!hpNow.has(id)) {
          if (x.kind in BUILDING) me.buildingsDestroyed++;
          else { me.kills++; foe.losses++; }
        }
      }
    }
    for (const p of ["A", "B"]) s[p].peakArmy = Math.max(s[p].peakArmy, f.state.units.filter((u) => u.owner === p && u.kind === "soldier").length);
  });
  for (const p of ["A", "B"]) s[p].cost = replay.usage?.[p]?.costUsd ?? null;
  // The unit with the most kills, if any unit made more than one.
  const [mvpId, mvpKills] = [...killsBy].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  const mvp = mvpId && mvpKills > 1 ? { id: mvpId, owner: mvpId[0], kills: mvpKills, kind: mvpId[1] === "w" ? "worker" : "soldier" } : null;
  return { sides: s, mvp, rounds: replay.frames.at(-1)?.turn ?? 0 };
}
