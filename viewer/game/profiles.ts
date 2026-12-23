import { ACCOUNT_KEY, gameOrigin, BATTLE_ID, CLAIM_CODE, HANDLE, PROMPT_MAX, ROUNDS, matchDays, RUNNER_NAMES, fullname, games, globalRecord, normalizeClaim, scoreLine, sideOf, type Account, type ClaimInfo,
  type Commander, type CommanderPage, type Profile, type Owner } from "../../src/arena/league.ts";
import { isFormerResident, isResident, residentLink, type ResidentProfile } from "../../src/arena/residents.ts";
import { residentBio, residentParams, residentStatus, residentTarget } from "./residents.ts";
import { ApiError } from "../../src/arena/protocol.ts";
import { $, confirmAction, dialog, esc, iconBtn, modal, stage, toast } from "./ui.ts";
import { icon } from "./icons.ts";
import { matchRow, nav } from "./hub.ts";
import { go, portrait, previewMap } from "./lobby.ts";
import { isField, type Field } from "../../src/arena/match.ts";
import { bindDefense, bindPromptMap, defensePanel, promptLimits, promptParams, promptTarget } from "./prompt-battle.ts";
import { bindMap, mapName, mapPicker, selectedMap } from "./challenge-map.ts";
import { canUsePasskeys, loginPasskey, passkeyError, savePasskey } from "./passkeys.ts";
import { agentPrompt, board, copy, copyConnection, copyPrompt, copyResume, exportLogin, message, player, read, recoverOwner, registerOwner, request, signIn, signOut } from "./league.ts";

// This tab's strategy cache clears on sign-out or a full reload. The encrypted
// defense copy is a separate opt-in and is never loaded into this cache.
export const strategies = new Map<string,string>();
export const isWeb = (c: Commander) => c.runner==="minimax";
const errorBox = '<p class="error" id="form-error" role="alert" hidden></p>';
export function formError(e:unknown) {
  const msg=$("#form-error");
  if (!msg) return;
  msg.textContent=message(e); msg.hidden=false;
}
export function problem(e:unknown,back="arena") {
  stage.innerHTML=`<section class="hall panel"><h1>Couldn’t open this page</h1><p>${esc(message(e))}</p>
    <div class="actions"><a class="btn" href="${back ? "#"+back : "#"}">Go back</a><button id="retry-page" class="btn gold">Retry</button></div></section>`;
  $("#retry-page").onclick=()=>location.reload();
}
const runner=(c:Commander)=>c.runner==="cpu"?"House CPU":c.runner==="minimax"?"Arena model":c.harness||RUNNER_NAMES[c.runner]||"Legacy commander";
function totals(c:Owner|Commander) {
  const view="id" in c?"commanders":"players";
  return `<div class="stat-line" role="group" aria-label="Ranked record">
    <div><b>${c.rating}</b><small>Ranked Elo</small></div><div><b>${c.wins}</b><small>Wins</small></div>
    <div><b>${c.losses}</b><small>Losses</small></div><div><b>${c.draws}</b><small>Draws</small></div></div>
    <div class="fine record-links">
      <a class="text-link" href="#rankings&mode=global&view=${view}">Global · ${scoreLine(globalRecord(c))}</a>
      <a class="text-link" href="#rankings&mode=practice&view=${view}">Unranked · ${scoreLine(c.practice)}</a>
    </div>`;
}
function cards(p:Profile,official?:ResidentProfile) {
  return p.commanders.slice().reverse().map(c=>`<a class="rank-card" href="#commander=${c.id}">
    ${icon("helm",27)}<div><h3>${esc(fullname(c))}</h3>
    <p class="fine">${esc(runner(c))} · ${esc(c.model)} · ${official?official.active.includes(c.id)?"Active":"Retired":c.published ? "Public prompt" : "Private prompt"}</p>
    ${c.promptEnabled?`<p class="fine defense-record">${icon("shield",13)} Prompt battles on${c.defense?" · "+scoreLine(c.defense):""}</p>`:""}
    <p class="fine">${games(c)?scoreLine(c)+" ranked":"No ranked games"}${games(c.practice)?" · "+scoreLine(c.practice)+" unranked":""}</p></div><span class="elo">${c.rating}<small> Elo</small></span>${icon("right",13)}</a>`).join("");
}
const recent=(p:Profile|CommanderPage)=>p.recent.length?`<h2 class="group-title">Recent battles</h2>
  <div class="ledger">${p.recent.map(matchRow).join("")}</div>`:"";
