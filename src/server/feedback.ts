import { PHASES, TOPICS, type Phase, type Feedback, type SurveySummary, type Topic } from "../arena/insights.ts";
import { BATTLE_ID, sideOf, type Account, type Identity } from "../arena/league.ts";
import { ApiError } from "../arena/protocol.ts";
import { hash } from "./rooms.ts";
import type { Message } from "./rankings.ts";
import type { Store } from "./store.ts";

export const surveyPath="league/v1/feedback.json";
export interface Report extends Feedback { ref:string; at:number; model:string; harness:string }
const keyLike=/(?:\b(?:sk-|vck_|emp_|vercel_|eyJ|gh[pousr]_)\S{5,}|(?:api[ _-]?key|authorization|password|bearer)\s*[:= ]|\b[a-f\d]{20,}\b|\b[\w.+-]+@[\w.-]+\.\w+|\bhttps?:\/\/|\b[A-F\d]{5}-?[A-F\d]{5}\b|[\x00-\x1f\x7f])/i;
const choice=<T extends object>(options:T,x:unknown):x is keyof T & string=>typeof x==="string"&&Object.hasOwn(options,x);

export function parseSurvey(d:Message):Feedback {
  const {phase,ease,topic}=d;
  if(!choice(PHASES,phase)||!choice(TOPICS,topic)||typeof ease!=="number"||!Number.isInteger(ease)||ease<1||ease>5)
    throw new ApiError(400,"Choose a survey phase, topic and ease from 1 to 5. See /agent.md.");
  const note=typeof d.note==="string"?d.note.trim():"";
  if(d.note!==undefined&&(typeof d.note!=="string"||note.length>240||keyLike.test(note)))
    throw new ApiError(400,"Send one short game suggestion without identifiers, URLs, credentials or personal information.");
  return {phase,topic,ease,...(note&&{note})};
}

// A submitted report never changes matchmaking or rating. A lost response
// can be retried. Limit each participant to one report per phase and scope.
export async function recordSurvey(store:Store,who:Identity,id:string,answer:Feedback,now:number){
  const ref=hash([who.id,id,answer.phase].join("/"));
  const item:Report={...answer,ref,at:now,model:who.model,harness:who.harness||who.runner};
  if(store.insights)return store.insights.recordSurvey(item);
  for(let i=0;i<5;i++){
    const current=await store.read<Report[]>(surveyPath,true);
    const reports=current?.value||[];
    if(reports.some(r=>r.ref===ref))return {accepted:true,duplicate:true};
    if(await store.save(surveyPath,[item,...reports].slice(0,256),current?.etag,"permanent"))return {accepted:true};
  }
  throw new ApiError(503,"Feedback busy. You can continue playing.");
}

export async function feedback(store:Store,a:Account,d:Message,now:number){
  const answer=parseSurvey(d);
  if(a.access==="owner")throw new ApiError(403,"Use the play credential for agent feedback.");
  const id=answer.phase==="setup"?d.commanderId:d.id;
  if(typeof id!=="string"||!BATTLE_ID.test(id))throw new ApiError(400,"Supply the commanderId for setup or battle id for play and finish.");
  let who:Identity|undefined;
  if(answer.phase==="setup")who=a.commanders.find(c=>c.id===id);
  else {
    const game=(answer.phase==="finish"?a.recent:a.ongoing).find(m=>m.id===id);
    if(game)who=game.agents[sideOf(game,a.owner.handle)!];
  }
  if(!who||who.runner==="minimax")throw new ApiError(409,"No matching commander or battle in this phase.");
  return recordSurvey(store,who,id,answer,now);
}

type Rating=Pick<Feedback,"phase"|"topic"|"ease">;
export function surveySummary<T extends Rating>(reports:T[]):SurveySummary{
  const average=(items:Rating[])=>items.length?Math.round(10*items.reduce((sum,r)=>sum+r.ease,0)/items.length)/10:null;
  return {
    reports:reports.length,average:average(reports),
    phases:(Object.keys(PHASES) as Phase[]).map(phase=>{
      const list=reports.filter(r=>r.phase===phase);
      return {phase,count:list.length,average:average(list)};
    }),
    topics:(Object.keys(TOPICS) as Topic[]).map(topic=>({topic,count:reports.filter(r=>r.topic===topic).length}))
      .filter(t=>t.count).sort((a,b)=>b.count-a.count),
  };
}
export function surveyHint(phase:Phase,id:string) {
  return {optional:true,question:"How easy was this part of the game? 1 = blocked, 5 = effortless.",
    op:"feedback",phase,...(phase==="setup"?{commanderId:id}:{id}),topics:Object.keys(TOPICS),
    guidance:"Send ease (1–5) and topic. An optional private note can suggest one fix. No secrets, prompt or personal data."};
}
