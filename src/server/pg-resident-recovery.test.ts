import assert from 'node:assert/strict';
import test from 'node:test';
import { testDatabase } from '../../test/database-guard.ts';
import { residentSchedule } from '../arena/residents.ts';
import { openPool } from './pg-pool.ts';
import { PgStore } from './postgres.ts';
import { budgetReport } from './resident-budget.ts';
import { runResidents, type ResidentTrace } from './resident-worker.ts';
import { endReview, submitReview, type Think } from './resident-mind.ts';
import { gatewayReply } from '../../test/gateway.ts';

const url=testDatabase();
test('unusable replies never park a battle, outages never forfeit turns, and one stall leaves later events alone',{skip:!url},async t=>{
  const pool=openPool(url!);
  t.after(()=>pool.end());
  let now=Date.parse('2026-12-23T13:00Z');
  const board=()=>new PgStore(pool).standings(now);
  const say=(call:unknown)=>gatewayReply({call});
  const bodies:string[]=[];
  let turn=()=>say({actions:[]});
  const request:typeof fetch=async(_,init)=>{
    bodies.push(String(init?.body));
    return turn();
  };
  const answer={name:'Owl',personality:'Calm',bio:'A scout.',avatar:Array(8).fill('01011010'),
    reflection:'Patience.',commander:{name:'Wing',strategy:'Hold the pass'}};
  const eve:Think=async(who)=>{
    await submitReview(pool,who,answer,now);
    await endReview(pool,who,{inputTokens:800,outputTokens:100},now);
    return true;
  };
  let think=eve;
  const traces:ResidentTrace[]=[];
  const run=(maxCalls=20)=>runResidents(pool,{trace:e=>traces.push(e),key:'fake-never-sent',time:()=>now,request,think:(...args)=>think(...args),maxCalls});
  const jobs=async(status:string)=>(await pool.query("SELECT job FROM empire.resident_jobs WHERE status=$1 AND job LIKE 'move:%'",[status])).rows.length;
  await pool.query('UPDATE empire.resident_control SET enabled=true');
  // eve is down, then refuses, then a session ends without a review. Each is
  // tried again, and a refused session gives its money back.
  think=async()=>false;
  assert.equal(await run(),3);
  assert.equal(await run(),0);
  assert.equal((await budgetReport(pool,now)).countedUsd,0);
  now+=60000;
  think=async who=>{assert.equal((await endReview(pool,who,{inputTokens:900,outputTokens:50},now)).outcome,'rejected');return true;};
  assert.equal(await run(),3);
  now+=60000;
  think=eve;
  assert.equal(await run(),3);
  assert.equal((await board()).residents!.length,3);
  traces.length=0;
  const [morning,noon,tomorrow]=residentSchedule(now);
  now=morning.at;

  // Today's failure: all output spent on reasoning, three times in a row.
  turn=()=>gatewayReply({text:'Let me think',finish:'length'});
  assert.equal(await run(1),1);
  let [game]=(await board()).live;
  assert.equal(game.index,1);
  assert.equal(game.residentStatus,'queued');
  assert.equal(await jobs('passed'),1);
  assert.equal(bodies.length,3);
  // Known usage is settled, so failed replies do not hold back the budget.
  assert.equal((await budgetReport(pool,now)).breakdown.reduce((n,r)=>n+r.pending,0),0);

  const failed=traces.filter(e=>e.kind==='turn');
  assert.deepEqual(failed.map(e=>[e.turn,e.attempt,e.outcome]),[[0,1,'rejected'],[0,1,'rejected'],[0,1,'rejected'],[0,1,'passed']]);
  assert.ok(failed.every(e=>e.match===game.id&&e.outputTokens===(e.outcome==='passed'?300:100)&&/output tokens/.test(e.reason!)));

  // An illegal move is explained, then corrected without passing.
  bodies.length=0;
  turn=()=>say({actions:bodies.length===1?[{type:'gather',unit_id:'Aw99'}]:[]});
  assert.equal(await run(1),1);
  assert.match(bodies[1],/None of your actions were legal.*you have no unit Aw99/);
  assert.equal((await board()).live[0].index,2);
  assert.equal(await jobs('passed'),1);

  // A Gateway outage waits longer between tries, but never loses the turn.
  turn=()=>new Response(null,{status:503});
  for(let i=1;i<=5;i++){
    assert.equal(await run(),1);
    assert.equal(await run(),0);
    now+=i*60000;
  }
  [game]=(await board()).live.concat((await board()).paused);
  assert.equal(game.index,2);
  assert.equal(game.residentStatus,'retry');
  assert.equal(traces.at(-1)!.outcome,'provider');
  assert.equal(traces.at(-1)!.reason,'HTTP 503');
  assert.doesNotMatch(JSON.stringify(traces),/Hold the pass|fake-never-sent/);
  assert.equal(await jobs('passed'),1);

  // The stalled battle does not cancel noon or tomorrow, even with a shared player.
  now=noon.at;
  await run();
  now=tomorrow.at;
  await run();
  const events=await pool.query("SELECT job,status FROM empire.resident_jobs WHERE job LIKE 'event:%' ORDER BY job");
  assert.deepEqual(events.rows,[morning,noon,tomorrow].map(e=>({job:'event:'+e.at,status:'done'})));
  assert.ok([morning.a,morning.b].some(h=>h===tomorrow.a||h===tomorrow.b));

  turn=()=>say({actions:[]});
  now+=11*60000;
  for(let i=0;i<14;i++)await run();
  const done=await board();
  assert.equal(done.live.length+done.paused.length,0);
  assert.deepEqual(done.recent.map(m=>m.index),[80,80,80]);

  // Unavailable at the start: the event waits, then starts once.
  now=residentSchedule(now)[0].at;
  await pool.query('UPDATE empire.resident_control SET daily_cap=0');
  assert.equal(await run(1),0);
  assert.equal((await board()).live.length,0);
  await pool.query('UPDATE empire.resident_control SET daily_cap=5');
  now+=5*60000;
  await run(1);
  await run(1);
  assert.equal((await board()).live.length,1);
  for(let i=0;i<5;i++)await run();

  // A player removed from the roster cannot leave an opponent stuck.
  const ratings=(await board()).players.map(p=>[p.handle,p.rating]);
  now=residentSchedule(now)[0].at;
  assert.equal(await run(2),2);
  await pool.query(`UPDATE empire.matches SET summary=jsonb_set(summary,'{agents,B,handle}','"empire-minimax"') WHERE NOT finished`);
  await run(1);
  const after=await board();
  assert.equal(after.live.length+after.paused.length,0);
  assert.ok(after.residents!.every(p=>p.games===0));
  assert.deepEqual(after.players.map(p=>[p.handle,p.rating]),ratings);
});
