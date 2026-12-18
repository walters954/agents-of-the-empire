import { type PlayerId, RULES } from "../../src/rules.ts";
import { type GameEvent, type GameState, type Action, other, scoreBreakdown } from "../../src/sim.ts";
import { FIELDS } from "../../src/arena/match.ts";
import { prettyCode } from "../../src/arena/protocol.ts";
import { $, esc, iconBtn, soundButton, dialog, modal, toast } from "./ui.ts";
import { icon } from "./icons.ts";
import { bindCliInvite, cliInvite, portrait } from "./lobby.ts";
import { description, type Driver } from "./commander.ts";
import { actionTitle, canGather, cellName, label, maxHp, pieces, readyUnits, type Piece } from "./tiles.ts";
import type { Session } from "./session.ts";
import { pieceArt } from "./board.ts";

export function frame(s: Session) {
  document.body.dataset.scene = "battle";
  $("#chrome").innerHTML = `<div class="tools">${iconBtn("match-menu","menu","Menu",true)}
    ${s.room ? `<button id="room-code" class="chip" title="Room details">${prettyCode(s.room.code)}</button>` : ""}</div>
    <div class="battle-title"><h1>${FIELDS[s.options.field].name}</h1><p id="round"></p></div>
    <div class="tools">
      ${iconBtn("guide","book","How to play")}${soundButton()}${iconBtn("settings","settings","Settings")}
    </div>`;
  $("#stage").innerHTML = `<div class="arena">
    <div id="teams"></div>
    <div id="dispatch" class="inset"></div>
    <div class="map-frame">
      <div class="map-wrap">
        <canvas id="field" aria-hidden="true"></canvas><div id="tiles" role="group" aria-label="Battlefield. Use arrow keys to move, Enter to choose."></div>
        <span id="tile-tip" hidden></span>
        <div id="announcement" aria-hidden="true"></div>
        <div id="cover" hidden></div>
      </div>
      <i></i><i></i><i></i><i></i>
    </div>
    <div class="inset" id="combat-log"></div>
    <div class="inset" id="command"></div>
    <div id="connection" hidden role="status"></div>
  </div>`;
}
export function teams(s: Session, game: GameState, me: PlayerId, actor: PlayerId, finished: boolean, watching: boolean) {
  $("#teams").innerHTML = (["A","B"] as const).map(p => {
    const hp = game.buildings.find(b => b.owner===p && b.kind==="hq")?.hp ?? 0;
    const units = game.units.filter(u => u.owner===p);
    const workers = units.filter(u => u.kind === "worker").length;
    const enemy = me !== p && !finished && !watching;
    const role = s.mode === "pass" ? "Player " + (p === "A" ? 1 : 2) : me === p ? "You" : s.room ? "Opponent" :
      s.needsOpponent ? "AI · Paused" : s.drivers.B.mode === "Built-in" ? `CPU · ${s.drivers.B.level}` :
      s.drivers.B.provider === "shared" ? "AI · Shared" : "AI · Your key";
    return `<div class="inset team ${p} ${p===actor && !finished ? "turn" : ""}">
      <div class="team-inner">${portrait(p)}<div class="team-name"><span>${esc(role)}</span>
        <h3 title="${esc(s.names[p])}">${esc(s.names[p])}</h3>
        <div class="life"><span>HQ</span><div class="hp-track"><div style="width:${hp / RULES.buildings.hq.hp *100}%"></div></div>${hp}</div>
      </div></div>
      <div class="team-meta">${enemy ? "In sight" : watching ? `${game.players[p].ore} ore` : "Forces"} <span>${workers} worker${workers === 1 ? "" : "s"}</span> <span>${units.length-workers} soldier${units.length-workers === 1 ? "" : "s"}</span></div>
    </div>`;
  }).join("");
}

