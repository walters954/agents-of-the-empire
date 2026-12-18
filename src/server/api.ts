import { object } from "../arena/match.ts";
import { ApiError, type Capabilities } from "../arena/protocol.ts";
import { roomRequest } from "./rooms.ts";
import type { Store } from "./store.ts";

const MAX_BYTES = 96 * 1024;
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
export const send = (data: unknown, status = 200) => data === null ?
  new Response(null, { status: 204, headers }) : Response.json(data, { status, headers });

export async function payload(req: Request) {
  if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
    throw new ApiError(415, "Expected a JSON request.");
  if (!req.body) throw new ApiError(400, "Missing request body.");
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, text = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      throw new ApiError(413, "Request too large.");
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    const data = JSON.parse(text + decoder.decode());
    if (object(data)) return data;
  } catch { /* invalid */ }
  throw new ApiError(400, "Invalid request format.");
}

// Per-instance burst guard. No provider credentials are read from the server environment.
export function throttle() {
  const buckets = new Map<string, number>();
  let minute = 0;
  return (ip: string, op: unknown) => {
    const now = Math.floor(Date.now() / 60000);
    if (now !== minute) { buckets.clear(); minute = now; }
    const kind = op === "signup" || op==="start" || op==="register" || op==="challenge" || op==="loginOptions" || op==="registerOptions" ? "create" :
      op === "claimStart" || op === "claim" || op === "claimInfo" || op === "linkAgent" || op === "connect" ? "claim" :
      op === "think" || op === "respond" ? "model" : op === "create" || op === "join" || op === "model" ? op : "room";
    const k = `${ip}/${kind}`;
    const used = (buckets.get(k) || 0) + 1;
    buckets.set(k, used);
    if (used > ({ create: 10, join: 25, model: 30, claim:20, room: 180 }[kind]))
      throw new ApiError(429, "Too many requests. Try again in a minute.");
  };
}

export function createApi(store: Store | null, local = false) {
  const limit = throttle();
  const config: Capabilities = { rooms: !!store, local };
  return async function handle(req: Request, ip: string) {
    try {
      if (req.method === "GET") return send(config);
      if (req.method !== "POST") throw new ApiError(405, "Use POST.");
      const origin = req.headers.get("origin");
      if (origin && origin !== new URL(req.url).origin) throw new ApiError(403, "Open the game on this site.");
      const d = await payload(req);
      const auth = req.headers.get("authorization");
      limit(ip, d.op);
      if (d.op === "model" || d.provider!==undefined || d.key!==undefined) throw new ApiError(400,"Model keys are not accepted. Play with your own agent in the arena.");
      if (!store) throw new ApiError(503, "Room storage isn’t available. You can still play locally.");
      return send(await roomRequest(store, d, auth));
    } catch (error) {
      if (error instanceof ApiError) return send({ error: error.message }, error.status);
      // Never echo unexpected errors or private content.
      return send({ error: "Game service is temporarily unavailable. Please retry." }, 503);
    }
  };
}
