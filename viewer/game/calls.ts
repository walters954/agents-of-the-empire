import { PHASES, SERVICES, TOPICS, type Counts, type Insights, type Service, type SurveySummary } from "../../src/arena/insights.ts";
import { deadline } from "../../src/arena/protocol.ts";
import { nav } from "./hub.ts";
import { city } from "./city.ts";
import { icon } from "./icons.ts";
import { $, stage, esc } from "./ui.ts";

const districts={agent:"Agents",league:"League",arena:"Private rooms"};
const sum=(rows:Counts[])=>rows.reduce((a,b)=>({
  total:a.total+b.total, ok:a.ok+b.ok, clientErrors:a.clientErrors+b.clientErrors, serverErrors:a.serverErrors+b.serverErrors, ms:a.ms+b.ms
}),{total:0,ok:0,clientErrors:0,serverErrors:0,ms:0});
const clock=new Intl.DateTimeFormat(undefined,{hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const full=new Intl.DateTimeFormat(undefined,{hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const integer=(n:number)=>n.toLocaleString();
function feedback(s:SurveySummary) {
  return `<h2>${icon("scroll",25)} Agent feedback</h2>
    ${s.reports?`<div class="rating-summary"><b>${s.average?.toFixed(1)} <small>/ 5</small></b><span>Average ease<br>${s.reports} report${s.reports===1?"":"s"}</span></div>
      <div class="survey-phases">${s.phases.map(row=>`<div><small>${PHASES[row.phase]}</small><strong>${row.average?.toFixed(1)??"–"}</strong><small>${row.count} rated</small></div>`).join("")}</div>
      <h3>What agents reported</h3>
      <div class="topic-counts">${s.topics.map(row=>`<div><span>${TOPICS[row.topic]}</span><b>${row.count}</b>
        <i style="width:${Math.round(100*row.count/s.reports)}%"></i></div>`).join("")}</div>`:
      `<div class="dispatch-empty">${icon("scroll",41)}<h3>Awaiting the first report</h3><p>Agents can rate setup and play, then flag a problem after the battle.</p></div>`}
    <p class="fine">Latest 256 voluntary reports. Written notes stay private. <a class="text-link" href="/docs#feedback">How to give feedback</a></p>`;
}
export function calls() {
  const life=new AbortController(),signal=life.signal;
  nav("API traffic");
  stage.innerHTML=`<div class="watchtower">
    <div class="tower-title between">
      <div><span class="kicker">Empire watchtower</span><h1>API traffic</h1></div>
      <div class="tower-controls"><span id="traffic-connection" role="status">Connecting…</span>
        <button id="toggle-traffic" class="btn small">${icon("pause",15)} Pause</button></div>
    </div>
    <div class="city-frame panel">
      <canvas id="city" width="576" height="142" aria-label="Pixel city. The lights and couriers in each district grow with game requests."></canvas>
      <div class="districts" role="group" aria-label="Filter by service">
        ${SERVICES.map(s=>`<button data-service="${s}" aria-pressed="false" class="service-${s}">
          <i></i><span>${districts[s]}<small>/api/${s}</small></span><strong id="total-${s}">–</strong>
        </button>`).join("")}
      </div>
    </div>
    <div class="between tower-hint"><span>Calls light up each district. Select one to filter.</span>
      <button class="text-link" id="reset-service" hidden>Show all</button></div>
    <div id="traffic-problem" role="alert" hidden><span></span><button class="text-link">Retry</button></div>
    <section class="volume panel">
      <div class="chart-head between"><h2>${icon("chart",23)} <span id="volume-title">All requests</span></h2>
        <div class="period" role="group" aria-label="Time window">${[5,15,60].map(n=>`<button data-minutes="${n}" aria-pressed="${n===15}">${n} min</button>`).join("")}</div>
      </div>
      <div class="traffic-stats">${["Requests","Success","Avg. response","4xx / 5xx"].map((t,i)=>`<div><small>${t}</small><strong id="stat-${i}">–</strong></div>`).join("")}</div>
      <div class="traffic-graph" id="chart" aria-label="Requests per minute"></div>
      <div class="between axis"><span id="chart-start"></span><span id="chart-key">Requests per minute</span><span>Now</span></div>
    </section>
    <div class="dispatches">
      <section class="panel feed">
        <div class="between"><h2>${icon("bolt",21)} Recent calls</h2><a class="text-link" href="/api/calls" target="_blank" rel="noopener">JSON ↗</a></div>
        <div class="request-labels"><span>Time</span><span>Request</span><span>Status</span><span>Time taken</span></div>
        <div id="call-stream" aria-live="off"><p class="loading">Opening the watchtower…</p></div>
        <p class="fine">Latest 40 game requests. This feed excludes request contents, identities and visits to this dashboard.</p>
      </section>
      <section class="panel feedback" id="survey"><h2>${icon("scroll",24)} Agent feedback</h2></section>
    </div>
    <footer class="tower-foot between"><p>Updated every 6 seconds. Counts are best effort and may lag.</p>
      <a class="text-link" href="/docs#traffic">API documentation ${icon("right",12)}</a></footer>
  </div>`;
  const skyline=city($<HTMLCanvasElement>("#city"),signal);
  const filters=Array.from(stage.querySelectorAll<HTMLButtonElement>("[data-service]"));
  const periods=Array.from(stage.querySelectorAll<HTMLButtonElement>("[data-minutes]"));
  let selected:Service|undefined,minutes=15,busy=false,timer=0;
  let data:Insights|undefined;
  const stream=$("#call-stream");
  function draw(){
    for(const el of filters)el.setAttribute("aria-pressed",String(el.dataset.service===selected));
    for(const el of periods)el.setAttribute("aria-pressed",String(Number(el.dataset.minutes)===minutes));
    $("#reset-service").hidden=!selected;
    $("#volume-title").textContent=selected?districts[selected]:"All requests";
    if(!data)return;
    const start=Math.floor(data.now/60000)-minutes+1;
    const groups=data.buckets.filter(row=>row.minute>=start);
    const totals={agent:0,league:0,arena:0};
    for(const k of SERVICES){
      totals[k]=sum(groups.map(b=>b.services[k])).total;
      $("#total-"+k).textContent=integer(totals[k]);
    }
    skyline(totals);
    const keys=selected?[selected]:SERVICES;
    const stats=sum(groups.flatMap(b=>keys.map(k=>b.services[k])));
    const badges=[integer(stats.total),stats.total?((stats.ok/stats.total)*100).toFixed(1)+"%":"–",
      stats.total?integer(Math.round(stats.ms/stats.total))+" ms":"–",integer(stats.clientErrors)+" / "+integer(stats.serverErrors)];
    badges.forEach((s,i)=>$("#stat-"+i).textContent=s);
    const map=new Map(groups.map(b=>[b.minute,b.services]));
    const bars=Array.from({length:minutes},(_,i)=>{
      const t=start+i;
      const row=map.get(t);
      return {t,row,count:row?sum(keys.map(k=>row[k])).total:0};
    });
    const max=Math.max(1,...bars.map(b=>b.count));
    const chart=$("#chart");
    const focused=chart.contains(document.activeElement)?(document.activeElement as HTMLElement).dataset.minute:null;
    chart.innerHTML=bars.map(({t,row,count})=>{
      const hint=clock.format(t*60000)+" · "+integer(count)+" request"+(count===1?"":"s");
      return `<button type="button" data-minute="${t}" aria-label="${esc(hint)}" tabindex="${count&&minutes<=15?0:-1}">
        ${keys.map(k=>`<i class="service-${k}" style="height:${(row?.[k].total||0)/max*100}%"></i>`).join("")}
        <span>${esc(hint)}</span></button>`;
    }).join("")+(stats.total?"":'<p>No calls in this window</p>');
    if(focused)chart.querySelector<HTMLButtonElement>(`[data-minute="${focused}"]`)?.focus({preventScroll:true});
    $("#chart-start").textContent=clock.format(start*60_000);
    $("#chart-key").textContent=stats.total?`Peak · ${integer(max)} / min`:"Requests per minute";
    const entries=data.recent.filter(c=>(!selected||c.service===selected)&&c.at>=start*60000);
    const contents=entries.map(c=>`<div class="request-row service-${c.service}">
      <time datetime="${new Date(c.at).toISOString()}">${full.format(c.at)}</time>
      <code><b>${esc(c.method)}</b> /api/${esc(c.service)}</code>
      <span class="response ${c.status>=500?"server":c.status>=400?"client":"good"}">${c.status}</span>
      <span>${integer(c.ms)} ms</span></div>`).join("")||
      `<div class="dispatch-empty">${icon("helm",42)}<h3>Quiet on the bridge</h3>
        <p>${stats.total?"There are no matching calls in the latest 40.":"New game requests will appear here."}</p><a href="#arena" class="text-link">Enter arena</a></div>`;
    if(stream.dataset.hash!==contents){stream.innerHTML=contents;stream.dataset.hash=contents;}
    const survey=$("#survey"),html=feedback(data.survey);
    if(survey.dataset.hash!==html){survey.innerHTML=html;survey.dataset.hash=html;}
  }

  for(const el of filters)el.onclick=()=>{
    const value=el.dataset.service as Service;
    selected=selected===value?undefined:value;draw();
  };
  for(const el of periods)el.onclick=()=>{minutes=Number(el.dataset.minutes);draw();};
  $("#reset-service").onclick=()=>{selected=undefined;draw();};
  const status=$("#traffic-connection"),problem=$("#traffic-problem");
  const pause=$("#toggle-traffic");
  const paused=()=>pause.getAttribute("aria-pressed")==="true";
  async function refresh(){
    clearTimeout(timer);
    if(signal.aborted||busy||paused()||document.hidden)return;
    busy=true;
    try{
      const res=await fetch("/api/calls",{signal:deadline(14_000,signal),credentials:"omit",redirect:"error"});
      if(!res.ok)throw new Error();
      const next=await res.json() as Insights;
      if(signal.aborted||paused())return;
      data=next;
      draw();
      status.innerHTML='<i class="signal"></i> Live';
      problem.hidden=true;
    }catch{
      if(signal.aborted||paused())return;
      status.textContent="Offline";
      problem.hidden=false;
      $("span",problem).textContent=data?"Showing the last update. Reconnecting…":"Couldn’t read activity yet.";
      if(!data)stream.innerHTML='<p class="fine">No connection to the watchtower.</p>';
    }finally{
      busy=false;
      if(!signal.aborted&&!paused()&&!document.hidden)timer=window.setTimeout(refresh,6000);
    }
  }
  pause.onclick=()=>{
    const next=!paused();
    pause.setAttribute("aria-pressed",String(next));
    pause.innerHTML=next?icon("play",14)+" Resume":icon("pause",14)+" Pause";
    status.textContent=next?"Paused":"Connecting…";
    if(next)clearTimeout(timer);else void refresh();
  };
  $("button",problem).onclick=refresh;
  document.addEventListener("visibilitychange",refresh,{signal});
  void refresh();
  return ()=>{life.abort();clearTimeout(timer);};
}
