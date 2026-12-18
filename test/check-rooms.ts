// Exercise a real HTTP deployment using the public protocol and free bots.
// One private 15-round room, no provider requests, no printed seat tokens.
import assert from "node:assert/strict";
import { activeSide, replayOf } from "../src/arena/match.ts";
import { ApiError, newToken, post, type Capabilities, type RoomView } from "../src/arena/protocol.ts";
import { propose } from "../src/arena/commander.ts";
import { CpuCommander } from "../src/cpu.ts";
import { snapshot } from "../src/sim.ts";

const url = new URL("/api/arena",process.argv[2] || "http://127.0.0.1:5173");
if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname)))
  throw new Error("Use HTTPS or localhost.");
const caps: Capabilities = await (await fetch(url,{redirect:"error",signal:AbortSignal.timeout(12000)})).json();
console.log(`${url.origin} · shared access ${caps.sharedModel ? "on" : "off"} · CLI replay directory ${caps.local ? "local" : "off"}`);
assert.equal(caps.rooms,true,"room storage must be connected");

const tokens = {A:newToken(),B:newToken()};
const bots = {
  A:new CpuCommander({name:"North",backend:"cpu",level:"hard",seed:57,prompt:""}),
  B:new CpuCommander({name:"South",backend:"cpu",level:"medium",seed:69,prompt:""}),
};
const times: number[] = [];
async function call(p:"A"|"B",body:object) {
  const start = performance.now();
  const result = await post<RoomView>(body,tokens[p],url.href);
  times.push(Math.round(performance.now()-start));
  if (result) {
    assert.equal(result.seat,p);
    const data = JSON.stringify(result);
    assert.ok(!Object.values(tokens).some(t=>data.includes(t)));
    if (!result.game.winner) {
      assert.ok(!result.history && !result.scores);
      assert.equal(result.game.players[p==="A"?"B":"A"].ore,0);
    }
  }
  return result;
}

const first = await call("A",{op:"create",options:{field:"pass",rounds:15},player:{name:"North",control:"CLI"}});
const code = first.code;
assert.equal(first.game.units.length,2);
assert.equal(first.players.B,null);
const second = await call("B",{op:"join",code,player:{name:"South",control:"CLI"}});
assert.ok(first.startedAt && !Number.isNaN(Date.parse(first.startedAt)));
assert.equal(second.startedAt, first.startedAt);
assert.equal(second.game.units.length,2);
assert.equal(await call("B",{op:"state",code,version:second.version}),null);
console.log("Both private seats connected. Confirmed independent views and unchanged-state polling.");

let state = await call("A",{op:"state",code});
assert.equal(state.version,second.version);
while (!state.game.winner) {
  const p = activeSide(state.index);
  if (state.seat!==p) state = await call(p,{op:"state",code});
  const {actions} = await propose(bots[p],state);
  const move = {op:"turn",code,version:state.version,turn:{actions}};
  if (state.index===0) {
    const results = await Promise.allSettled([call(p,move),call(p,move)]);
    const won = results.find(r=>r.status==="fulfilled");
    const lost = results.find(r=>r.status==="rejected");
    assert.ok(won && lost,"exactly one simultaneous write should win");
    assert.ok(lost.reason instanceof ApiError && lost.reason.status===409,"stale move should get HTTP 409");
    state = won.value;
    console.log("Simultaneous submissions committed once.");
  } else state = await call(p,move);
  assert.equal(state.rejected,0);
  assert.equal(state.version,move.version+1);
  if (state.index%10===0) console.log(`Completed ${state.index/2} rounds.`);
}
const peer = await call(state.seat==="A"?"B":"A",{op:"state",code});
assert.equal(peer.startedAt, first.startedAt);
assert.deepEqual(peer.history,state.history);
assert.deepEqual(peer.game,state.game);
assert.deepEqual(peer.scores,state.scores);
const replay = replayOf({names:{A:"North",B:"South"},controllers:{A:"CLI",B:"CLI"},
  options:state.options,winner:state.game.winner,reason:state.game.winReason!,createdAt:"",turns:state.history!});
assert.deepEqual(replay.scores,state.scores);
assert.deepEqual(replay.frames.at(-1)?.state,snapshot(state.game));
times.sort((a,b)=>a-b);
console.log(`Both clients and replay agree · ${state.game.winReason}. Median ${times[Math.floor(times.length/2)]} ms, p95 ${times[Math.floor(times.length*.95)]} ms.`);
