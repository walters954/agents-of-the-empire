import assert from "node:assert/strict";
import test from "node:test";
import { activeSide, advance, begin } from "./arena/match.ts";
import { newToken, ROOM_LIFETIME } from "./arena/protocol.ts";
import { HOSTED_MODEL, ROUNDS, SHORT_ROUNDS, ASYNC_QUEUE_TTL, LIVE_WINDOW, DELAY, QUEUE_TTL, fingerprint, games, type Account, type Claim, type ClaimInfo, type CommanderPage, type Duel, type Leaderboard, type Spectacle } from "./arena/league.ts";
import { createLeague } from "./server/league.ts";
import { surveyPath, type Report } from "./server/feedback.ts";
import { LocalStore } from "./server/store.ts";
import { hash, roomRequest } from "./server/rooms.ts";
import { propose } from "./arena/commander.ts";
import { CpuCommander } from "./cpu.ts";
import { score } from "./sim.ts";

const url = "https://arena.test/api/league";
const privatePrompt = "Take the eastern approach from the crossroads.";
const agent = {op:"enlist",name:"Lancer",model:"local",runner:"agent",fingerprint:hash(privatePrompt)};
const token = () => "emp_" + newToken();
const skip = {actions:[]};

function league(provider?:typeof fetch) {
  let now = Date.now();
  const store = new LocalStore();
  const api = () => createLeague(store,provider,() => now,provider?{key:"site-placeholder",checkPlan:async()=>{}}:undefined);
  async function call<T = Account>(key: string, data?:object, expected=200): Promise<T> {
    const res = await api()(new Request(url,{
      method:data?"POST":"GET",
      headers:{ "content-type":"application/json", ...(key ? {authorization:"Bearer "+key} : {})},
      body: data ? JSON.stringify(data) : undefined,
    }),"test");
    const raw = await res.text();
    assert.equal(res.status,expected,raw.slice(0,300));
    if (key) assert.ok(!raw.includes(key) && !raw.includes(hash(key)));
    assert.ok(!raw.includes(agent.fingerprint));
    assert.match(res.headers.get("cache-control")!,/no-store/);
    return (raw ? JSON.parse(raw) : null) as T;
  }
  async function enlist(handle:string, fields:object={},asAgent=false) {
    const key = token();
    await call(key,{op:"signup",handle,...(asAgent&&{as:"agent"})});
    const a = await call(key,{...agent,...fields});
    return {key,id:a.enlisted!,handle};
  }
  async function pair(model="local") {
    const a = await enlist("azure",{model},true);
    const b = await enlist("ember",{model},true);
    await Promise.all([a,b].map(p => call(p.key,{op:"enter",commander:p.id,mode:"ranked"})));
    const match = (await call(a.key,{op:"me"})).active!;
    return { id:match.id, ...(match.agents.A.handle === "azure" ? {A:a,B:b} : {B:a,A:b}) };
  }
  const board = () => call<Leaderboard>("");
  return { call,enlist,pair,board,store,tick:(ms:number)=>{now+=ms;} };
}
test("leaderboard counts only recent private turns and never lists the room or its seats",async()=>{
  // Development serves rooms and league data from separate stores.
  const store=new LocalStore(), rooms=new LocalStore();
  const board=async(now=Date.now()):Promise<Leaderboard>=>{
    const api=createLeague(store,undefined,()=>now,undefined,rooms);
    const response=await api(new Request(url),"test");
    assert.equal(response.status,200);
    return response.json();
  };
  const empty=await board();
  assert.equal(empty.privateActive,0);
  const a="Bearer "+newToken(),b="Bearer "+newToken();
  const opened=await roomRequest(rooms,{op:"create",options:{field:"valley",rounds:15},
    player:{name:"Private Rook",control:"Manual"}},a);
  assert.ok(opened);
  const {code}=opened;
  assert.deepEqual(await board(),empty);
  const joined=await roomRequest(rooms,{op:"join",code,player:{name:"Private Hawk",control:"Manual"}},b);
  assert.ok(joined);
  assert.deepEqual(await board(),empty);
  const turn=await roomRequest(rooms,{op:"turn",code,version:joined.version,turn:skip},a);
  assert.ok(turn);
  const updated=turn.expires-ROOM_LIFETIME;
  const live={...empty,privateActive:1};
  assert.deepEqual(await board(updated),live);
  assert.deepEqual(await board(updated+LIVE_WINDOW-1),live);
  assert.equal(await roomRequest(rooms,{op:"state",code,version:turn.version},b),null);
  assert.deepEqual(await board(updated+LIVE_WINDOW),empty);
  const finished=await roomRequest(rooms,{op:"resign",code,version:turn.version},b);
  assert.ok(finished);
  assert.deepEqual(await board(),empty);
  const offer=await roomRequest(rooms,{op:"rematch",code,version:finished.version},a);
  assert.ok(offer);
  await roomRequest(rooms,{op:"rematch",code,version:offer.version},b);
  assert.deepEqual(await board(),empty);
});

