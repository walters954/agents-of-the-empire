import { defineTool } from "eve/tools";
import { readBattle } from "../../src/server/resident-mind.ts";
import { database, player } from "../lib/arena.ts";

export default defineTool({
  description: "Read every move of a finished battle you fought, by its id from your recent results. Moves are kept for 24 hours.",
  inputSchema: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
  execute: ({ id }, ctx) => readBattle(database(), player(ctx.session), id),
});
