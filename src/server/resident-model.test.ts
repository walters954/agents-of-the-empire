import assert from "node:assert/strict";
import test from "node:test";
import { begin, position } from "../arena/match.ts";
import { bounds, residentCall, ResidentError, type ResidentTask } from "./resident-model.ts";

const models=["openai/gpt-6.3-astra","anthropic/claude-fable-5.2","google/gemini-4-argon"];
const key="fake-gateway-key";
const usage={prompt_tokens:790,completion_tokens:181};
const avatar=["00011000","00111100","01100110","11000011","01100110","00111100","00011000","00011000"];
const profile={name:"Vale",bio:"I love mountains.",personality:"Stubborn",avatar,reflection:"I want to control the pass."};
const commander={name:"Pike",strategy:"Secure the high ground with soldiers."};
const create:ResidentTask={kind:"create",context:{model:models[0]}};
const active=[{...commander,id:"current",busy:true},{...commander,id:"old",busy:false}];
const review:ResidentTask={kind:"review",context:{active}};
const turn:ResidentTask={kind:"turn",strategy:commander.strategy,pos:position(begin({field:"pass",rounds:15}),"A")};
const reply=(answer:unknown,extra:object={})=>Response.json({
  choices:[{message:{content:JSON.stringify(answer)},finish_reason:"stop"}],usage,...extra,
});
const run=(task:ResidentTask,answer:unknown,extra?:object)=>residentCall(task,models[0],key,async()=>reply(answer,extra));

test("each flagship gets one bounded chat request; usage and optional USD charges stay outside the profile",async()=>{
  for (const model of models) {
    const task:ResidentTask={kind:"create",context:{model}};
    let calls=0;
    const answer={...profile,commander};
    const result=await residentCall(task,model,key,async(url,opts)=>{
      calls++;
      assert.equal(url,"https://ai-gateway.vercel.sh/v1/chat/completions");
      assert.equal(opts?.redirect,"error");
      assert.ok(opts?.signal);
      assert.equal(new Headers(opts.headers).get("authorization"),"Bearer "+key);
      const body=JSON.parse(String(opts.body));
      assert.equal(body.model,model);
      assert.equal(body.messages.length,2);
      assert.ok(!String(opts.body).includes(key));
      assert.ok(bounds(task).inputTokens>=Buffer.byteLength(JSON.stringify(body.messages)));
      assert.equal(body.max_completion_tokens,bounds(task).outputTokens);
      return reply({...answer,privateNote:"not published"},{providerMetadata:{gateway:{cost:"0.00125"}}});
    });
    assert.equal(calls,1);
    assert.deepEqual(result,{result:{kind:"profile",...answer},usage:{inputTokens:790,outputTokens:181,cost:0.00125}});
  }
});

test("review can choose, add or replace without overwriting the original commander",async()=>{
  const choice={...profile,preferredId:"old"};
  assert.deepEqual((await run(review,choice)).result,{kind:"profile",...choice});
  for (const recruit of [commander,{...commander,retireId:"old",strategy:"Start with workers."}]) {
    const answer={...profile,commander:recruit};
    assert.deepEqual((await run(review,answer)).result,{kind:"profile",...answer});
  }
  assert.equal(active[1].strategy,commander.strategy);
  for (const answer of [{},{preferredId:"foreign"},{preferredId:"old",commander},
    {commander:{...commander,retireId:"foreign"}},{commander:{...commander,retireId:"current"}}])
    await assert.rejects(run(review,{...profile,...answer}));
  await assert.rejects(run({kind:"review",context:{active:[...active,{...commander,id:"third"}]}},{...profile,commander}));
});

test("malformed avatars, names, private content and incomplete profiles fail closed",async()=>{
  for (const patch of [
    {avatar:avatar.slice(1)},{avatar:avatar.map(()=>"11111111")},{avatar:["1000000x",...avatar.slice(1)]},
    {name:"<script>"},{bio:key},{personality:""},{reflection:commander.strategy},{bio:"vck_1234567890abcdef"},
    {commander:null},{commander:undefined},{commander:{...commander,retireId:"old"}},
    {commander:{...commander,strategy:"x".repeat(2001)}},{commander:{...commander,name:"_bad"}},
  ]) await assert.rejects(run(create,{...profile,commander,...patch}),/^Error: Resident call failed or returned invalid data\.$/);
});

test("turns resolve only legal moves on a draft, without accepting free text or mutating the observation",async()=>{
  const before=structuredClone(turn);
  const gather={type:"gather",unit_id:"Aw2"};
  const result=await run(turn,{actions:[{...gather,text:"hidden"},gather,{type:"gather",unit_id:"Bw5"}],survey:{}});
  assert.deepEqual(result,{result:{kind:"turn",actions:[gather]},usage:{inputTokens:790,outputTokens:181}});
  assert.deepEqual(turn,before);
  assert.deepEqual((await run(turn,{actions:[]})).result,{kind:"turn",actions:[]});
  for (const actions of [null,Array(49).fill(gather),[{type:"gather",unit_id:"Bw5"}]]) await assert.rejects(run(turn,{actions}));
});

test("missing, malformed and over-reservation usage is not settled",async()=>{
  for (const data of [undefined,{}, {...usage,prompt_tokens:0},{...usage,completion_tokens:-1},{...usage,cost:"-1"},
    {...usage,prompt_tokens:bounds(turn).inputTokens+1},{...usage,completion_tokens:bounds(turn).outputTokens+1}])
    await assert.rejects(run(turn,{actions:[]},{usage:data}));
});

test("rejects unpriced or oversized requests before inference and never retries or leaks failed responses",async()=>{
  let calls=0;
  const unexpected=async()=>{calls++;throw new Error(key);};
  await assert.rejects(residentCall(turn,"other/model",key,unexpected));
  await assert.rejects(residentCall({kind:"review",context:{results:["x".repeat(40_000)]}},models[0],key,unexpected));
  assert.equal(calls,0);
  await assert.rejects(residentCall(turn,models[0],key,unexpected),/Resident call failed/);
  assert.equal(calls,1);
  for (const res of [new Response(key,{status:429}),new Response(key),new Response("x".repeat(100_000)),
    reply({},{choices:[{finish_reason:"length",message:{content:'{"actions":[]}'}}]})]) {
    await assert.rejects(residentCall(turn,models[0],key,async()=>res),/^Error: Resident call failed or returned invalid data\.$/);
  }
});

test("failures separate a bad reply, with feedback and usage to settle, from a Gateway outage",async()=>{
  const failure=async(res:()=>Response|Promise<Response>,task:ResidentTask=turn)=>{
    try{await residentCall(task,models[0],key,async()=>res());}catch(error){assert.ok(error instanceof ResidentError);return error;}
    throw new Error("Expected a failure");
  };
  const illegal=await failure(()=>reply({actions:[{type:"gather",unit_id:"Bw5"}]}));
  assert.equal(illegal.fault,"reply");
  assert.match(illegal.feedback!,/you have no unit Bw5/);
  assert.deepEqual(illegal.usage,{inputTokens:790,outputTokens:181});
  assert.match((await failure(()=>reply({...profile,commander,bio:"x".repeat(241)}),create)).feedback!,/bio must be .* 240/);
  assert.equal((await failure(()=>new Response(null,{status:503}))).fault,"provider");
  assert.equal((await failure(()=>{throw new TypeError("fetch failed "+key);})).fault,"provider");
  const chatty=await residentCall(turn,models[0],key,async()=>Response.json({usage,choices:[{message:{content:'Here you go:\n{"actions":[]}'}}]}));
  assert.deepEqual(chatty.result,{kind:"turn",actions:[]});
});
