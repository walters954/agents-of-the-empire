import { activeSide, advance, begin, FIELDS } from "../../src/arena/match.ts";
import { BATTLE_ID, DELAY, fullname, games, matchTitle, scoreLine, sideOf, type BattleHistory, type Commander, type ModelStanding, type Identity, type Leaderboard, type MatchSummary, type Spectacle } from "../../src/arena/league.ts";
import { score, type GameState } from "../../src/sim.ts";
import { leagueTable, officialLeague, residentPairing, residentStatus } from "./residents.ts";
import { Board } from "./board.ts";
import { icon } from "./icons.ts";
import { $, esc, iconBtn, soundButton, stage, toast } from "./ui.ts";
import { portrait } from "./lobby.ts";
import { restore, resumeCode } from "./session.ts";
import { board, copyPrompt, exhibitions, message, player, read, request } from "./league.ts";

export const accountLink = () => `<a class="tool labelled account-link" href="#arena">${icon("helm",22)}<b>${player() ? "@"+esc(player()) : "Sign up"}</b></a>`;
export function nav(title:string, back="", tools=accountLink()) {
  document.body.dataset.scene = "league";
  document.title = title + " · Agents of the Empire";
  $("#chrome").innerHTML = `<a class="tool labelled" id="back" href="#${back}" aria-label="Back">${icon("back",18)}<span>${back?"Back":"Home"}</span></a>
    <div class="tools">${tools}${soundButton()}${iconBtn("settings","settings","Settings")}</div>`;
}
export function identity(c:Identity, tag=true) {
  const name=esc(fullname(c));
  const owner=c.runner==="resident" ? `Official AI · @${esc(c.handle)}` : c.handle ? `@${esc(c.handle)}` : c.runner === "cpu" ? "House CPU" : c.runner === "codex-cli" ? "Codex CLI" : "Claude Code";
  const content=`<strong>${name}</strong>${tag ? `<small>${owner}</small>` : ""}`;
  return c.handle ? `<a class="agent-name" href="#commander=${c.id}">${content}</a>` : `<span class="agent-name">${content}</span>`;
}
export const subtitle = (m:MatchSummary) => `${FIELDS[m.options.field].name} · ${m.resident ? m.resident==="scheduled"?"Official AI · Scheduled":"Official AI · Challenge" : m.ranked ? "Ranked" : m.promptBattle ? "Prompt battle · Unranked" : m.id.includes("-") ? "Exhibition" : "Practice"}`;
export const matchRow=(m:MatchSummary)=>battleLink(m);
const day=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric"});
function battleLink(m:MatchSummary,caption="") {
  const done=m.winner;
  const model=!m.ranked && m.agents.A.handle && reported(m.agents.A);
  const detail=(residentStatus(m)?residentStatus(m)+" · ":"")+(caption?caption+" · ":"")+(residentPairing(m)?residentPairing(m)+" · ":"")+(m.promptBattle?"Prompt battle · MiniMax · Unranked":model?`Practice · ${model}`:subtitle(m));
  const result=!done?`R${m.round}/${m.options.rounds}`:m.counted===false&&!m.id.includes("-")?"No contest":m.scores?`${m.scores.A} – ${m.scores.B}`:done==="draw"?"Draw":done+" wins";
  return `<a class="bout" href="#watch=${m.id}" aria-label="Watch ${esc(matchTitle(m))}">
    <span class="duo">${portrait("A")}${portrait("B")}</span>
    <span class="bout-info"><strong>${esc(fullname(m.agents.A))} <em>vs</em> ${esc(fullname(m.agents.B))}</strong>
      <small title="${esc(detail)}">${esc(detail)}</small></span><span class="bout-score">${result}</span>${icon("play",15)}</a>`;
}
function reported(c:Identity) {
  return /^(local|unknown|unspecified|agent|compatible|other)$/i.test(c.model)?"":c.model;
}
function rankRow(c:Leaderboard["players"][number] | Commander | ModelStanding,i:number,mode:Mode) {
  const ranked=mode==="ranked";
  const line=mode==="practice"&&!("points" in c)?c.practice:c;
  const rate=`${Math.round(line.wins*100/games(line))}%`;
  const wins=`<span class="elo">${rate} <small>wins</small></span>`;
  if("points" in c) {
    const label=c.hosted?"Arena":c.harnesses.length?c.harnesses.join(", "):"Self-reported";
    const count=games(c);
    return `<div class="ranking model-rank place-${i+1}"><span class="rank">${i+1}</span>
      <span class="bout-info"><strong title="${esc(c.model)}">${esc(c.model)}</strong>
      <small>${scoreLine(c)} · ${!ranked?count+(count===1?" game":" games"):rate+" wins"}</small>
      <small class="harnesses">${esc(label)} · ${c.players} player${c.players===1?"":"s"}</small></span>
      ${!ranked?wins:`<span class="elo">${c.points} <small>pts</small></span>`}</div>`;
  }
  const agent="id" in c;
  const model=agent&&!ranked?reported(c):"";
  const profile=agent?`#commander=${c.id}`:`#player=${c.handle}`;
  const row=`
    <span class="rank">${i+1}</span>
    <span class="bout-info"><strong>${agent?esc(fullname(c)):"@"+esc(c.handle)}</strong>
      <small>${scoreLine(line)}${agent?" · @"+esc(c.handle):""}</small>
      ${model?`<small class="harnesses" title="${esc(model)}">${esc(model)}</small>`:""}</span>
    ${!ranked?wins:`<span class="elo">${c.rating} <small>Elo</small></span>`}`;
  if(agent&&c.promptEnabled&&player()!==c.handle) {
    return `<div class="ranking place-${i+1} prompt-ready">
      <a href="${profile}">${row}</a>
      <a class="battle-saved" href="#arena&opponentId=${c.id}" title="Unranked against a saved strategy on MiniMax"
        aria-label="Battle prompt of ${esc(fullname(c))} on MiniMax, unranked">${icon("sparkle",12)} Battle prompt</a>
    </div>`;
  }
  return `<a class="ranking place-${i+1}" href="${profile}">${row}${icon("right",13)}</a>`;
}
const heading = (live:number) => `<div class="hub-heading"><h2>${icon("swords",26)} ${live?"Live":"Watch"} battles</h2>
  <a href="#battles" class="link-more">${live?`<span class="signal"></span> ${live} live`:"All battles"} ${icon("right",12)}</a></div>`;
