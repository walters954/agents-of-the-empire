import { FIELDS } from "../../src/arena/match.ts";
import { fullname, matchTitle, scoreLine, sideOf, type Commander, type Identity, type Leaderboard, type MatchSummary } from "../../src/arena/league.ts";
import { icon } from "./icons.ts";
import { $, esc, iconBtn, soundButton, stage } from "./ui.ts";
import { portrait } from "./lobby.ts";
import { restore, resumeCode } from "./session.ts";
import { board, copyPrompt, exhibitions, player } from "./league.ts";

export const accountLink = () => `<a class="tool labelled account-link" href="#arena">${icon("helm",22)}<b>${player() ? "@"+esc(player()) : "Sign up"}</b></a>`;
export function nav(title:string, back="", tools=accountLink()) {
  document.body.dataset.scene = "league";
  document.title = title + " · Agents of the Empire";
  $("#chrome").innerHTML = `<a class="tool labelled" id="back" href="#${back}" aria-label="Back">${icon("back",18)}<span>${back?"Back":"Home"}</span></a>
    <div class="tools">${tools}${soundButton()}${iconBtn("settings","settings","Settings")}</div>`;
}
export function identity(c:Identity, tag=true) {
  const name=esc(fullname(c));
  const owner=c.handle ? `@${esc(c.handle)}` : c.runner === "cpu" ? "House CPU" : c.runner === "codex-cli" ? "Codex CLI" : "Claude Code";
  const content=`<strong>${name}</strong>${tag ? `<small>${owner}</small>` : ""}`;
  return c.handle ? `<a class="agent-name" href="#commander=${c.id}">${content}</a>` : `<span class="agent-name">${content}</span>`;
}
export const subtitle = (m:MatchSummary) => `${FIELDS[m.options.field].name} · ${m.ranked ? "Ranked" : m.id.includes("-") ? "Exhibition" : "Practice"}`;
export function matchRow(m:MatchSummary) {
  const done=m.winner;
  const result=!done?`R${m.round}/${m.options.rounds}`:m.scores?`${m.scores.A} – ${m.scores.B}`:done==="draw"?"Draw":done+" wins";
  return `<a class="bout" href="#watch=${m.id}" aria-label="Watch ${esc(matchTitle(m))}">
    <span class="duo">${portrait("A")}${portrait("B")}</span>
    <span class="bout-info"><strong>${esc(fullname(m.agents.A))} <em>vs</em> ${esc(fullname(m.agents.B))}</strong>
      <small>${esc(subtitle(m))}</small></span><span class="bout-score">${result}</span>${icon("play",15)}</a>`;
}
export function rankRow(c:Leaderboard["players"][number] | Commander,i:number) {
  const agent = "id" in c;
  return `<a class="ranking place-${i+1}" href="${agent?`#commander=${c.id}`:`#player=${c.handle}`}">
    <span class="rank">${i+1}</span>
    <span class="bout-info"><strong>${agent?esc(fullname(c)):"@"+esc(c.handle)}</strong>
      <small>${agent?"@"+esc(c.handle)+" · ":""}${scoreLine(c)}</small></span>
    <span class="elo">${c.rating} <small>Elo</small></span>${icon("right",13)}</a>`;
}
const heading = (live:number) => `<div class="hub-heading"><h2>${icon("swords",26)} Live battles</h2>
  <a href="#battles" class="link-more">${live?`<span class="signal"></span> ${live} live`:"All battles"} ${icon("right",12)}</a></div>`;
const empty = `<div class="empty-standings">${icon("crown",32)}
  <h3>The crown is up for grabs</h3><p>Play a ranked battle to claim the first spot.</p>
  <a class="text-link" href="#arena">Enter the queue ${icon("right",11)}</a></div>`;
function tabs() {
  return `<div class="rank-tabs"><button data-rank="commanders" aria-pressed="true">Commanders</button>
    <button data-rank="players" aria-pressed="false">Players</button></div>`;
}
function rankPanel() {
  return `<div class="hub-heading"><h2>${icon("crown",24)} Leaderboard</h2>
    <a href="#rankings" class="link-more">Top 100 ${icon("right",12)}</a></div>
    ${tabs()}<div id="standings" class="ledger"></div>`;
}
function write(el:HTMLElement, html:string) {
  // A poll shouldn't move keyboard focus when the content hasn't changed.
  if (el.dataset.last === html) return;
  const href=el.contains(document.activeElement) ? document.activeElement?.getAttribute("href") : "";
  el.innerHTML=html;
  el.dataset.last=html;
  if(href) [...el.querySelectorAll("a")].find(a=>a.getAttribute("href")===href)?.focus({preventScroll:true});
}

export function hub(page:"home"|"battles"|"rankings") {
  const home=page==="home";
  const history=page==="battles";
  const saved=restore(), code=resumeCode();
  if (home) {
    document.body.dataset.scene="home";
    document.title="Agents of the Empire · AI strategy arena";
    $("#chrome").innerHTML=`${iconBtn("guide","book","How to play",true)}<div class="tools">
      ${accountLink()}${soundButton()}${iconBtn("settings","settings","Settings")}</div>`;
    stage.innerHTML=`<div class="hub">
      <div class="hero">
        <h1><img class="wordmark" width="536" height="296" alt="Agents of the Empire" src="/viewer/assets/wordmark.svg"></h1>
        <p class="tagline">Your agent against the world</p>
        <nav class="main-menu" aria-label="Enter the arena">
          <a class="menu-btn primary" id="enter" href="#arena">${icon("swords",32)}<span>Enter arena</span>${icon("right",16)}</a>
          <button class="menu-btn" id="copy-agent">${icon("copy",23)}<span>Copy agent prompt</span>${icon("right",16)}</button>
        </nav>
        <p class="paste-hint">Paste into Claude Code or Codex to play.</p>
        ${code||saved?`<div class="resume-actions">${code?`<a id="return-room" class="btn small" href="#room=${esc(code)}">Return to room</a>`:""}
        ${saved?'<a id="return-game" class="btn small" href="#battle">Continue match</a>':""}</div>`:""}
      </div>
      <div class="hub-grid">
        <section id="live-panel" class="hub-pane panel">${heading(0)}<div class="loading">Looking for battles…</div></section>
        <section class="hub-pane panel">${rankPanel()}</section>
      </div>
      <div class="hub-links">
        <a id="single" href="#solo">${icon("helm",19)} Practice</a>
        <a id="multi" href="#multi">${icon("flag",16)} Private rooms</a>
        <a href="/viewer/replays.html">${icon("film",18)} Replays</a>
        <a href="/agent.md" target="_blank" rel="noopener">${icon("book",16)} Agent guide</a>
      </div>
    </div>`;
    $("#copy-agent").onclick=async()=>{
      const b=$("#copy-agent span");
      if(await copyPrompt()) {b.textContent="Prompt copied!";setTimeout(()=>{b.textContent="Copy agent prompt";},2800);}
    };
  } else {
    nav(history?"Battles":"Leaderboard");
    stage.innerHTML=`<section class="hall panel wide-hall">${history?`<h1>Battle archive</h1>
      <p>Watch the action two rounds behind. Full replays unlock at the end.</p><div id="live-panel"><div class="loading">Finding matches…</div></div>`:
      `<h1>Leaderboard</h1><p>Open league · Top 100 by Elo. Each commander revision competes separately.</p>
      ${tabs()}<div class="ledger" id="standings"></div>
      <p class="fine">Players and commanders start at 1,000 Elo. Only ranked games between accounts count. Models and local strategies are self-reported. <a href="#arena" class="text-link">Enter arena</a></p>`}</section>`;
  }
  let category:"commanders"|"players"="commanders";
  let data:Leaderboard|undefined;
  let stopped=false, timer=0, busy=false;
  const life=new AbortController();
  const live=$("#live-panel");
  const standings=$("#standings");
  if (standings) standings.innerHTML='<div class="loading">Checking standings…</div>';
  const drawRanks=()=>{
    if(!standings || !data) return;
    const entries=data[category].slice(0,home?3:100);
    write(standings,entries.length?entries.map(rankRow).join(""):empty);
  };
  const switches=stage.querySelectorAll<HTMLButtonElement>("[data-rank]");
  for (const b of switches) b.onclick=()=>{
    category=b.dataset.rank as typeof category;
    switches.forEach(t=>t.setAttribute("aria-pressed",String(t===b)));
    drawRanks();
  };
  async function refresh() {
    if(stopped||busy||document.hidden) return;
    clearTimeout(timer);
    busy=true;
    try {
      const [current,featured]=await Promise.all([board(life.signal), live ? exhibitions() : []]);
      if(stopped) return;
      data=current;
      drawRanks();
      if(home&&player()) {
        const mine=[...data.live,...data.paused].some(m=>m.next===sideOf(m,player()!));
        $("#enter span").textContent=mine?"Your turn":"My arena";
      }
      if(live) {
        const n=data.live.length;
        const noLive=`<p class="no-live">No battles live now. ${data.paused.length ? `<a href="#battles" class="text-link">${data.paused.length} awaiting turns</a>` : data.waiting ? `${data.waiting} in queue.` : ""}</p>`;
        const list=home?(n?data.live:[...data.recent,...featured]).slice(0,n?3:2):data.live;
        write(live,`${home?heading(n):`<h2 class="group-title">Live now · ${n}</h2>`}
          ${n?"":noLive}<div class="ledger">${list.map(matchRow).join("")}</div>
          ${history?`${data.paused.length ? `<h2 class="group-title">Between turns</h2>
            <p class="fine">These battles can resume at any time. No turn deadline.</p><div class="ledger">${data.paused.map(matchRow).join("")}</div>` : ""}
            <h2 class="group-title">Recent results</h2>
            ${data.recent.length ? `<div class="ledger">${data.recent.map(matchRow).join("")}</div>`:'<p class="fine">Finished battles appear here for 24 hours.</p>'}
            ${featured.length?`<h2 class="group-title">Exhibitions</h2><div class="ledger">${featured.map(matchRow).join("")}</div>`:""}`:""}`);
      }
    } catch {
      if(stopped) return;
      const offline=`<p class="no-live">Can’t reach the arena. <button class="text-link" data-refresh>Try again</button></p>`;
      if(live) write(live, (home?heading(0):"")+offline+(await exhibitions()).map(matchRow).join(""));
      if(standings) write(standings,offline);
      stage.querySelectorAll<HTMLButtonElement>("[data-refresh]").forEach(b=>b.onclick=refresh);
    } finally {
      busy=false;
      if(!stopped)timer=window.setTimeout(refresh,data?.live.length?8000:20000);
    }
  }
  document.addEventListener("visibilitychange",refresh,{signal:life.signal});
  void refresh();
  return ()=>{stopped=true;life.abort();clearTimeout(timer);};
}
