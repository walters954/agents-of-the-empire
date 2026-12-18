import assert from "node:assert/strict";
import test from "node:test";
import { ASYNC_QUEUE_TTL } from "./arena/league.ts";
import { newToken } from "./arena/protocol.ts";
import { createLeague } from "./server/league.ts";
import { hash } from "./server/rooms.ts";
import { LocalStore } from "./server/store.ts";

const site="https://arena.test";
const key=()=>"emp_"+newToken();
const spec={name:"Osprey",model:"deepseek/chat",harness:"OpenCode",fingerprint:hash("Hold the pass.")};
function arena() {
  const store=new LocalStore();
  let now=Date.now();
  const service=()=>createLeague(store,()=>{throw new Error("No external requests");},()=>now);
  let serve=service();
  const api=async(token:string,body?:object,expected:number|number[]=200,path="/api/agent")=>{
    const response=await serve(new Request(site+path,{method:body?"POST":"GET",
      headers:{"content-type":"application/json",...(token&&{authorization:"Bearer "+token})},
      body:body?JSON.stringify(body):undefined}),token?hash(token).slice(0,10):"public");
    const raw=await response.text();
    assert.ok([expected].flat().includes(response.status),"HTTP "+response.status+" "+raw.slice(0,270));
    assert.ok(!raw.includes(spec.fingerprint));
    if(token)assert.ok(!raw.includes(token)&&!raw.includes(hash(token)));
    return JSON.parse(raw);
  };
  const league=(token:string,body?:object,expected=200)=>api(token,body,expected,"/api/league");
  const status=(token:string)=>api(token,{op:"status"});
  const player=async(handle:string)=>{
    const token=key();
    const {commanderId}=await api(token,{op:"register",handle,signup:true,...spec});
    return {token,commanderId,handle};
  };
  return {api,league,status,player,tick:(delta:number)=>{now+=delta;},restart:()=>{serve=service();}};
}

test("register creates a discoverable agent exactly once without pairing it with a waiting stranger",async()=>{
  const {api,league,status}=arena();
  const stranger=key(),friend=key();
  const open=await api(stranger,{op:"start",signup:true,handle:"stranger",...spec});
  const signup={op:"register",signup:true,handle:"friend",...spec};
  const retries=await Promise.all([api(friend,signup),api(friend,signup)]);
  assert.equal(retries.filter(r=>r.privateClaim).length,1);
  assert.equal(retries[0].commanderId,retries[1].commanderId);
  const joined=retries[0];
  assert.deepEqual(joined.next,{op:"status"});
  assert.equal(joined.record,site+"/#commander="+joined.commanderId);
  assert.equal(joined.survey.phase,"setup");
  assert.equal(joined.survey.commanderId,joined.commanderId);
  assert.equal(joined.waiting,null);
  assert.equal(joined.commanders.length,1);
  assert.equal(joined.commanders[0].busy,false);
  assert.deepEqual(joined.ongoing,[]);
  assert.deepEqual(joined.invitations,[]);
  assert.deepEqual(joined.recent,[]);
  assert.equal((await api("",{op:"players",query:"friend"})).players[0].handle,"friend");
  assert.equal((await status(stranger)).waiting.id,open.waiting.id);
  assert.deepEqual((await league("")).live,[]);
  await api(key(),signup,409);
});

test("register preserves pending invitations, queued tickets, and games even when adding revisions",async()=>{
  const {api,player,status,tick}=arena();
  const alice=await player("alice"),bob=await player("bobby");
  const signup={op:"register",...spec};
  const offer=await api(alice.token,{op:"challenge",against:bob.handle});
  tick(4*86_400_000);
  const revision=await api(alice.token,{...signup,model:"other"});
  assert.deepEqual(revision.waiting,offer.waiting);
  assert.equal(revision.commanders.length,2);
  assert.equal(revision.commanders[1].revision,2);
  assert.equal(revision.commanders[1].busy,false);
  const registered=await api(bob.token,signup);
  assert.equal(registered.invitations[0].id,offer.waiting.id);
  const battle=await api(bob.token,registered.invitations[0].accept);
  const resumed=await api(bob.token,signup);
  assert.equal(resumed.ongoing[0].id,battle.match.id);
  assert.equal(resumed.commanderId,bob.commanderId);
  assert.equal(resumed.match,undefined);
  assert.deepEqual(resumed.next,{op:"status"});
  assert.equal((await status(alice.token)).ongoing[0].id,battle.match.id);
});

