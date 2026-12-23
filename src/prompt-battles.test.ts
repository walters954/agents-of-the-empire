import assert from "node:assert/strict";
import test from "node:test";
import { HOSTED_MODEL, PROMPT_MAX, START_RATING } from "./arena/league.ts";
import { activeSide } from "./arena/match.ts";
import { newToken } from "./arena/protocol.ts";
import { allowancePath, type Attempt, type Hosted } from "./server/allowance.ts";
import { surveyPath } from "./server/feedback.ts";
import { createLeague } from "./server/league.ts";
import { openPrompt } from "./server/prompts.ts";
import { findEntry, findMember, registry } from "./server/rankings.ts";
import { hash } from "./server/rooms.ts";
import { LocalStore } from "./server/store.ts";

const token=()=>"emp_"+newToken();
const strategy="At dawn, take the western mine. Guard it with two scouts.";
const defender={name:"Heron",model:"original/model",harness:"OpenCode",fingerprint:hash(strategy)};
const challenger={name:"Rook",model:"local/model",fingerprint:hash("Take the center.")};
const promptKey="ab".repeat(32);
const siteKey="fake-minimax-subscription";
const empty={wins:0,losses:0,draws:0};
const enable=(commanderId:string)=>({op:"defense",commanderId,enabled:true,prompt:strategy});
const disable=(commanderId:string)=>({op:"defense",commanderId,enabled:false});
const against=(opponentId:string)=>({op:"start",mode:"prompt",opponentId});
const reply=(actions:object[]=[])=>Response.json({
  usage:{prompt_tokens:1300,completion_tokens:200},
  choices:[{message:{content:JSON.stringify({actions,thoughts:"private-model-note",plan:strategy,
    survey:{ease:2,topic:"rules"}})}}],
});

function arena(answer:(attempt:number)=>Response|Promise<Response>=()=>reply()){
  const store=new LocalStore();
  const calls:{model:string;messages:{role:string;content:string}[]}[]=[];
  const host:Hosted={key:siteKey,checkPlan:async()=>{},promptKey};
  const provider:typeof fetch=async(url,options)=>{
    assert.equal(url,"https://api.minimax.io/v1/chat/completions");
    assert.equal(new Headers(options?.headers).get("authorization"),"Bearer "+host.key);
    calls.push(JSON.parse(String(options?.body)));
    return answer(calls.length);
  };
  let now=Date.now();
  async function call(path:string,key:string,body?:object,expected=200){
    // Each request can land on a different server sharing the same storage.
    const serve=createLeague(store,provider,()=>now,host);
    const res=await serve(new Request("https://arena.test/api/"+path,{
      method:body?"POST":"GET",headers:{"content-type":"application/json",...(key&&{authorization:"Bearer "+key})},
      body:body?JSON.stringify(body):undefined,
    }),"test");
    const raw=await res.text();
    assert.equal(res.status,expected,raw.slice(0,300));
    assert.match(res.headers.get("cache-control")!,/no-store/);
    const data=raw?JSON.parse(raw):null;
    const secrets=[host.key,promptKey,defender.fingerprint,challenger.fingerprint,"private-model-note","sealedPrompt","promptLocked"];
    if(key)secrets.push(key,hash(key));
    if(!(body&&"op" in body&&body.op==="commander"&&data.commander?.published))secrets.push(strategy);
    for(const secret of secrets)assert.ok(!raw.includes(secret),"Private data in "+path+" response");
    return data;
  }
  const api=(key:string,body?:object,expected?:number)=>call("agent",key,body,expected);
  const league=(key:string,body?:object,expected?:number)=>call("league",key,body,expected);
  const roster=(handle:string)=>api("",{op:"commanders",handle});
  const register=async(handle:string,spec:object=defender)=>{
    const key=token();
    const {commanderId,privateClaim}=await api(key,{op:"register",signup:true,handle,...spec});
    return {key,handle,commanderId,privateClaim};
  };
  const claim=async(player:Awaited<ReturnType<typeof register>>)=>{
    const owner=token();
    await league(owner,{op:"claim",handle:player.handle,id:player.privateClaim.url.split("#claim=")[1],
      code:player.privateClaim.code,keepAgent:true});
    return owner;
  };
  const setup=async()=>{
    const a=await register("challenger",challenger),b=await register("defender");
    await api(b.key,enable(b.commanderId));
    const start={...against(b.commanderId),commanderId:a.commanderId,map:"pass"};
    const {match}=await api(a.key,start);
    return {a,b,start,id:match.id};
  };
  const attempts=async()=>((await store.read<Attempt[]>(allowancePath))?.value??[]).map(a=>a.handle);
  return {store,calls,host,api,league,roster,register,claim,setup,attempts,tick:(ms:number)=>{now+=ms;}};
}

