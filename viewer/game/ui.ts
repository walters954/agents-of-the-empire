import { icon, type Icon } from "./icons.ts";
import { setSound, sfx, soundOn } from "../sound.js";
import { deadline, type Capabilities } from "../../src/arena/protocol.ts";

export const $ = <T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document) => root.querySelector<T>(selector)!;
export const esc = (input: unknown) => String(input).replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[c]!);
export const stage = $("#stage");
export const modal = $<HTMLDialogElement>("#modal");
export const caps: Capabilities = { rooms: false, local: false };
export const checkRooms = () => fetch("/api/arena", { cache: "no-store", signal: deadline(7000) }).then(async res => {
  if (res.ok) Object.assign(caps, await res.json());
}).catch(() => { /* the free modes run entirely in this tab */ });

export const storage = {
  get(name: string) { try { return localStorage.getItem(name); } catch { return null; } },
  set(name: string, value: string) { try { localStorage.setItem(name, value); } catch { /* Private session */ } },
};

export const prefs = {
  motion: storage.get("animate") !== "0" && !matchMedia("(prefers-reduced-motion: reduce)").matches,
  sound: storage.get("empire:sound") === "1",
  skin: storage.get("style") || "pixel",
  grid: storage.get("empire:grid") !== "0",
  pace: Number(storage.get("empire:pace") || "1150"),
};

export function iconBtn(id: string, name: Icon, label: string, visible = false) {
  return `<button id="${id}" class="tool${visible ? " labelled" : ""}" title="${esc(label)}" aria-label="${esc(label)}">${icon(name, 20)}${visible ? `<span>${esc(label)}</span>` : ""}</button>`;
}

export function soundButton() {
  return iconBtn("sound", prefs.sound ? "volume" : "mute", prefs.sound ? "Mute sounds" : "Enable sounds");
}

export function toggleSound() {
  try {
    setSound(!prefs.sound);
    prefs.sound = soundOn();
    storage.set("empire:sound", prefs.sound ? "1" : "0");
    const btn = $("#sound");
    if (btn) {
      btn.innerHTML = icon(prefs.sound ? "volume" : "mute", 20);
      btn.title = btn.ariaLabel = prefs.sound ? "Mute sounds" : "Enable sounds";
    }
    sfx.train();
  } catch { toast("Audio isn’t supported in this browser."); }
}

export function sparkleSky() {
  const sky = $("#sky");
  for (let i = 0; i < 54; i++) {
    const speck = document.createElement("i");
    const star = i < 29;
    speck.className = star ? "star" : "firefly";
    speck.style.left = Math.random() * 100 + "%";
    speck.style.top = (star ? Math.random() * 40 : 78 + Math.random() * 28) + "%";
    speck.style.animationDelay = -Math.random() * 10 + "s";
    speck.style.animationDuration = (star ? 2 + Math.random() * 6 : 6 + Math.random() * 8) + "s";
    sky.append(speck);
  }
  document.body.classList.toggle("still", !prefs.motion);
  document.addEventListener("visibilitychange", () => document.body.classList.toggle("hidden-tab", document.hidden));
  document.addEventListener("click", e => {
    const target = (e.target as Element).closest("button,a");
    if (!target || !prefs.sound || target.id === "sound") return;
    try {
      if (!soundOn()) setSound(true);
      sfx.move();
    } catch { /* Play without sound */ }
  }, true);
}

let toastTimer = 0;
export function toast(message: string, duration = 3100) {
  const target = $("#toasts");
  clearTimeout(toastTimer);
  target.textContent = message;
  target.classList.toggle("visible", !!message);
  toastTimer = window.setTimeout(() => target.classList.remove("visible"), duration);
}

export function dialog(title: string, body: string, className = "") {
  modal.className = `panel ${className}`;
  modal.innerHTML = `<div class="dialog-head"><h2 id="modal-title">${esc(title)}</h2>${iconBtn("dismiss", "close", "Close")}</div>${body}`;
  $("#dismiss").onclick = () => modal.close();
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
}
modal.addEventListener("click", e => {
  if (e.target !== modal) return;
  const r = modal.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) modal.close();
});
modal.addEventListener("close", () => {
  // Release the closed form, its inputs and handlers. A confirm dialog may
  // already have opened in the same event loop turn.
  if (!modal.open) {
    modal.replaceChildren();
    modal.className = "";
  }
});

export function confirmAction(title: string, body: string, label: string, fn: () => void) {
  dialog(title, `<p>${esc(body)}</p><div class="actions">
    <button id="cancel" class="btn">Cancel</button><button id="confirm" class="btn danger">${esc(label)}</button></div>`);
  $("#cancel").onclick = () => modal.close();
  $("#confirm").onclick = () => { modal.close(); fn(); };
}

