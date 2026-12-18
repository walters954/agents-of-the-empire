import assert from "node:assert/strict";
import test from "node:test";
import { CpuCommander } from "./cpu.ts";
import { propose } from "./arena/commander.ts";
import {
  FIELDS, activeSide, advance, begin, fogged, parseOptions, parseTurn, position, replayOf,
  type Field, type Options,
} from "./arena/match.ts";
import { newToken, prettyCode, normalizeCode, CODE, type RoomView } from "./arena/protocol.ts";
import { encodeArchive, decodeArchive } from "./arena/replay-link.ts";
import { deflateSync, inflateSync } from "node:zlib";
import { createApi } from "./server/api.ts";
import { LocalStore } from "./server/store.ts";
import { hash } from "./server/rooms.ts";
import { dist, score, snapshot, visibleSet } from "./sim.ts";
import { RULES } from "./rules.ts";
import { targets, pointOf } from "../viewer/game/tiles.ts";

const options: Options = { field:"valley", rounds:15 };
const player = { name:"Azure Guard", control:"Manual" };
const create = { op:"create", options, player };
const empty = { actions:[], ordered:false };
const gather = { type:"gather" as const, unit_id:"Aw2" };
const train = { type:"train" as const, building_id:"Ahq1", unit_kind:"worker" as const };

function server() {
  const store = new LocalStore();
  const api = createApi(store);
  function post(token: string, body: object): Promise<RoomView>;
  function post(token: string, body: object, expected: number): Promise<unknown>;
  async function post(token: string, body: object, expected = 200): Promise<unknown> {
    const response = await api(new Request("https://arena.example/api/arena", {
      method:"POST", headers:{"content-type":"application/json", authorization:`Bearer ${token}`},
      body: JSON.stringify(body),
    }), "local");
    assert.match(response.headers.get("cache-control")!, /no-store/);
    const text = await response.text();
    assert.equal(response.status, expected, text);
    assert.ok(!text.includes(token) && !text.includes(hash(token)), "seat credentials never returned");
    return text ? JSON.parse(text) : null;
  }
  return {store, post};
}

test("public protocol only accepts the game's maps, units, actions and match lengths", () => {
  assert.deepEqual(parseOptions({...options,extra:true}),options);
  for (const field of ["__proto__", "constructor", "toString", null, ""])
    assert.equal(parseOptions({ ...options, field }),null);
  assert.equal(parseOptions({...options,rounds:Infinity}),null);
  assert.equal(parseTurn({actions:Array(49).fill(gather)}),null);
  assert.equal(parseTurn({actions:[{type:"move",unit_id:"Aw2",x:1.2,y:0}]}),null);
  assert.equal(parseTurn({actions:[{type:"train",building_id:"Ahq1",unit_kind:"constructor"}]}),null);
  assert.equal(parseTurn({actions:[{type:"gather",unit_id:"malformed-id"}]}),null);
  assert.equal(parseTurn({actions:[{type:"set_plan",plan:"private"}]}),null);
  assert.deepEqual(parseTurn({actions:[{...gather,secret:"example"}], raw:"example"}),{actions:[gather],ordered:false});
  const code = "JAY6R4TE";
  assert.equal(normalizeCode(prettyCode(code).toLowerCase()),code);
  assert.match(newToken(),/^[a-f0-9]{64}$/);
});

