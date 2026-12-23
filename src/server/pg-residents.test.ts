import assert from 'node:assert/strict';
import test from 'node:test';
import { testDatabase } from '../../test/database-guard.ts';
import { newToken } from '../arena/protocol.ts';
import { easternTime, residents, residentSchedule } from '../arena/residents.ts';
import { createLeague } from './league.ts';
import { openPool } from './pg-pool.ts';
import { PgStore } from './postgres.ts';
import { runResidents } from './resident-worker.ts';
import { endReview, readBattle, submitReview, type Mind, type Think } from './resident-mind.ts';
import { gatewayReply } from '../../test/gateway.ts';
import { hash } from './rooms.ts';
import { budgetReport } from './resident-budget.ts';

const url=testDatabase();
test('featured pairings cover all three combinations with both seats even across DST',()=>{
  for(const date of ['2027-03-12','2027-11-05']){
    const start=Date.parse(date+'T12:00Z');
    const events=[0,2].flatMap(i=>residentSchedule(start+i*86400000)).slice(0,6);
    assert.equal(new Set(events.map(e=>e.a+e.b)).size,6);
    for(const [i,event] of events.entries()){
      assert.equal(easternTime(event.at).hour,i%2?12:9);
      assert.ok(events.some(other=>other.a===event.b&&other.b===event.a));
    }
  }
});