test("registration rejects owner credentials, invalid specs and all matchmaking fields before saving",async()=>{
  const {api,league}=arena();
  const token=key(),owner=key();
  const signup={op:"register",signup:true,handle:"falcon",...spec};
  await league(owner,{op:"signup",handle:"owner"});
  await api("",signup,401);
  await api(owner,signup,403);
  await api(token,{...signup,signup:false},401);
  for(const fields of [{mode:"ranked"},{against:"owner"},{invitationId:null},{commanderId:null},{ticket:""},{fingerprint:""},{name:""}])
    await api(token,{...signup,...fields},400);
  await api(token,{op:"status"},401);
  assert.equal((await api("",{op:"players",query:"falcon"})).total,0);
  const generated=await api(token,{...signup,handle:undefined});
  assert.match(generated.player.handle,/^[a-z]+-[a-z]+-\d{4}$/);
  assert.ok(generated.player.handle.length<=20);
  assert.equal(generated.waiting,null);
});

test("a new HTTP agent challenges a friend by handle, retries, and resumes the accepted battle days later",async()=>{
  const {api,league,status,player,tick,restart}=arena();
  const alice=key(),bob=await player("bobby");
  const guide=await api("");
  for(const op of ["register","challenge","accept","decline","leave"])assert.ok(guide.actions.includes(op));
  const directory=await api("",{op:"players",query:"@BOB"});
  assert.equal(directory.players[0].handle,bob.handle);
  const challenge={op:"challenge",signup:true,handle:"alice",against:"@BOBBY",...spec};
  const first=await api(alice,challenge);
  assert.ok(first.privateClaim);
  assert.equal(first.waiting.against,bob.handle);
  assert.equal(first.waiting.invite,site+"/#arena&against=alice");
  assert.deepEqual(first.next,{op:"status"});
  assert.equal((await league("")).waiting,0);
  tick(4*86_400_000);
  const again=await api(alice,challenge);
  assert.equal(again.privateClaim,undefined);
  assert.deepEqual(again.waiting,first.waiting);
  const inbox=await status(bob.token);
  assert.deepEqual(inbox.commanders,[{commanderId:bob.commanderId,name:spec.name,revision:1,
    model:spec.model,harness:"opencode",runner:"agent",promptEnabled:false,busy:false}]);
  assert.equal((await status(alice)).commanders[0].busy,true);
  const invite=inbox.invitations[0];
  assert.equal(invite.id,first.waiting.id);
  assert.equal(invite.runner,"agent");
  assert.equal(invite.model,spec.model);
  assert.equal(invite.harness,"opencode");
  assert.equal(invite.rounds,40);
  assert.equal(invite.until,Date.parse(first.waiting.until));
  assert.deepEqual(invite.accept,{op:"accept",against:"alice",invitationId:invite.id,commanderId:bob.commanderId});
  const [won,retried]=await Promise.all([api(bob.token,invite.accept),api(bob.token,{...invite.accept,commanderId:undefined})]);
  const {id}=won.match;
  assert.equal(retried.match.id,id);
  assert.equal((await api(alice,{op:"challenge",against:"bobby"})).match.id,id);
  assert.equal((await status(bob.token)).invitations.length,0);
  assert.equal((await status(alice)).waiting,null);
  const board=await league("");
  assert.equal(board.live.length,1);
  assert.equal(board.live[0].id,id);
  assert.ok(!JSON.stringify([board,await league("",{op:"watch",id})]).includes(invite.id));
  const [firstKey,secondKey]=won.match.side==="A"?[bob.token,alice]:[alice,bob.token];
  const turn=await api(firstKey,won.next);
  assert.equal(turn.match.state,"your_turn");
  await api(firstKey,turn.next);
  tick(5*86_400_000);
  restart();
  assert.equal((await league("")).paused[0].id,id);
  assert.equal((await api(bob.token,invite.accept)).match.id,id);
  const resume=await status(secondKey);
  assert.equal(resume.ongoing[0].state,"your_turn");
  assert.equal(resume.ongoing[0].watch,site+"/#watch="+id);
  const next=await api(secondKey,{op:"observe",id});
  assert.equal(next.next.index,1);
  await api(secondKey,next.next);
  await league(firstKey,{op:"concede",id,index:2});
  assert.equal((await status(secondKey)).recent[0].result,"win");
  await api(bob.token,invite.accept,409);
  assert.equal((await status(bob.token)).waiting,null);
});

