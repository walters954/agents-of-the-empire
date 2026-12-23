import assert from "node:assert/strict";
import test from "node:test";
import { gatewayReply, usage } from "../../test/gateway.ts";
import { begin, position } from "../arena/match.ts";
import { residents } from "../arena/residents.ts";
import { ResidentError } from "./resident-model.ts";
import { playTurn, readUsage, type TurnOptions } from "./resident-turn.ts";

const key="fake-gateway-key", strategy="Secure the high ground with soldiers.";
const gather={type:"gather",unit_id:"Aw2"};
function setup(replies:(()=>Response|Promise<Response>)[],extra:Partial<TurnOptions>={}) {
  const bodies:any[]=[], rejected:string[]=[], settled:unknown[]=[], held:number[]=[];
  const pos=position(begin({field:"pass",rounds:15}),"A");
  const options:TurnOptions={strategy,pos,model:"openai/gpt-6.3-astra",key,
    request:async(url,init)=>{
      assert.equal(String(url),"https://ai-gateway.vercel.sh/v4/ai/language-model");
      assert.equal(init?.redirect,"error");
      assert.equal(new Headers(init?.headers).get("authorization"),"Bearer "+key);
      assert.ok(!String(init?.body).includes(key));
      bodies.push(JSON.parse(String(init?.body)));
      return replies[Math.min(bodies.length,replies.length)-1]();
    },
    reserve:async({inputTokens,outputTokens})=>{assert.equal(outputTokens,2304);held.push(inputTokens);return "hold"+held.length;},
    settle:async(hold,used)=>{settled.push([hold,used]);}, rejected:r=>rejected.push(r),...extra};
  return {options,bodies,rejected,settled,held,pos};
}
const fail=async(o:TurnOptions)=>{
  try{await playTurn(o);}catch(error){assert.ok(error instanceof ResidentError,String(error));return error;}
  throw new Error("Expected a failure");
};

test("each player takes a turn with one bounded request to its own model",async()=>{
  for(const model of Object.values(residents)){
    const s=setup([()=>gatewayReply({call:{actions:[{...gather,text:"hidden"},gather,{type:"gather",unit_id:"Bw5"}]},metadata:{gateway:{cost:"0.00125"}}})],{model});
    const before=structuredClone(s.pos);
    assert.deepEqual(await playTurn(s.options),{actions:[gather],usage:{inputTokens:800,outputTokens:100,cost:0.00125}});
    assert.deepEqual(s.pos,before);
    assert.equal(s.bodies.length,1);
    assert.equal(s.bodies[0].maxOutputTokens,2304);
    // Rules and strategy form the cached start. The board stays outside it.
    assert.equal(s.bodies[0].providerOptions.gateway.caching,undefined);
    assert.match(s.bodies[0].prompt[0].content,/high ground/);
    assert.doesNotMatch(JSON.stringify(s.bodies[0].prompt[1]),/high ground/);
    assert.equal(s.bodies[0].tools.length,1);
    assert.ok(s.held[0]>=Buffer.byteLength(JSON.stringify(s.bodies[0])));
    assert.deepEqual(s.settled,[["hold1",{inputTokens:800,outputTokens:100,cost:0.00125}]]);
  }
});

test("an illegal turn is explained and corrected in the same conversation",async()=>{
  const s=setup([()=>gatewayReply({call:{actions:[{type:"gather",unit_id:"Aw99"}]}}),()=>gatewayReply({call:{actions:[gather]}})]);
  assert.deepEqual(await playTurn(s.options),{actions:[gather],usage:{inputTokens:1600,outputTokens:200}});
  assert.match(JSON.stringify(s.bodies[1]),/None of your actions were legal.*you have no unit Aw99/);
  assert.equal(s.rejected.length,1);
  assert.equal(s.settled.length,2);
});

test("answers without a move and cut-off answers get a reminder, then the turn is used up",async()=>{
  const s=setup([()=>gatewayReply({text:"I will gather."}),()=>gatewayReply({text:"Hmm",finish:"length"}),()=>gatewayReply({call:{actions:[{type:"gather",unit_id:"Bw5"}]}})]);
  const error=await fail(s.options);
  assert.equal(error.fault,"reply");
  assert.equal(error.exhausted,true);
  assert.equal(s.bodies.length,3);
  assert.match(s.rejected[0],/without calling play_turn/);
  assert.match(s.rejected[1],/ran out of output tokens/);
  assert.match(s.rejected[2],/no unit Bw5/);
  assert.equal(s.settled.length,3);
  assert.deepEqual((await playTurn(setup([()=>gatewayReply({call:{actions:[]}})]).options) as {actions:unknown}).actions,[]);
});

test("Gateway failures are never the player's fault and are not repeated",async()=>{
  for(const reply of [()=>new Response(key,{status:503}),()=>new Response(key,{status:429}),()=>{throw new TypeError("fetch failed "+key);},
    ()=>new Response("data: {\"type\":\"error\",\"error\":\"x\"}\n\n"),()=>new Response("not a stream"),()=>new Response("x".repeat(1_100_000))]){
    const s=setup([reply]);
    const error=await fail(s.options);
    assert.equal(error.fault,"provider");
    assert.equal(s.bodies.length,1);
    assert.equal(s.settled.length,0);
    assert.doesNotMatch(error.message+error.detail,/fake-gateway-key/);
  }
});

test("no budget, no request; a slow answer is a refused reply",async()=>{
  const broke=setup([],{reserve:async()=>null});
  assert.deepEqual(await playTurn(broke.options),{budget:true});
  assert.equal(broke.bodies.length,0);
  const slow=setup([],{timeout:50});
  slow.options.request=(_,init)=>new Promise((_,reject)=>init!.signal!.addEventListener("abort",()=>reject(new Error("aborted"))));
  const error=await fail(slow.options);
  assert.equal(error.fault,"reply");
  assert.equal(error.exhausted,false);
  await assert.rejects(playTurn({...broke.options,model:"other/model"}));
});

test("only complete, plausible token counts are settled",()=>{
  const read=(used:object,metadata?:object)=>readUsage(`data: ${JSON.stringify({type:"finish",finishReason:"stop",usage:used,providerMetadata:metadata})}`).usage;
  assert.deepEqual(read(usage),{inputTokens:800,outputTokens:100});
  assert.equal(read({...usage,inputTokens:{total:800,cacheRead:600}})!.cached,600);
  for(const bad of [{},{...usage,inputTokens:{total:0}},{...usage,outputTokens:{total:-1}},{...usage,outputTokens:{total:1.5}}])assert.equal(read(bad),undefined);
  assert.equal(read(usage,{gateway:{cost:"-1"}}),undefined);
});
