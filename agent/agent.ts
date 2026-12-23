import { defineAgent } from "eve";
import { defineDynamic } from "eve/models";
import { residents } from "../src/arena/residents.ts";
import { overReview } from "../src/server/resident-mind.ts";
import { player } from "./lib/arena.ts";

// One agent, three players. The session decides which player it is, and the
// player decides the model. No sandbox and no built-in tools.
export default defineAgent({
  model: defineDynamic(ctx => ({ model: residents[player(ctx.session).player], reasoning: "low" })),
  defaultTools: false,
  limits: { sessionUsage: { limit: ({ total }) => overReview(total), onExceed: "fail" }, sessionTimeoutMs: 3_600_000 },
  // Sessions hold private strategies. Delete their content when they end.
  experimental: { workflow: { retention: 0 } },
});