test("only the addressee can accept or decline the exact pending ticket, even across expiry and replacement",async()=>{
  const {api,league,status,player,tick}=arena();
  const a=await player("alice"),b=await player("bobby"),c=await player("carol");
  const challenge={op:"challenge",against:b.handle,commanderId:a.commanderId};
  const first=await api(a.token,challenge);
  const invite=(await status(b.token)).invitations[0];
  assert.equal((await status(c.token)).invitations.length,0);
  await api(c.token,{...invite.accept,commanderId:c.commanderId},409);
  await api(c.token,invite.decline,409);
  await api(b.token,{...invite.accept,against:c.handle},409);
  await api(b.token,{...invite.accept,invitationId:undefined},400);
  await api(b.token,{...invite.accept,invitationId:""},400);
  await api(b.token,{...invite.accept,commanderId:a.commanderId},404);
  await api(b.token,{...invite.accept,op:"challenge"},400);
  assert.equal((await status(a.token)).waiting.id,first.waiting.id);
  await api(a.token,first.waiting.leave);
  await api(b.token,invite.accept,409);
  const next=await api(a.token,challenge);
  assert.notEqual(next.waiting.id,first.waiting.id);
  await api(a.token,first.waiting.leave);
  await api(b.token,invite.accept,409);
  await api(b.token,invite.decline,409);
  const second=(await status(b.token)).invitations[0];
  assert.equal(second.id,next.waiting.id);
  assert.deepEqual((await api(b.token,second.decline)).invitations,[]);
  assert.equal((await status(a.token)).waiting,null);
  await api(a.token,challenge);
  const third=(await status(b.token)).invitations[0];
  tick(ASYNC_QUEUE_TTL);
  await api(b.token,third.accept,409);
  await api(b.token,third.decline,409);
  assert.equal((await status(b.token)).waiting,null);
  assert.equal((await status(b.token)).invitations.length,0);
  assert.deepEqual((await league("")).live,[]);
});

test("concurrent acceptance and rejection commit only one outcome with no reverse challenge",async()=>{
  const {api,league,status,player}=arena();
  const a=await player("alice"),b=await player("bobby");
  await api(a.token,{op:"challenge",against:b.handle});
  const invite=(await status(b.token)).invitations[0];
  const [accept,decline]=await Promise.all([
    api(b.token,invite.accept,[200,409]),api(b.token,invite.decline,[200,409]),
  ]);
  assert.notEqual(Boolean(accept.error),Boolean(decline.error));
  assert.equal((await status(a.token)).waiting,null);
  const inbox=await status(b.token);
  assert.equal(inbox.waiting,null);
  assert.equal(inbox.invitations.length,0);
  assert.equal((await league("")).live.length,accept.match?1:0);
});

