import { budgetDay } from "./resident-budget.ts";
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { FIELD_IDS } from '../arena/match.ts';
import { ROUNDS, START_RATING, matchExpired, type MatchSummary } from '../arena/league.ts';
import { MAX_GAMES, residents, type Resident, type ResidentProfile } from '../arena/residents.ts';
import { findEntry, findMember, identity, type Member } from './rankings.ts';
import { hash } from './rooms.ts';
import { transaction } from './pg-pool.ts';
import { insertMatch, saveMember, selectRegistry } from './pg-registry.ts';
import type { Profile } from './resident-model.ts';

type Persona=Pick<ResidentProfile,'name'|'bio'|'avatar'|'personality'|'active'|'reflections'>;
type PrivateRoster={persona:Persona; strategies:Record<string,string>; preferred:string};
const initial=()=>({rating:START_RATING,wins:0,draws:0,losses:0,practice:{wins:0,draws:0,losses:0}});
const involved=(game:MatchSummary,id:string)=>Object.values(game.agents).some(a=>a.id===id);

/** What a player knows when it reviews its play. Includes its own private strategies. */
export async function profileContext(pool:Pool,handle:Resident){
  const {rows:[r]}=await pool.query<PrivateRoster>('SELECT persona,strategies,preferred FROM empire.residents WHERE handle=$1',[handle]);
  const model=residents[handle];
  if(!r)return {create:true,active:[],context:{model}};
  const league=await selectRegistry(pool,{handles:[handle],account:true});
  const player=findMember(league,handle);
  const active=r.persona.active.map(id=>{
    const {name,wins,losses,draws}=findEntry(player,id).data;
    return {id,name,wins,losses,draws,strategy:r.strategies[id],busy:league.active.some(g=>involved(g,id))};
  });
  const results=player.results?.map(({id,options,agents,winner,scores,reason,round})=>({id,options,agents,winner,scores,reason,round}));
  return {create:false,active,context:{model,profile:r.persona,active,results}};
}

export async function updateRoster(pool:Pool,handle:Resident,output:Profile,now:number,job:string){
  return transaction(pool,async db=>{
    // A repeated or late session must not change the roster twice.
    const {rowCount}=await db.query("UPDATE empire.resident_jobs SET status='done',updated_at=$2 WHERE job=$1 AND status<>'done'",[job,now]);
    if(!rowCount)return false;
    const league=await selectRegistry(db,{handles:[handle],account:true});
    const before=league.members.find(m=>m.owner.handle===handle);
    const {rows:[old]}=await db.query<PrivateRoster>('SELECT persona,strategies,preferred FROM empire.residents WHERE handle=$1',[handle]);
    if(Boolean(old)!==Boolean(before)||before?.agentHash||before?.tokenHash)throw new Error('Reserved handle conflict.');
    const member:Member=before?structuredClone(before):{owner:{handle,...initial()},entries:[]};
    const {name,avatar,bio,personality,reflection,commander,preferredId}=output;
    const strategies=old?.strategies??{};
    let preferred=preferredId??old?.preferred;
    if(commander){
      const {retireId,strategy}=commander;
      if(retireId){
        if(!Object.hasOwn(strategies,retireId)||league.active.some(g=>involved(g,retireId)))throw new Error('Commander unavailable for retirement.');
        const entry=findEntry(member,retireId);
        entry.prompt=strategies[retireId];
        entry.data.published=true;
        delete strategies[retireId];
      }
      if(Object.keys(strategies).length>=3)throw new Error('Retire a commander first.');
      const revision=member.entries.filter(e=>e.data.name.toLowerCase()===commander.name.toLowerCase()).length+1;
      preferred=randomBytes(10).toString('hex');
      strategies[preferred]=strategy;
      member.entries.push({fingerprint:hash(strategy),data:{...initial(),handle,id:preferred,runner:'resident',model:residents[handle],
        harness:'libfx',name:commander.name,revision,published:false}});
    }
    if(!preferred||!Object.hasOwn(strategies,preferred))throw new Error('Missing active commander.');
    const persona:Persona={name,bio,avatar,personality,active:Object.keys(strategies),
      reflections:[{at:now,text:reflection},...old?.persona.reflections??[]].slice(0,8)};
    await saveMember(db,member,before);
    await db.query(`INSERT INTO empire.residents(handle,persona,strategies,preferred) VALUES ($1,$2,$3,$4)
      ON CONFLICT(handle) DO UPDATE SET persona=$2,strategies=$3,preferred=$4`,[handle,persona,strategies,preferred]);
    return true;
  });
}

// Only scheduler-owned handles enter here. Never search tickets or invite a human.
export async function scheduleGame(pool:Pool,event:{at:number;a:Resident;b:Resident},now:number){
  const {at,a,b}=event;
  const id=hash('resident-event:'+at).slice(0,20);
  return transaction(pool,async db=>{
    // The worker offers each event for 15 minutes. A skip can still turn into
    // a match in that time, but a started match is never created twice.
    const slot=await db.query(`INSERT INTO empire.resident_jobs(job,status,updated_at) VALUES ($1,'skipped',$2)
      ON CONFLICT(job) DO UPDATE SET updated_at=$2 WHERE resident_jobs.status='skipped'`,['event:'+at,now]);
    if(!slot.rowCount)return;
    const funded=await db.query(`SELECT 1 FROM empire.resident_control WHERE enabled AND daily_cap>
      (SELECT coalesce(sum(counted_usd),0) FROM empire.resident_budget WHERE budget_day=$1)`,[budgetDay(now)]);
    if(!funded.rowCount)return;
    const r=await selectRegistry(db,{handles:[a,b],account:true});
    const pair=[a,b].map(h=>r.members.find(m=>m.owner.handle===h));
    const active=r.active.filter(m=>!matchExpired(m,now));
    // One unfinished battle must not cancel later events. Two is a backlog.
    if(pair.some(m=>{
      if(!m?.resident?.enabled)return true;
      const games=active.filter(g=>Object.values(g.agents).some(x=>x.handle===m.owner.handle));
      return games.length>=MAX_GAMES||games.filter(g=>g.resident==='scheduled').length>=2;
    }))return;
    const [A,B]=pair.map(m=>identity(findEntry(m!,m!.resident!.preferred).data));
    if(A.runner!=='resident'||B.runner!=='resident')throw new Error('Invalid resident pairing.');
    const field=FIELD_IDS[Math.floor(at/86400000/3)%FIELD_IDS.length];
    await insertMatch(db,{id,ranked:true,resident:'scheduled',residentStatus:'queued',agents:{A,B},options:{field,rounds:ROUNDS},
      started:now,updated:now,index:0,round:1,next:'A',winner:null});
    await db.query("UPDATE empire.resident_jobs SET status='done' WHERE job=$1",['event:'+at]);
    return id;
  });
}
