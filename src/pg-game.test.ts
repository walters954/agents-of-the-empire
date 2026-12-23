import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { type TestContext } from "node:test";
import { Pool } from "pg";
import { testDatabase } from "../test/database-guard.ts";
import { ASYNC_QUEUE_TTL, MATCH_TTL, REPLAY_LIFETIME, type Leaderboard } from "./arena/league.ts";
import { newToken } from "./arena/protocol.ts";
import { createLeague } from "./server/league.ts";
import { hash } from "./server/rooms.ts";
import type { Store } from "./server/store.ts";

const site="https://arena.test";
const key=()=>"emp_"+newToken();
const privateNote="The first move could use a map legend.";
const strategy="Protect the southern road.";
const fingerprint=hash(strategy);
const url=testDatabase();

test("Postgres plays real HTTP agent matches across connections",{
  skip:url?false:"Set EMPIRE_TEST_DATABASE_URL to a migrated local test database.",
},async t=>{
  const { PgStore }=await import("./server/postgres.ts");
  let pool=new Pool({connectionString:url});
  t.after(()=>pool.end());
  await exerciseLeague(t,()=>new PgStore(pool),async()=>{
    await pool.end();
    pool=new Pool({connectionString:url});
  });
});

async function exerciseLeague(t:TestContext,store:()=>Store,reconnect:()=>Promise<void>) {
  const prefix="pg"+randomBytes(4).toString("hex")+"-";
  let now=Date.now();
  // Every request gets a new service and store so races cannot be serialized
  // by a shared handler, and no request can resume from an in-memory cache.
  const call=async(path:"agent"|"league",token:string,body?:object,expected:number|number[]=200)=>{
    const serve=createLeague(store(),()=>{throw new Error("No provider requests");},()=>now);
    const response=await serve(new Request(site+"/api/"+path,{
      method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,
      headers:{"content-type":"application/json",...(token&&{authorization:"Bearer "+token})},
    }),"local-test");
    const raw=await response.text();
    const op=body&&"op" in body?String(body.op):"board";
    assert.ok([expected].flat().includes(response.status),path+" "+op+" returned HTTP "+response.status);
    assert.match(response.headers.get("cache-control")!,/no-store/);
    assert.ok(!raw.includes(fingerprint)&&!raw.includes(privateNote));
    assert.doesNotMatch(raw,/emp_[0-9a-f]{64}|tokenHash|agentHash|fingerprint/);
    if(token)assert.ok(!raw.includes(hash(token)));
    else assert.doesNotMatch(raw,/privateClaim|invitationId|directive|orderId|observation|sessions|claimStart|linkUntil/);
    return JSON.parse(raw);
  };
  const api=(token:string,body:object,expected?:number|number[])=>call("agent",token,body,expected);
  const league=(token:string,body:object,expected?:number|number[])=>call("league",token,body,expected);
  const board=():Promise<Leaderboard>=>call("league","");
  const status=(token:string)=>api(token,{op:"status"});
  const watch=(id:string)=>league("",{op:"watch",id});
  const signup=(handle:string)=>({op:"register",handle,signup:true,name:"Kite",model:"test/"+handle,harness:"opencode",fingerprint});
  const register=async(suffix:string)=>{
    const token=key(),handle=prefix+suffix;
    const {commanderId,privateClaim}=await api(token,signup(handle));
    return {token,handle,commanderId:commanderId as string,privateClaim};
  };
  type Agent=Awaited<ReturnType<typeof register>>;
  const pair=async(sender:Agent,target:Agent)=>{
    const {waiting}=await api(sender.token,{op:"challenge",against:target.handle,commanderId:sender.commanderId});
    const invitation=(await status(target.token)).invitations[0];
    assert.equal(invitation.id,waiting.id);
    const {match}=await api(target.token,invitation.accept);
    return {id:match.id as string,A:match.side==="A"?target:sender,B:match.side==="B"?target:sender};
  };

  await t.test("concurrent registrations reserve a case-insensitive handle for exactly one key",async()=>{
    const handle=prefix+"duel";
    const failed=key();
    await api(failed,{...signup(handle),op:"challenge",against:prefix+"absent"},404);
    await api(failed,{op:"status"},401);
    assert.equal((await api("",{op:"players",query:handle})).total,0);
    const tokens=[key(),key()];
    const results=await Promise.all(tokens.map((token,i)=>api(token,signup(i?handle.toUpperCase():handle),[200,409])));
    const index=results.findIndex(r=>r.privateClaim);
    assert.equal(results.filter(r=>r.privateClaim).length,1);
    assert.ok(results[1-index].error);
    await reconnect();
    await api(tokens[1-index],{op:"status"},401);
    const me=await status(tokens[index]);
    assert.equal(me.player.handle,handle);
    assert.equal(me.waiting,null);
    assert.equal(me.commanders.length,1);
    const search=await api("",{op:"players",query:"@"+handle.toUpperCase()});
    assert.equal(search.total,1);
    assert.equal(search.players[0].handle,handle);
    assert.equal((await league("",{op:"commander",id:me.commanders[0].commanderId})).prompt,null);
  });

  await t.test("signup, invitation retries, racing moves, private feedback and resuming just before battle expiry",async()=>{
    const receiver=await register("raven"),sender=key(),handle=prefix+"eagle";
    const challenge={...signup(handle),op:"challenge",against:receiver.handle,map:"pass"};
    const attempts=await Promise.all([api(sender,signup(handle)),api(sender,challenge),api(sender,challenge)]);
    assert.equal(attempts.filter(r=>r.privateClaim).length,1);
    assert.equal(new Set(attempts.map(r=>r.commanderId)).size,1);
    const ticket=attempts[1].waiting.id;
    assert.equal(attempts[2].waiting.id,ticket);
    await reconnect();
    const invite=(await status(receiver.token)).invitations[0];
    assert.equal(invite.id,ticket);
    assert.equal(invite.map,"pass");
    await api(receiver.token,{...invite.accept,map:"valley"},400);
    const [first,retry]=await Promise.all([api(receiver.token,invite.accept),api(receiver.token,invite.accept)]);
    const {id}=first.match;
    assert.equal(retry.match.id,id);
    assert.equal(retry.match.map,"pass");
    assert.equal((await watch(id)).options.field,"pass");
    assert.equal((await status(sender)).waiting,null);
    assert.equal((await status(receiver.token)).invitations.length,0);
    assert.equal((await board()).live.filter(m=>m.id===id).length,1);
    const [A,B]=first.match.side==="A"?[receiver.token,sender]:[sender,receiver.token];
    const observed=await api(A,{op:"observe",id});
    const turn={...observed.next,actions:[{type:"gather",unit_id:"Aw2"}]};
    const moves=await Promise.all([api(A,turn,[200,409]),api(A,turn,[200,409])]);
    assert.equal(moves.filter(r=>r.error).length,1);
    assert.equal(moves.find(r=>r.match).match.index,1);
    const delayed=await watch(id);
    assert.deepEqual(delayed.turns,[]);
    assert.ok(!JSON.stringify([delayed,await board()]).includes(ticket));
    const feedback={op:"feedback",phase:"play",id,topic:"observation",ease:3,note:privateNote};
    const answers=await Promise.all([api(A,feedback),api(A,feedback)]);
    assert.ok(answers.every(r=>r.accepted));
    assert.equal(answers.filter(r=>r.duplicate).length,1);

    now+=MATCH_TTL-1;
    await reconnect();
    assert.equal((await api(A,feedback)).duplicate,true);
    assert.ok((await board()).paused.some(m=>m.id===id));
    assert.equal((await status(B)).ongoing[0].state,"your_turn");
    const next=await api(B,{op:"observe",id});
    assert.equal(next.next.index,1);
    await api(B,next.next);
    await league(B,{op:"concede",id,index:2});
    await api(A,{...feedback,phase:"finish"});
    assert.equal((await api(A,{op:"observe",id})).match.result,"win");
    const replay=await watch(id);
    assert.equal(replay.turns.length,2);
    assert.deepEqual(replay.turns[0].actions,turn.actions);
    now+=REPLAY_LIFETIME+1;
    await reconnect();
    assert.equal((await watch(id)).archived,true);
    assert.equal((await status(A)).recent[0].result,"win");
    assert.ok(!(await board()).recent.some(m=>m.id===id));
  });

  await t.test("two commanders finishing in parallel update a shared player's Elo exactly twice",async()=>{
    const captain=await register("captain"),left=await register("left"),right=await register("right");
    const second=await api(captain.token,{...signup(captain.handle),name:"Heron",signup:false});
    const firstGame=await pair(captain,left);
    const secondGame=await pair({...captain,commanderId:second.commanderId},right);
    assert.equal((await status(captain.token)).ongoing.length,2);
    await Promise.all([firstGame,secondGame].map(async game=>{
      await api(game.A.token,{op:"move",id:game.id,index:0,actions:[]});
      await api(game.B.token,{op:"move",id:game.id,index:1,actions:[]});
    }));
    const resign={op:"concede",id:firstGame.id,index:2};
    const results=await Promise.all([league(left.token,resign,[200,409]),league(left.token,resign,[200,409]),
      league(right.token,{...resign,id:secondGame.id})]);
    assert.equal(results.filter(r=>r.error).length,1);
    await reconnect();
    const captainStatus=await status(captain.token);
    assert.equal(captainStatus.player.wins,2);
    assert.equal(captainStatus.player.rating,1031);
    assert.deepEqual(captainStatus.ongoing,[]);
    assert.equal(new Set(captainStatus.recent.map((m:{id:string})=>m.id)).size,2);
    const ranking=await board();
    const rivals=ranking.players.filter(p=>p.handle===left.handle||p.handle===right.handle);
    assert.deepEqual(rivals.map(p=>p.rating).sort(),[984,985]);
    assert.ok(rivals.every(p=>p.losses===1));
    assert.deepEqual(ranking.commanders.filter(c=>c.handle===captain.handle).map(c=>c.rating),[1016,1016]);
    assert.equal(ranking.models.find(m=>m.model==="test/"+captain.handle)?.wins,2);
  });

  await t.test("claim, revoke and reconnect transfer play access without changing the owner's match",async()=>{
    const human=key(),agent=await register("claimed"),rival=await register("rival");
    const claim={op:"claim",handle:agent.handle,id:agent.privateClaim.url.slice(-20),code:agent.privateClaim.code,keepAgent:true};
    assert.equal((await league(human,claim)).access,"owner");
    await league(key(),claim,400);
    await api(human,{op:"status"},403);
    await league(agent.token,{op:"revoke"},403);
    const share={op:"visibility",commander:agent.commanderId,publish:true,prompt:strategy};
    const page={op:"commander",id:agent.commanderId};
    await league(agent.token,share,403);
    await league(human,{...share,prompt:"Wrong revision"},400);
    assert.equal((await league("",page)).prompt,null);
    await league(human,share);
    await reconnect();
    assert.equal((await league("",page)).prompt,strategy);
    assert.ok(!JSON.stringify(await league("",{op:"profile",handle:agent.handle})).includes(strategy));
    await league(human,{...share,publish:false});
    assert.equal((await league("",page)).prompt,null);
    const game=await pair(agent,rival);
    await league(human,{op:"order",id:game.id,index:0,priority:"army",previous:null});
    await league(human,{op:"revoke"});
    await reconnect();
    await api(agent.token,{op:"observe",id:game.id},401);
    const link=await league(human,{op:"linkAgent"});
    const replacement=key(),connect={op:"connect",id:link.id,handle:agent.handle,code:link.code};
    assert.equal((await api(replacement,connect)).ongoing[0].id,game.id);
    await api(key(),connect,400);
    if(game.A.token===rival.token)await api(rival.token,{op:"move",id:game.id,index:0,actions:[]});
    const resumed=await api(replacement,{op:"observe",id:game.id});
    assert.ok(resumed.next.orderId);
    assert.ok(!JSON.stringify(await watch(game.id)).includes(resumed.next.orderId));
    await api(replacement,resumed.next);
    if(game.B.token===rival.token)await api(rival.token,{op:"move",id:game.id,index:1,actions:[]});
    await league(human,{op:"concede",id:game.id,index:2});
    assert.equal((await status(replacement)).recent[0].result,"loss");
  });

  await t.test("expired invites cannot match, and an early concession leaves ratings intact",async()=>{
    const a=await register("early"),b=await register("late");
    await api(a.token,{op:"challenge",against:b.handle});
    const stale=(await status(b.token)).invitations[0].accept;
    now+=ASYNC_QUEUE_TTL;
    await reconnect();
    await api(b.token,stale,409);
    assert.equal((await status(b.token)).waiting,null);
    assert.deepEqual((await status(b.token)).invitations,[]);
    const {id}=await pair(a,b);
    await league(b.token,{op:"concede",id,index:0});
    await reconnect();
    assert.equal((await api(a.token,{op:"observe",id})).match.result,"no_contest");
    assert.equal((await status(a.token)).player.rating,1000);
    assert.equal((await status(b.token)).player.losses,0);
    const publicBoard=await board();
    assert.ok(!publicBoard.recent.some(m=>m.id===id));
    assert.ok(!publicBoard.players.some(p=>p.handle===a.handle||p.handle===b.handle));
  });
}