test("signup, immutable strategy versions, explicit publication and owner-only removal",async()=>{
  const {call,store,enlist} = league();
  const {key,id} = await enlist("AzURe",{prompt:privatePrompt});
  await call("",{op:"me"},401);
  await call(token(),{op:"signup",handle:"azure"},409);
  await call(token(),{op:"signup",handle:"x<script>"},400);
  await call(key,{op:"signup",handle:"newname"},409);
  const mine = await call(key,{op:"signup",handle:"AZURE"});
  assert.equal(mine.owner.handle,"azure");
  assert.equal((await call(key,agent)).enlisted,id);
  assert.equal((await call(key,{...agent,model:"local2"})).commanders.at(-1)?.revision,2);
  assert.equal((await call(key,{...agent,fingerprint:await fingerprint("a different plan")})).commanders.at(-1)?.revision,3);
  const publicView = () => call<CommanderPage>("",{op:"commander",id});
  assert.equal((await publicView()).prompt,null);
  const stored = async () => JSON.stringify((await store.read("league/v1/standings.json"))!.value);
  for(const s of [privatePrompt,"never-saved",key]) assert.ok(!(await stored()).includes(s));
  const pub = {op:"visibility",commander:id,publish:true,prompt:privatePrompt};
  const other = await enlist("other");
  await call(other.key,pub,404);
  await call(key,{...pub,prompt:"unrelated"},400);
  await call(key,pub);
  assert.equal((await publicView()).prompt,privatePrompt);
  assert.ok(!JSON.stringify(await call("",{op:"profile",handle:"azure"})).includes(privatePrompt));
  await call(key,{op:"visibility",commander:id,publish:false});
  assert.equal((await publicView()).prompt,null);
  assert.ok(!(await stored()).includes(privatePrompt));
});

test("FIFO pairing, mutual challenges, queue cancellation and expiry",async()=>{
  const {call,enlist,tick,board}=league();
  const a=await enlist("first"), b=await enlist("second"), c=await enlist("third");
  const enter=(p:typeof a,against="",expected=200)=>call(p.key,{op:"enter",commander:p.id,mode:"ranked",against},expected);
  await enter(a,a.handle,400);
  await enter(a,"unknown",404);
  const first=await enter(a);
  assert.equal((await enter(a)).waiting!.id,first.waiting!.id);
  await call(a.key,{op:"leave",ticket:"stale"});
  assert.equal((await board()).waiting,1);
  await call(a.key,{op:"leave",ticket:first.waiting!.id});
  assert.equal((await board()).waiting,0);
  await enter(a,b.handle);
  assert.equal((await board()).waiting,0);
  await enter(c);
  assert.equal((await enter(b,a.handle)).active?.agents.A.handle !== "third",true);
  assert.equal((await call(a.key,{op:"me"})).active!.id,(await call(b.key,{op:"me"})).active!.id);
  assert.equal((await board()).waiting,1);
  tick(QUEUE_TTL + 1);
  assert.equal((await board()).waiting,0);
  assert.equal((await call(c.key,{op:"me"})).waiting,null);
});

