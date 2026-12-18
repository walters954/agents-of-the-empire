import assert from "node:assert/strict";
import test from "node:test";
import { testDatabase } from "../../test/database-guard.ts";
import { newToken } from "../arena/protocol.ts";
import { createApi } from "./api.ts";
import { createLeague } from "./league.ts";
import { migrate, sameLegacySource, type Source } from "./migrate.ts";
import { databaseUrl, openPool } from "./pg-pool.ts";
import { PgStore } from "./postgres.ts";
import { hash } from "./rooms.ts";
import { LocalStore, type Store } from "./store.ts";

test("the Neon integration and direct exports select the right kind of URL",()=>{
  const env={DATABASE_URL:"pooled",DATABASE_URL_UNPOOLED:"direct"};
  assert.equal(databaseUrl(env),"pooled");
  assert.equal(databaseUrl(env,true),"direct");
  assert.equal(databaseUrl({...env,NEON_DATABASE_URL:"integration-pool"}),"integration-pool");
  assert.equal(databaseUrl({...env,NEON_DATABASE_URL_UNPOOLED:"integration-direct"},true),"integration-direct");
  assert.equal(databaseUrl({DATABASE_URL:"pooled"},true),undefined);
});

const url=testDatabase();
test("Postgres migration preserves access, private rooms, invitations, games and login handoffs without replacing newer data",{
  skip:!url,
},async t=>{
  const pool=openPool(url!);
  t.after(()=>pool.end());
  const data:Source=new Map();
  const files=new LocalStore();
  const legacy:Store={
    read:files.read.bind(files),
    async save(k,v,etag,life){
      if(!await files.save(k,v,etag,life))return false;
      data.set(k,JSON.parse(JSON.stringify(v)));
      return true;
    },
  };
  const make=(store:Store)=>{
    const service=createLeague(store,()=>{throw new Error("Unexpected provider call.");});
    const rooms=createApi(store);
    return async (key:string,data:object,endpoint="league",status=200)=>{
      const req=new Request("https://game.test/api/"+endpoint,{method:"POST",body:JSON.stringify(data),
        headers:{authorization:"Bearer "+key,"content-type":"application/json"}});
      const r=await (endpoint==="arena"?rooms:service)(req,"test");
      assert.equal(r.status,status);
      return r.json();
    };
  };
  const from=make(legacy);
  const a="emp_"+newToken(), b="emp_"+newToken(), owner="emp_"+newToken(), roomKey=newToken();
  const registration={op:"register",signup:true,name:"Sparrow",fingerprint:hash("keep it private")};
  const first=await from(a,{...registration,handle:"red"},"agent");
  const second=await from(b,{...registration,handle:"blue"},"agent");
  const claim=await from(owner,{op:"claim",handle:"red",id:first.privateClaim.url.slice(-20),
    code:first.privateClaim.code,keepAgent:true});
  assert.equal(claim.access,"owner");
  await from(a,{op:"feedback",ease:4,topic:"setup",phase:"setup",commanderId:first.commanderId},"agent");
  const match=await from(a,{op:"start",mode:"practice",name:"Practice",fingerprint:registration.fingerprint},"agent");
  const opening=await from(a,{op:"observe",id:match.match.id},"agent");
  const moved=await from(a,{...opening.next,actions:[{type:"gather",unit_id:"Aw2"}]},"agent");
  const offered=await from(b,{op:"challenge",against:"red",commanderId:second.commanderId,map:"reach"},"agent");
  const room=await from(roomKey,{op:"create",options:{field:"valley",rounds:15},player:{name:"Rook",control:"Manual"}},"arena");
  const handoff=await from(owner,{op:"registerOptions"});
  const broken=new Map(data);
  broken.delete(`league/v1/games/${match.match.id}.json`);
  await assert.rejects(migrate(pool,broken),/Missing active/);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM empire.players")).rows[0].n,0);
  const dry=await migrate(pool,data,true);
  assert.equal(dry.players,2);assert.equal(dry.active,1);assert.equal(dry.rooms,1);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM empire.schema_versions")).rows[0].n,0);
  assert.equal((await migrate(pool,data)).applied,true);
  assert.equal(await sameLegacySource(pool,data),true);
  assert.equal(await sameLegacySource(pool,broken),false);
  const current=new PgStore(pool);
  const to=make(current);
  assert.equal((await to(owner,{op:"me"})).owner.handle,"red");
  const status=await to(a,{op:"status"},"agent");
  assert.equal(status.invitations[0].id,offered.waiting.id);
  assert.equal(status.invitations[0].map,"reach");
  assert.equal((await to(a,{op:"observe",id:match.match.id},"agent")).match.index,moved.match.index);
  const game=await to(a,status.invitations[0].accept,"agent");
  assert.equal(game.match.opponent,"blue");
  assert.equal(game.match.map,"reach");
  const restored=await to(roomKey,{op:"state",code:room.code},"arena");
  assert.equal(restored.players.A.name,"Rook");
  const challenge=`league/v1/challenges/${handoff.id}.json`;
  const old=await current.read(challenge);
  assert.ok(old);
  assert.equal(await current.save(challenge,{until:0},old.etag),true);
  assert.equal(await current.read(challenge),null);
  assert.equal((await current.insights.readReports()).length,1);
  assert.equal((await migrate(pool,data)).applied,false);
  assert.equal((await to(a,{op:"status"},"agent")).invitations.length,0);

  // Force a rating write to fail in this disposable DB. A separate request
  // must still see the previous board and no result for either participant.
  const id=game.match.id;
  for(let i=0;i<2;i++){
    const token=(await to(a,{op:"observe",id},"agent")).match.state==="your_turn"?a:b;
    await to(token,{op:"move",id,index:i,actions:[]},"agent");
  }
  await pool.query(`ALTER TABLE empire.players ADD CONSTRAINT test_rating_failure
    CHECK ((profile->>'rating')::int=1000) NOT VALID`);
  await to(owner,{op:"concede",id,index:2},"league",503);
  const rolled=await to(b,{op:"observe",id},"agent");
  assert.equal(rolled.match.index,2);
  assert.notEqual(rolled.match.state,"finished");
  assert.equal((await to(owner,{op:"me"})).owner.rating,1000);
  assert.equal((await current.standings(Date.now())).recent.length,0);
});