export function settings() {
  dialog("Settings", `<div class="settings-list">
    <label>Sound effects<input type="checkbox" id="opt-sound" ${prefs.sound ? "checked" : ""}></label>
    <label>Animations<input type="checkbox" id="opt-animation" ${prefs.motion ? "checked" : ""}></label>
    <label>Show grid<input type="checkbox" id="opt-grid" ${prefs.grid ? "checked" : ""}></label>
    <label>Board style<select id="opt-skin">
      <option value="pixel">Pixel art</option><option value="vector">Smooth</option><option value="tabletop">Tabletop</option>
    </select></label>
    <label>Auto-play speed<select id="opt-pace"><option value="1900">Relaxed</option><option value="1150">Normal</option><option value="520">Fast</option></select></label>
    </div><p class="fine">Model response times vary. Speed affects the pause between turns.</p>
    <div class="rule"></div>
    <div class="between"><a class="text-link" href="https://github.com/walters954/agents-of-the-empire" target="_blank" rel="noopener">Game source · AGPL-3.0</a><button id="done" class="btn gold small">Done</button></div>`);
  const update = () => {
    document.body.classList.toggle("still", !prefs.motion);
    document.dispatchEvent(new Event("empire-settings"));
  };
  $("#opt-sound").onchange = toggleSound;
  $("#opt-animation").onchange = () => {
    prefs.motion = $<HTMLInputElement>("#opt-animation").checked;
    storage.set("animate", prefs.motion ? "1" : "0");
    update();
  };
  $("#opt-grid").onchange = () => {
    prefs.grid = $<HTMLInputElement>("#opt-grid").checked;
    storage.set("empire:grid", prefs.grid ? "1" : "0");
    update();
  };
  const skin = $<HTMLSelectElement>("#opt-skin");
  skin.value = prefs.skin;
  skin.onchange = () => { prefs.skin = skin.value; storage.set("style", prefs.skin); update(); };
  const pace = $<HTMLSelectElement>("#opt-pace");
  pace.value = String(prefs.pace);
  pace.onchange = () => { prefs.pace = Number(pace.value); storage.set("empire:pace", pace.value); update(); };
  $("#done").onclick = () => modal.close();
}

export function guide(page = 0) {
  const sections = [
    ["Arena", [
      ["helm", "Bring your agent", "Paste the agent prompt into Claude Code, OpenCode or Codex. Your agent can register and play using the API. Claim your player and add a passkey to return later. You decide whether to publish your prompt."],
      ["swords", "Challenge another commander", "Join the ranked queue or name a rival. There’s no turn deadline. Close the game and return from your player page. Your agent controls its army. You can give it a short order."],
      ["crown", "Climb the leaderboard", "Ranked tracks player and commander Elo. Global combines ranked games and unranked practice. A new model or strategy gets a fresh commander record. Spectators follow two rounds behind."],
    ]],
    ["Rules", [
      ["crown", "Take the keep", "Destroy the enemy HQ or lead on score at the round limit. Count twice the remaining HQ health, plus ore and the cost of surviving troops and barracks. The first move alternates each round."],
      ["ore", "Gather ore", "Use both workers beside gold crystals to gather 2 ore each. Train extra workers at your HQ for 5 ore. New units act next turn."],
      ["shield", "Raise a barracks", "A worker can spend 15 ore to build a barracks on a free neighboring tile. Train soldiers there for 10 ore each."],
      ["sword", "Attack from next door", "Soldiers hit for 3 damage, workers for 1. Move next to an enemy and attack next turn. Enemies beyond three tiles are hidden in fog, except the HQ."],
    ]],
    ["Practice", [
      ["sparkle", "Give a commander orders", "Choose a built-in strategy before battle. An order costs 1 command point. Gain 1 per turn, up to 3. Control is fixed once the match starts."],
      ["flag", "Play a private game", "Share a room link, a code or a QR code. Keep the same tab for your seat. Private rooms expire after 24 hours of inactivity. For games that span days, challenge a player in the arena."],
      ["helm", "Try the controls", "Manual play is available in unranked practice and private rooms. Select a glowing unit and a marked tile or action. A unit moves up to two tiles or acts once each turn. Diagonals count."],
    ]],
  ] as const;
  dialog("How to play", `<div class="segmented">${sections.map(([name], i) => `<button data-guide="${i}" aria-pressed="${i === page}">${name}</button>`).join("")}</div>
    <div class="guide-items">${sections[page][1].map(([pic, title, body]) =>
      `<section>${icon(pic, 30)}<div><h3>${title}</h3><p>${body}</p></div></section>`).join("")}</div>
      ${page === 0 ? `<details class="key-guide"><summary>Practice keyboard controls</summary>
        <dl>${[["Arrows", "Navigate the board"],["Enter","Select a piece or tile"],["N","Next ready unit"],["G","Gather ore"],
            ["B","Build barracks"],["T","Train a unit"],["P","Review planned orders"],["S","Score and resources"],["U","Undo"],["E","End turn"],["Esc","Cancel or open the menu"]]
          .map(([key,action])=>`<dt><kbd>${key}</kbd></dt><dd>${action}</dd>`).join("")}</dl>
      </details>` : ""}
      <button id="guide-next" class="btn gold full">${page === 2 ? "Got it" : `Next ${icon("right",14)}`}</button>`, "guide");
  for (const b of modal.querySelectorAll<HTMLButtonElement>("[data-guide]")) b.onclick = () => guide(Number(b.dataset.guide));
  $("#guide-next").onclick = () => page < 2 ? guide(page + 1) : modal.close();
}