test("public commander lookup shows each revision's opt-in and keeps unpublished strategy text private",async()=>{
  const {api,league,roster,register,store,calls}=arena();
  const guide=await api("");
  for(const op of ["commanders","defense","respond"])assert.ok(guide.actions.includes(op));
  for(const handle of [undefined,null,[],{},42,"","@","bad name"])
    await api("",{op:"commanders",handle},400);
  await api("",{op:"commanders",handle:"unknown"},404);
  const b=await register("defender");
  const {commanderId:revision}=await api(b.key,{op:"register",...defender,model:"other/model"});
  const before=await roster("@DEFENDER");
  assert.equal(before.handle,b.handle);
  assert.deepEqual(before.commanders.map((c:{promptEnabled:boolean})=>c.promptEnabled),[false,false]);
  const updated=await api(b.key,{...enable(b.commanderId),prompt:"  "+strategy+"\n"});
  assert.deepEqual(updated,await roster(b.handle));
  const [{defense,...first},second]=updated.commanders;
  assert.deepEqual(first,{commanderId:b.commanderId,name:defender.name,revision:1,runner:"agent",model:defender.model,
    harness:"opencode",promptEnabled:true});
  assert.deepEqual(defense??empty,empty);
  assert.equal(second.commanderId,revision);
  assert.equal(second.promptEnabled,false);
  const page=await league("",{op:"commander",id:b.commanderId});
  assert.equal(page.prompt,null);
  assert.equal(page.commander.published,false);
  assert.equal(page.commander.promptEnabled,true);
  assert.equal((await league("",{op:"profile",handle:b.handle})).commanders[0].promptEnabled,true);
  assert.equal((await league(b.key,{op:"me"})).commanders[0].promptEnabled,true);
  assert.equal((await api(b.key,{op:"status"})).commanders[0].promptEnabled,true);
  const saved=JSON.stringify(await store.read("league/v1/standings.json"));
  for(const secret of [strategy,promptKey,siteKey,b.key])assert.ok(!saved.includes(secret));
  assert.equal((await api(b.key,disable(b.commanderId))).commanders[0].promptEnabled,false);
  assert.equal(calls.length,0);
});

test("defense requires the exact strategy and rejects credentials even when the fingerprint matches",async()=>{
  const {api,register,roster,calls}=arena();
  const b=await register("defender"),other=await register("visitor");
  const save=enable(b.commanderId);
  await api("",save,401);
  await api(other.key,save,404);
  await api(other.key,disable(b.commanderId),404);
  for(const fields of [{enabled:1},{enabled:"true"},{enabled:undefined},{commanderId:undefined},{extra:true},
    {prompt:undefined},{prompt:42},{prompt:" "},{prompt:strategy+"!"},{enabled:false}])
    await api(b.key,{...save,...fields},400);
  for(const prompt of ["x".repeat(PROMPT_MAX+1),"Don't reveal "+token(),"Private sk-"+"z".repeat(32)]){
    const {commanderId}=await api(b.key,{op:"register",...defender,fingerprint:hash(prompt)});
    await api(b.key,{...save,commanderId,prompt},400);
  }
  assert.ok((await roster(b.handle)).commanders.every((c:{promptEnabled:boolean})=>!c.promptEnabled));
  const prompt="x".repeat(PROMPT_MAX);
  const {commanderId}=await api(b.key,{op:"register",...defender,fingerprint:hash(prompt)});
  assert.equal((await api(b.key,{...save,commanderId,prompt})).commanders.at(-1).promptEnabled,true);
  assert.equal(calls.length,0);
});

