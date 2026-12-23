import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { easternTime, isResident, residentSchedule, residents, type Resident } from '../arena/residents.ts';
import type { MatchSummary } from '../arena/league.ts';
import { activeSide, advance, position } from '../arena/match.ts';
import type { Action } from '../sim.ts';
import { canSideAct, createGame, residentProgress, summary, type Game } from './league.ts';
import { PgStore, residentWorker } from './postgres.ts';
import { budgetDay, reserve, settle } from './resident-budget.ts';
import { bounds, residentCall, ResidentError, type ResidentTask } from './resident-model.ts';
import { profileTask, scheduleGame, updateRoster } from './resident-roster.ts';
import { hash } from './rooms.ts';
import { endFormerGames } from './legacy-minimax.ts';

type Work={job:string;handle:Resident;match?:MatchSummary};
const handles=Object.keys(residents) as Resident[];
const minute=60000;

// A match row is the durable queue. A human's committed move makes the next
// official turn eligible without a second write or an open spectator tab.
async function nextWork(pool:Pool,now:number):Promise<Work|undefined>{
  const {hour,day}=easternTime(now);
  const {rows:players}=await pool.query('SELECT handle FROM empire.residents');
  const present=new Set(players.map(p=>p.handle));
  const work:Work[]=[];
  for(const handle of handles)if(!present.has(handle))work.push({job:`create:${handle}`,handle});
  const {rows}=await pool.query<{summary:MatchSummary}>(`SELECT summary FROM empire.matches
    WHERE NOT finished AND summary->>'resident' IS NOT NULL AND summary->'agents'->(summary->>'next')->>'runner'='resident'
    ORDER BY updated_at + CASE WHEN summary->>'resident'='scheduled' THEN 60000 ELSE 0 END,id`);
  for(const {summary:match} of rows){
    const handle=match.agents[match.next!].handle;
    if(isResident(handle))work.push({job:`move:${match.id}:${match.index}`,handle,match});
  }
  if(hour===11||hour===17)for(const handle of handles)if(present.has(handle))
    work.push({job:`review:${day}:${hour}:${handle}`,handle});
  if(!work.length)return;
  const {rows:jobs}=await pool.query('SELECT * FROM empire.resident_jobs WHERE job=ANY($1::text[])',[work.map(w=>w.job)]);
  return work.find(w=>{
    const saved=jobs.find(j=>j.job===w.job);
    if(!saved)return true;
    if(saved.status==='done')return false;
    // A match never waits for tomorrow because of failed attempts.
    if(saved.status==='budget'||(!w.match&&saved.attempts>=3))return budgetDay(+saved.updated_at)!==budgetDay(now);
    return +saved.retry_at<=now;
  });
}

async function prepare(pool:Pool,work:Work):Promise<{task:ResidentTask;game?:Game;version?:string}>{
  const {match,handle}=work;
  if(!match)return {task:await profileTask(pool,handle)};
  const seat=match.next!, commander=match.agents[seat];
  const {rows:[row]}=await pool.query(`SELECT m.state,m.version,r.strategies->>$2 AS strategy
    FROM empire.matches m JOIN empire.residents r ON r.handle=$3
    WHERE m.id=$1 AND NOT finished AND (m.summary->>'index')::int=$4`,[match.id,commander.id,handle,match.index]);
  if(!row||commander.model!==residents[handle])throw new Error('Match changed.');
  const game:Game=row.state??createGame(await new PgStore(pool).readRegistry({match:match.id}),match.id);
  if(game.seats[seat]?.fingerprint!==hash(row.strategy)||game.battle.turns.length!==match.index||activeSide(match.index)!==seat)
    throw new Error('Strategy or position changed.');
  return {game,version:row.version,task:{kind:'turn',strategy:row.strategy,pos:position(game.battle,seat)}};
}

async function blocked(pool:Pool,work:Work,now:number,status:'budget'|'retry',delay=0){
  // Only a hint. Do not bump the version or last-move time, and never roll
  // back a concurrent concession, tactical order or completed turn.
  const {job,match}=work;
  await pool.query(`UPDATE empire.resident_jobs SET status=$2,updated_at=$3,retry_at=$3::bigint+$4::bigint WHERE job=$1`,[job,status,now,delay]);
  if(match)await pool.query(`UPDATE empire.matches SET summary=jsonb_set(summary,'{residentStatus}',to_jsonb($3::text)),
    state=jsonb_set(state,'{match,residentStatus}',to_jsonb($3::text))
    WHERE id=$1 AND NOT finished AND (summary->>'index')::int=$2`,[match.id,match.index,status]);
}

async function play(pool:Pool,job:string,game:Game,version:string|undefined,actions:Action[],now:number,status:'done'|'passed'){
  advance(game.battle,{ordered:false,actions});
  while(!game.battle.game.winner&&!canSideAct(game.battle.game,activeSide(game.battle.turns.length)))
    advance(game.battle,{ordered:false,actions:[]});
  game.updated=now;
  game.battle.game.events=game.battle.game.events.slice(-120);
  residentProgress(game,now);
  const committed=await new PgStore(pool).commitBattle(summary(game),game,version,residentWorker);
  if(!committed)throw new Error('Match changed.');
  await pool.query('UPDATE empire.resident_jobs SET status=$3,updated_at=$2 WHERE job=$1',[job,now,status]);
}

/** One line per model request, for private runtime logs. Never include the
 * strategy, prompt, raw reply or credentials. Reasons can name live units. */
