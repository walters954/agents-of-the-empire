import type { Commander } from "../commanders.ts";
import { applyAction, type Action } from "../sim.ts";
import { buildView, renderObservation } from "../observe.ts";
import { activeSide, parseAction, resolvedAction, type Position } from "./match.ts";

export interface Proposal {
  actions: Action[];
  plan: string;
  thoughts: string;
  rejected: number;
  sharedRemaining?: number;
}

/** Run a local commander on its own fogged position, then send only the
 * proposed moves. Neither the CLI process nor its key runs on the host. */
export async function propose(commander: Commander, pos: Position, plan = "", order = ""): Promise<Proposal> {
  const s = structuredClone(pos.game);
  const p = activeSide(pos.index);
  const actions: Action[] = [];
  s.players[p].plan = plan;
  if (order) s.players[p].cp--;
  const view = buildView(s, p, Math.max(0, s.events.length - 18), order ? [order] : []);
  const rec = await commander.takeTurn({
    observation: renderObservation(s, view, pos.options.rounds),
    view, walls: s.walls, maxTurns: pos.options.rounds,
    act(tool, input) {
      if (tool === "set_plan") {
        plan = String(input.plan ?? "").slice(0, 300);
        return "ok: plan saved";
      }
      if (tool === "end_turn") return "ok: turn ended";
      const move = parseAction({ ...input, type: tool });
      if (!move) return "error: invalid action";
      const result = applyAction(s, p, move);
      if (result.startsWith("ok")) actions.push(resolvedAction(s,move));
      return result;
    },
  });
  if (rec.error) throw new Error(rec.error);
  return { actions, plan, thoughts: rec.thoughts.join(" ").slice(0, 480),
    rejected: rec.actions.filter(a => a.result.startsWith("error")).length };
}