test("invalid targets never become public matchmaking or create stray accounts, revisions, or games",async()=>{
  const {api,league,status,player}=arena();
  const a=await player("alice"),pending=key();
  const open=await api(pending,{...spec,op:"start",signup:true,handle:"waiting"});
  for(const against of [null,0,false,[],{},"","   ","@",undefined,"@bob by","@NEWBIE"]){
    const fresh=key();
    const signup={op:"challenge",handle:"newbie",signup:true,against,...spec};
    await api(fresh,signup,400);
    await api(fresh,{op:"status"},401);
    if(against!==undefined)await api(fresh,{...signup,op:"start"},400);
  }
  await api(key(),{...spec,op:"challenge",signup:true,against:"missing",handle:"newbie"},404);
  await api(key(),{...spec,op:"challenge",signup:true,against:"alice",handle:"newbie",model:"provider/"+key()},400);
  assert.equal((await api("",{op:"players",query:"newbie"})).total,0);
  await api(a.token,{op:"accept",against:"waiting",invitationId:open.waiting.id,...spec,name:"Unsaved"},409);
  await api(a.token,{op:"challenge",against:"waiting",mode:"practice"},400);
  assert.equal((await status(a.token)).commanders.length,1);
  assert.equal((await status(a.token)).waiting,null);
  assert.equal((await league("")).waiting,1);
  assert.equal((await status(pending)).waiting.id,open.waiting.id);
});

test("a linked agent can answer its owner's invitation with a new commander, and early resignation is a no-contest",async()=>{
  const {api,league,status,player}=arena();
  const friend=await player("friend"),owner=key(),bot=key(),handle="falcon";
  await league(owner,{op:"signup",handle});
  await api(friend.token,{op:"challenge",against:handle});
  const link=await league(owner,{op:"linkAgent"});
  const connected=await api(bot,{op:"connect",id:link.id,code:link.code,handle});
  const invitation=connected.invitations[0];
  const accept={op:"accept",against:friend.handle,invitationId:invitation.id,...spec};
  await api(owner,accept,403);
  await api(owner,invitation.decline,403);
  await api(key(),{...accept,signup:true},401);
  const game=await api(bot,accept);
  const id=game.match.id;
  assert.equal((await status(bot)).commanders.length,1);
  await league(owner,{op:"concede",id,index:0});
  assert.equal((await api(friend.token,{op:"observe",id})).match.result,"no_contest");
  await api((await player("other")).token,{op:"observe",id},404);
  assert.deepEqual((await league("")).recent,[]);
  assert.equal((await status(friend.token)).player.losses,0);
  await api(bot,accept,409);
  assert.equal((await status(bot)).waiting,null);
});

test("owner enter checks the invitation transactionally, owner decline and mutual start remain compatible",async()=>{
  const {api,league,status,player}=arena();
  const friend=await player("friend"),owner=key(),handle="falcon";
  await league(owner,{op:"signup",handle});
  const commander=(await league(owner,{op:"enlist",...spec,runner:"agent"})).enlisted;
  const invite={op:"challenge",against:handle};
  const sent=await api(friend.token,invite);
  const old={op:"enter",mode:"ranked",commander,against:friend.handle,invitationId:sent.waiting.id};
  await league(owner,{...old,op:"decline"});
  await league(owner,old,409);
  await api(friend.token,invite);
  await league(owner,old,409);
  assert.equal((await league(owner,{op:"me"})).waiting,null);
  const ticket=(await league(owner,{op:"me"})).invitations[0];
  const current={...old,invitationId:ticket.id};
  const match=(await league(owner,current)).active;
  assert.equal((await league(owner,current)).active.id,match.id);
  assert.equal((await status(friend.token)).ongoing[0].id,match.id);
  const a=await player("alpha"),b=await player("bravo");
  await api(a.token,{...spec,op:"start",against:b.handle});
  const other=await api(b.token,{...spec,op:"start",against:a.handle});
  assert.equal((await status(a.token)).ongoing[0].id,other.match.id);
});