test("server-owned ranked match has fog, delayed live views and one result under simultaneous retries",async()=>{
  const {call,pair,board,store}=league();
  const {id,A,B}=await pair();
  const duel={op:"duel",id};
  const watch=()=>call<Spectacle>("",{op:"watch",id});
  assert.equal((await board()).live[0].id,id);
  assert.equal((await board()).players.length,0);
  await call(token(),duel,403);
  await call("",duel,401);
  const position=await call<Duel>(A.key,duel);
  assert.equal(position.game.units.length,2);
  assert.ok(position.game.units.every(u=>u.owner==="A"));
  assert.equal(position.game.players.B.ore,0);
  await call(A.key,{...duel,index:0},204);
  const move={op:"play",id,index:0,turn:{actions:[{type:"gather",unit_id:"Aw2"},{type:"gather",unit_id:"Bw5"}]},winner:"A",order:"private-order"};
  await call(B.key,move,409);
  await call(A.key,{...move,control:"Manual"},400);
  await call(A.key,{...move,turn:{actions:[{type:"set_plan"}]}},400);
  const first=await call<Duel>(A.key,move);
  assert.equal(first.rejected,1);
  assert.equal(first.game.players.A.ore,12);
  await call(A.key,move,409);
  assert.equal((await watch()).turns.length,0);
  for(let i=1; i<2*(DELAY+1); i++) {
    const p=activeSide(i)==="A"?A:B;
    await call(p.key,{op:"play",id,index:i,turn:skip});
  }
  const crowd=await watch();
  assert.equal(crowd.turns.length,2);
  assert.equal(crowd.turns[0].actions.length,1);
  const index=2*(DELAY+1);
  const end=await call<Duel>(B.key,{op:"concede",id,index});
  assert.equal(end.game.winner,"A");
  await call(B.key,{op:"concede",id,index},409);
  await Promise.all([watch(),watch(),call(A.key,duel),call(B.key,duel)]);
  const top=await board();
  assert.equal(top.live.length,0);
  assert.equal(top.recent.length,1);
  assert.equal(top.players[0].handle,A.handle);
  assert.equal(top.commanders[0].wins,1);
  assert.equal(top.commanders[0].rating,1016);
  assert.equal(top.commanders[1].losses,1);
  assert.equal(top.players[1].rating,984);
  assert.equal((await watch()).turns.length,index);
  const stored=JSON.stringify(await store.read(`league/v1/games/${id}.json`));
  for(const s of [A.key,B.key,"private-order",privatePrompt]) assert.ok(!stored.includes(s));
});

test("an uninterrupted draw updates each ranking and stale games can never score twice",async()=>{
  const {call,pair,board}=league();
  const {id,A,B}=await pair();
  let last:Duel|undefined;
  for(let index=0;index<2*ROUNDS;index++){
    const p=activeSide(index)==="A"?A:B;
    last=await call<Duel>(p.key,{op:"play",id,index,turn:skip});
  }
  assert.equal(last!.match.winner,"draw");
  assert.equal((await board()).commanders.length,2);
  assert.ok((await board()).players.every(p=>p.draws===1 && p.rating===1000));
  assert.equal((await call(A.key,{op:"me"})).active,null);
});
test("a multi-day break preserves play within 7 days and auto-cancels unfinished matches after 1 week",async()=>{
  const {pair,call,board,tick,store}=league();
  const {id,A,B}=await pair();
  const position=await call<Duel>(A.key,{op:"play",id,index:0,turn:{actions:[{type:"gather",unit_id:"Aw2"}]}});
  assert.equal(position.game.players.A.ore,12);
  tick(LIVE_WINDOW+1);
  const quiet=await board();
  assert.equal(quiet.live.length,0);
  assert.equal(quiet.paused[0].next,"B");
  tick(5*86400000);
  const original=Date.now;
  const withinWeek=original()+5*86400000;
  try {
    Date.now=()=>withinWeek;
    assert.ok(await store.read(`league/v1/games/${id}.json`));
    const resumed=await call<Duel>(B.key,{op:"duel",id});
    assert.equal(resumed.index,1);
    assert.equal(resumed.match.winner,null);
    assert.equal((await call(B.key,{op:"me"})).ongoing[0].next,"B");
    assert.equal((await board()).players.length,0);
    await call(B.key,{op:"play",id,index:1,turn:skip});
    assert.equal((await board()).live[0].id,id);
    const next=await call<Duel>(A.key,{op:"duel",id});
    assert.equal(next.game.players.A.ore,12);
    assert.equal(next.index,2);
    // Past 7 days since start, the unfinished match is cancelled automatically with no Elo change.
    tick(2*86400000);
    Date.now=()=>withinWeek+2*86400000;
    const afterWeek=await board();
    assert.equal(afterWeek.live.length,0);
    assert.equal(afterWeek.paused.length,0);
    assert.equal(afterWeek.players.length,0);
    assert.equal((await call(A.key,{op:"me"})).ongoing.length,0);
    const watched=await call<Spectacle>("",{op:"watch",id});
    assert.equal(watched.winner,"draw");
    assert.equal(watched.counted,false);
    assert.match(watched.reason??"",/7 days/);
    const cancelled=await call<Duel>(A.key,{op:"duel",id});
    assert.equal(cancelled.match.winner,"draw");
    assert.equal(cancelled.match.counted,false);
  } finally { Date.now=original; }
});
test("a named invitation survives an offline weekend alongside another commander’s ongoing game",async()=>{
  const {call,tick,pair,enlist}=league();
  const {A,id}=await pair();
  const friend=await enlist("friend");
  const extra=await call(A.key,{...agent,name:"Second"});
  const sent=await call(A.key,{op:"enter",mode:"ranked",commander:extra.enlisted,against:friend.handle});
  assert.equal(sent.waiting!.until> Date.now()+ASYNC_QUEUE_TTL-10000,true);
  tick(3*86400000);
  assert.equal((await call(friend.key,{op:"me"})).invitations[0].handle,A.handle);
  const joined=await call(friend.key,{op:"enter",mode:"ranked",commander:friend.id,against:A.handle});
  assert.ok(joined.active);
  const mine=await call(A.key,{op:"me"});
  assert.equal(mine.ongoing.length,2);
  assert.equal(mine.active,null,"no ambiguous default game");
  assert.deepEqual(new Set(mine.ongoing.map(m=>m.id)),new Set([id,joined.active.id]));
  assert.equal((await call(A.key,{op:"enter",mode:"ranked",commander:extra.enlisted})).active?.id,joined.active.id);
});

