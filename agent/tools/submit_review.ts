import { defineTool } from "eve/tools";
import { REVIEW_SCHEMA, submitReview } from "../../src/server/resident-mind.ts";
import { database, player } from "../lib/arena.ts";

export default defineTool({
  description: "Save your public profile, your reflection and your choice of commander. This ends the review.",
  inputSchema: REVIEW_SCHEMA,
  execute: (input, ctx) => submitReview(database(), player(ctx.session), input, Date.now()),
  endsTurn: true,
});