export function status(s: Session, state: GameState, me: PlayerId, headline: string, waiting: boolean, draft: boolean) {
  const { ore, cp } = state.players[me];
  const points = scoreBreakdown(state,me);
  $("#round").textContent = `Round ${state.turn} / ${s.options.rounds}`;
  $("#dispatch").innerHTML = `<div class="turn-mark ${me} ${waiting ? "waiting" : ""}" role="status">
      <i></i><h3>${esc(headline)}</h3></div>
    <button id="resources" class="stockpile" title="Score and resources (S)"
        aria-label="${ore} ore, ${cp} command points, ${points.total} points. See your score breakdown">
      <span title="Ore for building and training" class="ore-count">${icon("ore",21)} <b>${ore}</b> <span>ore</span></span>
      <span title="Command points for issuing orders">${icon("bolt",17)} <b>${cp}/${RULES.cpMax}</b> <span>CP</span></span>
      <span class="army-score" title="Score breakdown (S)">${icon("crown",19)} <b>${points.total}</b></span>
    </button>`;
  const show = () => {
    dialog("Army score", `<div class="score-banner ${me}">${portrait(me)}
      <div><h3>${esc(s.names[me])}</h3><p class="fine">${draft ? "Includes planned orders" : "Current score"}</p></div>
      <strong>${icon("crown",25)} ${points.total}</strong></div>
      <dl class="score-parts">
        <dt>HQ · ${points.keep/2} HP × 2</dt><dd>${points.keep}</dd>
        <dt>Surviving units</dt><dd>${points.units}</dd>
        <dt>Barracks</dt><dd>${points.barracks}</dd>
        <dt>Unspent ore</dt><dd>${ore}</dd>
      </dl>
      <p>Destroy the other HQ to win immediately. Otherwise, the higher score wins after round ${s.options.rounds}.</p>
      <p class="fine">${icon("ore",17)} Units and barracks are worth their ore cost while they survive.</p>
      <p class="fine">${icon("bolt",15)} Spend command points on orders for a CPU or model. Gain 1 per turn, up to ${RULES.cpMax}.</p>
      <button class="btn gold full" id="close-score">Return to battle</button>`,"score-details");
    $("#close-score").onclick = () => modal.close();
  };
  $("#resources").onclick = show;
  if (modal.open && modal.classList.contains("score-details")) show();
}

export function unitLabel(id: string): string {
  const kind = id.match(/^[AB](hq|bk|w|s)/)?.[1] ?? "";
  return ({ hq: "HQ", bk: "Barracks", w: "Worker", s: "Soldier" } as Record<string,string>)[kind] ?? "Unit";
}

export function eventLine(e: GameEvent) {
  const parts = e.text.split(" ");
  let summary = "";
  switch (parts[1]) {
    case "moved": {
      const match = e.text.match(/-> \((\d+),(\d+)\)/);
      summary = match ? `${unitLabel(parts[0])} moved to ${cellName({x:Number(match[1]),y:Number(match[2])})}` :
        `${unitLabel(parts[0])} left sight`;
      break;
    }
    case "trained": summary = `Trained a ${parts[2]}`; break;
    case "gathered": summary = `Gathered ${parts[2]} ore`; break;
    case "built": summary = "Built a barracks"; break;
    case "hit": summary = e.text.includes("destroyed") ? `Destroyed enemy ${unitLabel(parts[2])}` :
      `${unitLabel(parts[0])} hit ${unitLabel(parts[2])} for ${parts[4]}`; break;
    default: summary = e.text;
  }
  return `<li class="${e.player}"><span>R${e.turn}</span><i></i>${esc(summary)}</li>`;
}

export function battleLog(events: GameEvent[], thought: string) {
  const el = $("#combat-log");
  const latest = events.slice(-7).reverse();
  el.innerHTML = `<button id="all-log">${icon("scroll",22)} Battle log ${icon("right",12)}</button>
    <div class="log-fade">
      ${thought ? `<p class="report">${esc(thought)}</p>` : ""}
      ${latest.length ? `<ol>${latest.map(eventLine).join("")}</ol>` : `<p class="fine">The armies have arrived. Gather ore and train workers to get started.</p>`}
    </div>`;
  $("#all-log").onclick = () => {
    dialog("Battle log", `<div class="events">
      <p class="fine">Your latest visible events, newest first.</p>
      ${thought ? `<p class="report">${esc(thought)}</p>` : ""}
      <ol>${events.slice().reverse().map(eventLine).join("") || '<li>The field is quiet.</li>'}</ol>
    </div>`);
  };
}

const ability = (id: string, text: string, cost: number, disabled: boolean) =>
  `<button class="ability" id="${id}" ${disabled ? "disabled" : ""}>${text}<span>${icon("ore",18)}${cost < 0 ? "+" : ""}${Math.abs(cost)}</span></button>`;

