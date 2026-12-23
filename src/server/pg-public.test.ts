import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { testDatabase } from "../../test/database-guard.ts";
import {
  HOSTED_MODEL, LIVE_WINDOW, REPLAY_LIFETIME, type Commander, type Identity, type MatchSummary,
} from "../arena/league.ts";
import { ApiError, ROOM_LIFETIME } from "../arena/protocol.ts";
import { pgDirectory, pgBattles, pgResult, pgStandings } from "./pg-public.ts";
import { insertMatch, saveMember, saveTicket, selectRegistry } from "./pg-registry.ts";
import { directory, standings, type Member } from "./rankings.ts";
import { hash } from "./rooms.ts";

const url = testDatabase();
const now = 2_000_000_000_000;
const id = (n:number) => hash("public-fixture-"+n).slice(0,20);
const secret = "private-canary";
const noGames = {wins:0, losses:0, draws:0};
const labels = ["practice-only","AGENT","unknown","Unspecified","OTHER","compatible",HOSTED_MODEL,HOSTED_MODEL,
  "model_z","model-z","model:z","model.z","model/z","Model0","modelA","LoCaL"];
const harnesses = ["zebra","opencode","a","b","c","d","e","f","g","opencode"];

function member(handle:string, i:number, practice={wins:5,losses:i%3,draws:i%4}):Member {
  const record = i === 0 ? {wins:0,losses:0,draws:0} : {wins:3,losses:i<15?0:i%3,draws:1};
  const owner = {...record, handle, rating:i===0 ? 3000 : 2000 + i%7, practice};
  const commander:Commander = {...owner, name:"Falcon", id:id(i), published:false, revision:1,
    runner:i===6?"minimax":i===7?"agent":i===8?"claude-cli":"agent",
    model:labels[i] || "model"+i, ...(i===6 && {harness:"arena"})};
  return {owner, agentHash:hash("key-"+handle), entries:[{data:commander,fingerprint:hash(secret)}]};
}

test("global and practice order players, commanders and models by wins, win rate, draws and original order",()=>{
  const records = [
    ["draws",0,0,10], ["perfect",1,0,0], ["victor",2,8,0], ["zulu",1,1,0],
    ["tiebreak",1,0,1], ["alpha",1,1,0], ["unplayed",0,0,0], ["loss",0,1,0],
  ] as const;
  const members=records.map(([handle,wins,losses,draws],i)=>{
    const m=member(handle,i+16,{wins,losses,draws});
    const ranked={...noGames,wins:handle==="draws"?2:0};
    Object.assign(m.owner,ranked);
    Object.assign(m.entries[0].data,ranked);
    m.entries[0].data.model=handle;
    return m;
  });
  const {practice,global}=standings({members,active:[],recent:[]},now);
  for(const [board,order] of [
    [practice,["victor","perfect","tiebreak","zulu","alpha","draws","loss"]],
    [global,["victor","draws","perfect","tiebreak","zulu","alpha","loss"]],
  ] as const){
    assert.deepEqual(board.players.map(p=>p.handle),order);
    assert.deepEqual(board.commanders.map(c=>c.handle),order);
    assert.deepEqual(board.models.map(m=>m.model),order);
  }
  assert.equal(practice.models.find(m=>m.model==="draws")?.points,10);
});

test("a mixed record outside both top 100 lists can lead global standings",()=>{
  const members=Array.from({length:201},(_,i)=>{
    const mixed=i===200;
    const m=member("player"+i,i+16,{...noGames,wins:mixed?2:i>=100?3:0});
    const ranked={...noGames,wins:mixed?2:i<100?3:0,rating:mixed?1000:2000};
    Object.assign(m.owner,ranked);
    Object.assign(m.entries[0].data,ranked);
    return m;
  });
  const board=standings({members,active:[],recent:[]},now);
  for(const mode of [board,board.practice]){
    assert.ok(!mode.players.some(p=>p.handle==="player200"));
    assert.ok(!mode.commanders.some(c=>c.handle==="player200"));
    assert.ok(!mode.models.some(m=>m.model==="model216"));
  }
  for(const rows of [board.global.players,board.global.commanders,board.global.models]){
    assert.equal(rows.length,100);
    assert.equal(rows[0].wins,4);
  }
});