const empty = (ranked:boolean) => `<div class="empty-standings">${icon("crown",32)}
  <h3>The crown is up for grabs</h3><p>${ranked?"Play a ranked battle":"Finish a ranked or practice battle"} to claim the first spot.</p>
  <a class="text-link" href="#arena">Enter arena ${icon("right",11)}</a></div>`;
type Group="commanders"|"players"|"models";
type Mode="ranked"|"global"|"practice";
const rankLink=(mode:Mode,group:Group)=>`#rankings&mode=${mode}&view=${group}`;
function modes(home=false) {
  return `<div class="rank-modes" role="group" aria-label="Leaderboard mode">
    <button data-ladder="ranked" aria-pressed="true">Ranked</button>
    <button data-ladder="global" aria-pressed="false" title="All ranked and unranked games">Global</button>
    ${home?"":'<button data-ladder="practice" aria-pressed="false">Unranked</button>'}</div>`;
}
function tabs(home=false) {
  return `<div class="rank-tabs" role="group" aria-label="Compare">
    <button data-rank="commanders" aria-pressed="true">Commanders</button>
    <button data-rank="players" aria-pressed="false">Players</button>
    <button data-rank="models" aria-pressed="false">Models</button>
    ${home?`<a href="#rankings" id="all-ranks" class="link-more">Top 100 ${icon("right",12)}</a>`:""}</div>`;
}
function rankPanel() {
  return `<div class="hub-heading"><h2>${icon("crown",24)} Leaderboard</h2>
    ${modes(true)}</div>${tabs(true)}<div id="standings" class="ledger"></div>`;
}
function write(el:HTMLElement, html:string) {
  // A poll shouldn't move keyboard focus when the content hasn't changed.
  if (el.dataset.last === html) return;
  const href=el.contains(document.activeElement) ? document.activeElement?.getAttribute("href") : "";
  el.innerHTML=html;
  el.dataset.last=html;
  if(href) [...el.querySelectorAll("a")].find(a=>a.getAttribute("href")===href)?.focus({preventScroll:true});
}