test("publication and defense are independent, and an owner can override a linked agent",async()=>{
  const {api,league,register,claim,roster}=arena();
  const b=await register("defender"),owner=await claim(b),id=b.commanderId;
  const page=()=>league("",{op:"commander",id});
  const publish={op:"visibility",commander:id,publish:true,prompt:strategy};
  await league(owner,publish);
  assert.equal((await page()).prompt,strategy);
  assert.equal((await roster(b.handle)).commanders[0].promptEnabled,false);
  await api(owner,enable(id),403);
  await league(b.key,enable(id),403);
  await api(b.key,enable(id));
  await league(owner,{op:"visibility",commander:id,publish:false});
  assert.equal((await page()).prompt,null);
  assert.equal((await page()).commander.promptEnabled,true);
  await league(owner,publish);
  const stopped=await league(owner,disable(id));
  assert.equal(stopped.access,"owner");
  assert.ok(!stopped.commanders[0].promptEnabled);
  assert.equal((await page()).prompt,strategy);
  await api(b.key,enable(id),403);
  assert.equal((await league(owner,enable(id))).commanders[0].promptEnabled,true);
  const {enlisted}=await league(owner,{op:"enlist",...defender,runner:"codex-cli"});
  await api(b.key,enable(enlisted),403);
  await league(owner,enable(enlisted));
  await api(b.key,disable(enlisted),403);
  assert.equal((await roster(b.handle)).commanders[1].promptEnabled,true);
});

test("the separate encryption key binds a saved copy to one player and revision, and disabling deletes it",async()=>{
  const {api,league,host,store,register,claim}=arena();
  const b=await register("defender"),owner=await claim(b);
  const entry=async()=>findEntry(findMember((await registry(store)).value,b.handle),b.commanderId);
  const save=enable(b.commanderId);
  for(const key of [undefined,"malformed"]){
    host.promptKey=key;
    await api(b.key,save,503);
    assert.equal((await entry()).sealedPrompt,undefined);
  }
  host.promptKey=promptKey;
  await api(b.key,save);
  const first=await entry();
  assert.ok(first.sealedPrompt);
  assert.equal(first.prompt,undefined);
  assert.equal(openPrompt(first,promptKey),strategy);
  assert.throws(()=>openPrompt(first,"cd".repeat(32)),{status:503});
  for(const fields of [{handle:"someone"},{id:"0".repeat(20)}])
    assert.throws(()=>openPrompt({...first,data:{...first.data,...fields}},promptKey),{status:503});
  await api(b.key,save);
  assert.notEqual((await entry()).sealedPrompt,first.sealedPrompt);
  host.promptKey=undefined;
  await api(token(),{...against(b.commanderId),signup:true,...challenger},503);
  await league(owner,disable(b.commanderId));
  assert.equal((await entry()).sealedPrompt,undefined);
});

test("invalid prompt starts cannot create an account, enter the queue, or fall back to Hard",async()=>{
  const {api,league,register,calls}=arena();
  const b=await register("defender"),fresh=token();
  const start={...against(b.commanderId),signup:true,handle:"newbie",...challenger};
  await api(fresh,start,409);
  await api(b.key,enable(b.commanderId));
  await api(b.key,{...against(b.commanderId),...challenger},400);
  for(const fields of [{opponentId:undefined},{opponentId:"bad"},{opponentId:null},{against:b.handle},
    {invitationId:b.commanderId},{ticket:b.commanderId},{mode:"practice"},{mode:"ranked"},
    {map:"hills"},{map:null},{map:"__proto__"},{commanderId:b.commanderId}])
    await api(fresh,{...start,...fields},400);
  await api(fresh,{...start,opponentId:"0".repeat(20)},404);
  await api(fresh,{op:"status"},401);
  assert.equal((await api(b.key,{op:"status"})).commanders.length,1);
  const board=await league("");
  assert.deepEqual(board.live,[]);
  assert.equal(board.waiting,0);
  const a=await register("waiting",challenger);
  const {waiting}=await api(a.key,{op:"start",commanderId:a.commanderId});
  await api(a.key,{...against(b.commanderId),commanderId:a.commanderId},409);
  await league(a.key,{op:"enter",mode:"prompt",commander:a.commanderId,opponentId:b.commanderId},409);
  assert.deepEqual((await api(a.key,{op:"status"})).waiting,waiting);
  assert.equal(calls.length,0);
});

