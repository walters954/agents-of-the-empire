import { isDeepStrictEqual } from "node:util";
import { list } from "@vercel/blob";
import type { Pool, PoolClient } from "pg";
import { REPLAY_LIFETIME, type MatchSummary } from "../arena/league.ts";
import { hash } from "./rooms.ts";
import { blobStore, type Entry, type Store } from "./store.ts";
import type { Game } from "./league.ts";
import type { Registry } from "./rankings.ts";
import { insightsSchema, importInsights } from "./pg-insights.ts";
import { insertMatch, saveMember, saveTicket, selectRegistry } from "./pg-registry.ts";
import { gameSchema } from "./pg-schema.ts";

const standingsPath="league/v1/standings.json";
export type Source=Map<string,unknown>;

// Take a read-only copy before opening the SQL transaction. The source
// files are deliberately left untouched for cutover checks and recovery.
export async function loadBlobs():Promise<Source>{
  const data:Source=new Map();
  for(const prefix of ["league/v1/","arena/v1/rooms/"]){
    let cursor:string|undefined;
    do{
      const page=await list({prefix,cursor,limit:100});
      const names=page.blobs.map(b=>b.pathname).filter(name=>
        /^(?:league\/v1\/(?:standings|traffic|allowance|feedback|(?:games|challenges)\/[a-f0-9]{20})|arena\/v1\/rooms\/[A-HJ-NP-Z2-9]{8})\.json$/.test(name));
      for(let i=0;i<names.length;i+=6){
        await Promise.all(names.slice(i,i+6).map(async name=>{
          const row=await blobStore.read(name,false);
          if(row)data.set(name,row.value);
        }));
      }
      cursor=page.hasMore?page.cursor:undefined;
    }while(cursor);
  }
  // The standings file is authoritative, even if it was created while listing.
  const row=await blobStore.read(standingsPath,false);
  if(row)data.set(standingsPath,row.value);
  return data;
}
const checksum=(data:Source)=>hash(JSON.stringify([...data].sort(([a],[b])=>a.localeCompare(b))));
export async function sameLegacySource(pool:Pool,data:Source){
  const {rows}=await pool.query("SELECT source_digest FROM empire.schema_versions WHERE version=1");
  return rows[0]?.source_digest===checksum(data);
}

async function seed(db:PoolClient,data:Source){
  const registry=data.get(standingsPath) as Registry|undefined;
  const members=registry?.members??[];
  const now=Date.now();
  const existing=await db.query(`SELECT 1 WHERE EXISTS(SELECT FROM empire.players)
    OR EXISTS(SELECT FROM empire.matches) OR EXISTS(SELECT FROM empire.private_rooms)
    OR EXISTS(SELECT FROM empire.webauthn_challenges)`);
  if(existing.rowCount)throw new Error("Import needs a new schema.");
  for(const member of members)await saveMember(db,member);
  // A ticket can reference a player created later in the same snapshot.
  for(const member of members)await saveTicket(db,member);

  const games=new Map<string,MatchSummary>();
  for(const m of members)for(const result of m.results||[])games.set(result.id,result);
  for(const result of registry?.recent||[])games.set(result.id,result);
  for(const active of registry?.active||[])games.set(active.id,active);
  for(const match of games.values()){
    const source=data.get(`league/v1/games/${match.id}.json`) as Game|undefined;
    const until=match.winner?match.updated+REPLAY_LIFETIME:undefined;
    if(!match.winner && match.index>0 && !source)throw new Error("Missing active game.");
    if(source&&(source.match.id!==match.id||source.battle.turns.length!==match.index||
        source.battle.game.winner!==match.winner))throw new Error("Inconsistent game snapshot.");
    const state=until&&until<=now?undefined:source;
    await insertMatch(db,match,state&&match.winner?{...state,settled:true}:state,state?until:undefined);
  }
  for(const [name,state] of data){
    const challenge=/^league\/v1\/challenges\/([a-f0-9]{20})\.json$/.exec(name);
    const room=/^arena\/v1\/rooms\/([A-HJ-NP-Z2-9]{8})\.json$/.exec(name);
    if(!challenge&&!room)continue;
    const expiry=Number(challenge?(state as {until:number}).until:(state as {expires:number}).expires);
    if(expiry>now)await db.query(`INSERT INTO empire.${challenge?"webauthn_challenges":"private_rooms"}
      (id,state,expires_at) VALUES($1,$2,$3)`,[(challenge??room)![1],state,expiry]);
  }
  const legacy:Store={
    async read<T>(name:string):Promise<Entry<T>|null>{
      return data.has(name)?{etag:"snapshot",value:data.get(name) as T}:null;
    },
    async save(){throw new Error("Read only.");},
  };
  await importInsights(db,legacy);
  // Compare the stored fields, including existing logins and passkeys, in
  // memory. Neither source nor destination credential material goes to logs.
  for(const member of members){
    const r=await selectRegistry(db,{handles:[member.owner.handle],withSavedPrompts:true});
    const current=r.members[0];
    for(const k of ["owner","tokenHash","agentHash","passkey","claim","pair","waiting","entries"] as const)
      if(!isDeepStrictEqual(current?.[k],member[k]))throw new Error("Migrated account verification failed.");
    const sessions=(m:typeof member)=>[...(m.sessions||[])].sort((a,b)=>a.digest.localeCompare(b.digest));
    if(!isDeepStrictEqual(sessions(current),sessions(member)))throw new Error("Session verification failed.");
  }
}

export async function migrate(pool:Pool,data?:Source,dryRun=false){
  const db=await pool.connect();
  try{
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(230437,1)");
    await db.query(gameSchema);
    await db.query(insightsSchema);
    const row=await db.query("SELECT version FROM empire.schema_versions WHERE version=1");
    if(!row.rowCount){
      if(data)await seed(db,data);
      await db.query("INSERT INTO empire.schema_versions(version,source_digest) VALUES(1,$1)",[data?checksum(data):null]);
    }
    const upgrade=await db.query("INSERT INTO empire.schema_versions(version) VALUES(2),(3),(4) ON CONFLICT DO NOTHING");
    const counts=(await db.query(`SELECT (SELECT count(*)::int FROM empire.players) AS players,
      (SELECT count(*)::int FROM empire.commanders) AS commanders,
      (SELECT count(*)::int FROM empire.matches WHERE NOT finished) AS active,
      (SELECT count(*)::int FROM empire.matches WHERE finished) AS finished,
      (SELECT count(*)::int FROM empire.tickets) AS tickets,
      (SELECT count(*)::int FROM empire.private_rooms) AS rooms`)).rows[0];
    await db.query(dryRun?"ROLLBACK":"COMMIT");
    return {applied:!dryRun&&(!row.rowCount||!!upgrade.rowCount),dryRun,version:4,...counts};
  }catch(error){
    await db.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{db.release();}
}
