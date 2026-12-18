import { type PlayerId } from "../../src/rules.ts";
import { replayOf, type Archive } from "../../src/arena/match.ts";
import { matchStats } from "../events.js";
import { archiveLink, sharePanel } from "./archive.ts";
import { $, dialog, esc, modal } from "./ui.ts";
import { icon } from "./icons.ts";
import { portrait } from "./lobby.ts";
import type { Session } from "./session.ts";

export function showResults(s: Session, a: Archive, me: PlayerId, saved: boolean, rematch: () => void) {
  const replay = replayOf(a);
  const { sides } = matchStats(replay);
  const { winner, names } = a;
  const voted = s.room?.rematch.includes(me);
  const invited = s.room?.rematch.length && !voted;
  const result = winner === "draw" ? "Draw" : s.mode === "pass" ? `${names[winner]} wins` : winner === me ? "Victory" : "Defeat";
  const reason = a.reason.includes("resigned") ? `${names[a.reason.startsWith("A") ? "A" : "B"]} resigned.` :
    a.reason.includes("destroyed") ? `${names[winner === "A" ? "B" : "A"]} lost their HQ.` : `Decided on score after ${s.options.rounds} rounds.`;
  const top = (p: PlayerId) => `<div class="final-team ${p}">${portrait(p)}<h3>${esc(names[p])}</h3><strong>${replay.scores[p]}</strong></div>`;
  const row = (text: string, x: number, y: number) => `<div class="result-stat"><b>${x}</b><span>${text}</span><b>${y}</b></div>`;
  dialog(result, `<div class="final-scores">${top("A")}<div>${icon("crown",28)}<p>Score</p></div>${top("B")}</div>
    <p class="result-reason">${esc(reason)}</p>
    ${row("Ore gathered",sides.A.gathered,sides.B.gathered)}
    ${row("Damage dealt",sides.A.damage,sides.B.damage)}
    ${row("Units defeated",sides.A.kills,sides.B.kills)}
    ${row("Largest army",sides.A.peakArmy,sides.B.peakArmy)}
    <div class="menu-stack">
      <button id="rematch" class="btn gold" ${voted ? "disabled" : ""}>${icon("restart")} ${voted ? "Waiting for opponent…" : invited ? "Accept rematch" : "Rematch"}</button>
      ${saved ? `<a class="btn" href="${archiveLink("browser/" + a.createdAt)}">${icon("film")} Watch replay</a>` : ""}
      <div class="share-box" id="result-share"></div>
    </div>
    <div class="between"><button id="final-board" class="text-link">View board</button>
    <a id="final-home" href="/" class="text-link">Main menu</a></div>`, "results");
  $("#final-board").onclick = () => modal.close();
  $("#rematch").onclick = rematch;
  sharePanel($("#result-share"),a);
}
