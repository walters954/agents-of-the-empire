import assert from "node:assert/strict";
import test from "node:test";
import { newToken } from "./arena/protocol.ts";
import { checkPlan, hostedConfig, allowance, reserve } from "./server/allowance.ts";
import { createApi } from "./server/api.ts";
import { LocalStore, readForUpdate } from "./server/store.ts";

const origin = "https://arena.example";
const personal = "personal-placeholder";
const options = { field:"valley", rounds:15 };
const turn = {op:"model", options, turns:[], key:personal, provider:"openai", model:"test-mini"};
const sponsored = { ...turn, provider:"shared" };
type Api = ReturnType<typeof createApi>;
const send = (api:Api,body:unknown,ip="player",token?:string) => api(new Request(origin+"/api/arena",{
  method:"POST", headers:{ "content-type":"application/json", origin, ...(token && {authorization:"Bearer "+token}) },
  body:JSON.stringify(body),
}),ip);

test("GET advertises capabilities without exposing credentials, with no paid default",async () => {
  for (const store of [new LocalStore(),null]) {
    const api = createApi(store);
    const r = await api(new Request(origin+"/api/arena"),"local");
    assert.deepEqual(await r.json(),{local:false,rooms:!!store});
    assert.equal((await send(api,sponsored)).status,400);
  }
});

test("requests require a same-origin JSON POST with a bounded body",async () => {
  const api = createApi(new LocalStore());
  const call = (method:string,body:string,headers:Record<string,string>) =>
    api(new Request(origin+"/api/arena",{method,body,headers}),"local");
  const json = {"content-type":"application/json"};
  assert.equal((await call("PATCH","{}",json)).status,405);
  assert.equal((await call("POST","{}",{})).status,415);
  assert.equal((await call("POST","{}",{...json,origin:"https://other.example"})).status,403);
  assert.equal((await call("POST","null",json)).status,400);
  assert.equal((await call("POST","[",json)).status,400);
  assert.equal((await call("POST","x".repeat(96*1024+1),json)).status,413);
});


test("private rooms and solo play cannot forward model credentials",async()=>{
  const api=createApi(new LocalStore());
  for(const provider of ["openai","gateway","shared","minimax","anthropic"]){
    const response=await send(api,{...turn,provider});
    assert.equal(response.status,400);
    assert.ok(!(await response.text()).includes(personal));
  }
  assert.equal((await send(api,{op:"model"})).status,400);
  assert.equal((await send(api,{op:"create",player:{control:"AI model",name:"legacy"},options},"local",newToken())).status,400);
});

test("a plan key has two quota safeguards and never falls back to a regular account key",async()=>{
  assert.equal(hostedConfig({MINI_MAX_API_KEY:"never-used"}),undefined);
  assert.equal(hostedConfig({MINI_MAX_M_PLAN_API_KEY:"sk-api-never-used"}),undefined);
  assert.equal(hostedConfig({MINI_MAX_M_PLAN_API_KEY:"secret",MINIMAX_HOSTED:"0"}),undefined);
  const quota=(interval:string,weekly:string,pool="general"):typeof fetch=>async(url,init)=>{
    assert.equal(String(url),"https://api.minimax.io/backend/account/token_plan/remains_percent");
    assert.equal(new Headers(init?.headers).get("authorization"),"Bearer test");
    assert.equal(init?.redirect,"error");
    return Response.json({base_resp:{status_code:0},model_remains:[{model_name:pool,
      current_weekly_status:1,current_interval_status:1,current_weekly_used_percent:weekly,current_interval_used_percent:interval}]});
  };
  await checkPlan("test",quota("69%","79%"));
  for(const f of [quota("70%","1%"),quota("0%","80%"),quota("unknown","0%"),quota("0%","0%","other"),async()=>new Response(null,{status:429})])
    await assert.rejects(checkPlan("test",f),/paused/);
  const host={key:"test",checkPlan:async()=>{}};
  const store=new LocalStore();
  const time=Date.now(), period=5*3600000+1;
  assert.equal((await allowance(store,undefined,"a",time)).enabled,false);
  for(let i=0;i<19;i++)await reserve(store,host,"a",time);
  const race=await Promise.allSettled([reserve(store,host,"a",time),reserve(store,host,"a",time)]);
  assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
  const a=await allowance(store,host,"a",time);
  assert.equal(a.remaining,0);
  assert.equal(a.reset,time+period-1);
  for(const handle of ["b","c","d"])for(let i=0;i<20;i++)await reserve(store,host,handle,time);
  await assert.rejects(reserve(store,host,"e",time),/limit/);
  assert.equal((await allowance(store,host,"e",time+period)).remaining,20);
  for(const t of [time+period,time+2*period])for(const h of ["a","b","c","d"])
    for(let i=0;i<20;i++)await reserve(store,host,h,t);
  await assert.rejects(reserve(store,host,"a",time+3*period),/limit/);
  for(const h of ["e","f"])for(let i=0;i<20;i++)await reserve(store,host,h,time+3*period);
  await assert.rejects(reserve(store,host,"g",time+3*period),/limit/);
  await reserve(store,host,"a",time+7*86400000);
});

test("room writes use strong validators, refresh weak downloads and cannot overwrite an intervening turn",async () => {
  const noLookup = async (): Promise<string> => assert.fail("unexpected metadata lookup");
  assert.equal(await readForUpdate(async () => null, noLookup), null);
  const plain = {etag:'"first"',value:1};
  assert.deepEqual(await readForUpdate(async () => plain, noLookup), plain);
  const calls: string[] = [];
  let version = 1;
  const compressed = async () => {
    calls.push("read");
    return {etag:'W/"weak"',value:version};
  };
  const fresh = await readForUpdate(compressed, async () => {
    calls.push("head");
    version = 2;
    return '"second"';
  });
  assert.deepEqual(calls, ["read","head","read"]);
  assert.deepEqual(fresh, {etag:'"second"',value:2});
  await assert.rejects(readForUpdate(compressed, async () => ""), /Missing write validator/);
  const store = new LocalStore();
  await store.save("room", 2);
  const before = (await store.read("room"))!;
  const race = await readForUpdate(compressed, async () => {
    await store.save("room", ++version, before.etag);
    return before.etag;
  });
  assert.equal(await store.save("room", 999, race!.etag), false);
  assert.equal((await store.read("room"))?.value, 3);
});
