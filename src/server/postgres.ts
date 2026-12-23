import type { Pool } from "pg";
import { REPLAY_LIFETIME, type MatchSummary } from "../arena/league.ts";
import { ApiError, ROOM_LIFETIME } from "../arena/protocol.ts";
import type { Entry, Store } from "./store.ts";
import { applyResult, type Lookup, type Message, type Mutation } from "./rankings.ts";
import { PgInsights } from "./pg-insights.ts";
import { pgBattles, pgDirectory, pgPrompts, pgResult, pgStandings } from "./pg-public.ts";
import { persistChanges, selectRegistry } from "./pg-registry.ts";
import { transaction } from "./pg-pool.ts";

function target(path:string){
  const match=/^league\/v1\/games\/([a-f0-9]{20})\.json$/.exec(path);
  if(match)return {table:"matches",id:match[1]};
  const challenge=/^league\/v1\/challenges\/([a-f0-9]{20})\.json$/.exec(path);
  if(challenge)return {table:"webauthn_challenges",id:challenge[1]};
  const room=/^arena\/v1\/rooms\/([A-HJ-NP-Z2-9]{8})\.json$/.exec(path);
  if(room)return {table:"private_rooms",id:room[1]};
  throw new Error("Unknown game record.");
}

export const residentWorker=Symbol("internal resident move");

export class PgStore implements Store {
  readonly insights:PgInsights;
  readonly league=this;
  constructor(readonly pool:Pool){this.insights=new PgInsights(pool);}
  directory(d:Message){return pgDirectory(this.pool,d);}
  battles(d:Message){return pgBattles(this.pool,d);}
  result(id:string){return pgResult(this.pool,id);}
  prompts(d:Message){return pgPrompts(this.pool,d);}
  standings(now:number){return pgStandings(this.pool,now);}
  readRegistry(lookup:Lookup){return selectRegistry(this.pool,lookup);}
  changeRegistry<T>(lookup:Lookup,apply:Mutation<T>):Promise<T>{
    return transaction(this.pool,async db=>{
      const before=await selectRegistry(db,lookup);
      const after=structuredClone(before);
      const {result,save}=apply(after);
      if(save)await persistChanges(db,before,after);
      return result;
    });
  }

  // Every move checks the version seen by the caller. The public position,
  // private board and final player + commander ratings commit together. No
  // external model call is ever made inside the transaction or its retries.
  async commitBattle(match:MatchSummary,state:object,version:string|undefined,digest:string|typeof residentWorker){
    return transaction(this.pool,async db=>{
      const finished=!!match.winner;
      const before=finished&&match.counted ? await selectRegistry(db,{match:match.id}):undefined;
      const updated=await db.query(`
        UPDATE empire.matches AS m SET state=$3,summary=$4,updated_at=$5,finished=$6,counted=$7,
          version=version+1,replay_until=$8
        WHERE m.id=$1 AND m.version=$2 AND NOT finished AND (
          ($10::boolean AND m.summary->>'resident' IS NOT NULL AND
            m.summary->'agents'->(m.summary->>'next')->>'runner'='resident') OR EXISTS (
          SELECT 1 FROM empire.credentials WHERE digest=$9 AND handle IN (m.azure,m.ember)
            AND (expires_at IS NULL OR expires_at>$5)))`,
        [match.id,version??"0",finished?{...state,settled:true}:state,match,match.updated,finished,
          !!match.counted,finished?match.updated+REPLAY_LIFETIME:null,digest===residentWorker?null:digest,digest===residentWorker]);
      if(!updated.rowCount)return false;
      if(before){
        const after=structuredClone(before);
        if(!applyResult(after,match).save)throw new ApiError(409,"Check the final result on your player profile.");
        // The match has already been finalized above. Persist just the player
        // changes, not the expired-match cleanup used by matchmaking.
        await persistChanges(db,{...before,active:[]},after);
      }
      if(finished)await db.query(
        "UPDATE empire.matches SET state=NULL,replay_until=NULL WHERE replay_until<=$1",[match.updated]);
      return true;
    });
  }
  async read<T>(path:string):Promise<Entry<T>|null>{
    const {table,id}=target(path);
    const condition=table==="matches"?
      "state IS NOT NULL AND (replay_until IS NULL OR replay_until>$2)":"expires_at>$2";
    const res=await this.pool.query<Entry<T>>(
      `SELECT version::text AS etag,state AS value FROM empire.${table} WHERE id=$1 AND ${condition}`,[id,Date.now()]);
    return res.rows[0]??null;
  }
  async save(path:string,value:unknown,version?:string){
    const {table,id}=target(path);
    if(table==="matches"){
      // Internal updates that do not advance the match, e.g. a tactical
      // order or an inference lease. They must not change public activity.
      const result=await this.pool.query(`
        UPDATE empire.matches SET state=$2,version=version+1
        WHERE id=$1 AND version=$3 AND NOT finished`,[id,value,version??"0"]);
      return result.rowCount===1;
    }
    const now=Date.now();
    const expires=table==="private_rooms"?now+ROOM_LIFETIME:Number((value as {until:number}).until);
    if(version!==undefined){
      const res=await this.pool.query(`
        UPDATE empire.${table} SET state=$2,version=version+1,expires_at=$3
        WHERE id=$1 AND version=$4 AND expires_at>$5`,[id,value,expires,version,now]);
      return res.rowCount===1;
    }
    const res=await this.pool.query(`
      WITH cleanup AS (DELETE FROM empire.${table} WHERE expires_at<=$4 AND id<>$1)
      INSERT INTO empire.${table}(id,state,expires_at) VALUES($1,$2,$3)
      ON CONFLICT (id) DO UPDATE SET state=excluded.state,version=empire.${table}.version+1,expires_at=excluded.expires_at
      WHERE empire.${table}.expires_at<=$4`,[id,value,expires,now]);
    return res.rowCount===1;
  }
}
