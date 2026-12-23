import { budgetDay } from "./resident-budget.ts";
import { ApiError } from "../arena/protocol.ts";
import type { Pool, PoolClient } from "pg";
import { expiryReason, matchDeadline, REPLAY_LIFETIME, type MatchSummary } from "../arena/league.ts";
import type { Lookup, Member, Registry } from "./rankings.ts";

// Compose a small snapshot for the existing synchronous game rules. The
// primary set is indexed by a credential or the requested player/claim/game.
// For account views, add inbound invitations. For open matchmaking, add
// only the oldest eligible ticket other than the requesting player's.
export async function selectRegistry(db:Pool|PoolClient, lookup:Lookup):Promise<Registry>{
  const {handles=[],digest,otherDigest,claim,passkey,commander,match,queueAt,account=false}=lookup;
  const {rows}=await db.query<{snapshot:Registry}>(`
    WITH chosen AS MATERIALIZED (
      SELECT handle FROM empire.credentials WHERE digest IN ($1,$2)
      UNION SELECT handle FROM empire.players WHERE handle = ANY($3::text[])
      UNION SELECT handle FROM empire.players WHERE claim IS NOT NULL AND claim->>'id'=$4
      UNION SELECT handle FROM empire.players WHERE passkey IS NOT NULL AND passkey->>'id'=$5
      UNION SELECT handle FROM empire.commanders WHERE id=$6
      UNION SELECT azure FROM empire.matches WHERE id=$7
      UNION SELECT ember FROM empire.matches WHERE id=$7 AND ember IS NOT NULL
      -- A saved prompt has no second participant. Look up its author only
      -- by this match, without adding it to the author's games or history.
      UNION SELECT summary->'agents'->'B'->>'handle' FROM empire.matches
        WHERE id=$7 AND summary->>'promptBattle'='true'
    ), selection AS (
      SELECT handle FROM chosen
      UNION SELECT handle FROM empire.tickets WHERE $8::boolean AND against IN (SELECT handle FROM chosen)
      UNION (SELECT handle FROM empire.tickets WHERE against IS NULL AND expires_at>$9::bigint
             AND handle NOT IN (SELECT handle FROM empire.credentials WHERE digest=$1)
             ORDER BY expires_at,handle LIMIT 1)
    ), people AS (
      SELECT p.ordinal,jsonb_strip_nulls(jsonb_build_object(
        'resident',(SELECT jsonb_build_object('preferred',res.preferred,'active',res.persona->'active','enabled',ctl.enabled)
          FROM empire.residents res CROSS JOIN empire.resident_control ctl WHERE res.handle=p.handle),
        'owner',p.profile, 'claim',p.claim, 'pair',p.pair, 'passkey',p.passkey,
        'tokenHash',creds.owner,'agentHash',creds.agent,'sessions',creds.sessions,
        'waiting',CASE WHEN t.handle IS NOT NULL THEN jsonb_build_object(
          'id',t.id,'commander',t.commander,'against',coalesce(t.against,''),'map',t.field,'until',t.expires_at) END,
        'entries',coalesce(entries.all_entries,'[]'::jsonb)
      )) || jsonb_build_object('results',coalesce(history.results,'[]'::jsonb)) member
      FROM selection JOIN empire.players p USING(handle) LEFT JOIN empire.tickets t USING(handle)
      CROSS JOIN LATERAL (
        SELECT max(digest) FILTER (WHERE purpose='owner') AS owner,
          max(digest) FILTER (WHERE purpose='agent') AS agent,
          jsonb_agg(jsonb_build_object('digest',digest,'until',expires_at) ORDER BY expires_at)
            FILTER (WHERE purpose='session') AS sessions
        FROM empire.credentials WHERE handle=p.handle
      ) creds
      CROSS JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('data',data,'fingerprint',fingerprint,'prompt',prompt,
                         'sealedPrompt',CASE WHEN $10::boolean THEN sealed_prompt END,
                         'promptLocked',nullif(prompt_locked,false))
                         ORDER BY ordinal) all_entries
        FROM empire.commanders WHERE handle=p.handle
      ) entries
      CROSS JOIN LATERAL (
        SELECT jsonb_agg(past.summary ORDER BY past.updated_at DESC) results FROM (
          SELECT summary,updated_at FROM empire.matches
          WHERE ($8::boolean OR id=$7) AND finished AND counted AND (azure=p.handle OR ember=p.handle)
          ORDER BY updated_at DESC LIMIT 8
        ) past
      ) history
    ), ongoing AS (
      SELECT summary,updated_at FROM empire.matches
      WHERE NOT finished AND (id=$7 OR ($8::boolean AND
        (azure IN (SELECT handle FROM chosen) OR ember IN (SELECT handle FROM chosen))))
    ), completed AS (
      SELECT summary,updated_at FROM empire.matches WHERE $8::boolean AND finished AND counted
        AND (azure IN (SELECT handle FROM chosen) OR ember IN (SELECT handle FROM chosen))
      ORDER BY updated_at DESC LIMIT 40
    )
    SELECT jsonb_build_object(
      'members',coalesce((SELECT jsonb_agg(member ORDER BY ordinal) FROM people),'[]'::jsonb),
      'active',coalesce((SELECT jsonb_agg(summary ORDER BY updated_at DESC) FROM ongoing),'[]'::jsonb),
      'recent',coalesce((SELECT jsonb_agg(summary ORDER BY updated_at DESC) FROM completed),'[]'::jsonb)
    ) AS snapshot`,[digest,otherDigest,handles,claim,passkey,commander,match,account,queueAt,!!lookup.withSavedPrompts]);
  return rows[0].snapshot;
}

