import { deploy } from "./deploy.ts";
import { calls } from "./calls.ts";
import { players } from "./players.ts";
import { profiles } from "./profiles.ts";
import { watch } from "./watch.ts";
import { hub } from "./hub.ts";
import { $, guide, modal, settings, sparkleSky, toggleSound } from "./ui.ts";
import { normalizeCode, CODE } from "../../src/arena/protocol.ts";
import { multiplayer, setup, resume } from "./lobby.ts";
import { restore, saveSession, type Session } from "./session.ts";
import { launch } from "./play.ts";

if(location.pathname==="/calls")history.replaceState(null,"","/"+(location.hash||"#calls"));
sparkleSky();

let dispose: (() => void) | undefined;
function start(s: Session) {
  dispose?.();
  saveSession(s);
  history.replaceState(null, "", s.room ? "#room=" + s.room.code : "#battle");
  window.scrollTo(0, 0);
  dispose = launch(s);
}
function route() {
  dispose?.();
  dispose = undefined;
  window.scrollTo(0,0);
  if (modal.open) modal.close();
  const hash = location.hash.slice(1);
  if (hash.startsWith("pov=")) { location.replace("/viewer/replays.html" + location.hash); return; }
  const params = new URLSearchParams(hash);
  if (params.has("calls")) { dispose=calls(); return; }
  if (params.has("players")||params.has("prompts")) { dispose=players(params.has("prompts")); return; }
  if (params.has("deploy")) { dispose=deploy(params); return; }
  if (params.has("watch")) { dispose=watch(params.get("watch")!); return; }
  if (["arena","login","player","commander","claim"].some(p=>params.has(p))) { dispose=profiles(params); return; }
  const code = normalizeCode(params.get("room") ?? "");
  if (CODE.test(code)) {
    void resume(code, start);
    return;
  }
  if (hash === "multi") return multiplayer();
  if (hash === "solo" || hash === "pass" || hash === "host" || hash === "join") return setup(hash, start);
  if (hash === "battle") {
    const saved = restore();
    if (saved) return start(saved);
    history.replaceState(null, "", location.pathname);
  }
  dispose = hub(hash === "official" ? "official" : hash === "battles" ? "battles" : params.has("rankings") ? "rankings" : "home", params);
}
document.addEventListener("click", e => {
  const id = (e.target as Element).closest("button")?.id;
  if (id === "guide") guide();
  if (id === "sound") toggleSound();
  if (id === "settings") settings();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !modal.open && ["lobby","league"].includes(document.body.dataset.scene ?? "")) { $("#back")?.click(); return; }
  if (modal.open || document.body.dataset.scene !== "home") return;
  const buttons = [...document.querySelectorAll<HTMLElement>(".main-menu > *")];
  const i = buttons.indexOf(document.activeElement as HTMLElement);
  if (["ArrowUp", "ArrowDown"].includes(e.key)) {
    e.preventDefault();
    const up = e.key === "ArrowUp";
    buttons[i < 0 ? up ? buttons.length - 1 : 0 : (i + (up ? -1 : 1) + buttons.length) % buttons.length].focus();
  }
});
window.addEventListener("hashchange", route);
route();