test("ranked battles use 40 rounds unless a hosted commander participates",async()=>{
  for(const hostedOpens of [true,false]){
    const {enlist,call,board}=league(async()=>{throw new Error("No live model calls");});
    const hosted=await enlist("hosted",{runner:"minimax",model:HOSTED_MODEL});
    const local=await enlist("visitor",{},true);
    const [first,last]=hostedOpens?[hosted,local]:[local,hosted];
    const entry=await call(first.key,{op:"enter",mode:"ranked",commander:first.id,against:last.handle,map:"pass"});
    const inbox=(await call(last.key,{op:"me"})).invitations[0];
    assert.equal(inbox.runner,hostedOpens?"minimax":"agent");
    assert.equal(inbox.rounds,hostedOpens?SHORT_ROUNDS:ROUNDS);
    const accepted=await call(last.key,{op:"enter",mode:"ranked",commander:last.id,against:first.handle,invitationId:entry.waiting!.id});
    assert.deepEqual(accepted.active!.options,{field:"pass",rounds:15});
    assert.equal((await board()).live[0].options.rounds,SHORT_ROUNDS);
  }
});

test("a full practice fight can be replayed and never affects open play ratings",async()=>{
  const {call,enlist,board}=league();
  const p=await enlist("challenger",{model:"practice-only",harness:"opencode"},true);
  const practice=(await call(p.key,{op:"enter",mode:"practice",commander:p.id})).active!;
  assert.deepEqual(practice.options,{field:"valley",rounds:15});
  const id=practice.id;
  const cpu=new CpuCommander({name:"Medium",backend:"cpu",level:"medium",prompt:""});
  let state=await call<Duel>(p.key,{op:"duel",id});
  while(!state.game.winner){
    const {actions}=await propose(cpu,state);
    state=await call<Duel>(p.key,{op:"play",id,index:state.index,turn:{actions}});
  }
  const saved=await call<Spectacle>("",{op:"watch",id});
  const b=begin(saved.options);
  saved.turns.forEach(t=>advance(b,t));
  assert.equal(b.game.winner,saved.winner);
  assert.equal(score(b.game,"A"),saved.scores?.A);
  assert.equal(score(b.game,"B"),saved.scores?.B);
  const {owner,commanders}=await call(p.key,{op:"me"});
  assert.equal(games(owner.practice),1);
  assert.equal(owner.rating,1000);
  assert.equal(commanders[0].rating,1000);
  const top=await board();
  assert.deepEqual([top.players,top.commanders,top.models],[[],[],[]]);
  assert.deepEqual(top.practice,{
    players:[owner],commanders,
    models:[{model:"practice-only",harnesses:["opencode"],hosted:false,players:1,commanders:1,
      ...owner.practice,points:3*owner.practice.wins+owner.practice.draws}],
  });
  assert.deepEqual(top.global,{
    players:[{...owner,...owner.practice}],commanders:[{...commanders[0],...owner.practice}],
    models:top.practice.models,
  });
});

