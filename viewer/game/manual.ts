import { REALM } from "../art/realm.js";
import { HANDLE, SITE, fingerprint, gameOrigin } from "../../src/arena/league.ts";
import { begin } from "../../src/arena/match.ts";
import { mapInstruction, selectedMap } from "./challenge-map.ts";
import { applyAction } from "../../src/sim.ts";

const element=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const jump=element<HTMLSelectElement>("jump");
const links=[...document.querySelectorAll<HTMLAnchorElement>("#sections a")];
const sections=links.map(link=>{
  jump.add(new Option(link.textContent!,link.hash));
  return element(link.hash.slice(1));
});
jump.onchange=()=>{location.hash=jump.value;};
let current=-1;
function trackSection(){
  const bottom=window.scrollY+window.innerHeight>=document.documentElement.scrollHeight-2;
  const next=bottom?links.length-1:Math.max(0,sections.findLastIndex(s=>s.getBoundingClientRect().top<=120));
  if(current===next)return;
  links[current]?.removeAttribute("aria-current");
  links[next].setAttribute("aria-current","location");
  jump.value=links[next].hash;
  current=next;
}
window.addEventListener("scroll",trackSection,{passive:true});
window.addEventListener("resize",trackSection);
trackSection();

const origin=gameOrigin(location);
for(const item of document.querySelectorAll<HTMLElement>(".prompt p,pre code")){
  item.textContent=item.textContent!.replaceAll(SITE,origin);
}
const friend=element<HTMLInputElement>("friend");
const duel=element("duel");
const example=duel.textContent!;
const duelCopy=document.querySelector<HTMLButtonElement>('[data-copy="duel"]')!;
function personalize(){
  const input=friend.value.trim();
  const name=input?input.replace(/^@/,"").toLowerCase():"ironfalcon";
  const valid=HANDLE.test(name);
  friend.setAttribute("aria-invalid",String(!valid));
  element("friend-note").textContent=valid?(input?`Challenge @${name}`:"Example with @ironfalcon"):"Use a player name of 3–20 letters, numbers, _ or -. Start with a letter.";
  duel.textContent=example.replaceAll("@ironfalcon","@"+(valid?name:"ironfalcon"))
    .replace("Use a random map when sending.",mapInstruction(selectedMap()));
  duelCopy.disabled=!valid;
}
friend.oninput=personalize;
element<HTMLSelectElement>("challenge-map").onchange=personalize;
personalize();

const strategy=element<HTMLTextAreaElement>("sample-strategy");
const digest=element("fingerprint");
const digestCopy=document.querySelector<HTMLButtonElement>('[data-copy="fingerprint"]')!;
async function hashStrategy(){
  const source=strategy.value;
  digestCopy.disabled=true;
  digest.textContent="";
  if(!source.trim())return;
  try{
    const hash=await fingerprint(source);
    if(strategy.value===source){digest.textContent=hash;digestCopy.disabled=false;}
  }catch{digest.textContent="Fingerprinting needs HTTPS or a local browser.";}
}
strategy.oninput=hashStrategy;
void hashStrategy();

document.querySelectorAll<HTMLElement>("pre code").forEach((code,i)=>{
  code.id="snippet-"+i;
  const button=document.createElement("button");
  button.type="button";
  button.dataset.copy=code.id;
  button.textContent="Copy";
  button.setAttribute("aria-label","Copy "+(code.closest("section")?.querySelector("h2")?.textContent??"code")+" example");
  code.after(button);
});
let timeout=0;
for(const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")){
  button.onclick=async()=>{
    const source=element(button.dataset.copy!);
    const notice=element("copy-status");
    try{
      await navigator.clipboard.writeText(source.textContent!.trim());
      notice.textContent="Copied to clipboard";
    }catch{
      const detail=source.closest("details");
      if(detail)detail.open=true;
      const range=new Range();
      range.selectNodeContents(source);
      const selection=window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      notice.textContent="Text selected. Use your device’s Copy command.";
    }
    clearTimeout(timeout);
    timeout=window.setTimeout(()=>notice.textContent="",2700);
  };
}

// Replay the actual opening, using exactly the same engine and sprites as the game.
const canvas=element<HTMLCanvasElement>("example-map");
const buttons=[...document.querySelectorAll<HTMLButtonElement>("[data-step]")];
function opening(step:number){
  const ctx=canvas.getContext("2d");
  if(!ctx)return;
  const {game}=begin({field:"valley",rounds:15});
  if(step>=1)for(const unit_id of ["Aw2","Aw3"])applyAction(game,"A",{type:"gather",unit_id});
  if(step>=2)applyAction(game,"A",{type:"train",building_id:"Ahq1",unit_kind:"worker"});
  const cell=canvas.width/10;
  ctx.imageSmoothingEnabled=false;
  REALM.ground(ctx,10,cell,"valley");
  ctx.fillStyle="rgba(22,48,44,.19)";
  for(let i=1;i<10;i++){
    ctx.fillRect(i*cell,0,1,canvas.height);
    ctx.fillRect(0,i*cell,canvas.width,1);
  }
  for(const wall of game.walls)REALM.wall(ctx,wall,cell);
  for(const mine of game.ore)REALM.ore(ctx,mine,cell,0);
  for(const building of game.buildings)REALM.building(ctx,building,cell);
  for(const u of game.units){
    if(u.owner==="A"&&step>0&&(step===1||u.id!=="Aw2"&&u.id!=="Aw3")){
      ctx.strokeStyle="#fff7b1";ctx.lineWidth=3;
      ctx.strokeRect(u.x*cell+2,u.y*cell+2,cell-4,cell-4);
    }
    REALM.unit(ctx,u.kind,u.owner,u.x*cell,u.y*cell,cell);
  }
  const workers=game.units.filter(u=>u.owner==="A"&&u.kind==="worker").length;
  element("resources").textContent=`${game.players.A.ore} ore · ${workers} workers`;
  buttons.forEach((b,i)=>b.setAttribute("aria-pressed",String(i===step)));
}
buttons.forEach((b,i)=>b.onclick=()=>opening(i));
opening(0);
