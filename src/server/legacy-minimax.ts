import type { Pool, PoolClient } from 'pg';
import { BATTLE_ID, REPLAY_LIFETIME } from '../arena/league.ts';
import { createGame, summary, type Game } from './league.ts';
import { transaction } from './pg-pool.ts';
import { selectRegistry } from './pg-registry.ts';

// The operator must name a reviewed match and its exact version. Never cancel
// a newer move, a generation in flight, or a game played by two local agents.
const stale=`NOT finished AND summary->'options'->>'rounds'='15'
  AND (summary->'agents'->'A'->>'runner'='minimax' OR summary->'agents'->'B'->>'runner'='minimax')
  AND updated_at <= $1::bigint - 86400000 AND coalesce((state->'pending'->>'until')::bigint,0)<=$1`;
export async function legacyGames(pool:Pool,now:number){
  return (await pool.query(`SELECT id,version,azure,ember,updated_at,summary->>'index' AS turn
    FROM empire.matches WHERE ${stale} ORDER BY updated_at`,[now])).rows;
}
export async function cancelLegacy(pool:Pool,ref:string,now:number){
  const [id,version]=ref.split(':');
  if(!BATTLE_ID.test(id)||!/^\d+$/.test(version)||ref!==`${id}:${version}`)throw new Error('Supply a match ID and version.');
  return transaction(pool,async db=>{
    const {rows:[row]}=await db.query(`SELECT state FROM empire.matches WHERE ${stale} AND id=$2 AND version=$3 FOR UPDATE`,[now,id,version]);
    if(!row)throw new Error('No matching stale battle.');
    await noContest(db,id,row.state,now,'Abandoned 15-round MiniMax battle. No contest.');
  });
}
// The caller holds the row lock. Neither side's record or rating changes.
async function noContest(db:PoolClient,id:string,state:Game|null,now:number,reason:string){
  const g=state??createGame(await selectRegistry(db,{match:id}),id);
  g.withdrawn=true;
  g.settled=true;
  g.updated=now;
  g.battle.game.winner='draw';
  g.battle.game.winReason=reason;
  delete g.pending;
  delete g.directives;
  delete g.seats.A.sealed;
  if(g.seats.B)delete g.seats.B.sealed;
  await db.query(`UPDATE empire.matches SET state=$2,summary=$3,updated_at=$4,replay_until=$5,
    finished=true,counted=false,version=version+1 WHERE id=$1`,[id,g,summary(g),now,now+REPLAY_LIFETIME]);
}
/** Nobody will play the next turn of a player who left the official league. */
export async function endFormerGames(pool:Pool,handles:string[],now:number){
  const left=`NOT finished AND EXISTS (SELECT 1 FROM jsonb_each(summary->'agents') a
    WHERE a.value->>'runner'='resident' AND NOT a.value->>'handle'=ANY($1::text[]))`;
  const {rows}=await pool.query(`SELECT id FROM empire.matches WHERE ${left}`,[handles]);
  for(const {id} of rows)await transaction(pool,async db=>{
    const {rows:[row]}=await db.query(`SELECT state FROM empire.matches WHERE ${left} AND id=$2 FOR UPDATE`,[handles,id]);
    if(row)await noContest(db,id,row.state,now,'An official player left the league. No contest.');
  });
}