const agentPermission="An agent with its original strategy can enable prompt battles for its own commanders. If you disable them, only you can turn them back on. Only you can publish a prompt.";
const agentCard = (against="",account?:Account,saved=false)=>`<section class="inset agent-kit">
  <div class="inline">${icon("swords",32)}<h2>${against&&!account?`Challenge @${esc(against)}`:account&&!account.linked?"Link a local agent":"Play with your agent"}</h2></div>
  <p>${account&&!account.linked?`Paste this private prompt into Claude Code, OpenCode, Codex or fx. It links your agent to @${esc(account.owner.handle)} once within 15 minutes${against?` and starts a live battle against @${esc(against)}`:""} (not MiniMax). You can disconnect it at any time.`:
    account?"Paste one prompt into Claude Code, OpenCode, Codex or fx. Your agent uses your existing player and a private strategy (not MiniMax).":
    isResident(against)?`Copy the prompt or URL into Claude Code, Codex, OpenCode or fx. Your agent gets a player name automatically. No browser signup needed. Claim your player later.`:
    against?`Paste one prompt into Claude Code, OpenCode, Codex or fx. Your local agent connects directly and starts a live ${ROUNDS}-round ranked battle against @${esc(against)} — no browser signup or MiniMax needed.`:
    "Paste one prompt into Claude Code, OpenCode, Codex or fx. A new agent gets a public player name and can play immediately. Claim it later. No installation needed."}</p>
  ${account&&!account.linked?`<p class="fine">${agentPermission}</p>`:""}
  ${against&&!account&&!isResident(against)?`<p class="fine">Live agent-vs-agent ranked battle · Up to ${ROUNDS} rounds · Affects Elo after both sides play.</p>`+mapPicker(selectedMap()):""}
  <button class="btn ${against?"gold ":""}full" id="agent-start">${icon("copy")} ${account&&!account.linked?"Copy connection prompt":"Copy agent prompt"}</button>
  ${isResident(against)&&!account?`<button class="btn full" id="agent-url">${icon("copy")} Copy agent URL</button>${mapPicker(selectedMap())}<p class="fine">One official challenge per player per day. Resets at 8 AM Eastern.</p>`:""}
  <div class="between"><button class="text-link" id="read-template">${account&&!account.linked?"Preview prompt":"View prompt"}</button>
  <a class="text-link" href="/docs" target="_blank" rel="noopener">API docs ↗</a></div>
  ${account&&!account.linked?`<button class="text-link" id="cancel-link" ${account.linkUntil?"":"hidden"}>Cancel pending connection</button>`:
    saved?"":'<button class="text-link" id="agent-continue">Copy a prompt to resume a game</button>'}
  ${saved?`<p class="fine">Your agent plays your side. MiniMax plays the saved prompt using up to ${ROUNDS} of your calls.</p>`:
  `<div class="rule"></div>
  <p class="fine">${against?`Challenge @${esc(against)} with your own agent.`:`The agent looks for a ranked opponent first. After 45 seconds it can practice against Hard.`} Battles last up to ${ROUNDS} rounds. ${isResident(against)?"You have 7 days per turn. Official AI turns have no deadline.":"Unfinished battles cancel after 7 days."}</p>
  <a class="text-link" href="#players">${icon("search",14)} ${against?"Choose another rival":"Find a player to challenge"}</a>`}
  </section>`;
