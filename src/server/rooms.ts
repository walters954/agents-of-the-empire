import { createHash, randomInt } from "node:crypto";
import { LIVE_WINDOW } from "../arena/league.ts";
import { advance, activeSide, begin, object, parseOptions, parseTurn, position, resign, type Battle } from "../arena/match.ts";
import { ApiError, CODE, CONTROLS, NAME, ROOM_LIFETIME, type RoomView, type Seat } from "../arena/protocol.ts";
import type { PlayerId } from "../rules.ts";
import type { Store } from "./store.ts";

interface Player extends Seat { digest: string }
interface Room {
  version: number;
  match: number;
  startedAt: string;
  expires: number;
  players: { A: Player; B: Player | null };
  battle: Battle;
  rematch: PlayerId[];
}

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const invite = () => Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("");
const roomPrefix = "arena/v1/rooms/";
const key = (code: string) => `${roomPrefix}${code}.json`;
export const hash = (x: string) => createHash("sha256").update(x).digest("hex");

// Once play starts, only a committed turn refreshes an unfinished room.
// Polls never save, and a rematch starts with an empty history.
export function activeRoom(path:string, value:unknown, now:number):boolean {
  if (!path.startsWith(roomPrefix)) return false;
  const room = value as Room;
  const updated = room.expires - ROOM_LIFETIME;
  return updated > now - LIVE_WINDOW && updated <= now && !!room.players.A && !!room.players.B &&
    room.battle.turns.length > 0 && room.battle.game.winner === null;
}

function player(data: unknown, digest: string): Player {
  const control = CONTROLS.find(c => object(data) && data.control === c);
  if (!control || control==="AI model") throw new ApiError(400, "Choose how to command your army.");
  if (!object(data) || typeof data.name !== "string" || !NAME.test(data.name.trim()))
    throw new ApiError(400, "Use a name with 1–22 letters, numbers, spaces or . _ ' -");
  return { name: data.name.trim(), control, digest };
}

const publicSeat = ({ name, control }: Player): Seat => ({ name, control });

function view(r: Room, code: string, seat: PlayerId): RoomView {
  const { version, match, expires, rematch, players } = r;
  return {
    version, match, expires, rematch, code, seat, startedAt: r.startedAt,
    players: { A: publicSeat(players.A), B: players.B && publicSeat(players.B) },
    ...position(r.battle, seat),
  };
}

export async function roomRequest(store: Store, d: Record<string, unknown>, auth: string | null): Promise<RoomView | null> {
  if (!auth || !/^Bearer [a-f0-9]{64}$/.test(auth)) throw new ApiError(401, "This seat needs its original browser tab.");
  const digest = hash(auth.slice(7));
  if (d.op === "create") {
    const options = parseOptions(d.options);
    if (!options) throw new ApiError(400, "Pick a map and a match length.");
    const room: Room = {
      version: 1, match: 1, startedAt: new Date().toISOString(), expires: Date.now() + ROOM_LIFETIME, rematch: [],
      players: { A: player(d.player, digest), B: null }, battle: begin(options),
    };
    for (let i = 0; i < 3; i++) {
      const code = invite();
      if (await store.save(key(code), room)) return view(room, code, "A");
    }
    throw new ApiError(503, "Couldn’t reserve a room. Please try again.");
  }

  const code = d.code;
  if (typeof code !== "string" || !CODE.test(code)) throw new ApiError(400, "Enter the eight characters of your room code.");
  const stored = await store.read<Room>(key(code), d.op !== "state");
  if (!stored || stored.value.expires < Date.now()) throw new ApiError(404, "Room not found. Check the code or ask for a new invite.");
  const r = stored.value;
  let seat: PlayerId | null = r.players.A.digest === digest ? "A" : r.players.B?.digest === digest ? "B" : null;
  let rejected = 0;
  if (d.op === "join") {
    if (seat) return view(r, code, seat);
    if (r.players.B || r.battle.game.winner) throw new ApiError(409, "This room is full or closed. Ask for another invite.");
    r.players.B = player(d.player, digest);
    seat = "B";
  } else {
    if (!seat) throw new ApiError(403, "This seat belongs to another player or tab.");
    if (d.op === "state") return d.version === r.version ? null : view(r, code, seat);
    if (d.version !== r.version) throw new ApiError(409, "The match changed. Refreshing your turn.");
    const battle = r.battle;
    if (d.op === "resign") {
      if (battle.game.winner) throw new ApiError(409, "The game has ended.");
      resign(battle, seat);
    } else if (d.op === "turn") {
      if (!r.players.B) throw new ApiError(409, "Waiting for a second player.");
      if (battle.game.winner || seat !== activeSide(battle.turns.length))
        throw new ApiError(409, "This turn is closed.");
      const turn = parseTurn(d.turn);
      if (!turn) throw new ApiError(400, "Invalid turn. Check the moves and try again.");
      if (turn.ordered && !battle.game.players[seat].cp) throw new ApiError(400, "No command points left.");
      if (d.control !== undefined && d.control !== r.players[seat]!.control)
        throw new ApiError(409, "Commander control is fixed for this battle.");
      const logs = advance(battle, turn);
      rejected = logs.filter(l => l.result.startsWith("error")).length;
      // Everything necessary for replay is in the move history.
      battle.game.events = battle.game.events.slice(-120);
    } else if (d.op === "rematch") {
      if (!battle.game.winner || !r.players.B) throw new ApiError(409, "Finish this game first.");
      if (!r.rematch.includes(seat)) r.rematch.push(seat);
      if (r.rematch.length === 2) {
        r.players = { A: r.players.B, B: r.players.A };
        seat = seat === "A" ? "B" : "A";
        r.battle = begin(battle.options);
        r.match++;
        r.startedAt = new Date().toISOString();
        r.rematch = [];
      }
    } else throw new ApiError(400, "Unknown room action.");
  }

  r.version++;
  r.expires = Date.now() + ROOM_LIFETIME;
  if (!await store.save(key(code), r, stored.etag)) throw new ApiError(409, "Another move landed first. Refreshing the match.");
  return { ...view(r, code, seat), rejected };
}