test("a saved defense accepts concurrent visitors on any map without occupying the real commander",async()=>{
  const {api,league,register,calls}=arena();
  const b=await register("defender");
  await api(b.key,enable(b.commanderId));
  const ids=new Set<string>();
  for(const map of [undefined,"random","valley","pass","reach"]){
    const key=token(),start={...against(b.commanderId),signup:true,...challenger,map};
    const {match,commanderId}=await api(key,start);
    ids.add(match.id);
    assert.equal(match.promptBattle,true);
    assert.equal(match.ranked,false);
    assert.equal(match.opponent,b.handle);
    assert.equal(match.opponentModel,HOSTED_MODEL);
    assert.equal(match.rounds,40);
    assert.equal(match.side,"A");
    assert.ok(["valley","pass","reach"].includes(match.map));
    if(map&&map!=="random")assert.equal(match.map,map);
    assert.equal((await api(key,start)).match.id,match.id);
    await api(key,{op:"start",mode:"practice",commanderId},409);
    await api(key,{...against(b.commanderId),commanderId,map:match.map==="pass"?"reach":"pass"},409);
  }
  assert.equal(ids.size,5);
  const status=await api(b.key,{op:"status"});
  assert.deepEqual(status.ongoing,[]);
  assert.equal(status.commanders[0].busy,false);
  const game=await api(b.key,{op:"start",mode:"practice",commanderId:b.commanderId});
  assert.equal(game.match.opponent,"Hard");
  await api(b.key,{op:"respond",id:game.match.id,index:0},400);
  assert.equal((await league("")).live.length,6);
  assert.equal(calls.length,0);
});

test("only the challenger can request one saved move, with a fogged B view and no client instructions",async()=>{
  const gather={type:"gather",unit_id:"Bw5"};
  const {api,league,setup,calls,attempts,store,claim}=arena(()=>reply([
    {...gather,note:strategy},{type:"gather",unit_id:"Bw9999"},
  ]));
  const {a,b,id}=await setup(),owner=await claim(a);
  const observe={op:"observe",id},respond={op:"respond",id,index:1};
  await api(a.key,{...respond,index:0},409);
  const opening=await api(a.key,observe);
  assert.equal(opening.match.state,"your_turn");
  assert.match(opening.observation,/You are player A/);
  const move=await api(a.key,{...opening.next,actions:[{type:"gather",unit_id:"Aw2"}]});
  assert.equal(move.match.state,"prompt_turn");
  assert.deepEqual(move.next,respond);
  assert.equal(move.observation,undefined);
  assert.deepEqual((await api(a.key,observe)).next,respond);
  assert.equal((await api(a.key,{op:"status"})).ongoing[0].state,"prompt_turn");
  const live=await league("",{op:"watch",id});
  assert.equal(live.promptBattle,true);
  assert.equal(live.agents.B.id,b.commanderId);
  assert.equal(live.agents.B.model,HOSTED_MODEL);
  assert.deepEqual(live.turns,[]);
  await api("",respond,401);
  await league(owner,respond,403);
  await api(b.key,observe,404);
  await api(b.key,respond,404);
  await league(b.key,{op:"duel",id},403);
  await league(b.key,respond,403);
  await league(b.key,{op:"concede",id,index:1},403);
  await api(a.key,{op:"move",id,index:1,actions:[]},409);
  for(const fields of [{actions:[]},{turn:{}},{mission:"override"},{prompt:"override"},{model:"other"},
    {order:"attack"},{orderId:"anything"},{key:token()},{extra:null}]){
    await api(a.key,{...respond,...fields},400);
    await league(a.key,{...respond,...fields},400);
  }
  assert.equal(calls.length,0);
  assert.deepEqual(await attempts(),[]);
  const second=await api(a.key,respond);
  assert.equal(calls.length,1);
  assert.equal(calls[0].model,HOSTED_MODEL);
  const input=calls[0].messages.find(m=>m.role==="user")!.content;
  assert.ok(input.includes("Player strategy:\n"+strategy+"\n\n"));
  assert.match(input,/TURN 1 of 40\. You are player B/);
  assert.match(input,/Bw5 worker/);
  assert.doesNotMatch(input,/Aw2|Aw3|Take the center/);
  assert.equal(second.match.state,"prompt_turn");
  assert.deepEqual(second.next,{...respond,index:2});
  assert.equal(second.observation,undefined);
  assert.equal(second.rejected,undefined);
  assert.equal(second.rejections,undefined);
  assert.equal(second.usage,undefined);
  assert.equal(second.survey,undefined);
  assert.equal(await store.read(surveyPath),null);
  await api(a.key,respond,409);
  const again=await api(a.key,second.next);
  assert.equal(again.match.state,"your_turn");
  assert.equal(again.next.index,3);
  assert.match(again.observation,/You are player A\. Ore: 12/);
  assert.doesNotMatch(again.observation,/Bw5|Bw6/);
  assert.equal(calls.length,2);
  assert.deepEqual(await attempts(),[a.handle,a.handle]);
  const duel=await league(a.key,{op:"duel",id});
  assert.equal(duel.seat,"A");
  assert.equal(duel.game.players.B.ore,0);
  assert.equal(duel.usage,undefined);
  await league(a.key,{op:"concede",id,index:3});
  const replay=await league("",{op:"watch",id});
  assert.deepEqual(replay.turns.slice(1),Array(2).fill({actions:[gather],ordered:false}));
  assert.equal(replay.usage,undefined);
  const saved=JSON.stringify(await store.read("league/v1/games/"+id+".json"));
  for(const secret of [strategy,promptKey,siteKey,"sealedPrompt","private-model-note","Bw9999",a.key,b.key])
    assert.ok(!saved.includes(secret));
});