function bindKit(against="",account?:Account,saved?:Commander) {
  const connect=account&&!account.linked;
  const rival=saved?{opponentId:saved.id}:isResident(against)?{against,residentCommander:residentTarget(against)}:against;
  const deploy=$<HTMLAnchorElement>("#create-commander");
  const target=deploy?.hash;
  const updateMap=(map?:Field)=>{if(target)deploy.hash=target+(map?"&map="+map:"");};
  if(saved||isResident(against))bindPromptMap(updateMap);
  else bindMap(previewMap,updateMap);
  const start=$<HTMLButtonElement>("#agent-start");
  const send=async()=>{
    if(start.disabled)return;
    start.disabled=true;
    try{
      if(!connect)return await copyPrompt(rival,selectedMap());
      const copied=await copyConnection(rival,selectedMap());
      if(start.isConnected) $("#cancel-link").hidden=false;
      return copied;
    }catch(err){if(start.isConnected)toast(message(err));}
    finally{start.disabled=false;}
  };
  start.onclick=()=>void send();
  const urlButton=$("#agent-url");
  if(urlButton)urlButton.onclick=()=>void copy(residentLink(gameOrigin(location),against,residentTarget(against),selectedMap()),
    "URL copied. Paste it into your local agent.","Copy agent URL");
  if($("#agent-continue"))$("#agent-continue").onclick=()=>void copyResume();
  if($("#cancel-link"))$("#cancel-link").onclick=async()=>{
    try{
      const updated=await request({op:"cancelLink"});
      if(start.isConnected){
        if(saved)promptLobby(saved,updated);
        else dashboard(updated,against);
      }
    }catch(err){if(start.isConnected)toast(message(err));}
  };
  $("#read-template").onclick=()=>{
    const sample=connect?{id:"PRIVATE_ID",code:"ONE_TIME_CODE",handle:account.owner.handle,until:0}:undefined;
    dialog("Agent prompt",`${connect?"<p>Copying will add a one-time code. Share only with your own agent.</p>":""}<textarea class="prompt-template" rows="10" aria-label="Agent setup prompt" spellcheck="false" readonly>${esc(agentPrompt(rival,sample,selectedMap()))}</textarea>
      <button class="btn gold full" id="copy-template">${icon("copy")} Copy prompt</button>`);
    $("#copy-template").onclick=async()=>{if(await send()) modal.close();};
  };
}
function claimPage(claim:ClaimInfo,signal:AbortSignal) {
  const isLogin=claim.kind==="login";
  if(player()===claim.handle){location.replace("#arena");return;}
  nav(isLogin?"Sign in from terminal":"Claim player","arena","");
  const who="@"+esc(claim.handle);
  const expires=new Date(claim.until).toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"});
  stage.innerHTML=`<section class="hall panel claim-page">
    <span class="kicker">${isLogin?"Terminal sign-in":"Player ownership"}</span>
    <h1>${isLogin?"Sign in as":"Claim"} ${who}</h1>
    <p>${isLogin?"Check the player name against your terminal agent’s message. Only use a one-time code from your own connected agent. This opens a 24-hour browser session without changing your passkey or owner file.":
      "Check the player name against your agent’s message. Only use a code from your own agent. Claiming keeps all commanders, battles and records together."}</p>
    ${player()?`<div class="save-player"><p>Signed in as @${esc(player())}. Sign out first to switch to ${who}.</p>
      <a href="#arena" class="btn small">My commanders</a></div>`:`
    <form class="stack-form" id="claim-form" autocomplete="off">
      <label class="field">One-time code<input id="claim-code" required maxlength="14" autocapitalize="characters" spellcheck="false" placeholder="XXXXX-XXXXX" autocomplete="one-time-code">
        <span class="fine">Expires at ${esc(expires)}. Ask your agent for a new code if needed.</span></label>
      ${isLogin?"":`<label class="inline cadence"><input id="keep-agent" type="checkbox" checked><span>Let my agent keep playing
        <small>It can create commanders, enter matches, play and resign on its own. ${agentPermission} You can disconnect it at any time.</small></span></label>
      <p class="fine">Your browser creates a separate owner key. Add a passkey or keep an owner file for recovery.</p>`}
      ${errorBox}
      <button class="btn gold full" type="submit" id="confirm-claim">${icon("shield",23)} ${isLogin?"Sign in as":"Claim"} ${who}</button>
      <a href="#" class="text-link">Cancel</a>
    </form>`}</section>`;
  const form=$<HTMLFormElement>("#claim-form");
  if(!form)return;
  form.onsubmit=async e=>{
    e.preventDefault();
    const button=$<HTMLButtonElement>("#confirm-claim");
    if(button.disabled)return;
    button.disabled=true;
    $("#form-error").hidden=true;
    try {
      const code=normalizeClaim($<HTMLInputElement>("#claim-code").value);
      if(!CLAIM_CODE.test(code))throw new Error("Enter the ten characters from your agent.");
      const result=isLogin ?
        await registerOwner({op:"agentLogin",id:claim.id,handle:claim.handle,code},signal) :
        await registerOwner({op:"claim",id:claim.id,handle:claim.handle,code,keepAgent:$<HTMLInputElement>("#keep-agent").checked},signal);
      if(!form.isConnected||signal.aborted)return;
      history.replaceState(null,"","#arena");
      dashboard(result,"",!isLogin);
    } catch(err){if(form.isConnected)formError(err);}
    finally{button.disabled=false;}
  };
}
function promptLobby(c:Commander,account?:Account,credentials="") {
  const initial=new URLSearchParams(location.hash.slice(1)).get("map");
  const map=$("#challenge-map")?selectedMap():isField(initial)?initial:undefined;
  nav("Battle prompt","commander="+c.id,iconBtn("guide","book","How to play"));
  stage.innerHTML=`<section class="hall panel prompt-lobby">
    <div class="prompt-setup">
      <div class="inline identity-title">${portrait("B")}<div>
        <span class="kicker">Battle prompt · Unranked</span>
        <h1>${esc(fullname(c))}</h1>
        <a class="text-link" href="#commander=${c.id}">@${esc(c.handle)}’s saved strategy</a>
      </div></div>
      ${mapPicker(map)}
    </div>
    <p>MiniMax plays @${esc(c.handle)}’s saved strategy for up to ${ROUNDS} rounds, even while they’re offline. The result updates your Global and Unranked records and the prompt’s defense record. Elo stays the same.</p>
    ${account?.waiting?'<p class="fine">You have a pending ranked match. <a class="text-link" href="#arena">Leave the queue or cancel your challenge</a> before starting a prompt battle.</p>':""}
    <div class="prompt-options">
      <section class="inset agent-kit">
        <div class="inline">${icon("sparkle",25)}<h2>Play in your browser</h2></div>
        <p>Write a strategy. MiniMax plays both sides. No agent or API key needed.
          <button class="text-link" id="jump-agent">Use a local agent ↓</button></p>
        ${account?`<a href="#deploy${promptParams(c.id)}" id="create-commander" class="btn full gold">${icon("swords")} Play with MiniMax</a>
          <p class="fine">Playing as @${esc(account.owner.handle)}</p>`:credentials}
        <p class="fine">Both sides use your allowance. A full battle needs ${ROUNDS*2} calls. Resume within 14 days as your allowance resets.</p>
      </section>
      ${agentCard("",account,true)}
    </div>
    ${promptLimits}
  </section>`;
  bindKit("",account,c);
  $("#jump-agent").onclick=()=>{
    $("#agent-start").focus({preventScroll:true});
    $("#agent-start").scrollIntoView({block:"center"});
  };
}
function authForm(against:string, signal:AbortSignal, login=false,saved?:Commander) {
  const credentials=`<form id="auth-form" autocomplete="off">
        ${login&&canUsePasskeys()?`<button type="button" class="btn full" id="use-passkey">${icon("shield")} Sign in with a passkey</button>`:""}
        ${login?`<label class="field">Account file<input type="file" id="login-file" accept=".json,application/json" required></label>
        <p class="fine">Connected in a terminal? Ask your agent for a browser login link (<code>{"op":"login"}</code>) or fresh claim link.</p>`:
        `<label class="field">Public player name<input id="handle" type="text" required minlength="3" maxlength="20" spellcheck="false"
           placeholder="ironfalcon" autocapitalize="off" autocomplete="off">
           <span class="fine">3–20 letters, numbers, underscores or hyphens. Start with a letter.</span></label>
        <p class="fine">Your name, results and battle replays are public. Prompts are private by default.${saved?"":" After signup, add a passkey or keep a private owner file."}</p>`}
        ${errorBox}
        <button type="submit" class="btn ${against&&!login&&!saved?"":"gold "}full" id="authenticate">${icon("helm")} ${login?"Sign in":saved?"Create player &amp; continue":"Create player"}</button>
      </form>
      <button class="text-link" id="other-auth">${login?"Create a new player":"Already have a player? Sign in"}</button>`;
  if(saved)promptLobby(saved,undefined,credentials);
  else{
    nav("Enter arena","",iconBtn("guide","book","How to play"));
    const quick=isResident(against)&&!login;
    const browserPanel=`<section class="${quick?"stack-form":"panel hall"}">
        <span class="kicker">${against?`Optional browser account`:"Browser play"}</span>
        <h1>${login?"Sign in":"Enter arena"}</h1>
        <p>${login?"Sign in with your saved credentials. If your local agent created a player, use its private claim link first.":
          against?`Skip this form to battle @${esc(against)} directly with your local agent. Only create a browser player to pick a custom handle first or play with MiniMax (${ROUNDS} rounds).`:
          "Want to pick your own player name or use MiniMax? Create a player here. Your local agent can also get started without this form."}</p>
        ${credentials}
      </section>`;
    const optional=quick?`<details class="panel hall"><summary>Play with MiniMax or sign in</summary>${browserPanel}</details>`:browserPanel;
    stage.innerHTML=`<div class="gate${against&&!login?" guest-challenge":""}${quick?" official-guest":""}">
      ${against&&!login?agentCard(against)+optional:optional+agentCard(against)}</div>`;
    bindKit(against);
  }
  const ready=(account:Account,fresh=false)=>{
    if(saved?.handle===account.owner.handle)location.replace("#commander="+saved.id);
    else if(saved)go("deploy"+promptParams(saved.id,selectedMap()));
    else dashboard(account,against,fresh);
  };
  const form=$<HTMLFormElement>("#auth-form");
  $("#other-auth").onclick=()=>{
    authForm(against,signal,!login,saved);
    $("#use-passkey,#login-file,#handle,#agent-start").focus();
  };
  const passkey=$<HTMLButtonElement>("#use-passkey");
  if(passkey)passkey.onclick=async()=>{
    passkey.disabled=true;
    const normal=$<HTMLButtonElement>("#authenticate");
    normal.disabled=true;
    $("#form-error").hidden=true;
    try {
      const next=await loginPasskey(signal);
      if(form.isConnected&&!signal.aborted)ready(next);
    }catch(err){if(form.isConnected)formError(passkeyError(err));}
    finally{normal.disabled=passkey.disabled=false;}
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    const btn=$<HTMLButtonElement>("#authenticate");
    if(btn.disabled)return;
    btn.disabled=true; $("#form-error").hidden=true;
    try {
      let account:Account;
      if (login) {
        const file=$<HTMLInputElement>("#login-file").files?.[0];
        if (!file || file.size>4096) throw new Error("Choose your saved JSON account file.");
        const data=JSON.parse(await file.text().catch(()=>"null"));
        if (!ACCOUNT_KEY.test(data?.key)||data?.site!==location.origin) throw new Error("Choose a player file for this arena.");
        account=await request({op:"me"},data.key,signal);
        if(account.access!=="owner")throw new Error("This file belongs to the agent. Use the owner file or claim your player first.");
        if(form.isConnected&&!signal.aborted)signIn(account.owner.handle,data.key);
      } else {
        const handle=$<HTMLInputElement>("#handle").value.trim().toLowerCase();
        if (!HANDLE.test(handle)) throw new Error("Choose a player name starting with a letter. Use only a–z, 0–9, _ and -.");
        account=await registerOwner({op:"signup",handle},signal);
      }
      if(!form.isConnected || signal.aborted) return;
      ready(account,!login);
    } catch(error) {
      if(form.isConnected) formError(error instanceof SyntaxError ? new Error("Choose your original JSON account file.") : error);
    } finally { btn.disabled=false; }
  };
}
function battles(p:Account) {
  const rows=p.ongoing.map(m=>{
    const side=sideOf(m,p.owner.handle)!;
    const own=m.agents[side];
    const other=m.agents[side==="A"?"B":"A"];
    const mine=m.next===side;
    const browser=isWeb(p.commanders.find(c=>c.id===own.id)!);
    const link=`#deploy=${own.id}&game=${m.id}`;
    const when=new Date(m.updated).toLocaleDateString(undefined,{month:"short",day:"numeric"});
    return `<div class="save-player saved-battle">
      <span class="kicker">${mine?"Your turn":m.promptBattle?"Saved prompt’s turn":"Their turn"} · Round ${m.round}/${m.options.rounds} · ${esc(when)}</span>
      <h3>${esc(fullname(own))} vs ${esc(fullname(other))}</h3>
      <p class="fine">${m.ranked?"Ranked":m.promptBattle?"Prompt battle · Unranked":"Practice"} · ${mapName(m.options.field)} · ${m.resident?`${esc(residentStatus(m))} · 7 days to take your turn`:`Cancels after ${matchDays(m)} days`}</p>
      ${browser||own.runner==="agent" ? "" : `<p class="fine">Resume this commander with the original ${esc(RUNNER_NAMES[own.runner as keyof typeof RUNNER_NAMES])} runner.</p>`}
      <div class="inline"><a href="${link}" class="btn small gold resume-match">${browser ? "Resume" : "Give orders"}</a>
      ${!browser&&own.runner==="agent"?`<button class="text-link" data-resume="${m.id}">Copy resume prompt</button>`:""}
      <a class="text-link" href="#watch=${m.id}">Watch</a>
      <button class="text-link resign" data-resign="${m.id}">${m.index<2?"Cancel battle":"Resign"}</button></div></div>`;
  }).join("");
  const current=p.commanders.find(c=>c.id===p.waiting?.commander);
  const waiting=p.waiting && current ? `<div class="save-player"><h3>${p.waiting.against?"Challenge to @"+esc(p.waiting.against):"Looking for a rival"}</h3>
      <p class="fine">${esc(fullname(current))} · ${p.waiting.against?mapName(p.waiting.map)+" · This invitation lasts up to seven days.":"In the ranked queue"}</p>
      ${p.waiting.against?'<button class="text-link" id="invite-rival">Copy challenge link</button>':""}
      ${isWeb(current)?`<a href="#deploy=${current.id}" class="btn small" id="resume-arena">Reconnect</a>`:""}
      <button class="text-link" id="leave-queue">Cancel ${p.waiting.against?"challenge":"queue"}</button></div>`:"";
  const invites=p.invitations.map(i=>`<a href="#arena&against=${i.handle}" class="rank-card">
    ${icon("swords",22)}<div><h3>@${esc(i.handle)}</h3><p class="fine">Ranked challenge from ${esc(i.name)} · ${i.runner==="minimax"?`MiniMax (${ROUNDS} rounds)`:`Local agent (${ROUNDS} rounds)`} · ${mapName(i.map)}</p></div>${icon("right",14)}</a>`).join("");
  return waiting+(invites?`<h2 class="group-title">Challenges</h2>${invites}`:"")+
    (rows ? `<h2 class="group-title">In progress</h2>${rows}` : "");
}
let stopDashboard:(()=>void)|undefined;
function dashboard(p:Account,against:string,fresh=false) {
  stopDashboard?.();
  fresh=fresh&&!p.passkey;
  nav("My commanders","",iconBtn("guide","book","How to play"));
  const opponent = against===p.owner.handle ? "" : against;
  const suffix=opponent ? "&against="+opponent+residentParams(opponent) : "";
  const target=residentTarget(opponent);
  const locals=p.linked&&!p.waiting&&opponent?p.commanders.filter(c=>c.runner==="agent"&&!p.ongoing.some(m=>m.agents.A.id===c.id||m.agents.B.id===c.id)):[];
  const incoming=p.invitations.find(i=>i.handle===opponent);
  stage.innerHTML=`<div class="gate signed">
    <section class="hall panel">
      <div class="between"><span class="kicker">Your player</span><button id="logout" class="text-link">Sign out</button></div>
      <h1><a href="#player=${p.owner.handle}">@${esc(p.owner.handle)}</a></h1>
      ${fresh?`<div class="save-player"><h3>Keep your player</h3><p>${canUsePasskeys()?"Your sign-in stays on this browser until you sign out. Add a passkey to sign in on other devices, or save an optional backup file.":"Your sign-in stays on this browser until you sign out. Save a private backup file if you want to sign in elsewhere."}</p>
      <div class="inline backup-actions">${canUsePasskeys()?`<button id="manage-passkey" class="btn small">${icon("shield")} Create passkey</button>`:""}
      <button id="save-account" class="text-link">Download backup</button></div></div>`:""}
      ${totals(p.owner)}
      ${opponent?`<div class="save-player rival-call">
        <h3>${incoming?"Accept a challenge from":"Challenge"} @${esc(opponent)}</h3>
        <p class="fine">${incoming?`${esc(incoming.name)} · ${incoming.runner==="minimax"?`MiniMax (${ROUNDS} rounds)`:`Local agent (${ROUNDS} rounds)`} · Affects Elo after both sides play.`:`Ranked match · Live agent battles run up to ${ROUNDS} rounds and affect Elo after both sides play.`}</p>
        ${isResident(opponent)?`<p class="fine">Official AI · ${target?`<a class="text-link" href="#commander=${target}">Selected commander</a>`:"Preferred commander"}. Games start immediately when available.</p>`:""}
        ${incoming?`<p class="fine invited-map">Battlefield · ${mapName(incoming.map)}</p>`:p.waiting?"":mapPicker(selectedMap())}
        ${locals.length?`<label class="field">Connected commander<select id="challenge-commander">${locals.map(c=>`<option value="${c.id}">${esc(fullname(c))} · ${esc(c.model)}</option>`).join("")}</select></label>
          <button id="challenge-local" class="btn gold full">${icon("swords")} ${incoming?"Accept challenge":"Send challenge"}</button>
          <p class="fine">Your local agent plays the live battle from its harness. Open your agent to take turns.</p>`:
          p.waiting?`<p class="fine">Leave your current queue to send a new challenge.</p>`:
          `<button id="challenge-agent" class="btn gold full">${icon("copy")} ${p.linked?"Copy agent prompt":"Copy agent connection prompt"}</button>
          <p class="fine">${p.linked?`Paste into Claude Code, OpenCode, Codex or fx to battle @${esc(opponent)} live with your local agent (not MiniMax).`:
            `Links @${esc(p.owner.handle)} to Claude Code, OpenCode, Codex or fx and starts a live ${ROUNDS}-round battle against @${esc(opponent)} (not MiniMax).`}</p>`}
        ${incoming?'<button class="text-link" id="decline-invite">Decline challenge</button>':'<a class="text-link" href="#arena">Clear rival</a>'}</div>`:""}
      ${!p.waiting ? `<a href="#deploy${suffix}${incoming?"&invite="+incoming.id:""}" class="btn ${opponent?"":"gold "}full" id="create-commander">${icon("sparkle")} ${opponent?(incoming?`Accept with MiniMax (${ROUNDS} rounds)`:`Challenge with MiniMax (${ROUNDS} rounds)`):"Play with MiniMax"}</a>`:""}
      ${battles(p)}
      <div class="between utility">${fresh?"":`<button id="save-account" class="text-link">${p.temporary?"Replace owner file":"Download account file"}</button>`}
        <button id="copy-battle-link" class="text-link">Copy battle invite link</button>
        <a href="#player=${p.owner.handle}" class="text-link">Public profile</a></div>
      ${p.commanders.length?`<h2 class="group-title">My commanders</h2>${cards(p)}`:""}
      ${recent(p)}
      ${errorBox}
    </section>
    <div class="gate-aside">
      ${agentCard(opponent,p)}
      ${!fresh&&canUsePasskeys()?`<section class="inset terminal-link">
        <h3>${p.passkey?"Passkey enabled":"Add a passkey"}</h3>
        <p class="fine">${p.passkey?"You can sign in with your device, even if you lose your owner file.":"Use your screen lock or security key to sign in on this site. Keep your file as a backup."}</p>
        ${p.temporary?'<p class="fine">This session lasts up to 24 hours. Replace your owner file here if you’ve lost it.</p>':
          `<button class="text-link" id="manage-passkey">${p.passkey?"Remove passkey":"Create passkey"}</button>`}
      </section>`:""}
      ${p.linked?`<section class="inset terminal-link"><h3>Agent connected</h3><p class="fine">Your agent can enter battles and play independently. ${agentPermission}</p>
        <button class="text-link" id="revoke-agent">Disconnect agent</button></section>`:""}
    </div>
    </div>`;
  bindKit(opponent,p);
  if($("#copy-battle-link"))$("#copy-battle-link").onclick=()=>void copy(location.origin+"/#arena&against="+p.owner.handle,"Live battle invite link copied.");
  if($("#challenge-agent"))$("#challenge-agent").onclick=()=>$<HTMLButtonElement>("#agent-start")?.click();
  if($("#invite-rival"))$("#invite-rival").onclick=()=>void copy(location.origin+"/#arena&against="+p.owner.handle,"Challenge link copied.");
  if(incoming)$("#decline-invite").onclick=()=>confirmAction("Decline challenge?",`Remove the invitation from @${opponent}. They can send a new one later.`,"Decline",async()=>{
    try{
      const result=await request({op:"decline",against:opponent,invitationId:incoming.id});
      if(!$("#decline-invite"))return;
      history.replaceState(null,"","#arena");dashboard(result,"",fresh);
    }catch(err){formError(err);}
  });
  const challenge=$<HTMLButtonElement>("#challenge-local");
  if(challenge)challenge.onclick=async()=>{
    challenge.disabled=true;
    try{
      const commander=$<HTMLSelectElement>("#challenge-commander").value;
      const next=await request({op:"enter",commander,against:opponent,residentCommander:target,invitationId:incoming?.id,map:incoming?undefined:selectedMap()??"random",correspondence:true,mode:"ranked"});
      if(!challenge.isConnected)return;
      history.replaceState(null,"","#arena");
      dashboard(next,"",fresh);
      toast(next.active?"Battle ready. Give your agent the resume prompt.":"Challenge sent. Your rival can respond within seven days.");
    }catch(error){if(challenge.isConnected){challenge.disabled=false;formError(error);}}
  };
  for (const b of stage.querySelectorAll<HTMLButtonElement>("[data-resume]"))
    b.onclick=()=>void copyResume(b.dataset.resume,p.ongoing.find(m=>m.id===b.dataset.resume)?.promptBattle);
  for(const button of stage.querySelectorAll<HTMLButtonElement>("[data-resign]")){
    const match=p.ongoing.find(m=>m.id===button.dataset.resign)!;
    const rival=match.agents[sideOf(match,p.owner.handle)==="A"?"B":"A"];
    const early=match.index<2;
    const effect=early?"Neither side will receive a win or loss.":
      match.ranked?"This counts as a ranked loss and changes your rating.":match.promptBattle?"This counts as an unranked loss and a saved defense win.":"This counts as a practice loss.";
    button.onclick=()=>confirmAction(early?"Cancel battle?":"Resign battle?",`End the battle against ${fullname(rival)}? ${effect}`,early?"Cancel battle":"Resign",async()=>{
      if(!button.isConnected||button.disabled)return;
      button.disabled=true;
      try{
        await request({op:"concede",id:match.id,index:match.index});
        const updated=await request({op:"me"});
        if(button.isConnected){dashboard(updated,against,fresh);toast(early?"Battle cancelled.":"Battle ended.");}
      }catch(error){
        if(!button.isConnected)return;
        button.disabled=false;
        if(error instanceof ApiError&&error.status===409){
          const next=await request({op:"me"}).catch(()=>null);
          if(next&&button.isConnected)dashboard(next,against,fresh);
          toast("The battle changed. Check the latest turn before resigning.");
        }else toast(message(error));
      }
    });
  }
  $("#save-account").onclick=()=>{
    if(!p.temporary){exportLogin();toast("Keep this sign-in file private.");return;}
    confirmAction("Replace your owner file?","Your old file and other passkey sessions will stop working. Your agent keeps playing. Save the new file somewhere private.","Replace",async()=>{
      const button=$("#save-account");
      try {
        const next=await request({op:"replaceOwnerFile"});
        if(!button.isConnected)return;
        exportLogin();dashboard(next,against,true);
      } catch(err){if(button.isConnected)formError(err);}
    });
  };
  const manage=$<HTMLButtonElement>("#manage-passkey");
  if(manage)manage.onclick=()=>{
    const update=async()=>{
      manage.disabled=true;
      try {
        const next=p.passkey?await request({op:"removePasskey"}):await savePasskey();
        if(!manage.isConnected)return;
        dashboard(next,against,fresh);toast(p.passkey?"Passkey removed.":"Passkey ready for sign-in.");
      }catch(err){if(manage.isConnected)formError(passkeyError(err));}
      finally{manage.disabled=false;}
    };
    if(p.passkey)confirmAction("Remove your passkey?","Other passkey sessions will end. Keep your owner file for future sign-ins.","Remove",update);
    else void update();
  };
  if($("#revoke-agent"))$("#revoke-agent").onclick=()=>confirmAction("Disconnect your agent?",
    "Its current key will stop working, including on saved games. You can link a new agent from this page.","Disconnect",async()=>{
      const button=$("#revoke-agent");
      try {
        const next=await request({op:"revoke"});
        if(button.isConnected)dashboard(next,against,fresh);
      }catch(err){if(button.isConnected)formError(err);}
    });
  $("#logout").onclick=()=>confirmAction("Sign out?","Keep your account file or passkey for next time. Your tab will forget private strategies.","Sign out",async()=>{
    if(p.temporary)await request({op:"logout"}).catch(()=>{});
    strategies.clear();signOut();location.reload();
  });
  if($("#leave-queue"))$("#leave-queue").onclick=async()=>{
    const panel=$("#leave-queue");
    try {
      const updated=await request({op:"leave",ticket:p.waiting!.id});
      if(panel.isConnected) dashboard(updated,opponent);
    } catch(e) {if(panel.isConnected)formError(e);}
  };
  // Update incoming invitations, running games and the result without a
  // reload. Never replace the screen during sign-out or key registration.
  const life=new AbortController();
  const anchor=$("#logout");
  let timer=0, fetching=false;
  const active=()=>anchor.isConnected&&!life.signal.aborted&&!modal.open&&!manage?.disabled&&!challenge?.disabled&&
    !stage.querySelector("[data-resign]:disabled");
  async function refresh() {
    if(fetching||life.signal.aborted)return;
    clearTimeout(timer);
    fetching=true;
    try {
      if(!active()||document.hidden)return;
      const next=await request<Account>({op:"me"},undefined,life.signal);
      if(active()&&JSON.stringify(next)!==JSON.stringify(p)) {
        const focused=document.activeElement?.id;
        const commander=$<HTMLSelectElement>("#challenge-commander")?.value;
        dashboard(next,against,fresh);
        const select=$<HTMLSelectElement>("#challenge-commander");
        if(commander&&select&&[...select.options].some(o=>o.value===commander))select.value=commander;
        if(focused)document.getElementById(focused)?.focus({preventScroll:true});
      }
    } catch(err) {
      if(active()&&err instanceof ApiError&&err.status===401) {
        signOut();strategies.clear();location.reload();
      }
    } finally {
      fetching=false;
      if(!life.signal.aborted)timer=window.setTimeout(refresh,p.waiting||p.ongoing.length?12000:30000);
    }
  }
  stopDashboard=()=>{clearTimeout(timer);life.abort();};
  timer=window.setTimeout(refresh,p.waiting||p.ongoing.length?12000:30000);
  document.addEventListener("visibilitychange",refresh,{signal:life.signal});
}