test('resident lifecycle: private funding, recovery, review, ranked results and claimed challenges',{skip:!url},async t=>{
  const pool=openPool(url!);
  t.after(()=>pool.end());
  let now=Date.parse('2026-12-19T13:00Z');
  const store=new PgStore(pool);
  const board=()=>store.standings(now);
  const secret='Private hidden opening';
  let sent=0;
  const request:typeof fetch=async()=>{
    sent++;
    return gatewayReply({call:{actions:[]},metadata:{gateway:{cost:'0.007654'}}});
  };
  // What eve does with a session: read, submit, then settle the bill.
  const minds:Mind[]=[];
  const think:Think=async(who,message)=>{
    sent++;
    minds.push(who);
    const {model,active,results}=JSON.parse(message);
    if(results?.length){
      const battle=await readBattle(pool,who,results[0].id);
      assert.match(battle.moves!,/^1A: pass\n1B: pass/);
      await assert.rejects(readBattle(pool,{...who,player:'empire-gemini'},'0'.repeat(20)));
    }
    const answer={name:'Owl',personality:'Calm',bio:'A scout.',avatar:Array(8).fill('01011010'),reflection:'A patient advance.',preferredId:'',
      commander:{name:'Wing',strategy:active?'New approach':secret+model,retireId:active?.[0].id??null}};
    await assert.rejects(submitReview(pool,who,{...answer,bio:''},now),/bio must be/);
    assert.equal((await submitReview(pool,who,answer,now)).saved,true);
    assert.equal((await endReview(pool,who,{inputTokens:8000,outputTokens:900,costUsd:0.007654},now)).outcome,'ok');
    return true;
  };
  const run=(maxCalls=20)=>runResidents(pool,{key:'fake-never-sent',time:()=>now,request,think,maxCalls});
  const post=async(key:string,d:object,status=200,endpoint='agent')=>{
    const league=createLeague(store,request,()=>now);
    const response=await league(new Request('https://game.test/api/'+endpoint,{method:'POST',body:JSON.stringify(d),
      headers:{authorization:'Bearer '+key,'content-type':'application/json'}}),'local');
    const data=await response.json();
    assert.equal(response.status,status,JSON.stringify(data));
    return data;
  };
  assert.equal(await run(),0);
  await pool.query('UPDATE empire.resident_control SET enabled=true');
  await Promise.all([run(),run()]);
  assert.equal(sent,3);
  const profiles=(await board()).residents!;
  assert.equal(profiles.length,3);
  assert.ok(profiles.every(p=>p.active.length===1&&p.available&&p.estimate>0));
  assert.doesNotMatch(JSON.stringify(profiles),/0\.007654|Private hidden|daily_cap|strategies|fingerprint/);
  const event=residentSchedule(now)[0];
  now=event.at;
  // A temporary provider failure leaves the same turn pending. A repeated
  // scheduler tick must neither duplicate the game nor bypass backoff.
  assert.equal(await runResidents(pool,{key:'fake',time:()=>now,think,request:async()=>new Response(null,{status:503})}),1);
  assert.equal((await board()).live[0].residentStatus,'retry');
  assert.equal(await run(),0);
  now+=60000;
  await pool.query('UPDATE empire.resident_control SET daily_cap=0');
  await run();
  await run();
  const [game]=(await board()).live;
  assert.equal(game.residentStatus,'budget');
  assert.equal(game.options.rounds,40);
  assert.equal(game.agents.A.handle,event.a);
  assert.equal(sent,3);
  now=event.at+3*3600000;
  await run();
  assert.equal((await board()).live.length,0);
  now=event.at+8*86400000-3600000;
  assert.equal((await board()).paused[0].id,game.id);
  await pool.query('UPDATE empire.resident_control SET daily_cap=5');
  assert.equal(await run(1),1);
  assert.equal((await board()).live[0].index,1);
  for(let i=0;i<4;i++)await run();
  const result=await board();
  assert.equal(result.recent[0]?.index,80,JSON.stringify(result.live));
  assert.equal(result.recent[0].counted,true);
  assert.equal(result.players.length,2);
  assert.ok(result.players.every(p=>p.draws===1));
  assert.equal(sent,83);
  assert.doesNotMatch(JSON.stringify(result),/0\.007654|Private hidden|daily_cap|strategies|fingerprint/);
  assert.ok((await budgetReport(pool,now)).countedUsd>0);
  now+=3*3600000;
  assert.equal(await run(),3);
  assert.equal(await run(),0);
  // A repeated session cannot change the roster again.
  assert.equal((await submitReview(pool,minds.at(-1)!,{name:'Owl',personality:'Calm',bio:'A scout.',avatar:Array(8).fill('01011010'),
    reflection:'Again.',commander:{name:'Extra',strategy:'Again'}},now)).saved,false);
  const original=profiles[0];
  const retired=await post('',{op:'commander',id:original.active[0]},200,'league');
  assert.equal(retired.prompt,secret+original.model);
  const player=(await board()).residents!.find(r=>r.handle===original.handle)!;
  assert.equal(player.reflections.length,2);
  assert.notEqual(player.active[0],original.active[0]);
  const key='emp_'+newToken(),owner='emp_'+newToken();
  const registration={op:'register',signup:true,name:'Scout',fingerprint:hash('Not sent to the opponent')};
  await post(key,{...registration,handle:player.handle},409);
  const agent=await post(key,{...registration,handle:'tartan'});
  const challenge={op:'challenge',against:player.handle,commanderId:agent.commanderId};
  await post(key,{op:'enter',commander:agent.commanderId,mode:'ranked',against:player.handle},403,'league');
  await post(owner,{op:'claim',id:agent.privateClaim.url.slice(-20),handle:'tartan',code:agent.privateClaim.code,keepAgent:true},200,'league');
  await post(key,{...challenge,residentCommander:original.active[0]},409);
  const start=await post(key,{...challenge,residentCommander:player.active[0]});
  assert.equal(start.match.resident,'challenge');
  assert.equal(start.match.opponentModel,player.model);
  assert.equal((await post(key,challenge)).match.id,start.match.id);
  const another=await post(key,{op:'register',name:'Other',fingerprint:hash('other')});
  await post(key,{...challenge,against:Object.keys(residents)[1],commanderId:another.commanderId},429);
  assert.equal((await board()).live.length,1);
  const {id}=start.match;
  if(start.match.state==='waiting')await run();
  const obs=await post(key,{op:'observe',id});
  assert.equal(obs.match.state,'your_turn');
  await post(key,{...obs.next,actions:[]});
  await run();
  assert.equal((await post(key,{op:'observe',id})).match.state,'your_turn');
  // Many challengers may face the same revision, but only five may pair.
  const challengers=await Promise.all(Array.from({length:5},async(_,i)=>{
    const auth='emp_'+newToken();
    await post(auth,{op:'signup',handle:'challenger'+i},200,'league');
    const {enlisted}=await post(auth,{op:'enlist',runner:'agent',model:'local',name:'Scout',fingerprint:hash('scout')},200,'league');
    return async()=>createLeague(store,request,()=>now)(new Request('https://game.test/api/league',{method:'POST',
      headers:{authorization:'Bearer '+auth,'content-type':'application/json'},
      body:JSON.stringify({op:'enter',mode:'ranked',against:player.handle,commander:enlisted})}),'local');
  }));
  const results=await Promise.all(challengers.map(fn=>fn()));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,200,200,200,409]);
  const full=(await board()).residents!.find(r=>r.handle===player.handle)!;
  assert.equal(full.games,5);
  assert.equal(full.available,false);
  const guest='emp_'+newToken();
  const rival=profiles[1].handle;
  const guestStart={...registration,op:'start',mode:'ranked',against:rival,map:'reach'};
  const quick=await post(guest,guestStart);
  assert.equal(quick.access,'unclaimed');
  assert.ok(quick.privateClaim.code&&quick.player.handle);
  assert.equal(quick.match.opponent,rival);
  assert.equal(quick.match.map,'reach');
  assert.equal((await post(guest,guestStart)).match.id,quick.match.id);
  await post(guest,{...guestStart,name:'Different',against:profiles[2].handle},429);
});