test("a hosted challenger pays for both sides but sees only their own usage",async()=>{
  const {api,league,register,calls,attempts,tick}=arena();
  const b=await register("defender"),owner=token(),agent=token();
  await api(b.key,enable(b.commanderId));
  await league(owner,{op:"signup",handle:"browser"});
  await league(owner,{op:"delegate",key:agent});
  const {enlisted}=await league(owner,{op:"enlist",runner:"minimax",...challenger,model:HOSTED_MODEL});
  const enter={op:"enter",commander:enlisted,mode:"prompt",opponentId:b.commanderId,map:"reach"};
  await league(agent,enter,403);
  const {active}=await league(owner,enter);
  const {id}=active;
  assert.equal(active.promptBattle,true);
  assert.deepEqual(active.options,{field:"reach",rounds:40});
  const played=await league(owner,{op:"think",id,index:0,mission:"Take the center."});
  assert.equal(played.index,1);
  assert.equal(played.match.next,"B");
  assert.equal(played.usage.calls,1);
  const respond={op:"respond",id,index:1};
  await api(agent,respond,403);
  await league(agent,respond,403);
  const after=await league(owner,respond);
  assert.equal(after.index,2);
  assert.equal(after.seat,"A");
  assert.deepEqual(after.usage,played.usage);
  assert.equal(calls.length,2);
  assert.ok(calls[0].messages[1].content.includes("Take the center."));
  assert.ok(calls[1].messages[1].content.includes(strategy));
  assert.deepEqual(await attempts(),["browser","browser"]);
  assert.equal((await league(owner,{op:"allowance"})).remaining,18);

  const hour=3600_000,week=7*24*hour;
  assert.equal(active.expiresAt,active.started+2*week);
  let turn=after;
  for(let index=2;index<80;index++){
    const next=turn.match.next==="A"?{op:"think",id,index,mission:"Take the center."}:{op:"respond",id,index};
    if(index%20===0){
      await league(owner,next,429);
      assert.equal(calls.length,index);
      const budget=await league(owner,{op:"allowance"});
      assert.equal(budget.remaining,0);
      assert.equal(budget.reset,active.started+(index===60?week:index/20*5*hour));
      tick(index===60?week-10*hour:5*hour);
      const resumed=await league(owner,{op:"me"});
      assert.equal(resumed.active.id,id);
      assert.equal(resumed.active.index,index);
      assert.equal(resumed.active.expiresAt,active.expiresAt);
      assert.equal((await league("",{op:"watch",id})).winner,null);
    }
    turn=await league(owner,next);
  }
  assert.equal(turn.match.winner,"draw");
  assert.equal(turn.match.counted,true);
  assert.equal(calls.length,80);
});

