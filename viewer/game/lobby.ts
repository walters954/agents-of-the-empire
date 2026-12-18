import { type PlayerId, MAP } from "../../src/rules.ts";
import { begin, FIELDS, LIMITS, type Field, type Options } from "../../src/arena/match.ts";
import { ApiError, CODE, NAME, newToken, normalizeCode, post, prettyCode, type RoomView } from "../../src/arena/protocol.ts";
import { $, caps, esc, iconBtn, ready, soundButton, stage, toast } from "./ui.ts";
import { icon, type Icon } from "./icons.ts";
import { manual, bot, choices, description, editDriver, tabs, type Driver } from "./commander.ts";
import { forgetRoom, online, roomDriver, saveKey, seatKey, updateRoom, type Session } from "./session.ts";

export type LobbyMode = "solo" | "host" | "join" | "pass";
type Start = (s: Session) => void;
export const go = (name: string) => location.hash = name;
export const portrait = (p: PlayerId) => `<span class="portrait ${p}" aria-hidden="true"></span>`;

const cliChoices = {
  cpu: ["Hard CPU", "--cpu hard", "A free computer player. No account or API key needed."],
  agent: ["Fortress agent", "--card commanders/examples/fortress/fortress.json", "Runs the included local example. Replace the card path to play with your own agent."],
  codex: ["Codex CLI", "--backend codex-cli", "Runs your signed-in Codex CLI. Each turn uses your own plan."],
  claude: ["Claude Code", "--backend claude-cli", "Runs your signed-in Claude Code CLI. Each turn uses your own plan."],
  compatible: ["My model server", "--backend compatible", "Set COMMANDER_MODEL and, if needed, COMMANDER_BASE_URL and COMMANDER_API_KEY in your terminal. The default server is Ollama on localhost."],
  gateway: ["Your AI Gateway key", "--backend gateway --model anthropic/claude-haiku-4.5", "Set AI_GATEWAY_API_KEY in your terminal. Requests use your Gateway credits."],
  shared: ["Shared AI", "--backend shared", "Uses the host’s shared model allowance."],
} as const;

export function cliInvite(code: string) {
  if (!CODE.test(code) || !/^https?:\/\/[\w.\-:\[\]]+$/.test(location.origin)) return "";
  return `<details class="cli-invite" data-code="${code}">
    <summary>Join with a CLI commander</summary>
    <p class="fine">Run this from the <a href="https://github.com/walters954/prompt-commanders#play-from-the-terminal" target="_blank" rel="noopener">game source</a> to take the open seat.</p>
    <div class="cli-select">
      <select aria-label="CLI commander">${Object.entries(cliChoices).map(([key,[name]]) =>
        `<option value="${key}" ${key === "shared" ? "disabled" : ""}>${esc(name)}</option>`).join("")}</select>
      <button class="btn small" type="button" id="copy-command">${icon("copy",15)} Copy</button>
    </div>
    <code></code>
    <p class="fine" id="cli-hint"></p>
    <label class="cli-fallback" hidden><input type="checkbox">Use a free CPU if the model fails</label>
  </details>`;
}

export function bindCliInvite() {
  const details = $(".cli-invite");
  if (!details) return;
  const select = $<HTMLSelectElement>("select",details);
  const code = $("code",details);
  const backup = $<HTMLInputElement>("input",details);
  const render = () => {
    const choice = select.value as keyof typeof cliChoices;
    const [,args,hint] = cliChoices[choice];
    const canFallBack = choice !== "cpu" && choice !== "agent";
    $(".cli-fallback",details).hidden = !canFallBack;
    const fallback = canFallBack && backup.checked ? " --fallback medium" : "";
    code.textContent = `npm run room -- --url ${location.origin} --join ${details.dataset.code} ${args}${fallback}`;
    $("#cli-hint",details).textContent = hint;
  };
  ready.then(() => {
    const shared = $<HTMLOptionElement>('option[value="shared"]',details);
    shared.disabled = !caps.sharedModel;
    if (!caps.sharedModel) shared.textContent = "Shared AI · Coming soon";
  });
  select.onchange = backup.onchange = render;
  render();
  $("#copy-command",details).onclick = async () => {
    try {
      await navigator.clipboard.writeText(code.textContent!);
      toast("Command copied",1900);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      toast("Select and copy the command.");
    }
  };
}

