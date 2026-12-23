import { activeSide, advance, begin, FIELDS, matchBreakdown } from "../../src/arena/match.ts";
import { BATTLE_ID, LIVE_WINDOW, fullname, matchTitle, type MatchInfo, type Spectacle } from "../../src/arena/league.ts";
import { score, type GameState } from "../../src/sim.ts";
import { residentStatus } from "./residents.ts";
import { Board } from "./board.ts";
import { cellName, info, pieceAt, pointOf } from "./tiles.ts";
import { copy, exhibitions, message, read } from "./league.ts";
import { identity, nav, subtitle } from "./hub.ts";
import { portrait } from "./lobby.ts";
import { icon } from "./icons.ts";
import { $, dialog, esc, prefs, stage, toast } from "./ui.ts";

export const fieldMarkup = `<div class="map-frame"><div class="map-wrap"><canvas id="field" aria-hidden="true"></canvas>
  <div id="tiles" role="group" aria-label="Battlefield. Use the arrow keys to inspect tiles."></div><span id="tile-tip" hidden></span></div>
  <i></i><i></i><i></i><i></i></div>`;

export function inspect(game:GameState, i:number) {
  const u=pieceAt(game,i);
  const p=pointOf(i);
  const at=(x:{x:number;y:number})=>x.x===p.x&&x.y===p.y;
  const ore=game.ore.find(at);
  toast(`${cellName(p)} · ${u? (u.owner==="A"?"Azure ":"Ember ")+info(u):ore?ore.amount+" ore left":game.walls.some(at)?"Rock":"No visible unit"}`,2000);
}
export function duelHeader(m:MatchInfo) {
  return `<div class="duel-players">${(["A","B"] as const).map(p=>`<div class="duel-side ${p}">
    ${portrait(p)}<div>${identity(m.agents[p])}${m.agents[p].handle && m.agents[p].model!=="local"?`<small class="duel-label" title="${esc(m.agents[p].model)}">${m.promptBattle && p==="B"?"MiniMax · Saved prompt":esc(m.agents[p].model)}</small>`:""}<span id="points-${p}" class="points"></span></div></div>`).join(`<div class="clash">${icon("swords",27)}<strong>VS</strong></div>`)}</div>`;
}
export function totals(game:GameState, side?:"A"|"B") {
  for(const p of ["A","B"] as const) {
    const hp=game.buildings.find(b=>b.owner===p && b.kind==="hq")?.hp ?? 0;
    $("#points-"+p).textContent=`HQ ${hp}${!side||side===p?" · "+score(game,p)+" pts":""}`;
  }
}
export function eventList(game:GameState) {
  return game.events.slice(-5).reverse().map(e=>`<li class="${e.player}"><b>${e.player}</b>${esc(e.text)}</li>`).join("") ||
    "<li>The armies are in position.</li>";
}

function showBreakdown(m:Spectacle,game:GameState) {
  const {A,B}=matchBreakdown(game,m.turns);
  const heading=(p:"A"|"B")=>`<th scope="col" class="${p}" title="${esc(fullname(m.agents[p]))}"
    aria-label="Side ${p}, ${esc(fullname(m.agents[p]))}">${portrait(p)}Side ${p}</th>`;
  const row=(label:string,key:keyof typeof A)=>`<tr><td>${A[key]}</td><th scope="row">${label}</th><td>${B[key]}</td></tr>`;
  dialog("Score breakdown",`<table aria-label="Final score and ore gathered">
    <thead><tr>${heading("A")}<th scope="col">Points</th>${heading("B")}</tr></thead>
    <tbody>${row("HQ health × 2","keep")}${row("Surviving units","units")}
      ${row("Barracks","barracks")}${row("Unspent ore","ore")}</tbody>
    <tfoot>${row("Final score","total")}${row("Units lost","unitsLost")}${row("Ore gathered","gathered")}</tfoot>
    </table><p class="fine">Surviving units and barracks are worth their ore cost. Only unspent ore adds points directly.</p>`,"score-report");
}