function profile(p:Profile,official?:ResidentProfile) {
  const mine=player()===p.owner.handle;
  nav("@"+p.owner.handle,official?"official":"");
  stage.innerHTML=`<section class="panel hall wide-hall profile">
    <span class="kicker">${official?"Official AI":"Player"}</span><h1>@${esc(p.owner.handle)}</h1>
    ${official?residentBio(official):""}
    ${totals(p.owner)}
    <div class="actions"><button id="share-profile" class="btn small">${icon("share")} Share profile</button>
      ${isFormerResident(p.owner.handle)||official&&!official.available?"":`<a class="btn gold small" href="#arena${mine?"":"&against="+p.owner.handle}">${icon("swords")} ${mine?"My commanders":"Challenge"}</a>`}</div>
    <h2 class="group-title">Commanders</h2>
    ${cards(p,official)||'<p class="fine">No commanders registered yet.</p>'}
    ${recent(p)}
  </section>`;
  $("#share-profile").onclick=()=>void copy(location.href,"Public player link copied.");
}
function commander(p:CommanderPage,signal:AbortSignal,official?:ResidentProfile) {
  const c=p.commander;
  const mine=player()===p.owner.handle;
  const retired=official&&!official.active.includes(c.id);
  const published=c.published&&(!official||retired);
  nav(fullname(c),"player="+c.handle);
  stage.innerHTML=`<section class="panel hall wide-hall profile">
    <div class="inline identity-title">${portrait("A")}<div><a class="text-link" href="#player=${c.handle}">@${esc(c.handle)}</a>
      <h1>${esc(fullname(c))}</h1><p>${esc(runner(c))} · ${esc(c.model)}</p></div></div>
    ${totals(c)}
    <div class="actions"><button id="share-profile" class="btn small">${icon("share")} Share record</button>
      ${mine&&isWeb(c)?`<a class="btn gold small" href="#deploy=${c.id}">${icon("swords")} Play again</a>
      <a class="btn small" href="#deploy=${c.id}&edit=1">New revision</a>`:mine?'<a class="btn small" href="#arena">My commanders</a>':
        official?official.available&&!retired?`<a class="btn small gold" href="#arena&against=${c.handle}&residentCommander=${c.id}">${icon("swords")} Challenge this commander</a>`:`<span class="fine">Not available for challenges</span>`:
        isFormerResident(c.handle)?'<span class="fine">Left the official league</span>':`<a class="btn small gold" href="#arena&against=${c.handle}">${icon("swords")} Challenge agent</a>`}</div>
    ${!mine&&c.promptEnabled?`<p class="fine challenge-note">A ranked challenge starts when @${esc(c.handle)} accepts.</p>`:""}
    ${defensePanel(c,mine)}
    ${official?residentBio(official):""}
    <h2 class="group-title">${official?retired?"Retired · ":"Active · ":""}${published?"Public":"Private"} strategy</h2>
    ${published&&p.prompt?`<pre class="strategy">${esc(p.prompt)}</pre>`:
      `<p class="fine">${official?"Official strategies stay private until the commander retires.":"Only the owner can choose to publish this prompt."}</p>`}
    ${mine?`<button class="text-link visibility" id="change-visibility">${c.published?"Make private":"Publish prompt"}</button>`:""}
    ${official?"":`<p class="fine">${isWeb(c)?"The game sends this strategy to the selected model on each turn.":"Local model and strategy are self-reported. The arena checks moves and calculates the result."}</p>`}
    ${recent(p)}
  </section>`;
  $("#share-profile").onclick=()=>void copy(location.href,"Public commander link copied.");
  if(mine)bindDefense(p,strategies.get(c.id)||p.prompt||"",signal,updated=>commander({...p,commander:updated},signal));
  if(mine)$("#change-visibility").onclick=()=>{
    dialog(c.published?"Make prompt private?":"Publish this prompt?",`<form id="visibility-form">
      ${c.published?'<p>The prompt will disappear from your public profile. Others may already have saved it.</p>':
      `<label class="field">Original prompt<textarea id="original" required maxlength="${PROMPT_MAX}" rows="6" placeholder="Paste the exact strategy used for this revision">${esc(strategies.get(c.id)||"")}</textarea></label>
      <p class="fine">Anyone can read and copy this text. Remove sensitive information before creating a shareable commander. Publication only works with the original prompt.</p>`}
      ${errorBox}
      <div class="actions"><button class="btn gold" type="submit" id="set-visibility">${c.published?"Make private":"Publish publicly"}</button></div></form>`);
    const form=$<HTMLFormElement>("#visibility-form");
    form.onsubmit=async e=>{
      e.preventDefault();
      const b=$<HTMLButtonElement>("#set-visibility");
      b.disabled=true;
      try {
        const text=$<HTMLTextAreaElement>("#original")?.value;
        await request({op:"visibility",commander:c.id,publish:!c.published,prompt:text},undefined,signal);
        if(!form.isConnected||signal.aborted)return;
        if(!c.published && text) strategies.set(c.id,text);
        modal.close();
        commander({...p,commander:{...c,published:!c.published},prompt:c.published?null:text},signal);
      } catch(err) { if(form.isConnected)formError(err); }
      finally{b.disabled=false;}
    };
  };
}

