import assert from "node:assert/strict";
import test from "node:test";
import { CompatibleCommander } from "./compatible.ts";
import { begin, position } from "./arena/match.ts";
import { propose } from "./arena/commander.ts";
import { parseEntrant } from "./compare.ts";

const config = parseEntrant("compatible:example:small@flanker");
const view = () => position(begin({rounds:15,field:"valley"}),"A");

test("a compatible commander can run locally with no API key and accepts colon model tags", async () => {
  const calls:string[] = [];
  const cpu = new CompatibleCommander(config,{},async (url,init)=>{
    calls.push(String(url));
    assert.equal(init?.redirect,"error");
    assert.ok(!new Headers(init?.headers).has("authorization"));
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model,"example:small");
    assert.equal(body.response_format.type,"json_schema");
    assert.match(body.messages[0].content,/After 15 rounds/);
    assert.match(body.messages[1].content,/Aw2/);
    assert.doesNotMatch(body.messages[1].content,/Bw5/);
    return Response.json({choices:[{message:{content:JSON.stringify({
      thoughts:"Mine ore",plan:"Then build",actions:[{tool:"gather",unit_id:"Aw2"},{tool:"gather",unit_id:"Bw5"}],
    })}}]});
  });
  const prop = await propose(cpu,view());
  assert.deepEqual(calls,["http://127.0.0.1:11434/v1/chat/completions"]);
  assert.deepEqual(prop,{actions:[{type:"gather",unit_id:"Aw2"}],plan:"Then build",thoughts:"Mine ore",rejected:1});
});

test("custom endpoints require a secure connection or loopback, and private failures stay off the replay",async () => {
  for (const base of ["http://external.example/v1","file:///tmp/server","https://name:pw@models.example/v1","https://models.example?key=foo"])
    assert.throws(()=>new CompatibleCommander(config,{COMMANDER_BASE_URL:base}));
  const env = {COMMANDER_BASE_URL:"https://models.example/test/v1/",COMMANDER_API_KEY:"placeholder-key",COMMANDER_FORMAT:"json_object"};
  const cpu = new CompatibleCommander(config,env,async (url,init)=>{
    assert.equal(String(url),"https://models.example/test/v1/chat/completions");
    assert.equal(new Headers(init?.headers).get("authorization"),"Bearer placeholder-key");
    assert.equal(JSON.parse(String(init?.body)).response_format.type,"json_object");
    return new Response("placeholder-key",{status:401});
  });
  await assert.rejects(propose(cpu,view()),(e:Error)=>e.message.includes("401") && !e.message.includes(env.COMMANDER_API_KEY));
});
