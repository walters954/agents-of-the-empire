import assert from "node:assert/strict";
import test from "node:test";
import { aggregate, callsEndpoint, observer, recordBatch } from "./server/traffic.ts";
import type { Call } from "./arena/insights.ts";
import { LocalStore } from "./server/store.ts";

test("analytics count routes, successes, errors and durations without user data or their own GETs",async()=>{
  const store=new LocalStore(), tasks:Promise<void>[]=[];
  const watch=observer(store,t=>tasks.push(t),0);
  const secret="private-example";
  const request=new Request("https://example.org/api/league?name="+secret,{method:"POST",
    headers:{authorization:"Bearer "+secret},body:JSON.stringify({op:secret,key:secret})});
  for(const status of [200,204,400,429,503]){
    const api=watch("league",async()=>new Response(null,{status}));
    assert.equal((await api(request,secret)).status,status);
  }
  await Promise.all(tasks);
  const api=callsEndpoint(store);
  const read=async()=>{
    const result=await api(new Request("https://example.org/api/calls"),secret);
    const raw=await result.text();
    assert.ok(!raw.includes(secret));
    return JSON.parse(raw);
  };
  const first=await read();
  const totals=first.buckets.at(-1).services.league;
  assert.deepEqual({...totals,ms:0},{ok:2,total:5,clientErrors:2,serverErrors:1,ms:0});
  assert.equal(first.recent.length,5);
  assert.deepEqual(first.recent,(await read()).recent);
  assert.equal((await api(request,secret)).status,405);
});

test("traffic is bounded to one hour, merges racing instances, and isolated from a failed write",async()=>{
  const now=Date.now(),clock=()=>now;
  const c:Call={at:now,service:"agent",method:"GET",ms:30,status:200};
  const store=new LocalStore();
  await Promise.all([recordBatch(store,[c],clock),recordBatch(store,[c],clock)]);
  const api=callsEndpoint(store,clock);
  const data=await (await api(new Request("https://arena.test/api/calls"),"local")).json();
  assert.equal(data.buckets[0].services.agent.total,2);
  const series=aggregate(data,Array.from({length:70},(_,i)=>({...c,at:now-i*60000})),now);
  assert.equal(series.buckets.length,60);assert.equal(series.recent.length,40);
  assert.equal(series.buckets.at(-1)?.services.agent.ms,90);
  assert.equal(aggregate(series,[],now+3600000).recent.length,0);
  store.save=async()=>{throw new Error("telemetry unavailable");};
  const tasks:Promise<void>[]=[];
  const handler=observer(store,t=>tasks.push(t),0)("arena",async()=>new Response("ok"));
  assert.equal(await (await handler(new Request("https://arena.test"),"test")).text(),"ok");
  await Promise.all(tasks);
});