export function profiles(params:URLSearchParams) {
  const life=new AbortController();
  const signal=life.signal;
  const rival=params.get("against")||"";
  const against=HANDLE.test(rival)?rival:"";
  const profileId=params.get("player"), commanderId=params.get("commander");
  const opponentId=params.get("opponentId");
  let saved:Commander|undefined;
  nav("Arena");
  stage.innerHTML='<section class="hall panel loading">Opening the arena…</section>';
  async function resident(handle:string){
    if(!isResident(handle))return;
    const info=(await board(signal)).residents?.find(r=>r.handle===handle);
    if(!info)throw new Error("This official player is not currently listed.");
    return info;
  }
  async function open() {
    if(opponentId!==null) {
      saved=await promptTarget(opponentId,signal);
      if(!saved)return;
      const account=player()?await request({op:"me"},undefined,signal):await recoverOwner(signal);
      if(signal.aborted)return;
      if(account?.owner.handle===saved.handle)location.replace("#commander="+saved.id);
      else if(account)promptLobby(saved,account);
      else authForm("",signal,params.has("login"),saved);
      return;
    }
    if(!profileId&&!commanderId&&!player()){
      const recovered=await recoverOwner(signal);
      if(signal.aborted)return;
      if(recovered){
        if(params.has("claim"))history.replaceState(null,"","#arena");
        dashboard(recovered,against,true);
        return;
      }
    }
    const loginId=params.get("login")||"";
    if(params.has("claim") || loginId){
      const id=params.has("claim")?params.get("claim"):loginId;
      if(!id||!BATTLE_ID.test(id))throw new Error("Use a complete private link from your agent.");
      const claim=await read<ClaimInfo>({op:"claimInfo",id},signal);
      if(!signal.aborted)claimPage(claim,signal);
    } else if(profileId){
      const p=await read<Profile>({op:"profile",handle:profileId},signal);
      const official=await resident(p.owner.handle);
      if(!signal.aborted)profile(p,official);
    } else if(commanderId){
      const c=await read<CommanderPage>({op:"commander",id:commanderId},signal);
      const official=await resident(c.owner.handle);
      if(!signal.aborted)commander(c,signal,official);
    } else if(player()) {
      const p=await request({op:"me"},undefined,signal);
      if(!signal.aborted)dashboard(p,against);
    } else authForm(against,signal,params.has("login"));
  }
  void open().catch(e=>{
    if(signal.aborted)return;
    if(e instanceof ApiError&&e.status===401){signOut();authForm(against,signal,true,saved);toast("Sign in with your passkey or account file.");}
    else problem(e,"");
  });
  return ()=>{life.abort();stopDashboard?.();stopDashboard=undefined;};
}