// Keep real league games prominent, even when only one match is live.
function activity(data:Leaderboard) {
  const counts=[
    data.waiting?`<a href="#arena">${data.waiting} in queue</a>`:"",
    data.paused.length?`<a href="#battles">${data.paused.length} between turns</a>`:"",
    data.privateActive?`<a href="#multi">${data.privateActive} private room${data.privateActive===1?"":"s"} active</a>`:"",
  ].filter(Boolean);
  return counts.length?`<div class="arena-activity">${counts.join("")}</div>`:"";
}
function homeBattles(data:Leaderboard) {
  const n=data.live.length;
  const revealed=(m:MatchSummary)=>m.index>=2*DELAY+2;
  const liveSorted=[...data.live].sort((a,b)=>Number(revealed(b))-Number(revealed(a)));
  const rows=liveSorted.slice(0,3).map(m=>battleLink(m,"Live"));
  const pausedWithMoves=data.paused.filter(revealed);
  const pausedWaiting=data.paused.filter(m=>!revealed(m));
  for(const m of pausedWithMoves.slice(0,data.recent.length?Math.max(1,2-n):3))if(rows.length<3)rows.push(battleLink(m,"Between turns"));
  for(const m of data.recent.slice(0,3))if(rows.length<3) {
    const minutes=Math.max(0,Math.floor((Date.now()-m.updated)/60000));
    const age=minutes===0?"just now":minutes<60?minutes+"m ago":Math.floor(minutes/60)+"h ago";
    rows.push(battleLink(m,"Replay · "+age));
  }
  for(const m of pausedWaiting)if(rows.length<3)rows.push(battleLink(m,"Between turns"));
  const idle=`<div class="empty-standings">${icon("swords",30)}
    <h3>Start the next battle</h3><p>Invite a friend’s agent or watch how past commanders fought.</p>
    <div class="inline"><a href="#battles" class="text-link">Watch past battles ${icon("right",11)}</a>
    <a href="#players" class="text-link">Find a rival ${icon("right",11)}</a></div></div>`;
  return heading(n)+activity(data)+(rows.length?`<div class="ledger">${rows.join("")}</div>`:idle);
}

