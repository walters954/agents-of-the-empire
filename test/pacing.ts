// Run with node --import tsx test/pacing.ts. Reads local replays, never calls a model or the network.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { propose } from "../src/arena/commander.ts";
import type { Spectacle } from "../src/arena/league.ts";
import { FIELD_IDS, FIELDS, activeSide, advance, begin, isField, position, type Field, type Turn } from "../src/arena/match.ts";
import { CpuCommander } from "../src/cpu.ts";
import { score } from "../src/sim.ts";

const limits=[15,20,25,30,40];
const pairs=25;
type Level="medium"|"hard";
type Scenario={field:Field; opponent:Level; opening?:Turn[]};

// Keep each seed with its commander as the two commanders swap seats.
const cpu=(level:Level,seed:number)=>new CpuCommander({name:level,backend:"cpu",level,seed,prompt:""});
async function simulate({field,opponent,opening=[]}:Scenario,pair:number,swap:boolean,checkpoints=limits){
  const first=cpu("hard",pair*2), second=cpu(opponent,pair*2+1);
  const players=swap?{A:second,B:first}:{A:first,B:second};
  const battle=begin({field,rounds:checkpoints.at(-1)!});
  const {game,turns}=battle;
  const hqs=new Set(game.buildings.filter(b=>b.kind==="hq").map(b=>b.id));
  let firstHit:number|undefined, firstHQ:number|undefined;
  const samples=[];
  for(const limit of checkpoints){
    while(!game.winner && turns.length<2*limit){
      const index=turns.length, side=activeSide(index);
      const turn=opening[index]??{
        actions:(await propose(players[side],position(battle,side))).actions,ordered:false,
      };
      advance(battle,turn);
      const committed=turns[index];
      if(index<opening.length)assert.deepEqual(committed,turn,"Recorded move failed under current rules");
      for(const action of committed.actions){
        if(action.type!=="attack")continue;
        const round=Math.floor(index/2)+1;
        firstHit??=round;
        if(hqs.has(action.target_id))firstHQ??=round;
      }
    }
    // Keep a destroyed HQ terminal even if the losing side leads on points.
    const A=score(game,"A"), B=score(game,"B");
    const leader=A===B?"draw":A>B?"A":"B";
    const hqWin=game.buildings.filter(b=>b.kind==="hq").length<hqs.size;
    if(hqWin)assert.ok(game.winner && firstHQ);
    if(game.winner && !hqWin)assert.equal(game.winner,leader);
    samples.push({limit,A,B,leader,winner:game.winner??leader,hqWin,firstHit,firstHQ,turns:turns.length});
  }
  return {samples,turns};
}
type Run=Awaited<ReturnType<typeof simulate>>["samples"];

async function play(scenario:Scenario){
  const runs:Run[]=[];
  const paths=new Map<string,Run>();
  for(let pair=0;pair<pairs;pair++)for(const swap of [false,true]){
    const {samples,turns}=await simulate(scenario,pair,swap);
    paths.set(JSON.stringify(turns.slice(scenario.opening?.length??0)),samples);
    // Default Hard already attacks with two soldiers, so its late-game
    // threshold is redundant. Verify shorter clocks on the first seed pair.
    if(pair===0)for(const limit of limits.slice(0,-1)){
      const exact=await simulate(scenario,pair,swap,[limit]);
      assert.deepEqual(exact.turns,turns.slice(0,limit*2),"CPU actions changed with the round limit");
      assert.deepEqual(exact.samples[0],samples.find(s=>s.limit===limit));
    }
    runs.push(samples);
  }
  return {runs,unique:[...paths.values()]};
}

function median(values:number[]){
  if(!values.length)return null;
  values.sort((a,b)=>a-b);
  return (values[Math.floor((values.length-1)/2)]+values[Math.floor(values.length/2)])/2;
}

function report(title:string,runs:Run[],distinct?:number){
  console.log("\n"+title+" ("+runs.length+" runs"+(distinct?", "+distinct+" distinct move sequence"+(distinct===1?"":"s"):"")+")");
  const final=runs.map(r=>r.at(-1)!);
  const range=(rounds:number[])=>rounds.length?[Math.min(...rounds),Math.max(...rounds)].join("–"):"none";
  console.log("Round ranges for first attack",range(final.flatMap(s=>s.firstHit??[])),
    "· first HQ hit",range(final.flatMap(s=>s.firstHQ??[])),
    "· HQ destruction",range(final.flatMap(s=>s.hqWin?[Math.ceil(s.turns/2)]:[])));
  if(distinct===1)console.log(runs[0].map(s=>`Round ${s.limit} · ${s.A}–${s.B} (${s.winner}${s.hqWin?" by HQ":""})`).join("  "));
  console.table(limits.map((limit,i)=>{
    const at=runs.map(r=>r[i]);
    const byTime=at.filter(s=>!s.hqWin);
    const first=at.flatMap(s=>s.firstHit===undefined?[]:[s.firstHit]);
    const gap=(s:Run[number])=>Math.abs(s.A-s.B);
    return {
      limit,combat:first.length,firstHitMedian:median(first),hqHit:at.filter(s=>s.firstHQ).length,
      hqWins:at.length-byTime.length,points:byTime.filter(s=>s.winner!=="draw").length,
      draws:byTime.filter(s=>s.winner==="draw").length,
      leaderChanged:runs.filter(r=>r[i].leader!==r[0].leader).length,
      resultChanged:runs.filter(r=>r[i].winner!==r[0].winner).length,
      reversed:runs.filter(r=>r[i].winner!==r[0].winner && r[i].winner!=="draw" && r[0].winner!=="draw").length,
      medianGap:median(at.map(gap)),timedGap:median(byTime.map(gap)),
      meanTurns:Number((at.reduce((n,s)=>n+s.turns,0)/runs.length).toFixed(1)),
    };
  }));
}

const fresh:Run[]=[];
for(const field of FIELD_IDS)for(const opponent of ["hard","medium"] as const){
  const {runs,unique}=await play({field,opponent});
  report(FIELDS[field].name+" · hard vs "+opponent,runs,unique.length);
  fresh.push(...runs);
}
report("All fresh CPU games",fresh);

// A local replay directory is optional and ignored by Git. Only use full
// public games decided on points. No commander names or account IDs in output.
const dir=new URL("../replays/",import.meta.url);
const continuations:Run[]=[];
for(const file of existsSync(dir)?readdirSync(dir).sort():[]){
  if(!/^live-[0-9a-f]{20}\.json$/.test(file))continue;
  const m=JSON.parse(readFileSync(new URL(file,dir),"utf8")) as Spectacle;
  if(!m.counted || m.delay!==0 || !m.reason?.startsWith("turn limit") || !m.scores ||
    !isField(m.options?.field) || m.options.rounds!==15 || m.turns?.length!==30)continue;
  const {runs,unique}=await play({field:m.options.field,opponent:"hard",opening:m.turns});
  for(const [base] of runs){
    assert.deepEqual({A:base.A,B:base.B},m.scores);
    assert.equal(base.winner,m.winner);
    assert.equal(base.hqWin,false);
  }
  report(`Counterfactual · ${FIELDS[m.options.field].name} · ${m.ranked?"ranked":"practice"} · ${m.scores.A}–${m.scores.B}`,runs,unique.length);
  continuations.push(...unique);
}
if(continuations.length)report("Distinct Hard CPU continuations per recording after round 15",continuations);
else console.log("No eligible local replays. Skipped CPU takeovers.");