export function selection(s: GameState, me: PlayerId, selected: Piece | undefined, legal: Map<number,Action>, building: boolean, hint: string) {
  const ore = s.players[me].ore;
  const remaining = readyUnits(s,me).length;
  const u = selected;
  let controls = "";
  if (s.winner) hint = "The enemy HQ has fallen. End your turn to secure victory.";
  else if (u) {
    if (u.owner !== me) hint = "Enemy " + label[u.kind].toLowerCase() + ". Move next to it to attack.";
    else if (u.acted) hint = "Already acted. Select another piece or end your turn.";
    else if (u.kind === "hq" || u.kind === "barracks") {
      const kind = u.kind === "hq" ? "worker" : "soldier";
      const cost = RULES.units[kind].cost;
      controls = ability("train", `Train ${kind}`, cost, ore < cost);
      hint = ore < cost ? `Gather ${cost-ore} more ore to train a ${kind}.` : `Your new ${kind} can act next turn.`;
      if (s.turn === 1 && kind === "worker" && ore >= cost) hint = "Train a worker or save 15 ore for a barracks.";
    } else if (u.kind === "worker") {
      const node = canGather(s,u);
      controls = building ? `<button class="ability" id="cancel-build">Cancel building ${icon("close", 12)}</button>` :
        ability("gather", "Gather", -(node ? Math.min(node.amount, RULES.gatherAmount) : RULES.gatherAmount), !node) +
        ability("build","Build barracks",RULES.buildings.barracks.cost, ore < RULES.buildings.barracks.cost);
      hint = building ? "Select a gold tile next to your worker." : node ?
        "Gather ore or move to a dotted tile." : "Move beside ore to gather next turn.";
      if (s.turn === 1 && !building && node)
        hint = remaining === 2 ? "Start by gathering with both workers." : "Gather here, then select your HQ to train.";
      else if (!building && ore >= RULES.buildings.barracks.cost && !s.buildings.some(b => b.owner === me && b.kind === "barracks"))
        hint = "You can build a barracks to train soldiers.";
    } else hint = "Move up to two tiles or attack a neighboring enemy.";
    if ([...legal.values()].some(a => a.type === "attack")) hint = "Select a red target to attack. This uses your unit’s action.";
  } else if (!hint) hint = remaining > 0 ? "Choose a marked unit or building." : "Your units have acted. Review your moves or end your turn.";
  const header = u && !s.winner ? `<div class="piece-summary">
    <canvas width="120" height="120" id="piece-icon" aria-hidden="true"></canvas>
    <div><h3>${label[u.kind]} <small>${cellName(u)}</small></h3>
    <p>${u.hp}/${maxHp(u)} HP${u.kind === "worker" || u.kind === "soldier" ? ` · ${RULES.units[u.kind].atk} ATK` : ""}</p></div></div>` :
    `<h3>${s.winner ? "HQ destroyed" : "Your orders"}</h3>`;
  $("#selection").innerHTML = `<div class="select-head">${header}
    ${!s.winner ? `<button id="cycle" class="chip" ${remaining ? "" : "disabled"} title="Select next ready unit (N)">${remaining} ready ${icon("right",11)}</button>` : ""}</div>
    <div class="ability-list">${controls}</div><p class="tip">${esc(hint)}</p>`;
  if (u && $("#piece-icon")) pieceArt($("#piece-icon"),u);
}

export function directPanel(bar: string, actions: number, done: boolean) {
  const preview = actions ? `<button id="review" class="planned chip" title="Review orders (P)"
    aria-label="Review ${actions} planned order${actions === 1 ? "" : "s"}">${icon("check",13)}
    <span>${actions} planned</span>${icon("right",10)}</button>` : "";
  return `<div class="command-bar">${bar}${preview}</div>
    <div id="selection"></div>
    <div class="commit">
      <div class="support">
        <button class="btn small" id="undo" ${actions ? "" : "disabled"} title="Undo last order (U)">${icon("undo")} Undo</button>
        <button class="btn small" id="assist" ${done ? "disabled" : ""} title="Let a free commander plan unused actions">${icon("sparkle")} Auto-fill</button>
      </div>
      <button id="end" class="btn gold full">${done ? "Claim victory" : "End turn"} ${icon("right",16)}</button>
    </div>`;
}

