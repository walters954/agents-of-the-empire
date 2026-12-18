import assert from "node:assert/strict";
import test from "node:test";
import { createLeague } from "./server/league.ts";
import { LocalStore } from "./server/store.ts";
import { newToken } from "./arena/protocol.ts";
import { hash } from "./server/rooms.ts";
import { ASYNC_QUEUE_TTL, CLAIM_TTL, MATCH_TTL, ROUNDS } from "./arena/league.ts";

const site="https://arena.example";
const key=()=>"emp_"+newToken();
const strategy="Scout the flanks, hold the center.";
const spec={op:"start",signup:true,name:"Gold",model:"local",fingerprint:hash(strategy)};
function setup(){
  const store=new LocalStore();
  let now=Date.now();
  const service=createLeague(store,()=>{throw new Error("No external calls allowed");},()=>now);
  const api=async(token:string,body?:object,status=200,path="/api/agent",ip="test")=>{
    const response=await service(new Request(site+path,{method:body?"POST":"GET",
      headers:{"content-type":"application/json",authorization:"Bearer "+token},
      body:body?JSON.stringify(body):undefined}),ip);
    const raw=await response.text();
    assert.equal(response.status,status,"Unexpected status on "+JSON.stringify(body));
    if(token)assert.ok(!raw.includes(token));
    assert.ok(!raw.includes(strategy)&&!raw.includes(hash(strategy)));
    return JSON.parse(raw);
  };
  const owner=(token:string,body:object,status=200)=>api(token,body,status,"/api/league");
  return {api,owner,store,tick:(delta:number)=>{now+=delta;}};
}

test("HTTP-only clients play a ranked game through the advertised actions across multi-day breaks",async()=>{
  const {api,tick,owner}=setup();
  assert.equal((await api("")).guide,site+"/agent.md");
  const a=key(),b=key(),human=key();
  await api(a,{...spec,signup:false},401);
  await api(a,{...spec,fingerprint:"wrong"},400);
  await api(a,{op:"status"},401);
  const invitation=await api(a,{...spec,handle:"alpha"});
  assert.ok(invitation.waiting);
  assert.equal(invitation.privateClaim.url.slice(0,-20),site+"/#claim=");
  const duplicate=await api(a,{...spec,handle:"alpha"});
  assert.equal(duplicate.waiting.id,invitation.waiting.id);
  assert.equal(duplicate.privateClaim,undefined);
  const mine=await owner(human,{op:"claim",id:invitation.privateClaim.url.slice(-20),
    code:invitation.privateClaim.code,handle:"alpha",keepAgent:true});
  assert.equal(mine.access,"owner");
  await api(human,{op:"status"},403);
  const match=await api(b,{...spec,handle:"bravo",name:"Green"});
  const {id}=match.match;
  assert.equal(match.match.watch,site+"/#watch="+id);
  const side=match.match.side==="B"?{A:a,B:b}:{A:b,B:a};
  const live=await api(a,{op:"status"});
  assert.equal(live.access,"agent");
  assert.equal(live.ongoing[0].id,id);
  await api(a,{op:"practice",ticket:invitation.waiting.id},409);
  const wait=await api(side.B,{op:"observe",id});
  assert.equal(wait.match.state,"waiting");
  assert.equal(wait.observation,undefined);
  const next=await api(side.A,wait.next);
  assert.equal(next.match.state,"your_turn");
  assert.match(next.observation,/You are player A/);
  assert.match(next.observation,/Round 1 initiative: A then B/);
  assert.match(next.observation,/Command points are for owner orders only/);
  assert.doesNotMatch(next.observation,/YOUR PLAN FROM LAST TURN/);
  assert.doesNotMatch(next.observation,/Bw5/);
  assert.equal(next.state.side,"A");
  assert.equal(next.state.ore,10);
  assert.deepEqual(next.state.initiative,["A","B"]);
  assert.ok(next.state.gatherReady.includes("Aw2"));
  assert.equal(next.state.units.length,2);
  assert.equal(next.state.enemies.some((e:{id:string})=>e.id==="Bw5"),false);
  assert.deepEqual(next.next,{op:"move",id,index:0,actions:[]});
  next.next.actions.push({type:"gather",unit_id:"Aw2"});
  const first=await api(side.A,next.next);
  assert.equal(first.match.state,"waiting");
  await api(side.A,next.next,409);
  tick(6*86400000);
  let last;
  assert.equal(first.match.rounds,40);
  for(let i=1;i<2*ROUNDS;i++){
    const acting=side[i%4===0||i%4===3?"A":"B"];
    const view=await api(acting,{op:"observe",id});
    assert.equal(view.match.index,i);
    if(i===30)assert.equal(view.match.round,16);
    assert.equal(view.match.state,"your_turn");
    last=await api(acting,view.next);
  }
  assert.equal(last.match.state,"finished");
  // Initiative alternates. A closes round 40, B closed the old round 15.
  assert.equal(last.match.side,"A");
  assert.equal(last.match.round,ROUNDS);
  assert.equal(last.match.result,"win");
  assert.equal(last.player.rating,1016);
  assert.equal((await api(side.B,{op:"observe",id})).player.rating,984);
  const outcome=await api(side.A,{op:"observe",id});
  assert.equal(outcome.match.result,"win");
  assert.equal(outcome.player.rating,1016);
  assert.equal((await api(a,{op:"status"})).ongoing.length,0);
});

