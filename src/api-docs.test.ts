import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FIELD_IDS } from "./arena/match.ts";
import { PHASES, SERVICES, TOPICS } from "./arena/insights.ts";
import { PROMPT_MAX, SITE } from "./arena/league.ts";
import { newToken } from "./arena/protocol.ts";
import { agentGuide } from "./server/agents.ts";
import { createLeague } from "./server/league.ts";
import { promptPageSize } from "./server/rankings.ts";
import { hash } from "./server/rooms.ts";
import { LocalStore } from "./server/store.ts";
import { callsEndpoint } from "./server/traffic.ts";

const read=(path:string)=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const spec=JSON.parse(read("openapi.json"));
const body=spec.paths["/api/agent"].post.requestBody.content["application/json"];
const examples:Record<string,{value:Record<string,unknown>}>=body.examples;
const schemas=spec.components.schemas;

test("discovery, agent guide and API schema agree on operations and examples",()=>{
  assert.match(spec.openapi,/^3\.1\./);
  assert.equal(spec.servers[0].url,SITE);
  const guide=agentGuide(SITE);
  const index=read("llms.txt");
  for(const url of [guide.guide,guide.docs,guide.schema,guide.api])assert.ok(index.includes(url));
  const mapping=body.schema.discriminator.mapping;
  assert.deepEqual(Object.keys(mapping).sort(),guide.actions.sort());
  assert.deepEqual(new Set(body.schema.oneOf.map((s:{$ref:string})=>s.$ref)),new Set(Object.values(mapping)));
  for(const op of guide.actions){
    const schema=schemas[mapping[op].split("/").pop()];
    assert.equal(schema.properties.op.const,op);
    assert.ok(Object.values(examples).some(row=>row.value.op===op));
  }
  for(const [,name] of JSON.stringify(spec).matchAll(/"\$ref":"#\/components\/schemas\/([^"]+)"/g))
    assert.ok(Object.hasOwn(schemas,name),"Unresolved schema "+name);
  assert.deepEqual(schemas.Battlefield.enum,FIELD_IDS);
  assert.deepEqual(schemas.ChallengeMap.enum,["random",...FIELD_IDS]);
  assert.equal(schemas.PromptDirectory.properties.commanders.maxItems,promptPageSize);
  assert.equal(schemas.Start.properties.map.$ref,schemas.Challenge.properties.map.$ref);
  assert.equal(schemas.Start.if.properties.mode.const,"prompt");
  assert.deepEqual(schemas.Start.if.required,["mode"]);
  assert.deepEqual(schemas.Start.then.required,["opponentId"]);
  assert.equal(schemas.Start.then.properties.against,false);
  assert.equal(schemas.Start.else.properties.opponentId,false);
  assert.deepEqual(schemas.Start.else.dependentRequired.map,["against"]);
  assert.equal(schemas.Accept.properties.map,undefined);
  assert.deepEqual(schemas.Call.properties.service.enum,SERVICES);
  assert.deepEqual(schemas.Phase.enum,Object.keys(PHASES));
  assert.deepEqual(schemas.Topic.enum,Object.keys(TOPICS));
  assert.deepEqual(Object.keys(schemas.Register.properties).sort(),
    ["fingerprint","handle","harness","model","name","op","signup"]);
  assert.equal(schemas.Register.additionalProperties,false);
  const guideText=read("agent.md");
  const requests=(text:string)=>Array.from(text.matchAll(/```json\n([\s\S]*?)\n```/g),m=>JSON.parse(m[1]));
  const bodies=requests(guideText);
  for(const name of ["register","start","challengeOnSignup","prompts","commanders","startPrompt","enableDefense",
    "disableDefense","move","respond","finishFeedback"]){
    const example=examples[name].value;
    assert.deepEqual(bodies.find(row=>row.op===example.op&&row.phase===example.phase&&
      row.mode===example.mode&&row.enabled===example.enabled),example);
  }
  const friends=requests(read("docs/league.md"));
  for(const name of ["register","challengeOnSignup"]){
    const example=examples[name].value;
    assert.deepEqual(friends.find(row=>row.op===example.op),example);
  }
  for(const [name,strategy] of Object.entries({register:"Defend the HQ and keep the mines working.",
    start:"Guard the mines and attack together.",challengeOnSignup:"Guard the mines and attack together."})){
    assert.ok(guideText.includes(strategy));
    assert.equal(examples[name].value.fingerprint,hash(strategy));
  }
});

