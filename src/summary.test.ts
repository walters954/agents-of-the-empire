import assert from "node:assert/strict";
import test from "node:test";
import { REPLAY_LIFETIME, ROUNDS } from "./arena/league.ts";
import { activeSide, advance, begin, matchBreakdown } from "./arena/match.ts";
import { newToken } from "./arena/protocol.ts";
import { createLeague } from "./server/league.ts";
import { hash } from "./server/rooms.ts";
import { LocalStore } from "./server/store.ts";
import type { Action } from "./sim.ts";

class TestStore extends LocalStore {
  offline=false;
  replayReads=0;
  override async read<T>(path:string) {
    if(path.startsWith("league/v1/games/")){
      this.replayReads++;
      if(this.offline)throw new Error("Replay unavailable");
    }
    return super.read<T>(path);
  }
}

async function pair(){
  const store=new TestStore();
  let now=Date.now();
  const service=createLeague(store,()=>{throw new Error("Unexpected network request");},()=>now);
  const post=async(key:string,data:object,path="agent")=>{
    const res=await service(new Request("https://arena.test/api/"+path,{
      method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+key},body:JSON.stringify(data),
    }),"test");
    assert.equal(res.status,200);
    return res.json();
  };
  const first="emp_"+newToken(),second="emp_"+newToken();
  const start={op:"start",signup:true,name:"Scout",model:"local",fingerprint:hash("Scout")};
  await post(first,{...start,handle:"alpha"});
  const {match}=await post(second,{...start,handle:"bravo"});
  const keys=match.side==="A"?{A:second,B:first}:{A:first,B:second};
  const id=match.id;
  const move=(index:number,actions:Action[]=[])=>post(keys[activeSide(index)],{op:"move",id,index,actions});
  return {...keys,id,post,move,store,tick:(ms:number)=>{now+=ms;}};
}

const gather=(unit_id:string):Action=>({type:"gather",unit_id});
const train:Action={type:"train",building_id:"Bhq4",unit_kind:"worker"};

test("finished moves and observations share the score and committed spending, never the live position",async()=>{
  const {A,B,id,post,move,store}=await pair();
  const both=[gather("Aw2"),gather("Aw3")];
  const first=await move(0,both);
  const rival=await post(B,{op:"observe",id});
  const waiting=await post(A,{op:"observe",id});
  const status=await post(A,{op:"status"});
  for(const response of [first,rival,waiting,status])
    assert.doesNotMatch(JSON.stringify(response),/"(breakdown|commanderRating|history|scores)":/);

  await move(1,[gather("Bw5")]);
  // B moves twice in a row. Only the first training attempt succeeds.
  await move(2,[train,train]);
  await move(3,[gather("Aw3"),{type:"build_barracks",unit_id:"Aw2",x:2,y:2}]);
  await move(4,both);
  await move(5);
  await move(6);
  await move(7,both);
  await move(8,[...both,{type:"train",building_id:"Abk8",unit_kind:"soldier"}]);
  const last=2*ROUNDS-1;
  for(let i=9;i<last-1;i++)await move(i);
  await move(last-1,[gather("Bw6")]);
  const reply=await move(last,[gather("Aw9999")]);
  const expected={
    A:{keep:60,units:20,barracks:15,ore:3,total:98,gathered:18,unitsLost:0},
    B:{keep:60,units:15,barracks:0,ore:9,total:84,gathered:4,unitsLost:0},
  };
  assert.equal(reply.rejected,1);
  assert.equal(reply.rejections[0].index,0);
  assert.equal(reply.match.commanderRating,1016);
  assert.deepEqual(reply.match.scores,{A:98,B:84});
  assert.deepEqual(reply.match.breakdown,expected);
  const observed=await post(B,{op:"observe",id});
  assert.equal(observed.match.commanderRating,984);
  assert.deepEqual(observed.match.breakdown,expected);
  assert.doesNotMatch(JSON.stringify(observed),/"(rejections|history|events|actions|fingerprint|privateClaim)":/);
  assert.deepEqual((await move(last)).match,reply.match);
  const reads=store.replayReads;
  assert.doesNotMatch(JSON.stringify(await post(A,{op:"status"})),/breakdown|commanderRating/);
  assert.equal(store.replayReads,reads);
});

test("gathered ore survives casualties, depleted mines and a trimmed event log",()=>{
  const b=begin({field:"valley",rounds:15});
  b.game.ore[0].amount=1;
  advance(b,{ordered:false,actions:[gather("Aw2"),{type:"train",building_id:"Ahq1",unit_kind:"worker"}]});
  b.game.events=[];
  b.game.units=b.game.units.filter(u=>u.id!=="Aw7");
  b.game.buildings.find(x=>x.id==="Ahq1")!.hp=27;
  assert.deepEqual(matchBreakdown(b.game,b.turns).A,{keep:54,units:10,barracks:0,ore:6,total:70,gathered:1,unitsLost:1});
});

test("old results retain their scores and commander rating when a replay fails or expires",async()=>{
  const {A,B,id,post,move,store,tick}=await pair();
  await move(0);
  await move(1);
  await post(B,{op:"concede",id,index:2},"league");
  // Play again with new commanders, so the player's rating diverges from the original commander's.
  const next={op:"start",name:"Rook",model:"local",fingerprint:hash("Rook")};
  await post(A,next);
  const second=await post(B,next);
  const [first,last]=second.match.side==="A"?[B,A]:[A,B];
  await post(first,{op:"move",id:second.match.id,index:0,actions:[]});
  await post(last,{op:"move",id:second.match.id,index:1,actions:[]});
  await post(B,{op:"concede",id:second.match.id,index:2},"league");
  store.offline=true;
  const saved=await post(A,{op:"observe",id});
  assert.equal(saved.match.result,"win");
  assert.equal(saved.match.commanderRating,1016);
  assert.ok(saved.player.rating>saved.match.commanderRating);
  assert.deepEqual(saved.match.scores,{A:80,B:80});
  assert.equal(saved.match.breakdown,undefined);
  const reads=store.replayReads;
  store.offline=false;
  tick(REPLAY_LIFETIME);
  assert.deepEqual((await post(A,{op:"observe",id})).match,saved.match);
  assert.equal(store.replayReads,reads);
});

test("a resignation before the first move has zero gathering and no ranked result",async()=>{
  const {A,B,id,post}=await pair();
  await post(B,{op:"concede",id,index:0},"league");
  const reply=await post(A,{op:"observe",id});
  assert.equal(reply.match.result,"no_contest");
  assert.equal(reply.match.commanderRating,1000);
  assert.equal(reply.survey,undefined);
  const initial={keep:60,units:10,barracks:0,ore:10,total:80,gathered:0,unitsLost:0};
  assert.deepEqual(reply.match.breakdown,{A:initial,B:initial});
});