test("only a counted practice loss changes global totals and ranked scores stay intact",async()=>{
  const {call,pair,board}=league();
  const {id,A,B}=await pair("shared-model");
  await call(A.key,{op:"play",id,index:0,turn:skip});
  await call(B.key,{op:"play",id,index:1,turn:skip});
  await call(B.key,{op:"concede",id,index:2});
  const before=await board();
  assert.deepEqual(before.practice,{players:[],commanders:[],models:[]});
  const enter=async()=> (await call(A.key,{op:"enter",mode:"practice",commander:A.id})).active!.id;
  await call(A.key,{op:"concede",id:await enter(),index:0});
  const abandoned=await board();
  assert.deepEqual(abandoned.practice,before.practice);
  assert.deepEqual(abandoned.global,before.global);
  const practiceId=await enter();
  const played=await call<Duel>(A.key,{op:"play",id:practiceId,index:0,turn:skip});
  await call(A.key,{op:"concede",id:practiceId,index:played.index});
  const after=await board();
  const loss={wins:0,losses:1,draws:0};
  assert.deepEqual(after.players,[{...before.players[0],practice:loss},before.players[1]]);
  assert.deepEqual(after.commanders,[{...before.commanders[0],practice:loss},before.commanders[1]]);
  assert.deepEqual(after.models,before.models);
  assert.deepEqual(after.practice,{
    players:[after.players[0]],commanders:[after.commanders[0]],
    models:[{model:"shared-model",harnesses:[],hosted:false,players:1,commanders:1,...loss,points:0}],
  });
  assert.deepEqual(after.global,{
    players:[{...after.players[0],losses:1},after.players[1]],
    commanders:[{...after.commanders[0],losses:1},after.commanders[1]],
    models:[{model:"shared-model",harnesses:[],hosted:false,players:2,commanders:2,wins:1,losses:2,draws:0,points:3}],
  });
});

test("Site-funded battles enforce the registered strategy, disallow client moves and never persist provider data",async()=>{
  let calls=0;
  const key="site-placeholder";
  const {enlist,store,call}=league(async (uri,options)=>{
    calls++;
    assert.equal(uri,"https://api.minimax.io/v1/chat/completions");
    assert.ok(String(options?.body).includes(privatePrompt));
    assert.equal(JSON.parse(String(options?.body)).model,HOSTED_MODEL);
    assert.equal(options?.redirect,"error");
    assert.ok(!String(options?.body).includes("Bw5"));
    assert.equal(new Headers(options?.headers).get("authorization"),"Bearer "+key);
    assert.match(String(options?.body),/Optional opening feedback/);
    const a={actions:[{tool:"gather",unit_id:"Aw2"}],plan:"private-note",thoughts:"private-thoughts",
      survey:{ease:3,topic:"rules",phase:"finish",note:privatePrompt}};
    return Response.json({usage:{prompt_tokens:1213,completion_tokens:211},choices:[{message:{content:JSON.stringify(a)}}]});
  });
  const p=await enlist("browser",{runner:"minimax",model:HOSTED_MODEL});
  const id=(await call(p.key,{op:"enter",mode:"practice",commander:p.id})).active!.id;
  const d={op:"think",id,index:0,mission:privatePrompt,order:"protect"};
  await call(p.key,{...d,op:"play",turn:skip},403);
  await call(p.key,{...d,mission:"swapped"},400);
  await call(p.key,{...d,key:"visitor-key"},400);
  await call(p.key,{...d,provider:"gateway"},400);
  await call(p.key,{...d,order:"private instructions"},400);
  assert.equal(calls,0);
  const state=await call<Duel>(p.key,d);
  assert.equal(state.index,3);
  assert.deepEqual(state.usage,{calls:1,inputTokens:1213,outputTokens:211,reported:1});
  const reports=(await store.read<Report[]>(surveyPath))!.value;
  assert.equal(reports.length,1);
  assert.equal(reports[0].phase,"setup");
  assert.equal(reports[0].model,HOSTED_MODEL);
  assert.equal(reports[0].topic,"rules");
  assert.equal(reports[0].ease,3);
  assert.equal(reports[0].note,undefined);
  assert.ok(!JSON.stringify(reports).includes(privatePrompt));
  assert.ok(!JSON.stringify(state).includes("survey"));
  assert.ok(!JSON.stringify(state).includes("private-note"));
  assert.ok(!JSON.stringify(await call("",{op:"watch",id})).includes("usage"));
  await call(p.key,d,409);
  assert.equal(calls,1);
  const stored=JSON.stringify(await store.read(`league/v1/games/${id}.json`));
  for(const s of [key,privatePrompt,"private-note","private-thoughts","protect workers"]) assert.ok(!stored.includes(s));
});

