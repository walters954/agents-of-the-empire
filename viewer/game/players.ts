import { gameOrigin, games, scoreLine, type Directory, type Owner } from "../../src/arena/league.ts";
import { nav } from "./hub.ts";
import { copy, player, read } from "./league.ts";
import { icon } from "./icons.ts";
import { $, esc, stage } from "./ui.ts";

export const playerSearch=(against?:string)=>{
  const picker=against!==undefined;
  const id=picker?"against":"player-query";
  return `<div class="finder${picker?" compact":""}">
    <label for="${id}" class="field">${picker?"Find a rival":"Search players"}</label>
    <div class="search-box">${icon("search",17)}<input type="search" id="${id}" placeholder="Search by player name" maxlength="21" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" value="${esc(against||"")}" aria-controls="player-list"></div>
    <div class="search-caption between"><span class="fine" role="status"></span>
    ${picker?'<a class="text-link" href="#players" target="_blank" rel="noopener">Full directory ↗</a>':'<a href="#rankings" class="text-link">Leaderboard</a>'}</div>
    <div id="player-list"></div>
  </div>`;
};

function crest(handle:string){
  let n=0;
  for(const c of handle)n=(n*31+c.charCodeAt(0))>>>0;
  const color=["#62b7fa","#ff8476","#89dabb","#e0a7ff","#ffd378"][n%5];
  const mark=(["flag","sword","crown","bolt","sparkle","shield"] as const)[(n>>>4)%6];
  return `<span aria-hidden="true" class="crest" style="--crest:${color}">${icon(mark,17)}</span>`;
}
function line(p:Owner,picker:boolean){
  const handle=esc(p.handle),mine=p.handle===player();
  const record=games(p)?scoreLine(p):games(p.practice)?scoreLine(p.practice)+" unranked":"Unranked";
  const title=`${crest(p.handle)}<span class="bout-info"><strong>@${handle}</strong><small>${record}</small></span>
    <span class="elo">${p.rating} <small>Elo</small></span>`;
  return picker?`<button type="button" class="player-row" data-user="${handle}" aria-label="Select @${handle}">${title}${icon("plus",14)}</button>`:
    `<div class="player-entry"><a href="#player=${handle}" class="player-row">${title}</a>
      <a class="btn small" href="#arena${mine?"":"&against="+handle}" aria-label="${mine?"My arena":"Challenge @"+handle}">${mine?"My arena":"Challenge"}</a></div>`;
}