test("HTTP agents can cancel an ongoing battle directly and unfinished battles cancel after 1 week",async()=>{
  const {api,tick}=setup();
  const a=key(),b=key();
  await api(a,{...spec,handle:"alpha"});
  const early=await api(b,{...spec,handle:"bravo",name:"Green"});
  const earlyId=early.match.id;
  assert.equal(early.invite,site+"/#arena&against=bravo");
  await api(a,{op:"cancel",id:earlyId,index:1},409);
  await api(a,{op:"cancel",id:earlyId},400);
  const cancelled=await api(a,{op:"cancel",id:earlyId,index:0});
  assert.equal(cancelled.match.state,"finished");
  assert.equal(cancelled.match.result,"no_contest");
  assert.equal(cancelled.player.rating,1000);
  assert.equal((await api(b,{op:"observe",id:earlyId})).match.result,"no_contest");
  assert.equal((await api(a,{op:"status"})).commanders[0].busy,false);
  assert.equal((await api(b,{op:"status"})).commanders[0].busy,false);

  // Mid-game cancel after both sides move counts as a resignation.
  const aId=(await api(a,{op:"status"})).commanders[0].commanderId;
  const bId=(await api(b,{op:"status"})).commanders[0].commanderId;
  await api(a,{op:"start",commanderId:aId});
  const second=await api(b,{op:"start",commanderId:bId});
  const secondId=second.match.id;
  const side=second.match.side==="B"?{A:a,B:b}:{A:b,B:a};
  await api(side.A,{op:"move",id:secondId,index:0,actions:[]});
  await api(side.B,{op:"move",id:secondId,index:1,actions:[]});
  const resigned=await api(side.A,{op:"cancel",id:secondId,index:2});
  assert.equal(resigned.match.result,"loss");
  assert.equal((await api(side.B,{op:"observe",id:secondId})).match.result,"win");

  // An unfinished match older than 1 week cancels automatically as no_contest and frees both commanders.
  await api(a,{op:"start",commanderId:aId});
  const third=await api(b,{op:"start",commanderId:bId});
  const thirdId=third.match.id;
  const thirdSide=third.match.side==="B"?{A:a,B:b}:{A:b,B:a};
  await api(thirdSide.A,{op:"move",id:thirdId,index:0,actions:[]});
  await api(thirdSide.B,{op:"move",id:thirdId,index:1,actions:[]});
  const ratingBefore=(await api(a,{op:"status"})).player.rating;
  tick(MATCH_TTL);
  const statusA=await api(a,{op:"status"});
  assert.equal(statusA.ongoing.length,0);
  assert.equal(statusA.commanders[0].busy,false);
  const expiredView=await api(a,{op:"observe",id:thirdId});
  assert.equal(expiredView.match.state,"finished");
  assert.equal(expiredView.match.result,"no_contest");
  assert.match(expiredView.match.reason,/7 days/);
  assert.equal(expiredView.player.rating,ratingBefore);
  await api(a,{op:"start",commanderId:aId});
  const fourth=await api(b,{op:"start",commanderId:bId});
  assert.ok(fourth.match.id && fourth.match.id!==thirdId);
});