test("room ownership, expiry, duplicate writes, legal moves, rematch votes and seat rotation",async () => {
  const {store,post} = server();
  const a = newToken(), b = newToken(), c = newToken();
  await post(a,{...create,key:"private-value"},400);
  const host = await post(a,{...create, player:{...player,prompt:"private-value"}});
  const {code} = host;
  assert.match(code,CODE);
  assert.equal(host.seat,"A");
  assert.equal(host.players.B,null);
  assert.equal(host.game.units.length,2);
  assert.equal(host.history,undefined);
  await post("bad-token",{op:"state",code},401);
  await post(b,{op:"state",code},403);
  await post(a,{op:"turn",turn:empty,code,version:1},409);
  await post(b,{op:"join",code,player:{...player,name:"<>"}},400);
  const join = {op:"join",code,player:{name:"Red",control:"CLI"}};
  const other = await post(b,join);
  assert.equal(other.seat,"B");
  assert.equal(other.version,2);
  assert.deepEqual((await post(b,join)).players,other.players);
  await post(c,join,409);
  await post(b,{op:"turn",turn:empty,code,version:2},409);
  await post(a,{op:"rematch",code,version:2},409);
  await post(a,{op:"turn",turn:{actions:[{type:"cheat"}]},code,version:2},400);
  await post(a,{op:"state",code,version:2},204);
  const turn = {op:"turn",code,version:2,turn:{actions:[
    { ...gather, key:"private-value" }, gather, { type:"gather",unit_id:"Bw6" }, train,
  ]}};
  await post(a,{...turn, control:"AI model"},409);
  const moved = await post(a,turn);
  assert.equal(moved.rejected,2);
  assert.equal(moved.index,1);
  assert.equal(moved.game.players.A.ore,7);
  await post(a,turn,409);
  const fresh = await post(b,{op:"state",code});
  assert.equal(fresh.game.units.length,2);
  assert.equal(fresh.game.buildings.find(x=>x.owner==="A")?.acted,false);
  assert.equal(fresh.game.events.length,0);
  assert.equal(fresh.game.players.A.ore,0);
  const key = `arena/v1/rooms/${code}.json`;
  const room = await store.read<{expires:number}>(key);
  assert.ok(room);
  for (const s of [a,b,"private-value"]) assert.ok(!JSON.stringify(room).includes(s));
  const over = await post(b,{op:"resign",code,version:3});
  assert.equal(over.game.winner,"A");
  assert.deepEqual(over.history,[{actions:[gather,train],ordered:false}]);
  await post(a,{op:"turn",turn:empty,code,version:4},409);
  const voted = await post(a,{op:"rematch",code,version:4});
  assert.deepEqual(voted.rematch,["A"]);
  const again = await post(b,{op:"rematch",code,version:5});
  assert.equal(again.seat,"A");
  assert.equal(again.match,2);
  assert.equal(again.index,0);
  assert.equal(again.game.winner,null);
  assert.deepEqual(again.rematch,[]);
  assert.equal((await post(a,{op:"state",code})).seat,"B");
  const saved = await store.read<{expires:number}>(key);
  assert.ok(saved);
  assert.equal(await store.save(key,{...saved.value,expires:0},saved.etag),true);
  await post(b,{op:"state",code},404);
});

