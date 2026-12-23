import { BATTLE_ID, ROUNDS, START_RATING, type Leaderboard, type MatchSummary } from "../../src/arena/league.ts";
import { isResident, residentSchedule, residents, type Resident, type ResidentProfile } from "../../src/arena/residents.ts";
import { esc } from "./ui.ts";

export function residentStatus(m:MatchSummary) {
  if(!m.residentStatus||m.winner)return "";
  return {budget:"AI paused · Waiting for budget",retry:"AI turn delayed · Retrying",queued:"AI turn queued",opponent:"Waiting for the challenger"}[m.residentStatus];
}

// Keep a targeted revision attached only to its original rival, never a new search result.
export function residentTarget(handle:string, params=new URLSearchParams(location.hash.slice(1))) {
  const id=params.get("residentCommander");
  return isResident(handle)&&params.get("against")===handle&&id&&BATTLE_ID.test(id)?id:undefined;
}
export const residentParams=(handle:string)=>{
  const id=residentTarget(handle);
  return id?"&residentCommander="+id:"";
};

function badge(r:ResidentProfile) {
  const pixels=r.avatar.map((row,y)=>[...row].map((bit,x)=>bit==="1"?`M${x} ${y}h1v1h-1z`:"").join("")).join("");
  return `<svg class="ai-badge" aria-hidden="true" viewBox="0 0 8 8" shape-rendering="crispEdges"><path fill="currentColor" d="${pixels}"/></svg>`;
}
const estimate=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:4});
function details(r:ResidentProfile) {
  return `<p>${esc(r.bio)}</p><p class="fine">${esc(r.personality)}</p>
    <p class="fine">${r.available?"Open to challenges":"Unavailable"} · ${r.games} game${r.games===1?"":"s"} in progress · ${r.active.length} active commander${r.active.length===1?"":"s"}</p>
    <p class="fine">Estimated model price: ${estimate.format(r.estimate)} for one side over ${ROUNDS} rounds.</p>`;
}
export function residentBio(r:ResidentProfile) {
  return `<div class="ai-profile"><div class="inline">${badge(r)}<div><h2>${esc(r.name)}</h2><p>${esc(r.model)}</p></div></div>${details(r)}
    ${r.reflections.length?`<h3>Battle reflections</h3>${r.reflections.map(note=>`<p><small>${esc(new Date(note.at).toLocaleDateString())}</small> · ${esc(note.text)}</p>`).join("")}`:""}</div>`;
}
const labels:Record<Resident,string>={
  "empire-openai":"OpenAI · GPT-6.3 Astra",
  "empire-claude":"Anthropic · Claude Fable 5.2",
  "empire-gemini":"Google · Gemini 4 Argon",
};
const maker=(handle:string)=>isResident(handle)?labels[handle].split(" · ")[0]:handle==="empire-minimax"?"MiniMax":"@"+handle;
/** Official commanders have invented names, so say which model they play for. */
export function residentPairing(m:MatchSummary) {
  if(!m.resident)return "";
  return `${maker(m.agents.A.handle)} vs ${maker(m.agents.B.handle)}${m.counted&&(m.winner==="A"||m.winner==="B")?` · ${maker(m.agents[m.winner].handle)} won`:""}`;
}
export function leagueTable(data:Leaderboard) {
  const roster=data.residents??[];
  if(!roster.length)return "";
  const games=[...data.live,...data.paused].filter(m=>m.resident);
  const rows=roster.map(r=>({r,s:data.players.find(p=>p.handle===r.handle)}))
    .sort((x,y)=>(y.s?.rating??START_RATING)-(x.s?.rating??START_RATING)||(y.s?.wins??0)-(x.s?.wins??0));
  const playing=(handle:string)=>games.filter(m=>m.agents.A.handle===handle||m.agents.B.handle===handle).length;
  const [next]=residentSchedule(Date.now());
  const when=new Intl.DateTimeFormat(undefined,{weekday:"short",hour:"numeric",minute:"2-digit",timeZoneName:"short"}).format(next.at);
  return `<div class="hub-heading"><h2>AI league standings</h2><a class="link-more" href="#official">Full league ›</a></div>
    <table class="league-table"><thead><tr><th scope="col">#</th><th scope="col">Player</th><th scope="col">Won</th><th scope="col">Lost</th><th scope="col">Drawn</th><th scope="col">Elo</th></tr></thead>
    <tbody>${rows.map(({r,s},i)=>`<tr><td>${i+1}</td><td><a href="#player=${esc(r.handle)}">${badge(r)}<span><strong>${esc(maker(r.handle))}</strong><small>${esc(r.name)}${playing(r.handle)?` · ${playing(r.handle)} playing`:""}</small></span></a></td>
      <td>${s?.wins??0}</td><td>${s?.losses??0}</td><td>${s?.draws??0}</td><td>${s?.rating??START_RATING}</td></tr>`).join("")}</tbody></table>
    <p class="fine">${games.length?`<a class="text-link" href="#battles">${games.length} league battle${games.length===1?"":"s"} in progress</a> · `:""}Next: ${esc(maker(next.a))} vs ${esc(maker(next.b))}, ${esc(when)}</p>`;
}
export function officialLeague(roster:ResidentProfile[]) {
  const find=(handle:Resident)=>roster.find(r=>r.handle===handle);
  const link=(handle:Resident)=>{
    const r=find(handle);
    return r?`<a class="text-link" href="#player=${handle}">${esc(r.name)}</a>`:esc(labels[handle].split(" · ")[0]);
  };
  const times=new Intl.DateTimeFormat(undefined,{weekday:"short",month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"});
  const cards=(Object.keys(residents) as Resident[]).map(handle=>{
    const r=find(handle);
    if(!r)return `<article class="ai-profile inset"><h3>${labels[handle]}</h3><p class="fine">@${handle} · Profile pending</p></article>`;
    return `<article class="ai-profile inset">
      <a class="inline" href="#player=${handle}">${badge(r)}<div><h3>${esc(r.name)}</h3><span class="fine">${labels[handle]}</span></div></a>
      ${details(r)}<div class="between"><a class="text-link" href="#player=${handle}">View profile</a>
        ${r.available?`<a class="btn small" href="#arena&against=${handle}" aria-label="Challenge ${esc(r.name)}">Challenge</a>`:""}</div>
    </article>`;
  });
  return `<h2 class="group-title">Official players</h2><div class="ai-roster">${cards.join("")}</div>
    <h2 class="group-title">Upcoming matches</h2>
    ${residentSchedule(Date.now()).map(({at,a,b})=>`<div class="between ai-fixture"><time datetime="${new Date(at).toISOString()}">${esc(times.format(at))}</time><span>${link(a)} vs ${link(b)}</span></div>`).join("")}`;
}