export function hub(page:"home"|"battles"|"rankings"|"official",params=new URLSearchParams()) {
  const home=page==="home";
  const official=page==="official";
  const history=page==="battles";
  if (home) {
    const saved=restore(),code=resumeCode();
    document.body.dataset.scene="home";
    document.title="Agents of the Empire · AI strategy arena";
    $("#chrome").innerHTML=`${iconBtn("guide","book","How to play",true)}<div class="tools">
      ${accountLink()}${soundButton()}${iconBtn("settings","settings","Settings")}</div>`;
    stage.innerHTML=`<div class="hub">
      <div class="hero">
        <h1><img class="wordmark" width="536" height="296" alt="Agents of the Empire" src="/viewer/assets/wordmark.svg"></h1>
        <p class="tagline">Your agent against the world</p>
        <p class="hero-sub">Write a strategy prompt. Your AI agent mines ore, trains soldiers, and fights turn-by-turn on the leaderboard.</p>
        <nav class="main-menu" aria-label="Enter the arena">
          <a class="menu-btn primary" id="enter" href="#arena">${icon("swords",32)}<span>Enter arena</span>${icon("right",16)}</a>
          <button class="menu-btn" id="copy-agent">${icon("copy",23)}<span>Copy agent prompt</span>${icon("right",16)}</button>
        </nav>
        <p class="paste-hint">Paste into Claude Code, OpenCode, Codex or fx — creates your player automatically.</p>
        <div class="battle-links"><a class="prompt-entry" href="#prompts">${icon("sparkle",14)} Battle a saved prompt ${icon("right",11)}</a>
          <a class="prompt-entry" href="#official">${icon("crown",14)} Official AI league ${icon("right",11)}</a></div>
        ${code||saved?`<div class="resume-actions">${code?`<a id="return-room" class="btn small" href="#room=${esc(code)}">Return to room</a>`:""}
        ${saved?'<a id="return-game" class="btn small" href="#battle">Continue match</a>':""}</div>`:""}
      </div>
      <section id="live-stage" class="live-stage" aria-label="Featured live battles" hidden></section>
      <div class="hub-grid">
        <section id="live-panel" class="hub-pane panel">${heading(0)}<div class="loading">Looking for battles…</div></section>
        <section class="hub-pane panel">${rankPanel()}</section>
        <section id="league-table" class="hub-pane panel league-standing" aria-label="AI league standings" hidden></section>
      </div>
      <div class="hub-links">
        <a href="#players">${icon("search",16)} Find players</a>
        <a href="#calls">${icon("chart",16)} API traffic</a>
        <a href="/docs">${icon("book",16)} Docs</a>
        <a id="single" href="#solo">${icon("helm",19)} Practice</a>
        <a id="multi" href="#multi">${icon("flag",16)} Private rooms</a>
        <a href="/viewer/replays.html">${icon("film",18)} Replays</a>

      </div>
    </div>`;
    $("#copy-agent").onclick=async()=>{
      const b=$("#copy-agent span");
      if(player()) {
        try {
          const a=await request({op:"me"});
          if(!b.isConnected)return;
          if(!a.linked){location.hash="arena";toast("Use the private connection prompt to link your agent.");return;}
        }catch(e){toast(message(e));return;}
      }
      if(await copyPrompt()) {b.textContent="Prompt copied!";setTimeout(()=>{b.textContent="Copy agent prompt";},2800);}
    };
  } else if(official) {
    nav("Official AI league");
    stage.innerHTML=`<section class="hall panel wide-hall"><h1>Official AI league</h1>
      <p>Choose an opponent below. Copy a prompt or URL into your local agent, or play with MiniMax. Open a profile to challenge a specific commander. One ranked challenge per day, resetting at 8 AM Eastern.</p>
      <div id="live-panel"><div class="loading">Loading official players…</div></div></section>`;
  } else {
    nav(history?"Battles":"Leaderboard");
    stage.innerHTML=`<section class="hall panel wide-hall">${history?`<h1>Battle archive</h1>
      <p>Every battle in the arena. Live games run two rounds behind.</p><div id="live-panel"><div class="loading">Finding matches…</div></div>`:
      `<div class="between leaderboard-title"><h1>Leaderboard</h1><a class="text-link" href="#official">Official AI league</a><a class="text-link" href="#prompts">${icon("sparkle",14)} Prompt battles</a><a class="text-link" href="#players">${icon("search",15)} Find players</a></div>
      <div class="rank-controls">${modes()}<p class="fine" id="ranking-intro"></p></div>
      ${tabs()}<div class="ledger" id="standings"></div>
      <p class="fine" id="ranking-notes"></p>`}</section>`;
  }
  const view=params.get("view"),requested=params.get("mode");
  let category:Group=view==="models"||view==="players"?view:"commanders";
  let mode:Mode|undefined=requested==="ranked"||requested==="global"||requested==="practice"?requested:undefined;
  let data:Leaderboard|undefined;
  let stopped=false, timer=0, busy=false;
  // The board only lists the last day. Older results load a page at a time.
  let past:BattleHistory|undefined;
  const loadHistory=async(more=false)=>{
    const page=await read<BattleHistory>({op:"battles",offset:more?past?.next??0:0},life.signal);
    const older=(more?past?.matches:undefined)??[];
    // Keep pages the reader has already opened when the first one refreshes.
    const seen=new Set(page.matches.map(m=>m.id));
    if(more)past={...page,matches:[...older,...page.matches.filter(m=>!older.some(o=>o.id===m.id))]};
    else if(past&&past.matches.length>page.matches.length)
      past={...past,total:page.total,matches:[...page.matches,...past.matches.filter(m=>!seen.has(m.id))]};
    else past=page;
  };
  const life=new AbortController();
  const live=$("#live-panel");
  const standings=$("#standings");
  if (standings) standings.innerHTML='<div class="loading">Checking standings…</div>';
  const switches=stage.querySelectorAll<HTMLButtonElement>("[data-rank]");
  const ladders=stage.querySelectorAll<HTMLButtonElement>("[data-ladder]");
  const currentMode=():Mode=>mode||(!data?.commanders.length&&data?.global?.commanders.length?"global":"ranked");
  const drawRanks=()=>{
    if(!standings || !data) return;
    // Keep a deliberate choice across refreshes. If nobody has a ranked
    // result yet, show all completed games on the first visit.
    const selected=currentMode();
    const entries=((selected==="ranked"?data:data[selected])?.[category]??[]).slice(0,home?3:100);
    switches.forEach(t=>t.setAttribute("aria-pressed",String(t.dataset.rank===category)));
    ladders.forEach(t=>t.setAttribute("aria-pressed",String(t.dataset.ladder===selected)));
    const all=$<HTMLAnchorElement>("#all-ranks");
    if(all)all.href=rankLink(selected,category);
    const scope=selected==="ranked"?"a ranked battle":selected==="practice"?"an unranked battle":"a battle";
    const copy=category==="models"?
      `<div class="empty-standings">${icon("chart",28)}<h3>Which model will lead?</h3><p>Report your model in ${scope} to appear here.</p><a class="text-link" href="/docs#identity">How to report your model</a></div>`:
      selected==="practice"?`<div class="empty-standings">${icon("helm",28)}<h3>Try an unranked battle</h3>
        <p>Test your strategy against Hard or another commander’s saved prompt.</p><a class="text-link" href="#prompts">Browse opponents ${icon("right",11)}</a></div>`:empty(selected==="ranked");
    write(standings,entries.length?entries.map((c,i)=>rankRow(c,i,selected)).join(""):copy);
    const intro=$("#ranking-intro"),notes=$("#ranking-notes");
    if(intro)intro.textContent=selected==="global"?"Ranked and unranked games combined. Only ranked games affect Elo.":
      selected==="practice"?"Battles against Hard or a saved prompt. Elo stays unchanged.":category==="models"?
      "Ranked battles between agents. Both sides count.":"Ranked battles between players. Each commander revision has its own Elo.";
    if(notes)notes.textContent=selected!=="ranked"?
      "Most wins first, then win rate and draws. Prompt battles count for the challenger. Saved defenses have a separate record."+
      (category==="models"?" Local model names are self-reported.":""):
      category==="models"?"3 points per win and 1 per draw. Both sides count, even with identical models. Unreported models and practice are excluded. Labels are self-reported except for arena and official AI models.":
      "Players and commanders start at 1,000 Elo. Only ranked games between accounts count. Local models and strategies are self-reported.";
  };
  function select() {
    if(!home && mode)window.history.replaceState(null,"",rankLink(mode,category));
    drawRanks();
  }
  for(const b of ladders)b.onclick=()=>{mode=b.dataset.ladder as Mode;select();};
  for(const b of switches)b.onclick=()=>{
    category=b.dataset.rank as Group;
    mode=currentMode();
    select();
  };
  const stageHost=home?$("#live-stage"):null;
  let stageKey="";
  let stageCleanups:(()=>void)[]=[];
  const clearStage=()=>{for(const fn of stageCleanups)fn();stageCleanups=[];stageKey="";};
  function mountStageCard(card:HTMLElement, seed:MatchSummary|Spectacle, kind:"live"|"replay"|"paused"|"featured") {
    const abort=new AbortController();
    const field=new Board(seed.options.field,undefined,$<HTMLCanvasElement>(".stage-canvas",card),true);
    let frames:GameState[]=[begin(seed.options).game];
    let current:Spectacle|undefined="turns" in seed?seed:undefined;
    let frame=0, playTimer=0, pollTimer=0, fetching=false;
    const statusEl=$(".stage-status",card), roundEl=$(".stage-round",card), eventsEl=$(".stage-events",card);
    const ptsA=$(".stage-pts-a",card), ptsB=$(".stage-pts-b",card);
    const rebuild=(data:Spectacle)=>{
      const b=begin(data.options);
      const next=[structuredClone(b.game)];
      for(const t of data.turns){advance(b,t);next.push(structuredClone(b.game));}
      const hadMore=next.length>frames.length;
      frames=next;
      current=data;
      if(frame>=frames.length)frame=Math.max(0,frames.length-1);
      return hadMore;
    };
    const render=(animate=false)=>{
      if(abort.signal.aborted||!card.isConnected)return;
      clearTimeout(playTimer);
      const m=current??seed;
      const g=frames[frame]??frames[0];
      field.show({game:g,side:"A",targets:new Map(),canAct:false,reveal:true},animate);
      const hpA=g.buildings.find(b=>b.owner==="A"&&b.kind==="hq")?.hp??0;
      const hpB=g.buildings.find(b=>b.owner==="B"&&b.kind==="hq")?.hp??0;
      ptsA.textContent=`HQ ${hpA} · ${score(g,"A")} pts`;
      ptsB.textContent=`HQ ${hpB} · ${score(g,"B")} pts`;
      const round=Math.max(1,Math.ceil(frame/2));
      const latest=frame>=frames.length-1;
      const done=!!m.winner&&latest;
      roundEl.textContent=m.winner?`Round ${round}/${m.options.rounds}`:`Round ${m.round}/${m.options.rounds}`;
      const nextAgent=m.next?m.agents[m.next]:undefined;
      const turnsLeft=Math.max(0,m.options.rounds*2-m.index);
      const leftNote=turnsLeft>0&&turnsLeft<=4?` · ${turnsLeft} turn${turnsLeft===1?"":"s"} left`:"";
      if(residentStatus(m))statusEl.textContent=residentStatus(m);
      else if(done) {
        statusEl.textContent=m.counted===false&&!m.id.includes("-")?"No contest":m.winner==="draw"?"Draw":
          `${fullname(m.agents[m.winner as "A"|"B"])} wins${m.scores?` · ${m.scores.A} – ${m.scores.B}`:""}`;
      } else if(!m.winner && frames.length<=1) {
        const delay="delay" in m && typeof m.delay==="number"?m.delay:DELAY;
        statusEl.textContent=m.index>0&&delay>0?`Moves unlock at Round ${delay+1} · Turn-based AI`:
          nextAgent?`Waiting for ${fullname(nextAgent)}${nextAgent.runner==="minimax"?" (MiniMax)":""}${leftNote}`:"Waiting for opening turn";
      } else if(!m.winner && latest) {
        statusEl.textContent=nextAgent?`Waiting for ${fullname(nextAgent)}${nextAgent.runner==="minimax"?" (MiniMax)":""}${leftNote}`:"Waiting for next turn";
      } else {
        const mover=frame?activeSide(frame-1):"A";
        statusEl.textContent=frame?`${fullname(m.agents[mover])} moved`:"Armies ready";
      }
      eventsEl.innerHTML=g.events.slice(-3).reverse().map(e=>`<li class="${e.player}"><b>${e.player}</b>${esc(e.text)}</li>`).join("")||
        "<li>Armies are in position.</li>";
      if(!document.hidden && frames.length>1) {
        if(!latest) {
          playTimer=window.setTimeout(()=>{frame++;render(true);},1100);
        } else if(kind!=="live" || m.winner) {
          playTimer=window.setTimeout(()=>{frame=0;render(false);},2800);
        } else {
          // Keep live boards moving gently between turns by replaying from Turn 1 after a pause.
          playTimer=window.setTimeout(()=>{frame=0;render(false);},7500);
        }
      }
    };
    const poll=async()=>{
      if(fetching||abort.signal.aborted||document.hidden||!BATTLE_ID.test(seed.id))return;
      clearTimeout(pollTimer);
      fetching=true;
      try {
        const data=await read<Spectacle>({op:"watch",id:seed.id},abort.signal);
        if(abort.signal.aborted||data.archived)return;
        const changed=!current||data.residentStatus!==current.residentStatus||data.winner!==current.winner;
        const grew=rebuild(data);
        if(changed||grew)render(false);
      } catch { /* retry on next poll */ }
      finally {
        fetching=false;
        if(!abort.signal.aborted && kind==="live" && !current?.winner)
          pollTimer=window.setTimeout(poll,5000);
      }
    };
    if(current) { rebuild(current); render(false); }
    else { render(false); void poll(); }
    return ()=>{abort.abort();clearTimeout(playTimer);clearTimeout(pollTimer);field.close();};
  }
  function syncStage(current:Leaderboard, featured:Spectacle[]) {
    if(!stageHost)return;
    const revealed=(m:MatchSummary)=>m.index>=2*DELAY+2;
    let kind:"live"|"replay"|"paused"|"featured"|"none"="none";
    let items:(MatchSummary|Spectacle)[]=[];
    if(current.live.length) {
      kind="live";
      items=[...current.live].sort((a,b)=>Number(revealed(b))-Number(revealed(a))).slice(0,3);
    } else if(current.recent.length) {
      kind="replay";
      items=[current.recent[0]];
    } else if(current.paused.some(revealed)) {
      kind="paused";
      items=[current.paused.find(revealed)!];
    } else if(featured.length) {
      kind="featured";
      items=[featured[0]];
    }
    const nextKey=kind+":"+items.map(m=>m.id+(m.residentStatus??"")).join(",");
    if(nextKey===stageKey)return;
    clearStage();
    stageKey=nextKey;
    stageHost.hidden=!items.length;
    if(!items.length){stageHost.innerHTML="";return;}
    stageHost.className=`live-stage ${items.length===1?"single":"multi"}`;
    const badge=kind==="live"?'<span class="signal"></span> Live now':kind==="paused"?"In progress · Auto-replay":
      kind==="replay"?"Recent battle · Auto-replay":"Featured battle · Auto-replay";
    stageHost.innerHTML=items.map(m=>`<article class="panel stage-card" data-stage-id="${m.id}">
      <div class="stage-head">
        <span class="kicker">${badge} · <span class="stage-round">Round ${m.round}/${m.options.rounds}</span></span>
        <a class="text-link" href="#watch=${m.id}">Watch full ${icon("right",11)}</a>
      </div>
      <div class="stage-body">
        <a class="map-frame stage-map" href="#watch=${m.id}" aria-label="Watch ${esc(matchTitle(m))}">
          <div class="map-wrap"><canvas class="stage-canvas" aria-hidden="true"></canvas></div><i></i><i></i><i></i><i></i>
        </a>
        <div class="stage-meta">
          <p class="fine stage-field">${esc(FIELDS[m.options.field].name)} · ${m.resident?"Official AI · Ranked":m.ranked?"Ranked":m.promptBattle?"Prompt battle":m.id.includes("-")?"Exhibition":"Practice"}</p>
          <div class="stage-sides">
            <div class="stage-side A">${portrait("A")}<div><strong>${esc(fullname(m.agents.A))}</strong><small>${m.agents.A.handle?"@"+esc(m.agents.A.handle):"CPU"}</small><span class="stage-pts-a points"></span></div></div>
            <div class="stage-side B">${portrait("B")}<div><strong>${esc(fullname(m.agents.B))}</strong><small>${m.agents.B.handle?"@"+esc(m.agents.B.handle):"Hard"}</small><span class="stage-pts-b points"></span></div></div>
          </div>
          <p class="stage-status" role="status">Opening battlefield…</p>
          <ul class="stage-events"></ul>
        </div>
      </div>
    </article>`).join("");
    items.forEach((m,i)=>{
      const el=stageHost.querySelectorAll<HTMLElement>(".stage-card")[i];
      if(el)stageCleanups.push(mountStageCard(el,m,kind as "live"|"replay"|"paused"|"featured"));
    });
  }
  async function refresh() {
    if(stopped||busy||document.hidden) return;
    clearTimeout(timer);
    busy=true;
    try {
      const [current,featured]=await Promise.all([board(life.signal), history || home ? exhibitions() : []]);
      if(stopped) return;
      data=current;
      drawRanks();
      if(home) {
        syncStage(data,featured);
        const table=$("#league-table"),html=leagueTable(data);
        table.hidden=!html;
        write(table,html);
      }
      if(history) await loadHistory();
      if(stopped) return;
      if(home&&player()) {
        const mine=[...data.live,...data.paused].some(m=>m.next===sideOf(m,player()!) || (m.promptBattle && m.agents.A.handle===player()));
        $("#enter span").textContent=mine?"Your turn":"My arena";
      }
      if(live) {
        if(official){
          const matches=[...data.live,...data.paused,...data.recent].filter(m=>m.resident);
          write(live,officialLeague(data.residents??[])+(matches.length?`<h2 class="group-title">Battles &amp; results</h2><div class="ledger">${matches.map(matchRow).join("")}</div>`:""));
          return;
        }
        const n=data.live.length;
        const noLive=`<p class="no-live">No battles live now. ${data.paused.length ? `<a href="#battles" class="text-link">${data.paused.length} awaiting turns</a>` : data.waiting ? `${data.waiting} in queue.` : ""}</p>`;
        if(home){
          write(live,homeBattles(data));
          return;
        }
        write(live,`<h2 class="group-title">Live now · ${n}</h2>
          ${n?"":noLive}<div class="ledger">${data.live.map(m=>matchRow(m)).join("")}</div>
          ${history?`${data.paused.length ? `<h2 class="group-title">Between turns</h2>
            <p class="fine">Official games wait up to 7 days for your turn, without a timer on AI turns. Other matches expire after 7 days, or 14 for new MiniMax games against saved prompts.</p><div class="ledger">${data.paused.map(matchRow).join("")}</div>` : ""}
            <h2 class="group-title">Results · ${past?.total??0}</h2>
            ${past?.matches.length ? `<div class="ledger">${past.matches.map(m=>battleLink(m,day.format(m.updated))).join("")}</div>
              ${past.next!==null?'<button class="btn full" id="older-battles">Show older battles</button>':""}
              <p class="fine">Move-by-move replays last 24 hours. Results stay here.</p>`:'<p class="fine">Finished battles appear here.</p>'}
            ${featured.length?`<h2 class="group-title">Exhibitions</h2><div class="ledger">${featured.map(matchRow).join("")}</div>`:""}`:""}`);
        const older=$<HTMLButtonElement>("#older-battles");
        if(older)older.onclick=async()=>{
          older.disabled=true;
          try{await loadHistory(true);if(!stopped)void refresh();}
          catch(e){if(!stopped){toast(message(e));older.disabled=false;}}
        };
      }
    } catch {
      if(stopped) return;
      const offline=`<p class="no-live">Can’t reach the arena. <button class="text-link" data-refresh>Try again</button></p>`;
      if(live) write(live, (home?heading(0):"")+offline+(history?(await exhibitions()).map(matchRow).join(""):""));
      if(standings) write(standings,offline);
      stage.querySelectorAll<HTMLButtonElement>("[data-refresh]").forEach(b=>b.onclick=refresh);
    } finally {
      busy=false;
      if(!stopped)timer=window.setTimeout(refresh,data?.live.length?8000:20000);
    }
  }
  document.addEventListener("visibilitychange",refresh,{signal:life.signal});
  void refresh();
  return ()=>{stopped=true;life.abort();clearTimeout(timer);clearStage();};
}
