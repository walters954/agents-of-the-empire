import type { Bucket, Call, Counts, Insights, Service, Traffic } from "../arena/insights.ts";
import { surveyPath, surveySummary, type Report } from "./feedback.ts";
import { send, throttle } from "./api.ts";
import type { Store } from "./store.ts";

export const trafficPath="league/v1/traffic.json";
export const minute=(time:number)=>Math.floor(time/60_000);
const counts=():Counts=>({total:0,ok:0,clientErrors:0,serverErrors:0,ms:0});
export const bucket=(minute:number):Bucket=>({minute,services:{agent:counts(),league:counts(),arena:counts()}});

export function aggregate(previous:Traffic|undefined,batch:Call[],now:number):Traffic {
  const keep=(n:number)=>n>minute(now)-60 && n<=minute(now);
  const minutes=new Map<number,Bucket>();
  for(const row of previous?.buckets??[])if(keep(row.minute))minutes.set(row.minute,structuredClone(row));
  for (const c of batch) {
    const n=minute(c.at);
    if(!keep(n))continue;
    const row=minutes.get(n)??bucket(n);
    const a=row.services[c.service];
    a.total++;a.ms+=c.ms;
    if(c.status>=500)a.serverErrors++;
    else if(c.status>=400)a.clientErrors++;
    else a.ok++;
    minutes.set(n,row);
  }
  return {buckets:[...minutes.values()].sort((a,b)=>a.minute-b.minute),
    recent:[...batch,...previous?.recent??[]].filter(c=>keep(minute(c.at))).sort((a,b)=>b.at-a.at).slice(0,40)};
}

export async function recordBatch(store:Store,batch:Call[],clock=Date.now) {
  if(store.insights)return store.insights.recordBatch(batch,clock());
  for(let i=0;i<4;i++){
    const current=await store.read<Traffic>(trafficPath,true);
    const next=aggregate(current?.value,batch,clock());
    if(await store.save(trafficPath,next,current?.etag,"day"))return;
    await new Promise(resolve=>setTimeout(resolve,45*(i+1)+Math.random()*90));
  }
}

// No request bodies, headers, URLs, IPs or player data cross this boundary.
// Coalesce bursts and finish writes after the response. A dropped analytics
// batch must never lose a turn, block a player or count towards game budgets.
type Handler=(req:Request,ip:string)=>Promise<Response>;
type Defer=(task:Promise<void>)=>void;
export function observer(store:Store|null,defer:Defer=()=>{},delay=650) {
  let batch:Call[]=[];
  let flush:Promise<void>|undefined;
  function enqueue(call:Call){
    if(!store||batch.length>=512)return;
    batch.push(call);
    flush??=new Promise<void>(resolve=>setTimeout(resolve,delay)).then(async()=>{
      const calls=batch;
      batch=[];
      flush=undefined;
      await recordBatch(store!,calls);
    }).catch(()=>{});
    defer(flush);
  }
  return (service:Service,handler:Handler):Handler=>async(req,ip)=>{
    const begin=performance.now();
    const method=req.method==="GET"||req.method==="POST"?req.method:"OTHER";
    const result=await handler(req,ip);
    try{enqueue({at:Date.now(),service,method,status:result.status,ms:Math.max(0,Math.round(performance.now()-begin))});}
    catch{/* Reporting is best effort. */}
    return result;
  };
}

async function readInsights(store:Store,clock:()=>number):Promise<Insights>{
  if(store.insights)return store.insights.readInsights(clock());
  const [traffic,reports]=await Promise.all([store.read<Traffic>(trafficPath,false),store.read<Report[]>(surveyPath,false)]);
  const now=clock();
  return {now,...aggregate(traffic?.value,[],now),survey:surveySummary(reports?.value??[])};
}

export function callsEndpoint(store:Store|null,clock=Date.now):Handler {
  const limit=throttle();
  return async(req,ip)=>{
    if(req.method!=="GET")return send({error:"Use GET to view arena activity."},405);
    if(!store)return send({error:"Traffic is temporarily unavailable."},503);
    try{limit(ip,"analytics");}catch{return send({error:"Try again in a minute."},429);}
    try{
      const body=await readInsights(store,clock);
      return Response.json(body,{headers:{"cache-control":"public, max-age=2, s-maxage=4, stale-while-revalidate=4",
        "x-content-type-options":"nosniff"}});
    }catch{return send({error:"The watchtower is offline. Try again shortly."},503);}
  };
}