export function reviewPlan(actions: Action[], before: GameState, after: GameState, me: PlayerId, rewind: (count:number) => void) {
  const byId = new Map(pieces(before).map(u => [u.id,u]));
  const ready = readyUnits(after,me).length;
  const rows = actions.map((a, i) => {
    const u = byId.get(a.type === "train" ? a.building_id : a.unit_id);
    const name = u ? `${label[u.kind]} · ${cellName(u)}` : "Order";
    const dest = a.type === "attack" ? byId.get(a.target_id) : a.type === "move" || a.type === "build_barracks" ? a : null;
    const detail = actionTitle(a) + (dest ? ` ${a.type === "move" ? "to" : "at"} ${cellName(dest)}` : "");
    const count = actions.length-i;
    return `<li><span>${i+1}</span><div><small>${esc(name)}</small><b>${esc(detail)}</b></div>
      <button class="chip" data-rewind="${i}" aria-label="Undo from order ${i+1}">${icon("undo",14)} Undo ${count}</button></li>`;
  });
  dialog("Planned orders", `<div class="plan-totals">
    <span>${icon("ore")} Ore <b>${before.players[me].ore} → ${after.players[me].ore}</b></span>
    <span>${ready} unit${ready === 1 ? "" : "s"} ready</span>
    </div><ol class="plan-list">${rows.join("")}</ol>
    <p class="fine">Undo removes that order and all orders below it. Your plan stays private until you end the turn.</p>
    <button class="btn gold full" id="keep-plan">Return to battle</button>`,"plan-review");
  $("#keep-plan").onclick = () => modal.close();
  for (const button of modal.querySelectorAll<HTMLButtonElement>("[data-rewind]")) {
    button.onclick = () => { modal.close(); rewind(Number(button.dataset.rewind)); };
  }
}

export function driveBar(d: Driver, enabled: boolean) {
  return `<button class="driver" id="switch" ${enabled ? "" : "disabled"} title="Change commander">
    ${icon(d.mode === "Manual" ? "helm" : "sparkle", 23)}
    <span>${d.mode === "Manual" ? "Manual" : esc(description(d))}</span>
    <small>Change</small>${icon("settings", 15)}
  </button>`;
}

export function automated(d: Driver, cp: number, auto: boolean, order: string, notice: string, watching: boolean, usage: string) {
  const model = d.mode === "AI model";
  return `<div class="commander-orders">
    <h3>Commander orders</h3>
    <div class="order-options">${[["attack","Attack"],["defend","Defend"],[model ? "Regroup" : "auto",model ? "Regroup" : "Reset"]].map(([v,name]) =>
      `<button class="chip" data-order="${v}" aria-pressed="${v === order}" ${cp ? "" : "disabled"}>${name}</button>`).join("")}
    </div>${model ? `<input id="custom-order" aria-label="Order for your commander" placeholder="Or write an order…" maxlength="160" value="${esc(order)}" ${cp ? "" : "disabled"}>` : ""}
    <p class="fine">${order ? "Queued · costs 1 CP" : "Optional · 1 CP per order"}</p>
    ${usage ? `<p class="fine cost-note">${esc(usage)}</p>` : ""}
    ${watching ? `<p class="spectator fine">Spectator view · Both commanders still play through fog.</p>` : ""}
    ${notice ? `<p class="tip">${esc(notice)}</p>` : ""}
  </div>
  <div class="commit">
    <button id="run" class="btn full" ${auto ? "disabled" : ""}>Play one turn ${icon("right")}</button>
    <button id="auto" class="btn gold full">${icon(auto ? "pause" : "play")} ${auto ? "Pause" : "Auto-play"}</button>
  </div>`;
}