test("an existing saved defense keeps its 15-round cap on resume",async()=>{
  const {api,setup,store,league}=arena();
  const {a,id}=await setup();
  const row=await registry(store);
  row.value.active[0].options.rounds=15;
  await store.save("league/v1/standings.json",row.value,row.etag,"permanent");
  let turn=await api(a.key,{op:"observe",id});
  for(let i=0;i<30;i++){
    assert.equal(turn.match.rounds,15);
    turn=await api(a.key,turn.next);
  }
  assert.equal(turn.match.state,"finished");
  assert.equal((await league("",{op:"watch",id})).turns.length,30);
});

test("failed model attempts are retryable, and a concurrent retry cannot double spend",async()=>{
  let started!:()=>void,release!:()=>void;
  const entered=new Promise<void>(r=>{started=r;}),finish=new Promise<void>(r=>{release=r;});
  const {api,league,setup,calls,attempts,host}=arena(async attempt=>{
    if(attempt===1)return new Response(strategy,{status:429});
    if(attempt===2)return reply([{type:"gather",unit_id:"Aw2"}]);
    if(attempt===3){
      started();
      await finish;
    }
    return reply();
  });
  const {a,id}=await setup();
  const {next}=await api(a.key,{op:"move",id,index:0,actions:[]});
  host.promptKey="cd".repeat(32);
  await api(a.key,next,503);
  assert.deepEqual(await attempts(),[]);
  host.promptKey=promptKey;
  host.key="rotated-subscription";
  for(let i=0;i<2;i++){
    await api(a.key,next,502);
    assert.deepEqual((await api(a.key,{op:"observe",id})).next,next);
  }
  const pending=api(a.key,next);
  await entered;
  try {
    await api(a.key,next,409);
    assert.equal((await league("",{op:"watch",id})).index,1);
  } finally { release(); }
  assert.equal((await pending).match.index,2);
  assert.equal(calls.length,3);
  assert.deepEqual(await attempts(),[a.handle,a.handle,a.handle]);
});

test("withdrawal after both sides moved closes the next response as a no-contest without using MiniMax",async()=>{
  const {setup,api,league,claim,calls,roster}=arena();
  const {a,b,id}=await setup(),owner=await claim(b);
  const first=await api(a.key,{op:"move",id,index:0,actions:[]});
  const second=await api(a.key,first.next);
  assert.equal(second.next.index,2);
  await league(owner,disable(b.commanderId));
  const result=await api(a.key,second.next);
  assert.equal(result.match.state,"finished");
  assert.equal(result.match.result,"no_contest");
  assert.equal(result.match.reason,"The owner turned off prompt battles.");
  assert.equal(result.survey,undefined);
  assert.equal(calls.length,1);
  const replay=await league("",{op:"watch",id});
  assert.equal(replay.winner,"draw");
  assert.equal(replay.counted,false);
  assert.equal(replay.turns.length,2);
  const top=await league("");
  assert.deepEqual([top.live,top.recent,top.global.players,top.practice.players],[[],[],[],[]]);
  const mine=await api(a.key,{op:"status"});
  assert.deepEqual(mine.ongoing,[]);
  assert.deepEqual(mine.player.practice,empty);
  const original=(await roster(b.handle)).commanders[0];
  assert.equal(original.promptEnabled,false);
  assert.deepEqual(original.defense??empty,empty);
});

test("withdrawal while checking the hosted plan cancels the pending reply before charging or sending the strategy",async()=>{
  const {setup,api,league,claim,host,calls,attempts}=arena();
  const {a,b,id}=await setup(),owner=await claim(b);
  const {next}=await api(a.key,{op:"move",id,index:0,actions:[]});
  host.checkPlan=async()=>{await league(owner,disable(b.commanderId));};
  const result=await api(a.key,next);
  assert.equal(calls.length,0);
  assert.deepEqual(await attempts(),[]);
  assert.equal(result.match.result,"no_contest");
  assert.equal(result.match.index,1);
  assert.deepEqual((await api(a.key,{op:"status"})).ongoing,[]);
});