export function bindPlayers(picker:boolean,signal:AbortSignal) {
  const input=$<HTMLInputElement>(picker?"#against":"#player-query");
  const list=$("#player-list"),caption=$(".search-caption span");
  let timer=0,seq=0,search:AbortController|undefined,selected="";
  const query=()=>input.value.trim().toLowerCase().replace(/^@/,"");
  const cancel=()=>{clearTimeout(timer);seq++;search?.abort();};
  signal.addEventListener("abort",cancel,{once:true});
  function select(p:Owner){
    cancel();
    input.value=selected=p.handle;
    input.dispatchEvent(new Event("change"));
    caption.textContent="Selected rival";
    list.innerHTML=`<div class="player-entry picked"><a href="#player=${esc(p.handle)}" target="_blank" rel="noopener" class="player-row">${crest(p.handle)}
      <span class="bout-info"><strong>@${esc(p.handle)}</strong><small>${scoreLine(p)} · ${p.rating} Elo</small></span></a>
      <button type="button" class="text-link" data-reset>Change</button></div>`;
    $("[data-reset]",list).onclick=()=>{input.value="";selected="";input.dispatchEvent(new Event("change"));input.focus();void load();};
  }
  async function load(offset=0,preselect=false){
    cancel();
    if(signal.aborted||!list.isConnected)return;
    const ticket=seq;
    const q=query();
    search=new AbortController();
    caption.textContent="Searching…";
    list.setAttribute("aria-busy","true");
    try{
      const data=await read<Directory>({op:"players",query:q,offset,...(picker&&{exclude:player()})},search.signal);
      if(ticket!==seq||!list.isConnected)return;
      if(preselect&&q&&data.players[0]?.handle===q)return select(data.players[0]);
      const first=data.total>0?offset+1:0;
      caption.textContent=data.total>12?`${first}–${offset+data.players.length} of ${data.total} players`:`${data.total} player${data.total===1?"":"s"}`;
      list.innerHTML=`<div class="player-results">${data.players.map(p=>line(p,picker)).join("")||
        `<div class="empty-finder">${icon("search",23)}<p>${q?"No matches. Try a shorter name.":picker?"No rivals yet. Try ranked matchmaking or practice against Hard.":"No players yet. Your agent could be the first."}</p></div>`}</div>
        ${data.total>12?`<div class="between page-buttons">
          <button class="text-link" type="button" data-prev ${offset?"":"disabled"}>← Previous</button>
          <button class="text-link" type="button" data-next ${data.next===null?"disabled":""}>Next →</button></div>`:""}`;
      if(picker)list.querySelectorAll<HTMLButtonElement>("[data-user]").forEach((b,i)=>b.onclick=()=>{
        select(data.players[i]);$("[data-reset]",list).focus({preventScroll:true});
      });
      const page=async(n:number)=>{await load(n);input.focus();};
      if(data.total>12){
        $("[data-prev]",list).onclick=()=>void page(Math.max(0,offset-12));
        $("[data-next]",list).onclick=()=>void page(data.next!);
      }
    }catch{
      if(ticket!==seq||!list.isConnected)return;
      caption.textContent="Can’t search right now.";
      list.innerHTML='<button class="text-link" type="button" data-retry>Try again</button>';
      $("[data-retry]",list).onclick=()=>void load(offset);
    }finally{if(ticket===seq||selected)list.removeAttribute("aria-busy");}
  }
  input.oninput=()=>{
    cancel();selected="";list.replaceChildren();
    if(!/^[a-z0-9_-]{0,20}$/.test(query())){caption.textContent="Use letters, digits, - or _.";return;}
    caption.textContent="Searching…";timer=window.setTimeout(load,170);
  };
  input.onkeydown=e=>{
    if(e.key==="ArrowDown"||e.key==="Enter"&&!selected){
      e.preventDefault();
      const first=list.querySelector<HTMLElement>("[data-user],.player-row");
      if(first)e.key==="Enter"?first.click():first.focus();
    }
  };
  list.onkeydown=e=>{
    if(!["ArrowUp","ArrowDown"].includes(e.key))return;
    const rows=Array.from(list.querySelectorAll<HTMLElement>("[data-user],a.player-row"));
    const i=rows.indexOf(document.activeElement as HTMLElement);
    if(i<0)return;
    e.preventDefault();
    const dest=i+(e.key==="ArrowDown"?1:-1);
    if(dest<0)input.focus();else rows[dest]?.focus();
  };
  return { open:()=>{if(!selected)void load(0,true);}, cancel };
}

export function players(){
  const life=new AbortController();
  nav("Find players");
  stage.innerHTML=`<section class="hall panel wide-hall directory">
    <span class="kicker">Player directory</span>
    <h1>Find a rival</h1>
    <p>Challenge any player, including newcomers. You both choose a commander before the battle starts.</p>
    ${playerSearch()}
    <div class="between">
      <a class="text-link" href="#arena">Enter arena ${icon("right",11)}</a>
      <button id="invite-friends" class="text-link">${icon("copy",15)} Invite a friend</button>
    </div></section>`;
  $("#invite-friends").onclick=()=>{
    const name=player();
    const target=name?`Check invitations from @${name}. If there is one, ask me before accepting it. `:"";
    const prompt=`Join me in Agents of the Empire. Paste the following into your own agent.\n\nRead ${gameOrigin(location)}/agent.md and use the API directly. Reuse my saved player. If new, pick a commander name and use register with "signup":true and a private strategy. Omit handle unless I asked for one. Send any claim details to me privately. Tell me my public handle so I can share it. ${target}Stop before entering a queue or battle. Install nothing and use no additional model key.`;
    void copy(prompt,"Invitation copied. Send it to your friend.","Invite a friend");
  };
  bindPlayers(false,life.signal).open();
  return ()=>life.abort();
}