test("concurrent clients cannot take the same seat or apply the same move twice",async () => {
  const store = new LocalStore(), api = createApi(store);
  const a = newToken(), b = newToken(), c = newToken();
  const send = (token:string,body:object) => api(new Request("https://arena.example/api/arena",{
    method:"POST",headers:{authorization:`Bearer ${token}`,"content-type":"application/json"},body:JSON.stringify(body),
  }),"local");
  const {code} = await (await send(a,create)).json();
  const join = {op:"join",code,player};
  const results = await Promise.all([send(b,join),send(c,join)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const turn = {op:"turn",code,version:2,turn:{actions:[gather]}};
  const writes = await Promise.all([send(a,turn),send(a,turn)]);
  assert.deepEqual(writes.map(r=>r.status).sort(),[200,409]);
  const read = await (await send(a,{op:"state",code})).json();
  assert.equal(read.version,3);
  assert.equal(read.game.players.A.ore,12);
});

test("a closed invite can no longer be used",async () => {
  const {post} = server();
  const a = newToken(), b = newToken();
  const {code} = await post(a,create);
  await post(a,{op:"resign",code,version:1});
  await post(b,{op:"join",code,player},409);
  await post(a,{op:"rematch",code,version:2},409);
});

test("a visible enemy leaving sight cannot disclose its destination, plan or private events",() => {
  const {game} = begin(options);
  game.players.B.plan = "hidden-plan";
  game.events.push({player:"B",turn:1,text:"private-event",visibleTo:["B"]});
  game.events.push({player:"B",turn:1,text:"Bw5 moved (4,3) -> (6,5)",visibleTo:["A","B"]});
  const view = fogged(game,"A");
  assert.deepEqual(view.events,[{player:"B",turn:1,text:"Bw5 moved (4,3) -> fog",visibleTo:["A"]}]);
  assert.deepEqual(view.players.B,{ore:0,cp:0,plan:""});
  assert.equal(view.units.length,2);
  assert.ok(view.buildings.some(b=>b.owner==="B" && b.kind==="hq"));
  view.units[0].x = 42;
  assert.notEqual(game.units[0].x,42);
});

test("alternating initiative is fair, with two consecutive turns at a round boundary",() => {
  const b = begin(options);
  assert.equal(Array.from({length:8},(_,k)=>activeSide(k)).join(""),"ABBAABBA");
  for (let i=0;i<30;i++) {
    assert.equal(b.game.turn,1+Math.floor(i/2));
    assert.equal(b.game.winner,null);
    advance(b,empty);
  }
  assert.equal(b.game.winner,"draw");
  assert.equal(b.game.turn,15);
  assert.throws(()=>advance(b,empty),/finished/);
});

for (const field of Object.keys(FIELDS) as Field[]) {
  test(`${field} has symmetric terrain, valid targets, isolated player views and an exact deterministic replay`,async () => {
    const b = begin({field,rounds:25});
    const blocked = [...b.game.walls,...b.game.ore,...b.game.units,...b.game.buildings];
    const coords = new Set(blocked.map(t=>`${t.x},${t.y}`));
    assert.equal(coords.size,blocked.length);
    for (const t of blocked) assert.ok(coords.has(`${9-t.x},${9-t.y}`));
    const targetsA = targets(b.game,"A",b.game.units[0]);
    assert.deepEqual(targetsA.get(13),gather);
    for (const [n,a] of targetsA) if (a.type==="move") {
      assert.deepEqual(pointOf(n),{x:a.x,y:a.y});
      assert.ok(!coords.has(`${a.x},${a.y}`));
    }
    const cpu = {
      A:new CpuCommander({name:"Alpha",backend:"cpu",level:"hard",prompt:"",seed:42}),
      B:new CpuCommander({name:"Beta",backend:"cpu",level:"medium",prompt:"",seed:73}),
    };
    while (!b.game.winner) {
      const p = activeSide(b.turns.length);
      const pos = position(b,p);
      assert.equal(pos.history,undefined);
      const vis = visibleSet(b.game,p);
      assert.ok(pos.game.units.every(u=>vis.has(`${u.x},${u.y}`)));
      const before = structuredClone(pos);
      const proposal = await propose(cpu[p],pos);
      assert.deepEqual(before,pos);
      assert.ok(parseTurn(proposal));
      for (const action of proposal.actions) if (action.type === "move") {
        const mover = pos.game.units.find(u=>u.id===action.unit_id)!;
        assert.ok(dist(mover,action)<=RULES.units[mover.kind].speed);
      }
      const log = advance(b,{actions:proposal.actions,ordered:false});
      assert.ok(log.every(a=>a.result.startsWith("ok")));
      assert.ok(b.turns.length<=50);
    }
    const archive = {options:b.options,names:{A:"Blue",B:"Red"},controllers:{A:"Built-in",B:"Manual"},
      winner:b.game.winner,reason:b.game.winReason!,createdAt:"",turns:b.turns};
    const replay = replayOf(archive);
    const encoded = await encodeArchive(archive);
    assert.match(encoded,/^[\w-]+$/);
    assert.deepEqual(await decodeArchive(encoded),archive);
    assert.equal(replay.frames.length,b.turns.length);
    assert.deepEqual(replay.frames.at(-1)!.state,snapshot(b.game));
    assert.deepEqual(replay.scores,{A:score(b.game,"A"),B:score(b.game,"B")});
    assert.deepEqual(position(b,"B").history,b.turns);
    assert.ok(replay.frames.some(f=>f.record.actions.some(x=>x.tool==="build_barracks")));
  });
}

test("replay links omit private data even if extra fields are present in an archive",async()=>{
  const secret = "do-not-share-this";
  const archive = {
    names:{A:"Blue",B:"Général",secret}, controllers:{A:"Manual",B:"AI model",secret},
    turns:[{ordered:true,actions:[{...gather,secret}],secret}], options:{...options,secret},
    createdAt:secret, secret, winner:"A" as const, reason:"B resigned",
  };
  const encoded = await encodeArchive(archive);
  const json = inflateSync(Buffer.from(encoded,"base64url")).toString("utf8");
  assert.ok(!json.includes(secret));
  const replay = await decodeArchive(encoded);
  assert.equal(replay.names.B,"Général");
  assert.equal(replay.winner,"A");
  assert.equal(replay.reason,"B resigned");
  assert.deepEqual(replay.turns,[{ordered:true,actions:[gather]}]);
});

test("replay links reject damaged, unfinished, oversized and illegal recordings",async()=>{
  const base = { v:1, options,names:{A:"Blue",B:"Red"},controllers:{A:"Manual",B:"CLI"},turns:[],resigned:"A" };
  const pack = (x:object) => deflateSync(JSON.stringify(x)).toString("base64url");
  for(const input of [
    "#bad", "x".repeat(24001),pack(base).slice(0,-5),pack({...base,padding:"a".repeat(270000)}),
    pack({...base,names:{A:"<script>",B:"Valid"}}),pack({...base,controllers:{A:"Manual",B:"secret"}}),
    pack({...base,resigned:null,winner:"A"}),pack({...base,turns:[{actions:[gather,gather]}]}),
    pack({...base,turns:Array(31).fill(empty)}),pack({...base,turns:[{actions:[{type:"other"}]}]}),
  ]) await assert.rejects(decodeArchive(input));
});