test("two independent tabs pay for just one model request and a failed call is retryable",async()=>{
  let calls=0;
  let announce!:()=>void, release!:()=>void;
  const entered=new Promise<void>(r=>{announce=r;});
  const finish=new Promise<void>(r=>{release=r;});
  const {enlist,call,store}=league(async()=>{
    if(++calls===1) return new Response(null,{status:429});
    announce();
    await finish;
    return Response.json({choices:[{message:{content:'{"actions":[]}'}}]});
  });
  const p=await enlist("retry",{runner:"minimax",model:HOSTED_MODEL});
  const id=(await call(p.key,{op:"enter",mode:"practice",commander:p.id})).active!.id;
  const d={op:"think",id,index:0,mission:privatePrompt};
  await call(p.key,d,502);
  const first=call<Duel>(p.key,d);
  await entered;
  const pending=JSON.stringify(await store.read(`league/v1/games/${id}.json`));
  for (const value of ["site-placeholder",d.mission,p.key]) assert.ok(!pending.includes(value));
  await call(p.key,d,409);
  release();
  const state=await first;
  assert.equal(state.index,3);
  assert.equal(calls,2);
  assert.ok(!JSON.stringify(await store.read(`league/v1/games/${id}.json`)).includes("pending"));
});

test("reconnection repairs interrupted turn and score updates, with no replay expiration before settlement",async()=>{
  const {pair,call,board,store,tick}=league();
  const {id,A,B}=await pair();
  const write=store.save.bind(store);
  let offline=true;
  store.save=async(path,...args)=>{
    if(offline && path.endsWith("standings.json")) throw new Error("disconnected");
    return write(path,...args);
  };
  await call(A.key,{op:"play",id,index:0,turn:skip},503);
  offline=false;
  assert.equal((await board()).live[0].index,0);
  assert.equal((await call<Duel>(B.key,{op:"duel",id})).index,1);
  assert.equal((await board()).live[0].next,"B");
  await call(B.key,{op:"play",id,index:1,turn:skip});
  offline=true;
  await call(B.key,{op:"concede",id,index:2},503);
  offline=false;
  tick(3*86400000);
  const original=Date.now;
  const future=original()+3*86400000;
  try {
    Date.now=()=>future;
    assert.equal((await board()).players.length,0);
    await Promise.all([call(A.key,{op:"duel",id}),call(B.key,{op:"duel",id})]);
    assert.deepEqual((await board()).players.map(p=>p.rating),[1016,984]);
    assert.equal((await board()).paused.length,0);
  } finally {Date.now=original;}
});

