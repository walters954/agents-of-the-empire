import assert from "node:assert/strict";
import test from "node:test";
import { ROUNDS } from "../arena/league.ts";
import { activeSide } from "../arena/match.ts";
import { newToken } from "../arena/protocol.ts";
import { createLeague, type Game } from "./league.ts";
import { hash } from "./rooms.ts";
import { LocalStore } from "./store.ts";

async function pair() {
  const store = new LocalStore();
  const service = createLeague(store,()=>{throw new Error("Unexpected outbound request");});
  const post = async (key:string, body:object, path="agent") => {
    const res = await service(new Request("https://arena.test/api/"+path,{
      method:"POST", headers:{"content-type":"application/json",...(key && {authorization:"Bearer "+key})},
      body:JSON.stringify(body),
    }),"test");
    assert.equal(res.status,200);
    assert.match(res.headers.get("cache-control")!,/private, no-store/);
    return res.json();
  };
  const a = "emp_"+newToken(), b = "emp_"+newToken();
  const start = {op:"start",signup:true,name:"Rook",model:"local",fingerprint:hash("Hold the mines.")};
  await post(a,{...start,handle:"alpha"});
  const {match} = await post(b,{...start,handle:"bravo"});
  const [A,B] = match.side==="A" ? [b,a] : [a,b];
  const id = match.id;
  const move = (key:string,index:number,actions:object[])=>post(key,{op:"move",id,index,actions});
  return {A,B,id,move,post,store,path:`league/v1/games/${id}.json`};
}

test("mixed moves report original action indices and leave valid actions and costs intact",async()=>{
  const {A,move,store,path} = await pair();
  const step = {type:"move",unit_id:"Aw2",x:2,y:0};
  const gather = {type:"gather",unit_id:"Aw3"};
  const train = {type:"train",building_id:"Ahq1",unit_kind:"worker"};
  const reply = await move(A,0,[
    {...step,type:"build_barracks"},step,{type:"attack",unit_id:"Aw2",target_id:"Bhq4"},gather,train,train,
  ]);
  assert.equal(reply.rejected,3);
  assert.deepEqual(reply.rejections,[
    {index:0,reason:"barracks cost 15 ore, you have 10"},
    {index:2,reason:"Aw2 already acted this turn. Each unit gets one action per turn."},
    {index:5,reason:"Ahq1 already trained this turn"},
  ]);
  assert.equal(reply.survey.phase,"play");
  assert.equal(reply.match.state,"waiting");
  const saved = (await store.read<Game>(path))!.value.battle;
  assert.deepEqual(saved.turns,[{ordered:false,actions:[step,gather,train]}]);
  assert.equal(saved.game.players.A.ore,7);
});

test("agents can see which workers are beside ore and recover from an out-of-range gather",async()=>{
  const {A,B,id,move,post}=await pair();
  const ready=async()=> (await post(A,{op:"observe",id})).observation.split("\n")
    .find((line:string)=>line.startsWith("Workers in gather range"));
  assert.match(await ready(),/including diagonals\): Aw2, Aw3\./);
  // (2,0) is diagonally adjacent to the mine at (3,1). (0,1) is two tiles from ore.
  await move(A,0,[{type:"move",unit_id:"Aw2",x:2,y:0},{type:"move",unit_id:"Aw3",x:0,y:1}]);
  await move(B,1,[]);
  await move(B,2,[]);
  assert.match(await ready(),/including diagonals\): Aw2\.$/);
  const reply=await move(A,3,[{type:"gather",unit_id:"Aw3"},{type:"gather",unit_id:"Aw2"}]);
  assert.equal(reply.rejected,1);
  assert.equal(reply.rejections[0].index,0);
  assert.match(reply.rejections[0].reason,/neighboring tile.*gather on a later turn/);
  assert.match(reply.observation,/Ore: 12\./);
});

test("hidden and nonexistent targets give equivalent private feedback, absent from later views and replay",async()=>{
  const {A,B,id,move,post,store,path} = await pair();
  const attack = (target_id:string)=>({type:"attack",unit_id:"Aw2",target_id,extra:"private guess"});
  const reply = await move(A,0,[attack("Bw5"),attack("Bw9999")]);
  assert.equal(reply.rejected,2);
  assert.deepEqual(reply.rejections,[
    {index:0,reason:"no enemy Bw5 that you can see"},
    {index:1,reason:"no enemy Bw9999 that you can see"},
  ]);
  assert.doesNotMatch(JSON.stringify(reply),/Bw6|private guess/);
  const own = await post(A,{op:"observe",id});
  const rival = await post(B,{op:"observe",id});
  const gather = {type:"gather",unit_id:"Bw5"};
  const success = await move(B,1,[gather]);
  assert.equal(success.rejected,0);
  assert.equal(success.rejections,undefined);
  assert.equal(success.match.state,"your_turn");
  const final = await post(B,{op:"concede",id,index:2},"league");
  const replay = await post("",{op:"watch",id},"league");
  assert.deepEqual(replay.turns,[{ordered:false,actions:[]},{ordered:false,actions:[gather]}]);
  for (const data of [own,rival,success,final,replay,await store.read(path),await store.read("league/v1/standings.json")])
    assert.doesNotMatch(JSON.stringify(data),/rejections|Bw9999|private guess|no enemy/);
});

test("a failure during commit gets a generic reason in its original position",async()=>{
  const {A,B,move,store,path} = await pair();
  await move(A,0,[]);
  // Simulate an inconsistent save. The fogged draft sees one adjacent Aw2,
  // but the full game resolves that ID to the original, hidden worker first.
  const row = (await store.read<Game>(path))!;
  const {units} = row.value.battle.game;
  units.push({...units.find(u=>u.id==="Aw2")!,x:7,y:7});
  assert.ok(await store.save(path,row.value,row.etag));
  const gather = {type:"gather",unit_id:"Bw6"};
  const reply = await move(B,1,[
    {type:"gather",unit_id:"Bw9999"},gather,{type:"attack",unit_id:"Bw5",target_id:"Aw2"},gather,
  ]);
  assert.equal(reply.rejected,3);
  assert.deepEqual(reply.rejections.map((r:{index:number})=>r.index),[0,2,3]);
  assert.equal(reply.rejections[1].reason,"This action could not be applied.");
  const saved = (await store.read<Game>(path))!.value.battle;
  assert.deepEqual(saved.turns[1].actions,[gather]);
});

test("only direct moves get details, including the move that ends the match",async()=>{
  const {A,B,id,move,post} = await pair();
  const actions = [{type:"gather",unit_id:"Aw9999"}];
  const played = await post(A,{op:"play",id,index:0,turn:{actions}},"league");
  assert.equal(played.rejected,1);
  assert.equal(played.rejections,undefined);
  const actor = (index:number)=>activeSide(index)==="A" ? A : B;
  const last = 2*ROUNDS-1;
  for (let index=1;index<last;index++) await move(actor(index),index,[]);
  const reply = await move(actor(last),last,actions);
  assert.equal(reply.match.state,"finished");
  assert.equal(reply.survey.phase,"finish");
  assert.equal(reply.rejected,1);
  assert.deepEqual(reply.rejections,[{index:0,reason:"you have no unit Aw9999"}]);
  assert.equal((await post(actor(last),{op:"observe",id})).rejections,undefined);
});