export function invitePanel(code: string, name: string) {
  const url = `${location.origin}/#room=${code}`;
  const local = ["127.0.0.1","localhost","[::1]"].includes(location.hostname);
  const copy = async (value: string, message: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast(message, 1900);
    } catch {
      const input = $<HTMLInputElement>("#invite-fallback");
      if (!input) return;
      input.hidden = false; input.value = value; input.focus(); input.select();
      toast("Select and copy the invitation.");
    }
  };
  document.body.dataset.scene = "lobby";
  $("#chrome").innerHTML = `${iconBtn("leave","back","Back",true)}<div class="tools">${soundButton()}${iconBtn("guide","book","How to play")}</div>`;
  $("#stage").innerHTML = `<div class="panel lobby waiting-room">
    <div class="title-row"><i></i><h2>Private room</h2><i></i></div>
    <div class="versus">${portrait("A")}${icon("swords",34)}<div class="missing">?</div></div>
    <h3>Waiting for an opponent<span class="ellipsis">…</span></h3>
    <p class="fine">${esc(name)}, send your friend this code or an invite link.</p>
    <button id="copy-code" title="Copy room code" aria-label="Copy room code">${prettyCode(code)} ${icon("copy",24)}</button>
    <div class="invite-actions"><button id="copy-link" class="btn gold full">${icon("copy")} Copy invite link</button>
    ${local ? "" : `<button id="qr" class="btn" aria-label="Show invite QR code" title="Show invite QR code">${icon("qr")}</button>`}
    ${typeof navigator.share === "function" ? `<button id="share" class="btn" aria-label="Share invite" title="Share invite">${icon("share")}</button>` : ""}</div>
    <input id="invite-fallback" aria-label="Invite to copy" readonly hidden>
    <p class="fine">${local ? "Local server · open the link in a separate browser or tab on this computer." : "Keep this tab open. Your seat will reconnect here after a refresh."}</p>
    <p id="room-connection" class="error" role="status" hidden></p>
    ${cliInvite(code)}
    <button class="text-link" id="abandon">Close room</button></div>`;
  bindCliInvite();
  $("#copy-code").onclick = () => void copy(prettyCode(code),"Room code copied");
  $("#copy-link").onclick = () => void copy(url,"Invite link copied");
  if ($("#share")) $("#share").onclick = () => navigator.share({ title: "Agents of the Empire", url }).catch(e => {
    if (e.name !== "AbortError") void copy(url,"Invite link copied");
  });
  if ($("#qr")) $("#qr").onclick = async () => {
    dialog("Scan to join", `<div id="qr-image" role="img" aria-label="QR code to join room ${prettyCode(code)}">Preparing invite…</div>
      <h3>${prettyCode(code)}</h3><p class="fine">Have your opponent scan this code with their phone camera.</p>`, "scan-invite");
    const image = $("#qr-image");
    try {
      // Render locally so the private invitation never goes to a QR service.
      const qr = (await import("qrcode-generator")).default(0, "M");
      if (!image.isConnected) return;
      qr.addData(url);
      qr.make();
      image.innerHTML = qr.createSvgTag({ cellSize: 6, scalable: true });
    } catch {
      image.textContent = "QR unavailable. Share the room code below.";
    }
  };
}

export function handover(p: PlayerId, name: string, fn: () => void) {
  const el = $("#stage");
  el.innerHTML = `<section class="panel lobby handover ${p}">${portrait(p)}<h2>Pass to ${esc(name)}</h2>
    <p class="fine">Your opponent’s view is hidden. Continue when you’re ready.</p>
    <button class="btn gold full" id="reveal">Show my army ${icon("right")}</button></section>`;
  document.body.dataset.scene = "lobby";
  $("#chrome").innerHTML = "";
  $("#reveal").onclick = fn;
}

export function matchMenu(s: Session, me: PlayerId, resign: () => void, changeOpponent: () => void, watching?: boolean) {
  dialog("Battle menu", `<p>${esc(s.names[me])} vs ${esc(s.names[other(me)])}</p>
    <div class="menu-stack">
    <button class="btn gold" id="resume-game">Return to battle</button>
    <button class="btn" id="open-guide">How to play</button>
    ${watching === undefined ? "" : `<button class="btn" id="watch">${watching ? "Show fog of war" : "Watch both armies"}</button>`}
    ${s.mode === "solo" ? `<button class="btn" id="opponent">Change opponent</button>` : ""}
    <button class="btn" id="menu-home">Save &amp; exit</button>
    <button class="text-link" id="resign">Resign match</button>
    </div><p class="fine">${s.room ? "Return in this tab within 24 hours. The other player can keep playing their turn." :
      "Save & exit keeps completed turns in this tab. Reconnect any AI models when you return."}</p>`);
  $("#resume-game").onclick = () => modal.close();
  $("#menu-home").onclick = () => { modal.close(); location.hash = ""; };
  $("#resign").onclick = resign;
  if ($("#opponent")) $("#opponent").onclick = changeOpponent;
}