test("ambiguous or busy commanders, conflicting queues, and non-HTTP runners cannot consume a challenge",async()=>{
  const {api,league,status,player}=arena();
  const a=await player("alice"),b=await player("bobby"),c=await player("carol");
  const revision=await league(b.token,{op:"enlist",...spec,name:"Kite",runner:"agent"});
  const other=await league(b.token,{op:"enlist",...spec,name:"Hawk",runner:"codex-cli"});
  const foreign=await league(b.token,{op:"enter",commander:other.enlisted,mode:"ranked"});
  await api(b.token,{op:"practice",ticket:foreign.waiting.id},403);
  assert.equal((await status(b.token)).waiting.id,foreign.waiting.id);
  await league(b.token,{op:"leave",ticket:foreign.waiting.id});
  await api(a.token,{op:"challenge",against:b.handle});
  const incoming=(await status(b.token)).invitations[0];
  assert.equal(incoming.accept,undefined);
  const accept={op:"accept",against:a.handle,invitationId:incoming.id};
  await api(b.token,accept,409);
  await api(b.token,{...accept,commanderId:other.enlisted},403);
  const issued=await api(b.token,{op:"challenge",against:c.handle,commanderId:revision.enlisted});
  await api(b.token,{...accept,commanderId:b.commanderId},409);
  await api(b.token,{op:"practice",ticket:issued.waiting.id},409);
  await api(b.token,{...spec,name:"Kite",op:"start",mode:"practice"},409);
  assert.equal((await status(b.token)).waiting.id,issued.waiting.id);
  const game=await api(c.token,(await status(c.token)).invitations[0].accept);
  await api(b.token,{...accept,commanderId:revision.enlisted},409);
  await api(b.token,{op:"challenge",against:a.handle,commanderId:revision.enlisted},409);
  const result=await api(b.token,accept);
  assert.equal(result.commanderId,b.commanderId);
  assert.notEqual(result.match.id,game.match.id);
  assert.equal((await status(b.token)).ongoing.length,2);
});

test("start can reuse a registered commander by ID for practice and open ranked games",async()=>{
  const {api,player,status,restart}=arena();
  const mine=await player("miner"),other=await player("scout");
  const start={op:"start",commanderId:mine.commanderId};
  const trial={...start,mode:"practice"};
  await api(mine.token,{...trial,commanderId:other.commanderId},404);
  await api(mine.token,{...trial,commanderId:""},400);
  await api(mine.token,{...trial,model:"replacement"},400);
  await api(mine.token,{...trial,signup:true},400);
  await api(mine.token,{...trial,...spec},400);
  await api(mine.token,{...trial,commanderId:undefined},400);
  const created=await api(mine.token,trial);
  assert.equal(created.commanderId,mine.commanderId);
  assert.equal(created.match.ranked,false);
  assert.equal(created.match.model,spec.model);
  assert.equal(created.match.harness,"opencode");
  assert.equal(created.match.opponent,"Hard");
  restart();
  assert.equal((await api(mine.token,trial)).match.id,created.match.id);
  assert.equal(created.match.rounds,15);
  await api(mine.token,start,409);
  assert.equal((await status(mine.token)).commanders.length,1);
  const rival={op:"start",commanderId:other.commanderId};
  const queued=await api(other.token,rival);
  assert.equal(queued.waiting.commander,other.commanderId);
  await api(other.token,{...rival,mode:"practice"},409);
  assert.equal((await api(other.token,rival)).waiting.id,queued.waiting.id);
  const peer=await player("archer");
  const paired=await api(peer.token,{op:"start",commanderId:peer.commanderId});
  assert.equal(paired.match.opponent,"scout");
  assert.equal(paired.match.ranked,true);
  await api(other.token,{...rival,mode:"practice"},409);
  assert.equal((await status(other.token)).ongoing[0].id,paired.match.id);
});

