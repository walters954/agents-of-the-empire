import assert from "node:assert/strict";
import test from "node:test";
import { newToken, type RoomView } from "./arena/protocol.ts";
import { createApi } from "./server/api.ts";
import { LocalStore, readForUpdate } from "./server/store.ts";

const origin = "https://arena.example";
const personal = "personal-placeholder";
const provided = "sponsor-placeholder";
const env = { AI_GATEWAY_API_KEY:provided, AI_GATEWAY_MODEL:"google/test-model", ARENA_DAILY_CALLS:"3", ARENA_IP_CALLS:"2" };
const options = { field:"valley", rounds:15 };
const turn = {op:"model", options, turns:[], key:personal, provider:"openai", model:"test-mini"};
const sponsored = { ...turn, provider:"shared" };
const gather = {tool:"gather",unit_id:"Aw2"};
const reply = { thoughts:"Gather for training.", plan:"Gather again.", actions:[gather] };

type Api = ReturnType<typeof createApi>;
const send = (api:Api,body:unknown,ip="player",token?:string) => api(new Request(origin+"/api/arena",{
  method:"POST", headers:{ "content-type":"application/json", origin, ...(token && {authorization:"Bearer "+token}) },
  body:JSON.stringify(body),
}),ip);

function stub(answer:object = reply) {
  const calls: {url:string;headers:Headers;body:string}[] = [];
  const request: typeof fetch = async (url,init) => {
    assert.equal(init?.redirect,"error");
    calls.push({url:String(url),headers:new Headers(init?.headers),body:String(init?.body)});
    const content = JSON.stringify(answer);
    return Response.json(String(url).includes("anthropic") ?
      {content:[{type:"text",text:content}]} : {choices:[{message:{content}}]});
  };
  return {calls,request};
}

test("GET advertises capabilities without exposing credentials, with no paid default",async () => {
  for (const [vars,store,enabled] of [
    [{},new LocalStore(),false], [env,new LocalStore(),true],
    [{...env,ARENA_DAILY_CALLS:"0"},new LocalStore(),false], [env,null,false],
  ] as const) {
    const api = createApi(store,false,vars);
    const r = await api(new Request(origin+"/api/arena"),"local");
    assert.deepEqual(await r.json(),{local:false,rooms:!!store,sharedModel:enabled ? env.AI_GATEWAY_MODEL : null});
    if (!enabled) assert.equal((await send(api,sponsored)).status,503);
  }
});

