import { icon } from "./icons.ts";
import { $, guide, iconBtn, modal, settings, soundButton, sparkleSky, stage, toggleSound } from "./ui.ts";
import { normalizeCode, CODE } from "../../src/arena/protocol.ts";
import { go, multiplayer, setup, resume } from "./lobby.ts";
import { restore, resumeCode, saveSession, type Session } from "./session.ts";
import { launch } from "./play.ts";

sparkleSky();

function home() {
  const saved = restore();
  const code = resumeCode();
  document.body.dataset.scene = "home";
  document.title = "Agents of the Empire";
  $("#chrome").innerHTML = `${iconBtn("guide", "book", "How to play", true)}<div class="tools">
    ${soundButton()}${iconBtn("settings", "settings", "Settings")}</div>`;
  stage.innerHTML = `<div class="home">
    <h1><img class="wordmark" width="536" height="296" alt="Agents of the Empire" src="/viewer/assets/wordmark.svg"></h1>
    <p class="tagline">Turn-based strategy for humans &amp; AI</p>
    <nav class="main-menu" aria-label="Main menu">
      <button class="menu-btn primary" id="single">${icon("helm", 36)}<span>Single Player</span>${icon("right",16)}</button>
      <button class="menu-btn" id="multi">${icon("swords", 36)}<span>Multiplayer</span>${icon("right",16)}</button>
      <a class="menu-btn" href="/viewer/replays.html">${icon("scroll", 36)}<span>Replays</span>${icon("right",16)}</a>
    </nav>
    ${code || saved ? `<div class="resume-actions">${code ? '<button id="return-room" class="btn small">Return to room</button>' : ""}${saved ? '<button id="return-game" class="btn small">Continue match</button>' : ""}</div>` : ""}
    </div>`;
  $("#single").onclick = () => go("solo");
  $("#multi").onclick = () => go("multi");
  if (code) $("#return-room").onclick = () => go("room=" + code);
  if (saved) $("#return-game").onclick = () => go("battle");
}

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
  home();
}
document.addEventListener("click", e => {
  const id = (e.target as Element).closest("button")?.id;
  if (id === "guide") guide();
  if (id === "sound") toggleSound();
  if (id === "settings") settings();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !modal.open && document.body.dataset.scene === "lobby") { $("#back")?.click(); return; }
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
