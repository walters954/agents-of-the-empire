import assert from 'node:assert/strict';
import test from 'node:test';
import { testDatabase } from '../../test/database-guard.ts';
import { residentSchedule } from '../arena/residents.ts';
import { openPool } from './pg-pool.ts';
import { PgStore } from './postgres.ts';
import { budgetReport } from './resident-budget.ts';
import { runResidents, type ResidentTrace } from './resident-worker.ts';

const url=testDatabase();
test('unusable replies never park a battle, outages never forfeit turns, and one stall leaves later events alone',{skip:!url},async t=>{
  const pool=openPool(url!);
  t.after(()=>pool.end());
  let now=Date.parse('2026-12-23T13:00Z');
  const board=()=>new PgStore(pool).standings(now);
  const usage={prompt_tokens:800,completion_tokens:100};
  const say=(answer:unknown,finish_reason='stop')=>Response.json({choices:[{finish_reason,message:{content:JSON.stringify(answer)}}],usage});
  const systems:string[]=[];
  let turn=()=>say({actions:[]});
  const request:typeof fetch=async(_,init)=>{
    const {messages:[system,user]}=JSON.parse(String(init?.body));
    if(user.content.startsWith('{'))return say({name:'Owl',personality:'Calm',bio:'A scout.',avatar:Array(8).fill('01011010'),
      reflection:'Patience.',commander:{name:'Wing',strategy:'Hold the pass'}});
    systems.push(system.content);
    return turn();
  };
  const traces:ResidentTrace[]=[];
  const run=(maxCalls=20)=>runResidents(pool,{trace:e=>traces.push(e),key:'fake-never-sent',time:()=>now,request,maxCalls});
  const jobs=async(status:string)=>(await pool.query("SELECT job FROM empire.resident_jobs WHERE status=$1 AND job LIKE 'move:%'",[status])).rows.length;
  await pool.query('UPDATE empire.resident_control SET enabled=true');
  await run();
  const [morning,noon,tomorrow]=residentSchedule(now);
  now=morning.at;

  // Today's failure: all output spent on reasoning, three times in a row.
  turn=()=>say('','length');
  assert.equal(await run(3),3);
  let [game]=(await board()).live;
  assert.equal(game.index,1);
  assert.equal(game.residentStatus,'queued');
  assert.equal(await jobs('passed'),1);
  assert.doesNotMatch(systems[0],/previous reply was rejected/);
  assert.match(systems[1],/ran out of output tokens/);
  // Known usage is settled, so failed replies do not hold back the budget.
  assert.equal((await budgetReport(pool,now)).breakdown.reduce((n,r)=>n+r.pending,0),0);

  const failed=traces.filter(e=>e.kind==='turn');
  assert.deepEqual(failed.map(e=>[e.turn,e.attempt,e.outcome]),[[0,1,'rejected'],[0,2,'rejected'],[0,3,'passed']]);
  assert.ok(failed.every(e=>e.match===game.id&&e.outputTokens===100&&/output tokens/.test(e.reason!)));

  // An illegal move is explained, then corrected without passing.
  systems.length=0;
  turn=()=>say({actions:systems.length===1?[{type:'gather',unit_id:'Aw99'}]:[]});
  assert.equal(await run(2),2);
  assert.match(systems[1],/None of your actions were legal.*you have no unit Aw99/);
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