test("claiming keeps the agent playing with revocable access and reserves publishing for the owner",async()=>{
  const {call,store,tick}=league();
  const cli=token(), owner=token(), replacement=token(), handle="indigo";
  assert.equal((await call(cli,{op:"signup",handle,as:"agent"})).access,"unclaimed");
  const {enlisted}=await call(cli,agent);
  const id=(await call(cli,{op:"enter",mode:"practice",commander:enlisted})).active!.id;
  await call(cli,{op:"play",id,index:0,turn:skip});
  const pub={op:"visibility",commander:enlisted,publish:true,prompt:privatePrompt};
  await call(cli,pub,403);
  const c=await call<Claim>(cli,{op:"claimStart"});
  const info=await call<ClaimInfo>("",{op:"claimInfo",id:c.id});
  assert.deepEqual(info,{id:c.id,handle,until:c.until});
  const saved=JSON.stringify(await store.read("league/v1/standings.json"));
  for(const secret of [cli,owner,c.code,c.code.replace("-","")])assert.ok(!saved.includes(secret));
  const claim={op:"claim",id:c.id,handle,code:c.code,keepAgent:true};
  await call(cli,claim,409);
  await call(owner,{...claim,code:"not-the-code"},400);
  await call(owner,{...claim,handle:"another"},400);
  const claimed=await call(owner,claim);
  assert.equal(claimed.linked,true);
  assert.equal(claimed.access,"owner");
  assert.equal(claimed.active?.id,id);
  await call(token(),claim,400);
  await call("",{op:"claimInfo",id:c.id},400);
  await call(cli,{op:"claimStart"},409);
  await call(cli,pub,403);
  await call(cli,{op:"delegate",key:replacement},403);
  await call(cli,{op:"revoke"},403);
  assert.equal((await call(cli,{op:"me"})).access,"agent");
  const next=await call<Duel>(cli,{op:"play",id,index:3,turn:skip});
  assert.ok(next.index>3);
  await call(owner,pub);
  assert.equal((await call(owner,{op:"revoke"})).linked,false);
  await call(cli,{op:"me"},401);
  await call(cli,{op:"duel",id},403);
  await call(cli,{op:"play",id,index:next.index,turn:skip},403);
  await call(owner,{op:"delegate",key:replacement});
  await call(owner,{op:"delegate",key:token()},409);
  assert.equal((await call<Duel>(replacement,{op:"duel",id})).index,next.index);
  assert.equal((await call<Duel>(replacement,{op:"concede",id,index:next.index})).match.winner,"B");
  tick(9*86400000);
  assert.equal((await call(owner,{op:"me"})).recent[0].id,id);
  const result=await call<Spectacle>("",{op:"watch",id});
  assert.equal(result.archived,true);
  assert.equal(result.winner,"B");
  assert.equal(result.turns.length,0);
  const original=Date.now;
  const future=original()+9*86400000;
  try {
    Date.now=()=>future;
    assert.equal(await store.read("league/v1/games/"+id+".json"),null);
    assert.deepEqual(await call<Spectacle>("",{op:"watch",id}),result);
  }finally{Date.now=original;}
});

test("a fresh claim replaces an old one, expires, locks on bad guesses, and can disable agent access",async()=>{
  const {call,tick}=league();
  const cli=token(), owner=token(),handle="mariner";
  await call(cli,{op:"signup",handle,as:"agent"});
  const create=()=>call<Claim>(cli,{op:"claimStart"});
  const body=(c:Claim)=>({op:"claim",id:c.id,handle,code:c.code,keepAgent:false});
  const one=await create(), two=await create();
  await call(owner,body(one),400);
  tick(16*60000);
  await call(owner,body(two),400);
  const three=await create();
  for(let i=0;i<5;i++)await call(owner,{...body(three),code:"invalid"},400);
  await call(owner,body(three),400);
  const last=await create();
  assert.equal((await call(owner,body(last))).linked,false);
  await call(cli,{op:"me"},401);
  await call(cli,{op:"signup",handle,as:"agent"},409);
  assert.equal((await call(owner,{op:"me"})).access,"owner");
});

test("a player's tactical priority survives a break, stays private and costs a point only when consumed",async()=>{
  const {pair,tick,call}=league();
  const {id,A,B}=await pair();
  const remote=A.key;
  const c=await call<Claim>(remote,{op:"claimStart"});
  A.key=token();
  await call(A.key,{op:"claim",id:c.id,code:c.code,handle:c.handle,keepAgent:true});
  await call(A.key,{op:"play",id,index:0,turn:skip},403);
  const order={op:"order",id,index:0,priority:"economy",previous:null};
  await call(remote,order,403);
  await call(A.key,{...order,priority:"use another strategy"},400);
  const stored=await call<Duel>(A.key,order);
  await call(A.key,order,409);
  const directive=stored.directive!;
  tick(4*86400000);
  assert.equal((await call<Duel>(remote,{op:"duel",id})).directive?.id,directive.id);
  for (const view of [await call<Duel>(B.key,{op:"duel",id}),await call<Spectacle>("",{op:"watch",id})]) {
    assert.ok(!JSON.stringify(view).includes("economy"));
    assert.ok(!JSON.stringify(view).includes(directive.id));
  }
  const next=await call<Duel>(remote,{op:"play",id,index:0,orderId:directive.id,turn:skip});
  assert.equal(next.directive,undefined);
  assert.equal(next.game.players.A.cp,stored.game.players.A.cp-1);
  await call(B.key,{op:"concede",id,index:1});
  const replay=await call<Spectacle>("",{op:"watch",id});
  assert.equal(replay.turns[0].ordered,true);
  assert.ok(!JSON.stringify(replay).includes("economy"));
});
