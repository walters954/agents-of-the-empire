import type { Battle, Options } from "../../src/arena/match.ts";
import { post, type RoomView } from "../../src/arena/protocol.ts";
import type { PlayerId } from "../../src/rules.ts";
import { manual, bot, type Driver } from "./commander.ts";

export interface Session {
  mode: "solo" | "pass" | "online";
  options: Options;
  drivers: Record<PlayerId, Driver>;
  names: Record<PlayerId, string>;
  token?: string;
  room?: RoomView;
  battle?: Battle;
  needsOpponent?: boolean;
  reconnectModel?: boolean;
  createdAt: string;
  seed: number;
}
const tokens = new Map<string, string>();
export function seatKey(code: string) {
  try { return sessionStorage.getItem(`empire:seat:${code}`) || tokens.get(code); }
  catch { return tokens.get(code); }
}
export function saveKey(code: string, token: string) {
  tokens.set(code, token);
  try { sessionStorage.setItem(`empire:seat:${code}`, token); } catch { /* Memory only */ }
}

export async function updateRoom(code: string, token: string, version?: number, signal?: AbortSignal) {
  return post<RoomView | null>({ op: "state", code, version }, token, undefined, signal);
}

export function online(r: RoomView, token: string, own: Driver): Session {
  return {
    mode: "online", options: r.options, room: r, token, seed: Date.now() % 100000, createdAt: r.startedAt || new Date().toISOString(),
    drivers: { A: manual(), B: manual(), [r.seat]: own },
    names: { A: r.players.A.name, B: r.players.B?.name || "Waiting…" },
  };
}

// A browser refresh can recover the board. Never serialize an API key, an
// order, a plan or a model prompt. A restored model seat starts paused.
const localId = "empire:match:v1";
const resumeId = "empire:resume";
const safe = (d: Driver) => d.mode === "AI model" ? null : { mode: d.mode, level: d.level, strategy: d.strategy };
const commanderKey = (code: string) => `empire:commander:${code}`;

export function roomDriver(room: RoomView): Driver | null {
  try {
    const value = sessionStorage.getItem(commanderKey(room.code));
    if (value !== null) {
      const d = JSON.parse(value);
      if (d === null) return null;
      if (d.mode === "Built-in") return { ...bot(d.level), strategy: d.strategy };
      return manual();
    }
  } catch { /* New or unavailable storage */ }
  const control = room.players[room.seat]?.control;
  return control === "AI model" ? null : control === "Built-in" ? bot() : manual();
}

export function forgetRoom(code: string) {
  tokens.delete(code);
  try {
    sessionStorage.removeItem(`empire:seat:${code}`);
    sessionStorage.removeItem(commanderKey(code));
    if (resumeCode() === code) sessionStorage.removeItem(resumeId);
  } catch { /* Storage disabled */ }
}
export function saveSession(s: Session) {
  try {
    if (s.room) {
      sessionStorage.setItem(commanderKey(s.room.code), JSON.stringify(safe(s.drivers[s.room.seat])));
      if (!s.room.game.winner) sessionStorage.setItem(resumeId, s.room.code);
      else if (resumeCode() === s.room.code) sessionStorage.removeItem(resumeId);
    } else if (s.battle && !s.battle.game.winner) {
      sessionStorage.setItem(localId, JSON.stringify({
        mode: s.mode, options: s.options, battle: s.battle, createdAt: s.createdAt, seed: s.seed,
        names: s.names, drivers: { A: safe(s.drivers.A), B: s.needsOpponent ? null : safe(s.drivers.B) },
      }));
    } else sessionStorage.removeItem(localId);
  } catch { /* Quota exceeded or storage disabled */ }
}
export function resumeCode() {
  try { return sessionStorage.getItem(resumeId); } catch { return null; }
}
export function restore(): Session | null {
  try {
    const match = JSON.parse(sessionStorage.getItem(localId) || "null");
    if (!match || match.battle?.game?.winner) return null;
    const read = (p: PlayerId) => match.drivers[p] ? { ...manual(), ...match.drivers[p] } :
      p === "B" && match.mode === "solo" ? bot() : manual();
    return {
      ...match, drivers: { A: read("A"), B: read("B") },
      needsOpponent: match.mode === "solo" && !match.drivers.B,
      reconnectModel: !match.drivers.A || (match.mode === "pass" && !match.drivers.B),
    };
  } catch { return null; }
}
