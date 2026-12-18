import { begin, advance, activeSide, position, replayOf, FIELDS, type Archive } from "../../src/arena/match.ts";
import { CpuCommander } from "../../src/cpu.ts";
import { propose } from "../../src/arena/commander.ts";

const ARCHIVES = "empire:replays:v1";
export const sampleId = "sample";
export function recent(): Archive[] {
  try {
    const data = JSON.parse(localStorage.getItem(ARCHIVES) || "[]");
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}

export function remember(a: Archive): boolean {
  try {
    const older = recent().filter(b => b.createdAt !== a.createdAt).slice(0, 11);
    localStorage.setItem(ARCHIVES, JSON.stringify([a, ...older]));
    return true;
  } catch { return false; }
}

export const archiveLink = (id: string) => `/viewer/replays.html#match=${encodeURIComponent(id)}`;

async function sample() {
  const battle = begin({ field: "valley", rounds: 25 });
  const bots = {
    A: new CpuCommander({ name: "Azure Guard", prompt: "", backend: "cpu", level: "hard", seed: 42 }),
    B: new CpuCommander({ name: "Ember Legion", prompt: "", backend: "cpu", level: "medium", seed: 73 }),
  };
  const decisions: string[] = [];
  while (!battle.game.winner) {
    const p = activeSide(battle.turns.length);
    const next = await propose(bots[p], position(battle, p));
    decisions.push(next.thoughts);
    advance(battle, { actions: next.actions, ordered: false });
  }
  const replay = replayOf({
    options: battle.options, names: { A: "Azure Guard", B: "Ember Legion" }, controllers: { A: "Hard", B: "Medium" },
    winner: battle.game.winner, reason: battle.game.winReason!, createdAt: "", turns: battle.turns,
  });
  replay.frames.forEach((f, i) => f.record.thoughts.push(decisions[i]));
  replay.seats.A.type = replay.seats.B.type = "computer";
  return replay;
}

export function browserList() {
  const saved = recent().filter(a => a?.options && Object.hasOwn(FIELDS,a.options.field)).map(a => ({
    file: `browser/${a.createdAt}`, title: FIELDS[a.options.field].name, commanders: a.names, finished: true,
    createdAt: a.createdAt, winner: a.winner,
  }));
  return [...saved, { file: sampleId, title: "Demo battle", commanders: { A: "Azure Guard", B: "Ember Legion" }, finished: true, createdAt: "" }];
}

export async function browserReplay(id: string) {
  if (id === sampleId) return sample();
  const a = recent().find(x => `browser/${x.createdAt}` === id);
  return a ? replayOf(a) : null;
}