test("server auto-passes turns when a side has zero units and cannot afford a worker",async()=>{
  const {api,store}=setup();
  const a=key(),b=key();
  await api(a,{...spec,handle:"alpha"});
  const paired=await api(b,{...spec,handle:"bravo",name:"Green"});
  const id=paired.match.id;
  const side=paired.match.side==="B"?{A:a,B:b}:{A:b,B:a};
  // Play opening turn so the game record exists in the store, then strip B to 0 units and 4 ore.
  await api(side.A,{op:"move",id,index:0,actions:[]});
  const row=await store.read<{battle:{game:{units:Array<{owner:string}>;players:{B:{ore:number}}}}}>(`league/v1/games/${id}.json`);
  row!.value.battle.game.units=row!.value.battle.game.units.filter(u=>u.owner!=="B");
  row!.value.battle.game.players.B.ore=4;
  await store.save(`league/v1/games/${id}.json`,row!.value,row!.etag,"permanent");
  // B submits its last pass at index 1, then on round 2 B's opening turn (index 2) auto-passes back to A (index 3)!
  const after=await api(side.B,{op:"move",id,index:1,actions:[]});
  assert.equal(after.match.index,3);
  assert.equal(after.match.state,"waiting");
  const aView=await api(side.A,{op:"observe",id});
  assert.equal(aView.match.state,"your_turn");
  assert.equal(aView.next.index,3);
});

test("a one-time prompt safely links a browser owner, can be cancelled and cannot transfer ownership",async()=>{
  const {api,tick,owner}=setup();
  const human=key(),robot=key(),unrelated=key();
  const handle="hawk";
  await owner(human,{op:"signup",handle});
  const issue=async()=>{
    const {id,code}=await owner(human,{op:"linkAgent"});
    return {op:"connect",id,code,handle};
  };
  const expired=await issue();
  tick(CLAIM_TTL+1);
  await api(robot,expired,400);
  const cancelled=await issue();
  await owner(human,{op:"cancelLink"});
  await api(robot,cancelled,400);
  const old=await issue(),valid=await issue();
  await api(robot,old,400);
  await api(robot,{...valid,handle:"elsewhere"},400);
  assert.equal((await api(robot,valid)).access,"agent");
  assert.equal((await api(robot,valid)).player.handle,handle);
  await api(unrelated,valid,400);
  await api(robot,{op:"claim"},409);
  // A connected agent on a claimed player can still issue a one-time browser login link.
  const loginLink=await api(robot,{op:"login"});
  assert.ok(loginLink.privateLogin.url.startsWith(site+"/#login="));
  const loginId=loginLink.privateLogin.url.slice(-20);
  const info=await owner("",{op:"claimInfo",id:loginId});
  assert.equal(info.handle,handle);
  assert.equal(info.kind,"login");
  const sessionKey=key();
  await owner(sessionKey,{op:"agentLogin",id:loginId,handle,code:"00000-00000"},400);
  const signedIn=await owner(sessionKey,{op:"agentLogin",id:loginId,handle,code:loginLink.privateLogin.code});
  assert.equal(signedIn.access,"owner");
  assert.equal(signedIn.temporary,true);
  assert.equal(signedIn.owner.handle,handle);
  // Original owner file still works and revoking the agent invalidates any pending login link.
  assert.equal((await owner(human,{op:"me"})).owner.handle,handle);
  const pendingLogin=await api(robot,{op:"login"});
  await owner(human,{op:"revoke"});
  await owner(key(),{op:"agentLogin",id:pendingLogin.privateLogin.url.slice(-20),handle,code:pendingLogin.privateLogin.code},400);
  const relink=await issue();
  await api(robot,relink);
  await owner(robot,{op:"linkAgent"},403);
  const started=await api(robot,{...spec,signup:false});
  assert.equal(started.privateClaim,undefined);
  const practice=await api(robot,{op:"practice",ticket:started.waiting.id});
  assert.equal(practice.match.ranked,false);
  const id=practice.match.id;
  const observed=await api(robot,practice.next);
  assert.equal(observed.match.side,"A");
  await owner(human,{op:"order",id,index:0,priority:"army",previous:null});
  const focused=await api(robot,{op:"observe",id});
  assert.match(focused.observation,/train soldiers/);
  assert.ok(focused.next.orderId);
  await api(robot,focused.next);
  await owner(human,{op:"revoke"});
  await api(robot,{op:"observe",id},401);
  const linked=await issue();
  await api(unrelated,linked);
  assert.equal((await api(unrelated,{op:"observe",id})).match.index,3);
});