export interface ResidentTrace {
  event:'resident-turn'; job:string; match?:string; turn?:number; player:string; model:string; kind:string; attempt:number;
  outcome:'ok'|'rejected'|'passed'|'provider'|'budget'|'error'; reason?:string; ms:number;
  inputTokens?:number; outputTokens?:number; actions?:number;
}
export interface WorkerOptions {trace?:(entry:ResidentTrace)=>void; key:string; request?:typeof fetch; time?:()=>number; maxCalls?:number}
export async function runResidents(pool:Pool,opts:WorkerOptions){
  if(!opts.key.trim())throw new Error('Missing Gateway key.');
  const clock=opts.time??Date.now, start=clock(), lease=randomUUID();
  // Short durable lease, never hold an open transaction across inference.
  const acquired=await pool.query(`UPDATE empire.resident_control SET lease=$1,lease_until=$2
    WHERE enabled AND lease_until<=$3`,[lease,start+120000,start]);
  if(!acquired.rowCount)return 0;
  let calls=0;
  // Why a reply was rejected, for an immediate retry in this batch only.
  const feedback=new Map<string,string>();
  try{
    // Keep slots and retirement available even when an absent challenger
    // never requests another game. Official turns have no such deadline.
    await pool.query(`UPDATE empire.matches SET finished=true,counted=false,
      summary=(summary-'next'-'residentStatus') || '{"winner":"draw","counted":false,"reason":"Battle cancelled after 7 days."}'::jsonb,
      replay_until=$1::bigint+86400000 WHERE NOT finished AND summary->>'residentStatus'='opponent'
      AND coalesce((summary->>'expiresAt')::bigint,(summary->>'started')::bigint+604800000)<=$1`,[start]);
    await endFormerGames(pool,handles,start);
    const [event]=residentSchedule(start-15*minute);
    if(event.at<=start)await scheduleGame(pool,event,start);
    for(let i=0;i<(opts.maxCalls??20)&&clock()-start<50000;i++){
      const now=clock();
      const work=await nextWork(pool,now);
      if(!work)break;
      const {job,handle,match}=work,model=residents[handle];
      const {rows:[control]}=await pool.query('SELECT daily_cap FROM empire.resident_control WHERE enabled AND lease=$1 AND lease_until>$2',[lease,now+30000]);
      if(!control)break;
      const prev=await pool.query('SELECT updated_at,attempts FROM empire.resident_jobs WHERE job=$1',[job]);
      const last=prev.rows[0],attempts=last&&budgetDay(+last.updated_at)===budgetDay(now)?last.attempts+1:1;
      await pool.query(`INSERT INTO empire.resident_jobs(job,status,attempts,retry_at,updated_at) VALUES ($1,'running',$2,$3,$4)
        ON CONFLICT(job) DO UPDATE SET status='running',attempts=$2,retry_at=$3,updated_at=$4`,[job,attempts,now+120000,now]);
      const began=clock();
      const trace=(outcome:ResidentTrace['outcome'],extra:Partial<ResidentTrace>={})=>opts.trace?.({event:'resident-turn',job,
        match:match?.id,turn:match?.index,player:handle,model,kind:match?'turn':job.split(':')[0],attempt:attempts,outcome,ms:clock()-began,...extra});
      let ready:Awaited<ReturnType<typeof prepare>>|undefined, hold:string|null=null;
      try{
        ready=await prepare(pool,work);
        const {task,game,version}=ready;
        task.feedback=feedback.get(job);
        hold=await reserve(pool,{model,kind:task.kind,matchId:match?.id,...bounds(task),cap:Number(control.daily_cap),now:clock()});
        if(!hold){await blocked(pool,work,now,'budget');trace('budget');continue;}
        calls++;
        const {result,usage}=await residentCall(task,model,opts.key,opts.request??fetch);
        await settle(pool,hold,usage);
        if(result.kind==='profile')await updateRoster(pool,handle,result,clock(),job);
        else if(game)await play(pool,job,game,version,result.actions,clock(),'done');
        trace('ok',{inputTokens:usage.inputTokens,outputTokens:usage.outputTokens,...(result.kind==='turn'&&{actions:result.actions.length})});
      }catch(error){
        // Unknown provider outcomes retain their full hold. Do not log prompts.
        const reply=error instanceof ResidentError&&error.fault==='reply'?error:undefined;
        const detail={reason:reply?.feedback??(error instanceof ResidentError?error.detail:error instanceof Error?error.message.slice(0,200):undefined),
          inputTokens:reply?.usage?.inputTokens,outputTokens:reply?.usage?.outputTokens};
        try{
          if(reply?.usage&&hold)await settle(pool,hold,reply.usage);
          if(reply&&attempts>=3&&ready?.game){
            // Three unusable replies: pass this turn so the battle goes on.
            await play(pool,job,ready.game,ready.version,[],clock(),'passed');
            trace('passed',detail);
            continue;
          }
        }catch{ /* The turn changed or storage failed. Leave it for a retry. */ }
        trace(reply?'rejected':error instanceof ResidentError?'provider':'error',detail);
        if(reply?.feedback)feedback.set(job,reply.feedback);
        await blocked(pool,work,clock(),'retry',reply?0:minute*Math.min(attempts,10));
      }
    }
    return calls;
  }finally{
    await pool.query('UPDATE empire.resident_control SET lease=NULL,lease_until=0 WHERE lease=$1',[lease]);
  }
}
