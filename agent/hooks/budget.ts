import { usage } from "eve/events";
import { defineHook } from "eve/hooks";
import { endReview } from "../../src/server/resident-mind.ts";
import { database, player } from "../lib/arena.ts";

export default defineHook({
  events: {
    async "turn.settled"(event, ctx) {
      try {
        const line = await endReview(database(), player(ctx.session), usage(ctx.view).total, Date.now());
        console.log(JSON.stringify({ ...line, session: ctx.session.id, turn: event.data.outcome }));
      } catch (error) {
        console.error(JSON.stringify({ event: "review-settle-failed", code: String((error as { code?: string }).code ?? "unknown") }));
      }
      ctx.end();
    },
  },
});