function shell(title: string, parent: string, body: string, skin = "") {
  document.body.dataset.scene = "lobby";
  document.title = `${title} · Agents of the Empire`;
  $("#chrome").innerHTML = `${iconBtn("back", "back", "Back", true)}<div class="tools">
    ${iconBtn("guide", "book", "How to play")}${soundButton()}${iconBtn("settings", "settings", "Settings")}</div>`;
  $("#back").onclick = () => go(parent);
  stage.innerHTML = `<section class="panel lobby ${skin}">
    <div class="title-row"><i></i><h2>${esc(title)}</h2><i></i></div>${body}</section>`;
}

export function multiplayer() {
  const choice = (id: string, title: string, hint: string, art: Icon) => `<button class="multi-choice" id="${id}">
    ${icon(art, 36)}<span><strong>${title}</strong><small>${hint}</small></span>${icon("right", 16)}</button>`;
  shell("Multiplayer", "", `<div class="versus">${portrait("A")}${icon("swords", 44)}${portrait("B")}</div>
    <div class="room-choices">
      ${choice("host","Create room","Invite a friend with a private link.", "flag")}
      ${choice("join","Join room","Enter a friend’s room code.", "shield")}
      ${choice("pass","Pass & play","Two players, one device.", "helm")}
    </div><p class="error" hidden id="server-error">Online rooms are unavailable here. You can still play on one device.</p>`, "multi-lobby");
  for (const kind of ["host", "join", "pass"]) $("#" + kind).onclick = () => go(kind);
  const error = $("#server-error");
  ready.then(() => { error.hidden = caps.rooms; });
}

export function previewMap(field: Field) {
  const g = $<HTMLCanvasElement>("#mini-map").getContext("2d")!;
  const map = FIELDS[field].map;
  const palettes = { valley: ["#57834a","#62914b"], pass: ["#507265","#587e69"], reach: ["#a7764b","#b5844e"] };
  for (let x=0;x<10;x++) for(let y=0;y<10;y++) {
    g.fillStyle = palettes[field][(x+y)%2]; g.fillRect(x*8,y*8,8,8);
  }
  for (const { x,y } of map.walls) {
    g.fillStyle = "#303448"; g.fillRect(x*8,y*8,8,8);
    g.fillStyle = "#a2afbd"; g.fillRect(x*8+1,y*8+1,6,4);
  }
  for (const { x,y } of map.ore) {
    g.fillStyle = "#834923"; g.fillRect(x*8+1,y*8+2,6,6);
    g.fillStyle = "#ffdb54"; g.fillRect(x*8+1,y*8+1,6,5);
  }
  for (const p of ["A","B"] as const) {
    const {x,y} = MAP.hq[p];
    g.fillStyle = "#0d1534"; g.fillRect(x*8-2,y*8-2,12,12);
    g.fillStyle = p === "A" ? "#488cff" : "#f14142"; g.fillRect(x*8-1,y*8-1,10,10);
    g.fillStyle = "white"; g.fillRect(x*8+2,y*8+2,4,4);
  }
}

const title = { solo: "Single Player", pass: "Pass & Play", host: "Create Room", join: "Join Room" };

