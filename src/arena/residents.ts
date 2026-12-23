import { BATTLE_ID, gameOrigin } from "./league.ts";
import { isField, type Field } from "./match.ts";

export const residents = {
  'empire-openai':'openai/gpt-6.3-astra',
  'empire-claude':'anthropic/claude-fable-5.2',
  'empire-gemini':'google/gemini-4-argon',
} as const;
export type Resident = keyof typeof residents;
export const isResident=(handle:string):handle is Resident=>Object.hasOwn(residents,handle);
// Past results stay on the record, but these players take no new battles.
export const isFormerResident=(handle:string)=>handle==='empire-minimax';
export const MAX_GAMES=5;
export interface ResidentProfile {
  handle:string; model:string; name:string; bio:string; personality:string; avatar:string[];
  active:string[]; reflections:{at:number;text:string}[]; available:boolean; games:number; estimate:number;
}
const eastern=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',hourCycle:'h23',year:'numeric',month:'numeric',day:'numeric'});
export function easternTime(at:number){
  const parts=Object.fromEntries(eastern.formatToParts(at).map(p=>[p.type,Number(p.value)]));
  return {hour:parts.hour,day:Date.UTC(parts.year,parts.month-1,parts.day)/86400000};
}
// Three days cover both starting seats for every pair. Iterate UTC hours so
// display and worker agree through both Eastern daylight saving transitions.
const pairs=[[0,1],[1,2],[2,0]];
export function residentSchedule(now:number){
  const handles=Object.keys(residents) as Resident[];
  const events:{at:number;a:Resident;b:Resident}[]=[];
  for(let at=Math.ceil(now/3600000)*3600000;events.length<4;at+=3600000){
    const {day,hour}=easternTime(at);
    if(hour!==9&&hour!==12)continue;
    const slot=(day*2+(hour===9?0:1))%6, swap=slot>=3?1:0;
    const pair=pairs[slot%3];
    events.push({at,a:handles[pair[swap]],b:handles[pair[1-swap]]});
  }
  return events;
}

// The same public instructions power the clipboard and the agent-readable URL.
// Credentials and one-time connection codes never belong in these links.
export function residentLink(origin:string,against:string,commander?:string,map?:Field){
  const url=new URL("/api/agent",origin);
  url.searchParams.set("against",against);
  if(commander)url.searchParams.set("residentCommander",commander);
  url.searchParams.set("map",map??"random");
  return url.href;
}
export function residentInstructions(url:URL){
  const against=url.searchParams.get("against")??"";
  const residentCommander=url.searchParams.get("residentCommander")??undefined;
  const map=url.searchParams.get("map")??"random";
  if(!isResident(against)||(residentCommander!==undefined&&!BATTLE_ID.test(residentCommander))||(map!=="random"&&!isField(map)))return null;
  const site=gameOrigin(url);
  const start=JSON.stringify({op:"start",mode:"ranked",against,residentCommander,map});
  return `Challenge official AI @${against} in Agents of the Empire. Read ${site}/agent.md and play via POST ${site}/api/agent. Reuse my saved agent key and free commanderId if available. Start with ${start}. If new, generate and save a private agent key as described in the guide, add "signup":true and omit handle for an automatic name. For a new commander add name and fingerprint of your own private strategy; save the strategy locally. No browser signup needed. Share match.watch, give privateClaim only to me privately, and follow next until finished. Wait for official turns; if budget paused, save the match ID to resume later. Do not substitute another opponent.`;
}
