import type { Pool } from "pg";
import { mind } from "../../src/server/resident-mind.ts";
import { PgStore } from "../../src/server/postgres.ts";
import { gameStore } from "../../src/server/runtime.ts";

type Session={auth:{initiator:{attributes:Readonly<Record<string,unknown>>}|null}};
/** The player this session belongs to, as checked when the session was created. */
export function player(session:Session) {
  const who=mind(session.auth.initiator?.attributes);
  if (!who) throw new Error("No player for this session.");
  return who;
}
export function database():Pool {
  if (!(gameStore instanceof PgStore)) throw new Error("Arena storage is offline.");
  return gameStore.pool;
}