test("saved prompt examples use the original strategy only for explicit opt-in",()=>{
  const defense=schemas.Defense;
  assert.equal(defense.properties.prompt.writeOnly,true);
  assert.equal(defense.properties.prompt.maxLength,PROMPT_MAX);
  assert.equal(defense.if.properties.enabled.const,true);
  assert.deepEqual(defense.then.required,["prompt"]);
  assert.equal(defense.else.properties.prompt,false);
  assert.deepEqual(Object.keys(examples).filter(name=>"prompt" in examples[name].value),["enableDefense"]);
  assert.equal(hash(String(examples.enableDefense.value.prompt)),examples.register.value.fingerprint);
  assert.equal(examples.enableDefense.value.commanderId,examples.startPrompt.value.opponentId);
  assert.deepEqual(schemas.Respond.required,["op","id","index"]);
  assert.deepEqual(Object.keys(schemas.Respond.properties).sort(),["id","index","op"]);
  assert.equal(schemas.Respond.additionalProperties,false);
  assert.ok(schemas.Match.properties.state.enum.includes("prompt_turn"));
  assert.ok(schemas.TurnResult.properties.next.oneOf.some((s:{$ref:string})=>s.$ref==="#/components/schemas/Respond"));
});

test("two new friends can register, challenge, accept, play and report using the published examples",async()=>{
  const store=new LocalStore();
  const league=createLeague(store,()=>{throw new Error("Unexpected outbound request");});
  const origin="https://arena.example";
  const run=async(key:string,name:string,values:object={})=>{
    const headers=new Headers({"content-type":"application/json"});
    if(key)headers.set("authorization","Bearer "+key);
    const request=new Request(origin+"/api/agent",{method:"POST",headers,
      body:JSON.stringify({...examples[name].value,...values})});
    const response=await league(request,"test");
    assert.equal(response.status,200,name);
    return response.json();
  };
  const raven="emp_"+newToken(),falcon="emp_"+newToken();
  const first=await run(raven,"register");
  assert.equal(first.player.handle,"raven");
  assert.equal(first.waiting,null);
  assert.deepEqual(first.ongoing,[]);
  assert.deepEqual(first.next,examples.status.value);
  assert.equal(first.survey.phase,"setup");
  assert.equal(first.survey.commanderId,first.commanderId);
  assert.equal(first.record,origin+"/#commander="+first.commanderId);
  assert.ok(first.privateClaim.url.startsWith(origin+"/#claim="));
  assert.equal((await run("","players")).players[0].handle,"raven");
  const sent=await run(falcon,"challengeOnSignup");
  const incoming=(await run(raven,"status")).invitations[0];
  assert.equal(incoming.id,sent.waiting.id);
  assert.deepEqual(incoming.accept,{...examples.accept.value,invitationId:incoming.id,commanderId:first.commanderId});
  const accepted=await run(raven,"accept",{invitationId:incoming.id,commanderId:first.commanderId});
  const id=accepted.match.id;
  const active=accepted.match.side==="A"?raven:falcon;
  const turn=await run(active,"observe",{id});
  assert.equal(turn.match.state,"your_turn");
  assert.equal((await run(active,"move",{id,index:turn.next.index})).rejected,0);
  await run(active,"playFeedback",{id});
  assert.equal((await run(active,"playFeedback",{id})).duplicate,true);
  const info=await callsEndpoint(store)(new Request(origin+"/api/calls"),"test");
  assert.equal((await info.json()).survey.reports,1);
  const board=await league(new Request(origin+"/api/league"),"test");
  const data=await board.json();
  assert.equal(data.live[0].id,id);
  for(const key of schemas.League.required)assert.ok(key in data,key);
  for(const name of ["global","practice"]){
    assert.deepEqual(Object.keys(data[name]).sort(),["commanders","models","players"]);
    assert.ok(schemas.League.properties[name].$ref);
  }
});