export function setup(mode: LobbyMode, start: Start, code = "") {
  const isLocal = mode === "solo" || mode === "pass";
  const isJoin = mode === "join";
  const me = isJoin ? "B" : "A";
  const options: Options = { field: "valley", rounds: 25 };
  const drivers = { A: manual(), B: mode === "solo" ? bot() : manual() };
  const names = { A: "Azure Guard", B: "Ember Legion" };
  const general = (p: PlayerId) => {
    const ai = mode === "solo" && p === "B";
    const label = ai ? "Opponent" : mode === "pass" ? (p === "A" ? "Player 1" : "Player 2") : "Your army";
    return `<div class="general ${p}">
      <div class="player-name">${portrait(p)}<div><label for="name-${p}">${label}</label>
        <input id="name-${p}" autocomplete="off" aria-label="${label} name" maxlength="22" placeholder="${names[p]}" value="${names[p]}"></div></div>
      <div id="control-${p}" class="control-pick"></div>
    </div>`;
  };
  shell(title[mode], mode === "solo" ? "" : "multi", `<form id="lobby-form">
    ${isJoin ? `<label class="field">Room code or invite link<input id="code" maxlength="2048" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD-EFGH" value="${code ? esc(prettyCode(code)) : ""}" required></label>` : ""}
    <div class="generals ${isLocal ? "pair" : ""}">${isLocal ? general("A") + `<span class="vs-label">VS</span>` + general("B") : general(me)}</div>
    ${!isJoin ? `<div class="map-options">
      <div class="map-card">
        <canvas id="mini-map" width="80" height="80" aria-label="Map preview"></canvas>
        <div><div class="map-name"><button type="button" id="prev-map" title="Previous map" aria-label="Previous map">${icon("left", 15)}</button>
          <h3 id="field-name"></h3><button type="button" id="next-map" title="Next map" aria-label="Next map">${icon("right", 15)}</button></div>
          <p class="fine" id="field-note"></p></div>
      </div>
      <div class="field" id="rounds">Round limit${tabs(LIMITS.map(n => [String(n),String(n)]),String(options.rounds),"Round limit")}</div>
    </div>` : ""}
    <p class="fine objective">${mode === "pass" ? "Pass the device when prompted. Each commander has a private view." :
      isJoin ? "Your host chooses the map and number of rounds." :
      mode === "host" ? "Share the invite link with one opponent. A room lasts 24 hours after the last move." :
      "Destroy the enemy HQ or lead on score at the round limit."}</p>
    <p id="lobby-error" role="alert" class="error" hidden></p>
    <button class="btn gold full battle-go" type="submit" id="begin">${icon(isLocal ? "swords" : "flag", 26)}
      ${isLocal ? "Start battle" : isJoin ? "Join room" : "Create room"}</button>
    </form>${isJoin && code ? cliInvite(code) : ""}`, isLocal ? "local-lobby" : "room-lobby");
  function controls(p: PlayerId) {
    const c = $("#control-" + p);
    const d = drivers[p];
    const foe = mode === "solo" && p === "B";
    const modes: [string, string][] = foe ? [["Built-in","CPU"],["AI model","AI model"]] :
      [["Manual","Manual"],["Built-in","Built-in"],["AI model","AI model"]];
    const skill: [string, string][] = [["easy","Easy"],["medium","Medium"],["hard","Hard"]];
    c.innerHTML = tabs(modes,d.mode, p === "A" ? "Blue control" : "Red control") + (
      foe && d.mode === "Built-in" ? `<div class="skill">${tabs(skill, d.level, "Difficulty")}</div>` :
      d.mode === "Manual" ? `<p class="fine">You choose every move.</p>` :
      `<button class="edit-driver" type="button"><span>${esc(description(d))}</span>${icon("settings", 15)}</button>`);
    const edit = (custom: Driver) => editDriver(custom, value => {
      drivers[p] = value;
      controls(p);
    }, foe);
    choices<Driver["mode"]>(`#control-${p} > .segmented`, m => {
      if (m === "AI model") { controls(p); void edit({ ...d, mode: m, provider: d.mode === m ? d.provider : caps.sharedModel ? "shared" : "gateway" }); }
      else { drivers[p] = m === "Built-in" ? bot(d.level) : manual(); controls(p); }
    });
    if (foe && d.mode === "Built-in") choices(`#control-${p} .skill`, (level: Driver["level"]) => d.level = level);
    if ($(".edit-driver", c)) $(".edit-driver", c).onclick = () => edit(d);
  }
  controls(me);
  if (isLocal) controls("B");
  if (isJoin) {
    bindCliInvite();
    const field = $<HTMLInputElement>("#code");
    // Handle the final text, including mobile paste and autofill where
    // clipboardData may be empty. Keep only codes from this game host.
    field.oninput = () => {
      const pasted = field.value.trim();
      if (pasted.length <= 10) return;
      try {
        const link = new URL(pasted);
        const value = normalizeCode(new URLSearchParams(link.hash.slice(1)).get("room") || "");
        if (link.origin === location.origin && CODE.test(value)) {
          field.value = prettyCode(value);
        }
      } catch { /* Ordinary room code. Let the browser paste it. */ }
    };
  }
  if (!isJoin) {
    function switchMap(dir: number) {
      const fields = Object.keys(FIELDS) as Field[];
      options.field = fields[(fields.indexOf(options.field)+dir+fields.length)%fields.length];
      previewMap(options.field);
      $("#field-name").textContent = FIELDS[options.field].name;
      $("#field-note").textContent = FIELDS[options.field].hint;
    }
    switchMap(0);
    $("#prev-map").onclick = () => switchMap(-1);
    $("#next-map").onclick = () => switchMap(1);
    choices("#rounds", n => options.rounds = Number(n));
  }
  const button = $<HTMLButtonElement>("#begin");
  const error = $("#lobby-error");
  const form = $<HTMLFormElement>("#lobby-form");
  form.onsubmit = async e => {
    e.preventDefault();
    if (button.disabled) return;
    const fail = (message: string) => { error.textContent = message; error.hidden = false; button.disabled = false; };
    for (const p of ["A","B"] as const) {
      const input = $<HTMLInputElement>("#name-" + p);
      if (!input) continue;
      const value = input.value.trim() || input.placeholder;
      if (!NAME.test(value)) { input.focus(); return fail("Use letters, numbers, spaces or . _ ' - in a name."); }
      names[p] = value;
    }
    if (isLocal) {
      start({ mode, options, names, drivers, createdAt: new Date().toISOString(), battle: begin(options), seed: Date.now() % 100000 });
      return;
    }
    const invite = isJoin ? normalizeCode($<HTMLInputElement>("#code").value) : "";
    if (isJoin && !CODE.test(invite)) return fail("Enter the eight characters shown in your friend’s invite.");
    button.disabled = true;
    error.hidden = true;
    const previous = button.innerHTML;
    button.textContent = isJoin ? "Joining…" : "Creating…";
    const token = (invite && seatKey(invite)) || newToken();
    // A lost join response must not strand the guest outside a filled room.
    if (invite) saveKey(invite,token);
    try {
      const r = await post<RoomView>({
        op: isJoin ? "join" : "create", player: { name: names[me], control: drivers[me].mode },
        ...(isJoin ? { code: invite } : { options }),
      }, token);
      saveKey(r.code, token);
      if (form.isConnected) start(online(r, token, drivers[me]));
    } catch (e) {
      if (invite && e instanceof ApiError && [403,404,409].includes(e.status)) forgetRoom(invite);
      button.innerHTML = previous;
      fail(e instanceof Error ? e.message : "Check your connection and try again.");
    }
  };
}

export async function resume(code: string, start: Start) {
  const token = seatKey(code);
  if (!token) return setup("join", start, code);
  shell("Reconnecting", "multi", `<p class="fine">Opening room ${esc(prettyCode(code))}…</p>`);
  const panel = $(".lobby");
  try {
    const room = await updateRoom(code, token);
    if (!room || !panel.isConnected) return;
    if (!room.players.B && room.game.winner) {
      forgetRoom(code);
      history.replaceState(null,"","#multi");
      multiplayer();
      toast("This invitation was closed. Create a new room to play.");
      return;
    }
    const driver = roomDriver(room);
    start(online(room, token, driver ?? manual()));
    if (!driver && !room.game.winner)
      toast("Reconnected in manual mode. Choose your model again to resume AI play.", 6000);
  } catch (error) {
    if (!panel.isConnected) return;
    if (error instanceof ApiError && [403,404].includes(error.status)) forgetRoom(code);
    history.replaceState(null,"","#multi");
    multiplayer();
    toast(error instanceof Error ? error.message : "Couldn’t reconnect.");
  }
}