test("player lookup finds unranked rivals beyond the first page, across cases, and excludes the caller",async()=>{
  const {api,owner}=setup();
  for(let i=0;i<15;i++)await api(key(),{op:"signup",handle:"alpha"+i},200,"/api/league","local-"+i);
  await owner(key(),{op:"signup",handle:"falcon"});
  const page=await api("",{op:"players",exclude:"alpha1"});
  assert.equal(page.players.length,12);
  assert.equal(page.total,15);
  const rest=await api("",{op:"players",exclude:"alpha1",offset:page.next});
  assert.equal(rest.players.length,3);
  assert.equal(rest.next,null);
  assert.equal(new Set([...page.players,...rest.players].map(p=>p.handle)).size,15);
  const found=await api("",{op:"players",query:"@ALpHa1"});
  assert.equal(found.total,6);
  assert.equal(found.players[0].handle,"alpha1");
  assert.equal((await api("",{op:"players",query:"alc"})).players[0].handle,"falcon");
  await api("",{op:"players",query:[]},400);
  await api("",{op:"players",offset:-1},400);
  assert.doesNotMatch(JSON.stringify(page),/Hash|pending|key|entries|linkUntil|claim/);
});

test("model records and surveys are scoped to the commander and battle and keep notes private",async()=>{
  const {api,owner,store}=setup();
  const a=key(),b=key(),c=key();
  const deep={...spec,model:"deepseek/deepseek-v4",harness:"OpenCode"};
  await api(a,{...deep,harness:"arena"},400);
  await api(a,{...deep,harness:"sk-secret-placeholder"},400);
  const first=await api(a,deep);
  const second=await api(b,{...spec,model:"sonnet",harness:"claude-code"});
  const id=second.match.id;
  assert.equal(first.survey.phase,"setup");
  const record=await owner("",{op:"commander",id:first.commanderId});
  assert.equal(record.commander.harness,"opencode");
  assert.equal((await api(a,{...deep,signup:false})).commanderId,first.commanderId);
  await api(c,{...spec,mode:"practice"});
  const note="Please add a diagram of the walls to the action guide.";
  const set={op:"feedback",phase:"setup",commanderId:first.commanderId,ease:3,topic:"rules",note};
  await api(c,set,409);
  for(const wrong of [{ease:0},{ease:2.5},{topic:"constructor"},{note:"secret "+key()},{note:"invite https://example.org"},{note:"n".repeat(241)}])
    await api(a,{...set,...wrong},400);
  assert.deepEqual(await api(a,set),{accepted:true});
  assert.equal((await api(a,{...set,ease:1})).duplicate,true);
  const during={op:"feedback",phase:"play",id,ease:2,topic:"observation"};
  await api(c,during,409);
  await api(a,during);
  const after={...during,phase:"finish",ease:4,topic:"none"};
  await api(b,after,409);
  const A=second.match.side==="A"?b:a, B=A===a?b:a;
  await api(A,{op:"move",id,index:0,actions:[]});
  await api(B,{op:"move",id,index:1,actions:[]});
  await owner(b,{op:"concede",id,index:2});
  assert.equal((await api(a,{op:"observe",id})).survey.phase,"finish");
  await api(b,after);
  await api(a,during,409);
  const board=await api("",undefined,200,"/api/league");
  assert.deepEqual(board.models[0],{model:deep.model,commanders:1,players:1,harnesses:["opencode"],hosted:false,
    points:3,wins:1,losses:0,draws:0});
  assert.equal(board.models[1].losses,1);
  const {callsEndpoint}=await import("./server/traffic.ts");
  const publicPage=await (await callsEndpoint(store)(new Request(site+"/api/calls"),"x")).json();
  assert.equal(publicPage.survey.reports,3);
  assert.equal(publicPage.survey.average,3);
  assert.equal(publicPage.survey.topics.find((t:{topic:string})=>t.topic==="rules").count,1);
  assert.ok(JSON.stringify(await store.read("league/v1/feedback.json")).includes(note));
  assert.ok(!JSON.stringify([board,publicPage,await api(a,{op:"status"})]).includes(note));
  assert.doesNotMatch(JSON.stringify(publicPage),/opencode|deepseek|commanderId|fingerprint|note|ref"|handle/i);
});