test("Postgres public views match league rules and exclude private fields", {
  skip:url ? false : "Set EMPIRE_TEST_DATABASE_URL to a migrated disposable local database.",
}, async t => {
  const pool = new Pool({connectionString:url});
  const db = await pool.connect();
  t.after(async () => {
    try { await db.query("ROLLBACK"); }
    finally { db.release(); await pool.end(); }
  });
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  // Other integration tests may already have populated the disposable database.
  const existing = await db.query<{handle:string}>("SELECT handle FROM empire.players ORDER BY ordinal");
  const expected = await selectRegistry(db,{handles:existing.rows.map(r=>r.handle),account:true});
  const people = ["parity","parity_a","parity-a","parityxa","someparity","parity0",
    ...Array.from({length:122},(_,i)=>"parity"+(i+100))].map((handle,i)=>
      member(handle,i,i===14?noGames:i>=70?{wins:0,losses:1,draws:0}:undefined));
  for (const [i,harness] of harnesses.entries()) {
    const m = people[i%2+1];
    const data:Commander = {...m.entries[0].data, id:id(200+i), name:"Scout", revision:i+2,
      runner:"agent", model:i===0?"DeepSeek":i%2?"DEEPSEEK":"deepseek", harness,
      practice:i===0?noGames:{wins:1,losses:2,draws:3}};
    m.entries.push({data,fingerprint:hash(secret)});
  }
  for (const [i,m] of people.entries()) {
    if (i<3) m.waiting={id:id(300+i),commander:m.entries[0].data.id,
      until:i===1?now:now+1,against:i===2?"parity":""};
    // Canary fields also exercise the public allowlists if a stored document
    // ever gains private metadata in addition to its normal sibling columns.
    const hidden = {tokenHash:secret,passkey:secret};
    await saveMember(db,{...m, owner:{...m.owner,...hidden},
      entries:m.entries.map(e=>({...e,data:{...e.data,prompt:secret}}))});
  }
  // A later revision of an early player should still precede commanders of
  // later players when their ratings, wins and losses all tie.
  const first = people[13];
  const data = {...first.entries[0].data, id:id(245), revision:2};
  const revised = {...first, entries:[...first.entries,{data,fingerprint:hash("new revision")}]};
  await saveMember(db,revised,first);
  people[13]=revised;
  for (const m of people) if (m.waiting) await saveTicket(db,m);
  expected.members.push(...people);

  await t.test("directory includes unranked players, honors literal _ and paginates with a full count", async () => {
    for(const query of [{},{query:" @PARITY "},{query:"parity_"},{query:"_"},
      {query:"parity",exclude:" PARITY-A ",offset:0},{query:"parity",offset:12},
      {query:"parity",offset:120},{query:"parity",offset:1000},{query:"notfound"},
      {query:"parity",exclude:"bad\0value"},{offset:Number.MAX_SAFE_INTEGER}]) {
      const got = await pgDirectory(db,query);
      assert.deepEqual(got,directory(expected,query));
      assert.doesNotMatch(JSON.stringify(got),/private-canary|tokenHash|passkey|waiting|agentHash/);
    }
    for(const query of [{query:"%"},{query:"a".repeat(21)},{query:1},{offset:-1},{offset:0.5},{offset:"1"}])
      await assert.rejects(pgDirectory(db,query),e=>e instanceof ApiError && e.status===400);
  });

  const side = (m:Member):Identity => {
    const {id,handle,name,revision,runner,model} = m.entries[0].data;
    return {id,handle,name,revision,runner,model};
  };
  const battle = (i:number, updated:number, counted?:boolean):MatchSummary => ({
    id:id(500+i), updated, started:updated-5000, agents:{A:side(people[3]),B:side(people[4])},
    options:{field:"valley",rounds:15}, round:1, index:2, ranked:true,
    ...(counted === undefined ? {winner:null,next:"B"} : {winner:"A",counted,scores:{A:90,B:80},reason:"Game over"}),
  });
  const active = [battle(0,now-LIVE_WINDOW+1),battle(1,now-LIVE_WINDOW)];
  const finished = [battle(2,now-REPLAY_LIFETIME+1,true),battle(3,now-REPLAY_LIFETIME,true),battle(4,now,false)];
  async function saveGames(games:MatchSummary[]) {
    for(const game of games){
      const stored = {...game,state:secret,agents:{...game.agents,A:{...game.agents.A,fingerprint:secret}}};
      await insertMatch(db,stored,{privateState:secret});
      if(!game.winner) expected.active.push(game);
      else if(game.counted) expected.recent.push(game);
    }
    expected.recent.sort((a,b)=>b.updated-a.updated || a.id.localeCompare(b.id));
    expected.recent=expected.recent.slice(0,40);
    expected.active.sort((a,b)=>b.updated-a.updated || a.id.localeCompare(b.id));
  }
  await saveGames([...active,...finished]);
  await t.test("global totals match local standings and count mixed commanders and owners once",async()=>{
    const {global}=await pgStandings(db,now);
    assert.deepEqual(global,standings(expected,now).global);
    assert.deepEqual([global.players.length,global.commanders.length,global.models.length],[100,100,100]);
    assert.deepEqual(global.models.filter(m=>m.model===HOSTED_MODEL).map(m=>m.hosted).sort(),[false,true]);
    assert.deepEqual(global.models.find(m=>m.model==="DeepSeek"),{
      model:"DeepSeek",hosted:false,players:2,commanders:10,harnesses:["a","b","c","d","e","f"],
      wins:39,losses:18,draws:37,points:154,
    });
    assert.doesNotMatch(JSON.stringify(global),/private-canary|tokenHash|passkey|fingerprint|prompt/);
  });
  await t.test("practice boards include unranked and winless entries, with separate public model totals",async()=>{
    const board=await pgStandings(db,now);
    const {players,commanders,models}=board.practice;
    assert.deepEqual(board.practice,standings(expected,now).practice);
    assert.deepEqual([players.length,commanders.length,models.length],[100,100,100]);
    assert.ok(players.some(p=>p.handle==="parity") && commanders.some(c=>c.id===id(0)));
    assert.ok(models.some(m=>m.model==="practice-only"));
    assert.ok(!board.models.some(m=>m.model==="practice-only"));
    assert.ok(players.some(p=>!p.practice.wins) && commanders.some(c=>!c.practice.wins) && models.some(m=>!m.wins));
    assert.ok(!models.some(m=>["modelA","AGENT","unknown","Unspecified","OTHER","compatible","LoCaL"].includes(m.model)));
    assert.deepEqual(models.filter(m=>m.model===HOSTED_MODEL).map(m=>m.hosted).sort(),[false,true]);
    assert.deepEqual(models.find(m=>m.model==="deepseek"),{
      model:"deepseek",hosted:false,players:2,commanders:9,harnesses:["a","b","c","d","e","f"],
      wins:9,losses:18,draws:27,points:54,
    });
    assert.doesNotMatch(JSON.stringify(board.practice),/private-canary|tokenHash|passkey|fingerprint|prompt/);
  });
  await t.test("ranked records, model groups, ticket counts and exact time windows match", async () => {
    const board = await pgStandings(db,now);
    assert.deepEqual(board,{...standings(expected,now),privateActive:0});
    assert.doesNotMatch(JSON.stringify(board),/private-canary|tokenHash|passkey|fingerprint|prompt|privateState/);
    assert.equal(board.models.filter(m=>m.model===HOSTED_MODEL).length,2);
    const deep = board.models.find(m=>m.model==="DeepSeek")!;
    assert.equal(deep.players,2);
    assert.equal(deep.commanders,10);
    assert.deepEqual(deep.harnesses,["a","b","c","d","e","f"]);
    assert.equal(board.players.length,100);
    assert.equal(board.commanders.length,100);
    assert.equal(board.models.length,100);
    assert.equal(board.waiting,1);
    const later = await pgStandings(db,now+1);
    assert.equal(later.waiting,0);
    assert.deepEqual(later,{...standings(expected,now+1),privateActive:0});
  });
  await t.test("battle history keeps results after replays expire, marks no contests and pages",async()=>{
    const page=await pgBattles(db,{});
    assert.equal(page.total,3);
    assert.deepEqual(page.matches.map(m=>[m.id,m.counted]),[[id(504),false],[id(502),true],[id(503),true]]);
    assert.doesNotMatch(JSON.stringify(page),/private-canary|fingerprint|privateState/);
    assert.deepEqual(await pgResult(db,id(503)),page.matches[2]);
    assert.equal(await pgResult(db,id(500)),undefined);
    assert.deepEqual((await pgBattles(db,{offset:30})).matches,[]);
    await assert.rejects(pgBattles(db,{offset:-1}),e=>e instanceof ApiError && e.status===400);
  });
  await t.test("extended prompt battles remain visible past a week until their saved deadline", async()=>{
    const old=battle(10,now-8*86400000);
    const extended={...old,id:id(511),ranked:false,promptBattle:true as const,expiresAt:now+1};
    await saveGames([old,extended]);
    const paused=async(at:number)=>(await pgStandings(db,at)).paused.map(m=>m.id);
    assert.ok(!(await paused(now)).includes(old.id));
    assert.ok((await paused(now)).includes(extended.id));
    assert.ok(!(await paused(now+1)).includes(extended.id));
  });
  await t.test("active, paused and recent results are independently ordered and bounded", async () => {
    await saveGames([
      ...Array.from({length:102},(_,i)=>battle(100+i,now-i)),
      ...Array.from({length:102},(_,i)=>battle(300+i,now-LIVE_WINDOW-i-1)),
      ...Array.from({length:42},(_,i)=>battle(500+i,now-i,true)),
    ]);
    const board = await pgStandings(db,now);
    assert.deepEqual([board.live.length,board.paused.length,board.recent.length],[100,100,40]);
    assert.deepEqual(board,{...standings(expected,now),privateActive:0});
  });
  await t.test("only recent unfinished two-seat rooms with moves contribute an anonymous count",async()=>{
    const before=await pgStandings(db,now);
    const player={name:secret,control:"Manual",digest:hash(secret)};
    const players={A:player,B:{...player,digest:hash(secret+"2")}};
    const battle={turns:[{ordered:false,actions:[]}],game:{winner:null}};
    const active={players,battle};
    const rooms=[
      [now,active],[now-LIVE_WINDOW+1,active],[now-LIVE_WINDOW,active],
      [now-LIVE_WINDOW-1,active],[now+1000,active],
      [now,{players:{A:player,B:null},battle}],
      [now,{players,battle:{...battle,turns:[]}}],
      [now,{players,battle:{...battle,game:{winner:"A"}}}],
      [now,{players,battle:{...battle,game:{winner:"draw"}}}],
    ] as const;
    for(const [i,[updated,state]] of rooms.entries())
      await db.query("INSERT INTO empire.private_rooms (id,state,expires_at) VALUES ($1,$2,$3)",
        [secret+i,state,updated+ROOM_LIFETIME]);
    assert.deepEqual(await pgStandings(db,now),{...before,privateActive:2});
    assert.equal((await pgStandings(db,now+1)).privateActive,1);
  });
});
