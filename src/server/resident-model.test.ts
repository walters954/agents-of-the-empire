import assert from "node:assert/strict";
import test from "node:test";
import { checkProfile } from "./resident-model.ts";
import { authorizeMind, mind, startMind } from "./resident-mind.ts";

const avatar=["00011000","00111100","01100110","11000011","01100110","00111100","00011000","00011000"];
const profile={name:"Vale",bio:"I love mountains.",personality:"Stubborn",avatar,reflection:"I want to control the pass."};
const commander={name:"Pike",strategy:"Secure the high ground with soldiers."};
const active=[{...commander,id:"current",busy:true},{...commander,id:"old",busy:false}];
const review=(answer:unknown,roster=active)=>checkProfile(answer,roster,false);
const create=(answer:unknown)=>checkProfile(answer,[],true);

test("review can choose, add or replace without overwriting the original commander",()=>{
  assert.deepEqual(create({...profile,commander,privateNote:"not published"}),{...profile,commander});
  assert.deepEqual(review({...profile,preferredId:"old"}),{...profile,preferredId:"old"});
  for (const recruit of [commander,{...commander,retireId:"old",strategy:"Start with workers."}])
    assert.deepEqual(review({...profile,commander:recruit}),{...profile,commander:recruit});
  assert.equal(active[1].strategy,commander.strategy);
  for (const answer of [{},{preferredId:"foreign"},{preferredId:"old",commander},
    {commander:{...commander,retireId:"foreign"}},{commander:{...commander,retireId:"current"}}])
    assert.throws(()=>review({...profile,...answer}));
  assert.throws(()=>review({...profile,commander},[...active,{...commander,id:"third",busy:false}]),/three active commanders/);
});

test("malformed avatars, names, private content and incomplete profiles are refused with a reason",()=>{
  for (const patch of [
    {avatar:avatar.slice(1)},{avatar:avatar.map(()=>"11111111")},{avatar:["1000000x",...avatar.slice(1)]},
    {name:"<script>"},{personality:""},{reflection:commander.strategy},{bio:"vck_1234567890abcdef"},
    {commander:null},{commander:undefined},{commander:{...commander,retireId:"old"}},
    {commander:{...commander,strategy:"x".repeat(2001)}},{commander:{...commander,name:"_bad"}},
  ]) assert.throws(()=>create({...profile,commander,...patch}));
  assert.throws(()=>create({...profile,commander,bio:"x".repeat(241)}),/bio must be .* 240/);
});

test("only the worker can open an eve session, and only for a real player and job",async()=>{
  const who={player:"empire-openai" as const,job:"review:20810:11:empire-openai",hold:"0b8f1c1e-0000-4000-8000-000000000000"};
  let sent:Request|undefined;
  const request:typeof fetch=async(url,init)=>{sent=new Request(url,init);return Response.json({ok:true},{status:202});};
  assert.equal(await startMind("https://game.test","cron-secret",request)(who,"{}"),true);
  assert.equal(sent!.url,"https://game.test/eve/v1/session");
  assert.doesNotMatch(JSON.stringify([...sent!.headers]),/cron-secret/);
  assert.deepEqual(authorizeMind(sent!,"cron-secret"),who);
  assert.equal(authorizeMind(sent!,"other"),null);
  assert.equal(authorizeMind(sent!,undefined),null);
  assert.equal(authorizeMind(new Request("https://game.test"),"cron-secret"),null);
  for(const bad of [{...who,player:"empire-claude"},{...who,job:"move:x:1"},{...who,hold:"1"},{...who,player:"constructor",job:"create:constructor"}])assert.equal(mind(bad),null);
  assert.equal(await startMind("https://game.test","s",async()=>new Response(null,{status:401}))(who,"{}"),false);
  await assert.rejects(startMind("https://game.test","s",async()=>{throw new Error("s");})(who,"{}"),/^Error: Resident call failed/);
});