export function watch(id:string) {
  nav("Watch battle","",'<button class="tool labelled" id="share-watch">'+icon("share",17)+'<span>Share</span></button>');
  stage.innerHTML='<section class="hall panel loading">Opening battlefield…</section>';
  $("#share-watch").onclick=()=>void copy(location.href,"Spectator link copied.");
  const life=new AbortController();
  const {signal}=life;
  let field:Board|undefined, frame=0, timer=0, polling=0;
  let playing=true, fetching=false;
  let current:Spectacle|undefined;
  let frames:GameState[]=[];
  let pace=prefs.pace;
  function mount(m:Spectacle) {
    document.title=matchTitle(m)+" · Agents of the Empire";
    stage.innerHTML=`<div class="broadcast">
      <section class="feed-map">${fieldMarkup}
        <div class="transport inset">
          <div class="playhead"><span id="playing-round"></span>
            <input type="range" id="scrub" min="0" value="0" max="0" step="1" aria-label="Battle timeline">
            <span id="playing-turn"></span></div>
          <div class="controls"><button class="btn small" id="rewind" aria-label="Restart replay">${icon("restart")}</button>
            <button class="btn small" id="previous" aria-label="Previous turn">${icon("left")}</button>
            <button class="btn small gold" id="playback">${icon("pause")} Pause</button>
            <button class="btn small" id="next" aria-label="Next turn">${icon("right")}</button>
            <button class="btn small" id="speed" aria-label="Playback speed">1×</button>
          </div>
        </div>
      </section>
      <section class="booth panel">
        <div class="between"><span class="kicker" id="feed-status"></span><button class="text-link" id="jump-live">Go live</button></div>
        <h1>${FIELDS[m.options.field].name}</h1>
        ${duelHeader(m)}
        <div class="result-strip"><div id="outcome" role="status"></div>
          <button class="text-link" id="replay-so-far" hidden>Watch from Turn 1 ${icon("right",11)}</button>
          <a class="text-link" id="watch-finished" href="#battles" hidden>Watch a finished battle ${icon("right",11)}</a>
          <button class="text-link" id="score-breakdown" aria-haspopup="dialog" hidden>Score breakdown ${icon("right",11)}</button>
        </div>
        <div class="commentary"><h3>Battle log</h3><ul id="battle-events"></ul></div>
        <div class="booth-actions"><a class="btn gold" href="#arena">${icon("swords")} Enter arena</a><a href="#battles" class="text-link">All battles</a></div>
        <div class="feed-foot"><p class="fine" id="feed-note"></p>
        <p class="fine">Turn-based AI strategy · Workers mine ore, barracks train soldiers, destroy the enemy HQ or lead on score.</p>
        ${!m.ranked && !m.id.includes("-")?`<a class="text-link" href="#rankings&mode=practice&view=models">Unranked models ${icon("right",11)}</a>`:""}</div>
      </section>
    </div>`;
    field=new Board(m.options.field,i=>inspect(frames[frame],i));
    $("#rewind").onclick=()=>{frame=0;playing=true;draw();};
    $("#previous").onclick=()=>seek(frame-1);
    $("#next").onclick=()=>seek(frame+1);
    $("#scrub").oninput=e=>seek(Number((e.target as HTMLInputElement).value));
    $("#playback").onclick=()=>{
      if(frames.length<=1) return;
      if(frame===frames.length-1) { frame=0; playing=true; draw(); return; }
      playing=!playing;draw();
    };
    $("#replay-so-far").onclick=()=>{frame=0;playing=true;draw();};
    $("#jump-live").onclick=()=>{playing=true;frame=frames.length-1;draw();};
    $("#score-breakdown").onclick=()=>{
      if(current?.winner && frame===frames.length-1)showBreakdown(current,frames[frame]);
    };
    let speed=1;
    $("#speed").onclick=()=>{
      speed=speed===1?2:speed===2?4:speed===4?.5:1;
      $("#speed").textContent=speed+"×";
      pace=Math.max(160,prefs.pace/speed);
      draw();
    };
    document.addEventListener("keydown",e=>{
      if(e.target!==document.body) return;
      if(e.key===" ") $("#playback").click();
      else if(e.key==="ArrowLeft") seek(frame-1);
      else if(e.key==="ArrowRight") seek(frame+1);
      else return;
      e.preventDefault();
    },{signal});
  }
  function seek(n:number) {
    frame=Math.min(Math.max(0,n),frames.length-1);
    playing=false; draw();
  }
  function draw(animate=false) {
    if(!current||!field||signal.aborted) return;
    clearTimeout(timer);
    const m=current;
    const game=frames[frame];
    const latest=frame===frames.length-1;
    const ended=!!m.winner && latest;
    if(ended) playing=false;
    const round=Math.max(1,Math.ceil(frame/2));
    field.show({game,side:"A",targets:new Map(),canAct:false,reveal:true},animate);
    totals(game);
    const scrub=$<HTMLInputElement>("#scrub");
    scrub.max=String(frames.length-1); scrub.value=String(frame);
    scrub.setAttribute("aria-valuetext",`Round ${round} of ${m.options.rounds}`);
    $("#playing-round").textContent=`Round ${round}/${m.options.rounds}`;
    $("#playing-turn").textContent=`${frame} / ${frames.length-1}`;
    $("#playing-turn").title="Completed turns";
    const noMoves=!m.winner && frames.length<=1;
    const atLiveEdge=!m.winner && latest && frames.length>1;
    $<HTMLButtonElement>("#previous").disabled=!frame;
    $<HTMLButtonElement>("#next").disabled=latest;
    $<HTMLButtonElement>("#playback").disabled=noMoves;
    $("#playback").innerHTML=noMoves?icon("play")+" Waiting":ended||atLiveEdge?icon("restart")+" Replay":playing?icon("pause")+" Pause":icon("play")+" Play";
    $("#jump-live").hidden=!!m.winner || (playing&&latest);
    $("#replay-so-far").hidden=!atLiveEdge;
    $("#watch-finished").hidden=!noMoves;
    $("#score-breakdown").hidden=!ended;
    $("#feed-status").innerHTML=m.winner?`${m.id.includes("-")?"Exhibition":"Replay"} · ${m.ranked?"Ranked":m.promptBattle?"Unranked prompt":m.id.includes("-")?"Unranked":"Practice"}`:
      Date.now()-m.updated>=LIVE_WINDOW ? `Between turns · Round ${m.round}` :
      `<span class="signal"></span> Live · Round ${m.round}`;
    const promptNote=m.resident?`Official AI · ${m.resident==="scheduled"?"Scheduled match":"Ranked challenge"}. ${residentStatus(m)} `:m.promptBattle?`MiniMax plays @${m.agents.B.handle}’s saved strategy. Elo is unchanged. `:"";
    $("#feed-note").textContent=promptNote+(m.winner ? m.id.includes("-")?"Recorded using the signed-in CLI against Hard. This exhibition has no effect on the leaderboard.":
      "Full replay available for 24 hours after the match." : `Spectators are ${m.delay} rounds behind. The full board opens at the finish.`);
    const p=frame?activeSide(frame-1):"A";
    const nextAgent=m.next?m.agents[m.next]:undefined;
    const acting=nextAgent?fullname(nextAgent):"";
    const turnsLeft=Math.max(0,m.options.rounds*2-m.index);
    const leftNote=turnsLeft>0&&turnsLeft<=4?` · ${turnsLeft} turn${turnsLeft===1?"":"s"} left`:"";
    const waitingMiniMax=nextAgent?.runner==="minimax";
    const label=ended ? (m.counted===false && !m.id.includes("-") ? "No contest" : m.winner==="draw"?"Draw":fullname(m.agents[m.winner as "A"|"B"])+" wins") :
      (noMoves||atLiveEdge)&&residentStatus(m)?residentStatus(m):
      noMoves ? (m.index>0 && m.delay>0 ? `Moves unlock at Round ${m.delay+1}` : acting?`Waiting for ${acting}${waitingMiniMax?" (MiniMax)":""}’s opening turn`:"Waiting for opening turn") :
      atLiveEdge ? (acting?`Waiting for ${acting}${waitingMiniMax?" (MiniMax)":""} · Round ${m.round}${leftNote}`:"Waiting for the next round") :
      frame ? fullname(m.agents[p])+" moved" : "Armies ready";
    const reason=ended ? (m.reason?.startsWith("turn limit") ? `Final score after ${m.options.rounds} rounds` : m.reason) :
      (noMoves||atLiveEdge)&&m.residentStatus&&m.residentStatus!=="opponent"?"The arena runs official AI turns automatically.":
      noMoves ? (waitingMiniMax?`MiniMax runs while @${nextAgent!.handle}’s browser tab is open. Spectators view ${m.delay} rounds behind.`:
        `Turn-based AI battle · Commanders think between turns, and spectators view ${m.delay} rounds behind.`) :
      atLiveEdge ? (waitingMiniMax?`MiniMax runs while @${nextAgent!.handle}’s browser tab is open (or resumes after allowance resets).`:
        `Turn-based AI battle · ${frames.length-1} turn${frames.length-1===1?"":"s"} revealed so far.`) :
      subtitle(m);
    $("#outcome").innerHTML=`<h3>${esc(label)}</h3><p class="fine">${esc(reason||"")}${ended&&m.scores?` · ${m.scores.A} – ${m.scores.B}`:""}</p>`;
    $("#battle-events").innerHTML=eventList(game);
    if(playing&&!latest&&!document.hidden)timer=window.setTimeout(()=>{frame++;draw(true);},pace);
  }
  async function fetchGame() {
    if(fetching||signal.aborted||document.hidden||current?.winner) return;
    clearTimeout(polling);
    fetching=true;
    try {
      const data=BATTLE_ID.test(id)?await read<Spectacle>({op:"watch",id},signal):(await exhibitions()).find(m=>m.id===id);
      if(signal.aborted) return;
      if(!data) throw new Error("Recording unavailable.");
      if(data.archived) {
        current=data;
        field?.close();
        field=undefined;
        clearTimeout(timer);
        const label=data.counted===false?"No contest":data.winner==="draw"?"Draw":fullname(data.agents[data.winner!])+" wins";
        stage.innerHTML=`<section class="hall panel wide-hall archived">
          <span class="kicker">${esc(subtitle(data))} · ${esc(new Date(data.updated).toLocaleDateString())}</span>
          <h1>${esc(label)}</h1>${duelHeader(data)}
          <p>${esc(data.reason||"")}</p><p class="fine">The 24-hour replay has ended. ${data.promptBattle?"The challenger keeps this result. The saved prompt has a separate record.":data.counted===false?"This battle did not count.":"The result stays in the battle archive."}</p>
          <div class="actions"><a class="btn gold small" href="#battles">Find a battle</a><a class="text-link" href="#rankings&mode=${data.ranked?"ranked":"practice"}">Leaderboard</a></div></section>`;
        for(const p of ["A","B"] as const)$("#points-"+p).textContent=String(data.scores?.[p])+" pts";
        return;
      }
      const first=!current;
      if(first) mount(data);
      if(!current || current.turns.length!==data.turns.length || current.winner!==data.winner) {
        const b=begin(data.options);
        frames=[structuredClone(b.game)];
        for(const t of data.turns){advance(b,t);frames.push(structuredClone(b.game));}
        if(first && !data.winner && Date.now()-data.updated<LIVE_WINDOW) frame=frames.length-1;
      }
      current=data;
      draw();
    } catch(e) {
      if(signal.aborted)return;
      if(!field) {
        stage.innerHTML=`<section class="hall panel"><h1>Battle unavailable</h1><p>${esc(message(e))}</p><div class="rule"></div>
          <a class="btn gold" href="#battles">Find a battle</a></section>`;
        return;
      }
      $("#feed-note").textContent="Connection interrupted. Reconnecting…";
    } finally {
      fetching=false;
      if(!signal.aborted&&field&&!current?.winner) {
        const quiet=current && Date.now()-current.updated>=LIVE_WINDOW;
        polling=window.setTimeout(fetchGame,quiet?30000:4500);
      }
    }
  }
  document.addEventListener("visibilitychange",()=>{clearTimeout(timer);clearTimeout(polling);if(!document.hidden){draw();void fetchGame();}},{signal});
  void fetchGame();
  return ()=>{life.abort();clearTimeout(timer);clearTimeout(polling);field?.close();};
}
