import { ApiError } from "../arena/protocol.ts";
import { type Allowance } from "../arena/league.ts";
import type { Store } from "./store.ts";

// The program has its own conservative ceiling in addition to MiniMax's
// variable quota. Failed attempts count. Only the provider knows actual use.
export const attemptLifetime=7*86400000;
export const PLAYER_WINDOW_LIMIT=20;
export const PLAYER_WEEK_LIMIT=60;
export const SITE_WINDOW_LIMIT=80;
export const SITE_WEEK_LIMIT=280;
const windows=[{ms:5*3600000,site:SITE_WINDOW_LIMIT,player:PLAYER_WINDOW_LIMIT},{ms:attemptLifetime,site:SITE_WEEK_LIMIT,player:PLAYER_WEEK_LIMIT}];
export const allowancePath="league/v1/allowance.json";
export type Attempt={at:number;handle:string};
export type Hosted={ key:string; promptKey?:string; checkPlan:()=>Promise<void> };
const unavailable=()=>new ApiError(503,"Arena MiniMax is paused. Try later or use your local agent for a new battle.");
export function hostedConfig(env:NodeJS.ProcessEnv=process.env):Hosted|undefined {
  const key=env.MINI_MAX_M_PLAN_API_KEY?.trim();
  // Use the subscription credential only. A standard API key can read
  // subscription percentages but bill a separate balance.
  if(env.MINIMAX_HOSTED==="0"||!key||/^sk-api/i.test(key))return;
  return {key,promptKey:env.EMPIRE_PROMPT_KEY?.trim(),checkPlan:()=>checkPlan(key,fetch)};
}
export async function checkPlan(key:string,request:typeof fetch){
  try{
    const res=await request("https://api.minimax.io/backend/account/token_plan/remains_percent",{
      redirect:"error",signal:AbortSignal.timeout(6_000),headers:{authorization:"Bearer "+key},
    });
    if(!res.ok)throw unavailable();
    const data=await res.json();
    if(data.base_resp?.status_code!==0 || !Array.isArray(data.model_remains))throw unavailable();
    const row=data.model_remains.find((r:{model_name?:string})=>r.model_name==="general");
    const percent=(x:unknown)=>typeof x==="string"&&/^\d+(?:\.\d+)?%$/.test(x)?parseFloat(x):Infinity;
    if(!row||row.current_interval_status!==1||row.current_weekly_status!==1||
       percent(row.current_interval_used_percent)>=70||percent(row.current_weekly_used_percent)>=80)
      throw unavailable();
  }catch{ throw unavailable(); }
}

export function remainingAllowance(attempts:Attempt[],handle:string,now:number):Allowance {
  let remaining=Infinity,reset=0;
  for(const {ms,site,player} of windows) {
    const recent=attempts.filter(a=>a.at>now-ms).sort((a,b)=>a.at-b.at);
    const mine=recent.filter(a=>a.handle===handle);
    remaining=Math.min(remaining,site-recent.length,player-mine.length);
    if(recent.length>=site)reset=Math.max(reset,recent[recent.length-site].at+ms);
    if(mine.length>=player)reset=Math.max(reset,mine[mine.length-player].at+ms);
  }
  return {enabled:true,remaining:Math.max(0,remaining),...(reset&&{reset})};
}
export async function allowance(store:Store,host:Hosted|undefined,handle:string,now:number):Promise<Allowance>{
  if(!host)return {enabled:false,remaining:0};
  if(store.insights)return store.insights.allowance(handle,now);
  const row=await store.read<Attempt[]>(allowancePath,false);
  return remainingAllowance(row?.value??[],handle,now);
}
const exhausted=()=>new ApiError(429,"MiniMax turn limit reached. Your battle is saved. Return after the allowance resets.");
export async function reserve(store:Store,host:Hosted|undefined,handle:string,now:number,beforeCharge?:()=>Promise<void>) {
  if(!host)throw unavailable();
  if(store.insights){
    // Reject known exhaustion cheaply. Never hold a connection or a budget
    // lock across a provider call. The reservation rechecks both windows.
    if(!(await store.insights.allowance(handle,now)).remaining)throw exhausted();
    await host.checkPlan();
    if(beforeCharge)await beforeCharge();
    if(!await store.insights.reserve(handle,now))throw exhausted();
    return host.key;
  }
  for(let i=0;i<5;i++) {
    const row=await store.read<Attempt[]>(allowancePath,true);
    const recent=(row?.value??[]).filter(a=>a.at>now-attemptLifetime);
    if(!remainingAllowance(recent,handle,now).remaining)throw exhausted();
    if(!i)await host.checkPlan();
    if(beforeCharge)await beforeCharge();
    // All instances share one rolling budget. Fail closed on any conflict
    // that we cannot resolve, even when concurrent requests use other games.
    if(await store.save(allowancePath,[...recent,{at:now,handle}],row?.etag,"permanent"))return host.key;
  }
  throw unavailable();
}