test("a 40-round battle scores practice and defense once, leaves Elo alone, and uses only the visitor's allowance",async()=>{
  const {setup,api,league,calls,roster,attempts,claim,tick}=arena();
  const {a,b,id,start}=await setup();
  const ownerA=await claim(a),ownerB=await claim(b);
  const gather={type:"gather",unit_id:"Aw2"};
  let turn=await api(a.key,{op:"observe",id});
  for(let index=0;index<80;index++){
    const mine=activeSide(index)==="A";
    assert.equal(turn.match.promptBattle,true);
    assert.equal(turn.match.index,index);
    assert.equal(turn.match.state,mine?"your_turn":"prompt_turn");
    assert.equal(turn.next.op,mine?"move":"respond");
    assert.equal(turn.next.index,index);
    if(index===41){
      await api(a.key,turn.next,429);
      assert.equal(calls.length,20);
      tick(5*3600_000);
      turn=await api(a.key,{op:"observe",id});
      assert.equal(turn.match.index,index);
    }
    turn=await api(a.key,index===0?{...turn.next,actions:[gather]}:turn.next);
  }
  assert.equal(turn.match.state,"finished");
  assert.equal(turn.match.result,"win");
  assert.equal(turn.match.round,40);
  assert.equal(turn.match.commanderRating,START_RATING);
  assert.equal(turn.match.breakdown.A.gathered,2);
  const replay=await league("",{op:"watch",id});
  assert.equal(replay.turns.length,80);
  assert.equal(replay.winner,"A");
  assert.equal(replay.counted,true);
  assert.equal((await api(a.key,{op:"observe",id})).match.result,"win");
  const won={...empty,wins:1},lost={...empty,losses:1};
  const visitor=await league(ownerA,{op:"me"}),author=await league(ownerB,{op:"me"});
  for(const entry of [visitor.owner,visitor.commanders[0],author.owner,author.commanders[0]]){
    assert.equal(entry.rating,START_RATING);
    assert.deepEqual([entry.wins,entry.losses,entry.draws],[0,0,0]);
  }
  assert.deepEqual(visitor.owner.practice,won);
  assert.deepEqual(visitor.commanders[0].practice,won);
  assert.deepEqual(author.owner.practice,empty);
  assert.deepEqual(author.commanders[0].practice,empty);
  assert.deepEqual(author.commanders[0].defense,lost);
  assert.deepEqual(author.recent,[]);
  assert.deepEqual((await roster(b.handle)).commanders[0].defense,lost);
  const board=await league("");
  assert.deepEqual([board.players,board.commanders,board.models,board.live],[[],[],[],[]]);
  assert.equal(board.recent.length,1);
  assert.equal(board.recent[0].promptBattle,true);
  for(const group of [board.practice,board.global]){
    assert.deepEqual(group.players.map((p:{handle:string})=>p.handle),[a.handle]);
    assert.deepEqual(group.commanders.map((c:{id:string})=>c.id),[a.commanderId]);
    assert.deepEqual(group.models.map((m:{model:string})=>m.model),[challenger.model]);
  }
  assert.deepEqual(await attempts(),Array(40).fill(a.handle));
  assert.equal((await league(ownerA,{op:"allowance"})).remaining,0);
  assert.equal((await league(ownerB,{op:"allowance"})).remaining,20);
  const rematch=await api(a.key,start);
  const step=await api(a.key,{op:"move",id:rematch.match.id,index:0,actions:[]});
  await api(a.key,step.next,429);
  assert.equal(calls.length,40);
  tick(5*3600_000+1);
  const resumed=await api(a.key,step.next);
  assert.equal(resumed.match.index,step.next.index+1);
  assert.equal(calls.length,41);
  await league(ownerA,{op:"concede",id:rematch.match.id,index:resumed.match.index});
  assert.deepEqual((await roster(b.handle)).commanders[0].defense,{wins:1,losses:1,draws:0});
});

test("the prompt directory searches and pages enabled revisions, even before their first game",async()=>{
  const {api,league,register,calls}=arena();
  const ids=new Set<string>();
  for(let i=0;i<14;i++){
    const {key,commanderId}=await register("castle_"+i,{...defender,name:"Royal Scout "+i});
    if(i===13)continue;
    await api(key,enable(commanderId));
    ids.add(commanderId);
  }
  const first=await api("",{op:"prompts",query:"royal sc"});
  assert.equal(first.total,13);
  assert.equal(first.next,12);
  const second=await league("",{op:"prompts",query:"@CASTLE_",offset:first.next});
  assert.equal(second.commanders.length,1);
  assert.equal(second.next,null);
  for(const entry of [...first.commanders,...second.commanders]){
    assert.ok(ids.delete(entry.commanderId));
    assert.deepEqual(Object.keys(entry).sort(),["commanderId","defense","handle","name","revision"]);
    assert.deepEqual(entry.defense,empty);
  }
  assert.equal(ids.size,0);
  await api("",{op:"prompts",offset:-1},400);
  await api("",{op:"prompts",query:"!"},400);
  assert.equal((await api("",{op:"prompts",query:"castle_13"})).total,0);
  assert.equal(calls.length,0);
});