test("requests require a same-origin JSON POST with a bounded body",async () => {
  const api = createApi(new LocalStore(),false,{});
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

test("personal keys go only to the selected fixed provider and never enter a prompt, turn or saved game",async () => {
  const {calls,request} = stub({...reply,plan:personal,thoughts:personal,actions:[gather,gather,{tool:"unknown"}]});
  const api = createApi(null,false,{},request);
  const providers = [
    ["gateway","openai/test-mini","https://ai-gateway.vercel.sh/v1/chat/completions"],
    ["openai","test-mini","https://api.openai.com/v1/chat/completions"],
    ["anthropic","test-mini","https://api.anthropic.com/v1/messages"],
  ];
  for (const [provider,model,url] of providers) {
    const res = await send(api,{...turn,provider,model,order:"attack",mission:"a".repeat(900)});
    const response = await res.text();
    assert.equal(res.status,200,response);
    assert.ok(!response.includes(personal));
    const data = JSON.parse(response);
    assert.equal(data.sharedRemaining,undefined);
    assert.deepEqual(data.actions,[{type:"gather",unit_id:"Aw2"}]);
    assert.equal(data.rejected,2);
    const call = calls.at(-1)!;
    assert.equal(call.url,url);
    assert.ok(!call.body.includes(personal));
    assert.ok(!call.body.includes("a".repeat(681)));
    assert.ok(!call.body.includes("Bw5"));
    const payload = JSON.parse(call.body);
    assert.equal(payload.model,model);
    assert.match(payload.messages.at(-1).content,/TURN 1 of 15/);
    assert.match(payload.messages.at(-1).content,/Command points: 0/);
    if (provider==="anthropic") {
      assert.equal(payload.output_config.format.type,"json_schema");
      assert.equal(call.headers.get("x-api-key"),personal);
    } else {
      assert.equal(payload.response_format.json_schema.strict,true);
      assert.equal(call.headers.get("authorization"),"Bearer "+personal);
    }
  }
  for (const bad of [{model:"https://invalid.example"},{provider:"local"},{provider:"gateway"},{key:""},{turns:[{actions:[{type:"gather",unit_id:"Bw5"}]}]}])
    assert.equal((await send(api,{...turn,...bad})).status,400);
  assert.equal(calls.length,3);
});

test("sponsored moves ignore supplied keys and models and enforce per-address and global caps",async () => {
  const {calls,request} = stub();
  const store = new LocalStore();
  const api = createApi(store,false,env,request);
  const secondInstance = createApi(store,false,env,request);
  const first = await send(api,sponsored,"one");
  const second = await send(secondInstance,sponsored,"one");
  assert.equal(first.status,200);
  assert.equal(second.status,200);
  assert.equal((await first.json()).sharedRemaining,1);
  assert.equal((await second.json()).sharedRemaining,0);
  assert.equal((await send(api,sponsored,"one")).status,429);
  const statuses = await Promise.all([send(api,sponsored,"two"),send(secondInstance,sponsored,"three")]);
  assert.deepEqual(statuses.map(r=>r.status).sort(),[200,429]);
  assert.equal((await statuses.find(r=>r.status===200)!.json()).sharedRemaining,0);
  assert.equal(calls.length,3);
  for (const c of calls) {
    assert.equal(c.url,"https://ai-gateway.vercel.sh/v1/chat/completions");
    assert.equal(c.headers.get("authorization"),"Bearer "+provided);
    assert.equal(JSON.parse(c.body).model,env.AI_GATEWAY_MODEL);
    assert.doesNotMatch(c.body,/placeholder/);
  }
  assert.equal((await send(api,turn,"one")).status,200, "personal keys remain available");
});

test("server rebuilds a room observation from its own state and checks whose turn it is before spending",async () => {
  const {calls,request} = stub();
  const api = createApi(new LocalStore(),false,env,request);
  const a = newToken(), b = newToken();
  const player = {name:"Player",control:"AI model"};
  const host:RoomView = await (await send(api,{op:"create",options,player},"one",a)).json();
  const code = host.code;
  const data = { ...sponsored, code, version:2, turns:[{actions:[]}], options:{rounds:40} };
  assert.equal((await send(api,data,"one",a)).status,409);
  await send(api,{op:"join",player,code},"two",b);
  assert.equal((await send(api,data,"two",b)).status,409);
  assert.equal((await send(api,data)).status,401);
  assert.equal((await send(api,{...data,version:1},"one",a)).status,409);
  assert.equal((await send(api,data,"one",a)).status,200);
  assert.equal(calls.length,1);
  assert.match(calls[0].body,/TURN 1 of 15. You are player A/);
  assert.ok(!calls[0].body.includes(a));
  const view = await (await send(api,{op:"state",code},"one",a)).json();
  assert.equal(view.index,0,"proposal must not submit or advance the turn");
});

test("errors redact credentials and unsupported model output leaves the player in control",async () => {
  const failures: (typeof fetch)[] = [
    async () => { throw new Error(personal); },
    async () => new Response(personal,{status:401}),
    async () => Response.json({choices:[{message:{content:personal}}]}),
    stub({...reply,actions:[{tool:"gather",unit_id:"Bw5"}]}).request,
  ];
  for (const request of failures) {
    const response = await send(createApi(new LocalStore(),false,{},request),turn);
    assert.equal(response.status,502);
    assert.ok(!(await response.text()).includes(personal));
  }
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