const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function keys(m:Member){
  return [
    ...(m.tokenHash?[{purpose:"owner",digest:m.tokenHash}]:[]),
    ...(m.agentHash?[{purpose:"agent",digest:m.agentHash}]:[]),
    ...(m.sessions||[]).map(s=>({purpose:"session",digest:s.digest,expires_at:s.until})),
  ];
}

// Apply just the rows the rules changed. The enclosing serializable
// transaction protects a claim, registration or invitation across tables.
export async function saveMember(db:PoolClient,m:Member,before?:Member){
  const handle=m.owner.handle;
  const profile=(member:Member)=>[member.owner,member.claim,member.pair,member.passkey];
  if(!before){
    await db.query("INSERT INTO empire.players(handle,profile,claim,pair,passkey) VALUES($1,$2,$3,$4,$5)",
      [handle,...profile(m)]);
  }else if(!equal(profile(m),profile(before))){
    await db.query("UPDATE empire.players SET profile=$2,claim=$3,pair=$4,passkey=$5 WHERE handle=$1",
      [handle,...profile(m)]);
  }
  const credentials=keys(m);
  if(!before||!equal(keys(before),credentials)){
    if(before)await db.query("DELETE FROM empire.credentials WHERE handle=$1",[handle]);
    if(credentials.length)await db.query(`
      INSERT INTO empire.credentials(handle,digest,purpose,expires_at)
      SELECT $1,digest,purpose,expires_at FROM jsonb_to_recordset($2::jsonb)
        AS c(digest text,purpose text,expires_at bigint)`,[handle,JSON.stringify(credentials)]);
  }
  for(const e of m.entries){
    const prev=before?.entries.find(p=>p.data.id===e.data.id);
    if(!prev){
      await db.query("INSERT INTO empire.commanders(id,handle,data,fingerprint,prompt,sealed_prompt,prompt_locked) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [e.data.id,handle,e.data,e.fingerprint,e.prompt,e.sealedPrompt,!!e.promptLocked]);
    }else if(!equal(prev,e)){
      // A rating or visibility change never needs to load, rewrite or
      // erase the separately encrypted strategy.
      if(prev.sealedPrompt!==e.sealedPrompt || prev.promptLocked!==e.promptLocked) {
        await db.query("UPDATE empire.commanders SET data=$3,prompt=$4,sealed_prompt=$5,prompt_locked=$6 WHERE id=$1 AND handle=$2",
          [e.data.id,handle,e.data,e.prompt,e.sealedPrompt,!!e.promptLocked]);
      } else {
        await db.query("UPDATE empire.commanders SET data=$3,prompt=$4 WHERE id=$1 AND handle=$2",
          [e.data.id,handle,e.data,e.prompt]);
      }
    }
  }
}
export async function saveTicket(db:PoolClient,m:Member,before?:Member){
  const t=m.waiting,handle=m.owner.handle;
  if(equal(t,before?.waiting))return;
  if(!t)await db.query("DELETE FROM empire.tickets WHERE handle=$1",[handle]);
  else await db.query(`
    INSERT INTO empire.tickets(handle,id,commander,against,expires_at,field) VALUES($1,$2,$3,$4,$5,$6)
    ON CONFLICT (handle) DO UPDATE SET id=excluded.id,commander=excluded.commander,
      against=excluded.against,expires_at=excluded.expires_at,field=excluded.field`,[handle,t.id,t.commander,t.against||null,t.until,t.map??null]);
}
export async function insertMatch(db:PoolClient,m:MatchSummary,state?:unknown,replayUntil?:number){
  await db.query(`
    INSERT INTO empire.matches(id,azure,ember,summary,updated_at,finished,counted,state,version,replay_until)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[m.id,m.agents.A.handle,m.promptBattle?null:m.agents.B.handle||null,
    m,m.updated,!!m.winner,!!m.counted,state,state?1:0,replayUntil]);
}
export async function persistChanges(db:PoolClient,before:Registry,after:Registry){
  const changes=after.members.map(m=>({m,prev:before.members.find(b=>b.owner.handle===m.owner.handle)}))
    .filter(({m,prev})=>!equal(m,prev));
  for(const {m,prev} of changes)await saveMember(db,m,prev);
  for(const {m,prev} of changes)await saveTicket(db,m,prev);
  for(const prev of before.active){
    if(!after.active.some(m=>m.id===prev.id)){
      const cancelled:MatchSummary={...prev,winner:"draw",counted:false,next:undefined,reason:expiryReason(prev)};
      await db.query(
        "UPDATE empire.matches SET finished=true,counted=false,summary=$2,replay_until=coalesce(replay_until,$3) WHERE id=$1 AND NOT finished",
        [prev.id,cancelled,matchDeadline(prev)+REPLAY_LIFETIME]);
    }
  }
  for(const match of after.active){
    const prev=before.active.find(p=>p.id===match.id);
    if(!prev){
      await insertMatch(db,match);
      if(match.resident==="challenge"){
        const {A,B}=match.agents;
        const claimed=await db.query(`INSERT INTO empire.resident_challenges(handle,day,match_id)
          VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,[A.runner==="resident"?B.handle:A.handle,budgetDay(match.started),match.id]);
        if(!claimed.rowCount)throw new ApiError(429,"One official challenge per player per day. Resets at 8 AM Eastern.");
      }
    }
    else if(!equal(prev,match))await db.query(
      "UPDATE empire.matches SET summary=$2,updated_at=$3 WHERE id=$1 AND NOT finished",
      [match.id,match,match.updated]);
  }
}