test("a saved MiniMax strategy can be reused by its owner without revealing the strategy or accepting overrides",async()=>{
  const {league,host,calls,attempts}=arena();
  const owner=token(),agent=token();
  await league(owner,{op:"signup",handle:"west"});
  await league(owner,{op:"delegate",key:agent});
  const c=await league(owner,{op:"enlist",saveOnly:true,runner:"minimax",model:HOSTED_MODEL,name:"Keeper",fingerprint:hash(strategy)});
  const commander=c.enlisted;
  await league(owner,enable(commander));
  const {active}=await league(owner,{op:"enter",mode:"practice",commander});
  const think={op:"think",useSaved:true,id:active.id,index:0};
  await league(agent,think,403);
  await league(owner,{...think,mission:"Another instruction"},400);
  host.checkPlan=async()=>{await league(owner,disable(commander));};
  await league(owner,think,409);
  assert.deepEqual(await attempts(),[]);
  assert.equal(calls.length,0);
  host.checkPlan=async()=>{};
  await league(owner,think,409);
  await league(owner,enable(commander));
  const moved=await league(owner,think);
  assert.ok(moved.match.index>0);
  assert.equal(calls.length,1);
  assert.ok(calls[0].messages[1].content.includes(strategy));
  assert.deepEqual(await attempts(),["west"]);
});

test("an armed MiniMax rival keeps playing via respond after its owner leaves and charges only the MiniMax owner",async()=>{
  const {api,league,register,calls,attempts,store,tick}=arena();
  const rival=token();
  await league(rival,{op:"signup",handle:"hosted"});
  const enlisted=await league(rival,{op:"enlist",runner:"minimax",model:HOSTED_MODEL,name:"Wilhelm",fingerprint:hash(strategy)});
  const agent=await register("ember",challenger);
  const sent=await league(rival,{op:"enter",mode:"ranked",commander:enlisted.enlisted,against:"ember"});
  const paired=await api(agent.key,{op:"accept",against:"hosted",invitationId:sent.waiting.id,commanderId:agent.commanderId});
  const id=paired.match.id;
  const miniSeat=paired.match.side==="A"?"B":"A";
  // Owner arms (or plays Turn 1) once, then closes their browser tab for the rest of the match.
  const firstTurn=await api(agent.key,{op:"observe",id});
  if(firstTurn.match.state==="waiting") {
    await league(rival,{op:"think",id,index:0,mission:strategy});
  } else {
    await league(rival,{op:"arm",id,index:0,mission:strategy});
  }
  let view=await api(agent.key,{op:"observe",id});
  let turns=0;
  while(view.match.state!=="finished") {
    assert.ok(++turns<=80);
    if(view.match.index===40)tick(5*3600_000);
    if(view.match.state==="your_turn") {
      view=await api(agent.key,{...view.next,actions:[]});
    } else {
      assert.equal(view.match.state,"prompt_turn");
      assert.equal(view.next.op,"respond");
      view=await api(agent.key,view.next);
    }
  }
  assert.equal(view.match.index,80);
  assert.equal(view.match.rounds,40);
  assert.equal(calls.length,40);
  assert.deepEqual(await attempts(),Array(40).fill("hosted"));
  assert.equal((await league(rival,{op:"allowance"})).remaining,0);
  const saved=await store.read<{seats:{A:{sealed?:string};B:{sealed?:string}|null}}>(`league/v1/games/${id}.json`);
  assert.equal(saved?.value.seats.A.sealed,undefined);
  assert.equal(saved?.value.seats.B?.sealed,undefined);
  assert.equal(miniSeat==="A"||miniSeat==="B",true);
});