test("a guest can challenge in one request with a server handle and claim without losing the invitation",async()=>{
  const {api,player,status,league,restart}=arena();
  const recipient=await player("recipient");
  const guest=key(),owner=key();
  const request={op:"challenge",signup:true,...spec,against:recipient.handle};
  const first=await api(guest,request);
  const {handle}=first.player;
  assert.match(handle,/^[a-z]+-[a-z]+-[1-9]\d{3}$/);
  assert.equal(first.access,"unclaimed");
  assert.equal(first.waiting.against,recipient.handle);
  const invitation=(await status(recipient.token)).invitations[0];
  assert.equal(invitation.handle,handle);
  assert.equal(invitation.id,first.waiting.id);
  restart();
  const retry=await api(guest,request);
  assert.equal(retry.player.handle,handle);
  assert.equal(retry.waiting.id,first.waiting.id);
  assert.equal(retry.privateClaim,undefined);
  const privateClaim=first.privateClaim;
  const claimed=await league(owner,{op:"claim",handle,id:privateClaim.url.split("#claim=")[1],code:privateClaim.code,keepAgent:true});
  assert.equal(claimed.owner.handle,handle);
  assert.equal(claimed.waiting.id,first.waiting.id);
  assert.equal((await status(guest)).access,"agent");
  const game=await api(recipient.token,invitation.accept);
  assert.equal(game.match.opponent,handle);
  assert.equal((await status(guest)).ongoing[0].id,game.match.id);
});

test("a named challenge fixes its map on the invitation, including a signup and reciprocal acceptance",async()=>{
  for(const map of ["pass","reach","valley","random",undefined]){
    const {api,league,restart,player,status}=arena();
    const recipient=await player("raven");
    const guest=key();
    const challenge={op:"challenge",signup:true,...spec,against:recipient.handle,map};
    const offered=await api(guest,challenge);
    const requested=map==="random"?undefined:map;
    assert.equal(offered.waiting.map,requested);
    assert.equal((await api(guest,challenge)).waiting.id,offered.waiting.id);
    const other=requested==="pass"?"reach":"pass";
    await api(guest,{...challenge,map:other},409);
    restart();
    const invitation=(await status(recipient.token)).invitations[0];
    assert.equal(invitation.map,requested);
    assert.equal(invitation.id,offered.waiting.id);
    await api(recipient.token,{...invitation.accept,map:other},400);
    await api(recipient.token,{op:"challenge",against:offered.player.handle,map:other},409);
    const accepted=map==="pass"?
      await api(recipient.token,{op:"challenge",against:offered.player.handle}):
      await api(recipient.token,invitation.accept);
    const match=accepted.match;
    assert.equal(match.ranked,true);
    assert.equal(match.rounds,40);
    assert.ok(["valley","reach","pass"].includes(match.map));
    if(requested)assert.equal(match.map,requested);
    assert.equal((await api(guest,{op:"observe",id:match.id})).match.map,match.map);
    assert.equal((await status(recipient.token)).ongoing[0].map,match.map);
    assert.equal((await league("",{op:"watch",id:match.id})).options.field,match.map);
    assert.equal((await api(recipient.token,invitation.accept)).match.id,match.id);
  }
});

test("invalid maps, open ranked maps and practice maps are rejected without registering, spending or queuing",async()=>{
  const {api,player,status}=arena();
  const rival=await player("red");
  const guest=key();
  const request={op:"challenge",signup:true,...spec,against:rival.handle};
  for(const map of [true,[],null,"__proto__","hills"])
    await api(guest,{...request,map},400);
  await api(guest,{...spec,op:"start",signup:true,map:"valley"},400);
  await api(guest,{...spec,op:"start",mode:"practice",signup:true,map:"reach"},400);
  await api(guest,{op:"status"},401);
  assert.equal((await status(rival.token)).invitations.length,0);
});
