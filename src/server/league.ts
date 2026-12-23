import { residentInstructions } from "../arena/residents.ts";
import { activeSide, advance, begin, parseTurn, position, resign, resolvedAction, type Battle, type Turn } from "../arena/match.ts";
import { BATTLE_ID, MATCH_TTL, DELAY, expiryReason, matchDeadline, PRIORITIES, PROMPT_MAX, REPLAY_LIFETIME, matchExpired, sideOf, type Directive, type Duel, type Leaderboard, type MatchInfo, type MatchSummary, type ModelUsage, type Priority, type Spectacle } from "../arena/league.ts";
import { propose } from "../arena/commander.ts";
import { ApiError } from "../arena/protocol.ts";
import { CpuCommander } from "../cpu.ts";
import { RULES, type PlayerId } from "../rules.ts";
import { applyAction, score, type GameState } from "../sim.ts";
import { recordSurvey } from "./feedback.ts";
import type { Feedback } from "../arena/insights.ts";
import { miniMaxTurn } from "./ai.ts";
import { hasPromptKey, openPrompt, openSeatPrompt, promptKey, sealSeatPrompt } from "./prompts.ts";
import { allowance, reserve, type Hosted } from "./allowance.ts";
import { passkeyOps, passkeys } from "./passkeys.ts";
import { agentGuide, agentRequest } from "./agents.ts";
import { payload, send, throttle } from "./api.ts";
import { authenticated, configureDefense, digestOf, findEntry, findMember, profiles, registry, report, requireOwner, standings, type Message, type Registry } from "./rankings.ts";
import { hash } from "./rooms.ts";
import type { Store } from "./store.ts";

type Secret = { fingerprint: string; usage?:ModelUsage; sealed?: string };
export interface Game {
  match: MatchInfo;
  seats: {A: Secret; B: Secret | null};
  battle: Battle;
  updated: number;
  pending?: {id:string; until:number};
  settled?: true;
  withdrawn?: true;
  directives?:Partial<Record<PlayerId,Directive>>;
}
const file = (id: string) => `league/v1/games/${id}.json`;
const stale = () => new ApiError(409,"The turn changed. Fetch the latest position.");
const missing = () => new ApiError(404,"Battle not found. Recordings last 24 hours.");

export function createGame(r: Registry, id: string): Game {
  const match = r.active.find(row => row.id === id);
  if (!match) throw missing();
  if (match.index !== 0) throw new ApiError(503,"Saved moves are temporarily unavailable. Retry to reconnect.");
  function seat(p: PlayerId): Secret {
    const agent = match!.agents[p];
    const m = findMember(r,agent.handle);
    return { fingerprint:findEntry(m,agent.id).fingerprint };
  }
  return {
    match, seats:{A:seat("A"),B:match.ranked ? seat("B") : null},
    battle:begin(match.options), updated:match.started,
  };
}
export function summary(g: Game): MatchSummary {
  const {game,turns} = g.battle;
  const {winner} = game;
  const {id,agents,options,ranked,started}=g.match;
  const result: MatchSummary = { id, agents, options, ranked, started, ...(g.match.expiresAt && {expiresAt:g.match.expiresAt}), ...(g.match.promptBattle && {promptBattle:true}),
    round:game.turn, updated:g.updated,
    index:turns.length, next:winner?undefined:activeSide(turns.length), winner };
  if(g.match.resident){
    result.resident=g.match.resident;
    if(!winner)result.residentStatus=g.match.residentStatus;
  }
  if (winner) {
    // Both commanders must have taken a turn for a forfeit to count.
    result.counted = !g.withdrawn && turns.length >= 2;
    result.scores = { A:score(game,"A"), B:score(game,"B") };
    result.reason = game.winReason ?? undefined;
  }
  return result;
}

// Keep the final position until both standings have committed. An interrupted
// request can be reconciled by the next reader, even after a long absence.
async function settle(store: Store, g: Game) {
  await report(store,summary(g));
  const path = file(g.match.id);
  const row = await store.read<Game>(path,true);
  if (row?.value.battle.game.winner && !row.value.settled) {
    await store.save(path,{...row.value,settled:true},row.etag,"day");
  }
}

export function residentProgress(g:Game,now:number){
  if(!g.match.resident)return;
  const next=g.match.agents[activeSide(g.battle.turns.length)];
  g.match.residentStatus=next.runner==="resident"?"queued":"opponent";
  g.match.expiresAt=next.runner==="resident"?undefined:now+MATCH_TTL;
}

async function save(store: Store, g: Game, etag: string | undefined, now: number, digest:string) {
  g.updated = now;
  residentProgress(g,now);
  delete g.pending;
  if(g.battle.game.winner){
    delete g.directives;
    delete g.seats.A.sealed;
    if(g.seats.B)delete g.seats.B.sealed;
  }
  g.battle.game.events = g.battle.game.events.slice(-120);
  if(store.league){
    if(!await store.league.commitBattle(summary(g),g,etag,digest))throw stale();
    return;
  }
  if (!await store.save(file(g.match.id),g,etag,"permanent")) throw stale();
  if (g.battle.game.winner) await settle(store,g);
  else await report(store,summary(g));
}

async function load(store: Store, id: string, write: boolean, known?:Registry) {
  const row = await store.read<Game>(file(id),write);
  let g = row?.value;
  if (!g) {
    const saved=await store.league?.result(id);
    if(saved)return {result:saved};
    const r=known??(await registry(store,{match:id})).value;
    if (!r.active.some(m=>m.id===id)) {
      for(const member of r.members) {
        const result=member.results?.find(m=>m.id===id);
        if(result)return {result};
      }
      throw missing();
    }
    g=createGame(r,id);
  }
  if (g.battle.game.winner && !g.settled) await settle(store,g);
  return {g, etag:row?.etag};
}

async function board(store: Store, now: number, rooms: Store | null): Promise<Leaderboard> {
  if(store.league)return store.league.standings(now);
  const result=standings((await registry(store)).value,now);
  if(rooms?.privateActive)result.privateActive=rooms.privateActive(now);
  return result;
}

function watch(g: Game): Spectacle {
  // No partial turn, agent observation, order text, prompt or thinking is public.
  const {game,turns} = g.battle;
  const delay = game.winner ? 0 : DELAY;
  const count = game.winner ? turns.length : Math.max(0,Math.floor(turns.length / 2) - delay) * 2;
  return { ...summary(g), turns:turns.slice(0,count), delay };
}

export function canSideAct(game: GameState, p: PlayerId) {
  if (game.units.some(u => u.owner === p)) return true;
  const ore = game.players[p].ore;
  if (ore >= RULES.units.worker.cost && game.buildings.some(b => b.owner === p && b.kind === "hq")) return true;
  if (ore >= RULES.units.soldier.cost && game.buildings.some(b => b.owner === p && b.kind === "barracks")) return true;
  return false;
}

function canRespondFor(g: Game, seat: PlayerId, host?: Hosted) {
  if (g.battle.game.winner) return false;
  const other: PlayerId = seat === "A" ? "B" : "A";
  if (activeSide(g.battle.turns.length) !== other) return false;
  if (g.match.promptBattle) return seat === "A";
  return g.match.agents[other].runner === "minimax" && !!g.seats[other]?.sealed && hasPromptKey(host?.promptKey);
}
function view(g: Game, seat: PlayerId, host?: Hosted): Duel {
  return { seat, match:summary(g), ...position(g.battle,seat), directive:g.directives?.[seat], usage:g.seats[seat]?.usage,
    ...(canRespondFor(g,seat,host) && {canRespond:true}) };
}

const unavailable = "This action could not be applied.";
function rejectionReason(result: string) {
  if (!result.startsWith("error: ")) return unavailable;
  const reason = result.slice("error: ".length);
  if (reason.endsWith(" already acted this turn")) return reason + ". Each unit gets one action per turn.";
  if (reason.endsWith(" is not next to an ore node"))
    return reason + ". Move to a neighboring tile, including diagonals, then gather on a later turn.";
  return reason.replace(" (move next to it first)", ". Move next to it and attack on a later turn.");
}

async function battle(store: Store, d: Message, auth: string | null, now: number, request: typeof fetch, time: () => number, host?:Hosted, direct=false) {
  if (typeof d.id !== "string" || !BATTLE_ID.test(d.id)) throw missing();
  const digest = d.op === "watch" ? undefined : digestOf(auth);
  // Membership is checked for each authenticated request. Revoking a
  // runner immediately removes access to games already in progress.
  const withSavedPrompts=d.op==="respond" || (d.op==="think" && d.useSaved===true);
  const members=digest ? (await registry(store,{digest,match:d.id,withSavedPrompts})).value : undefined;
  const member=members&&digest?authenticated(members,digest,now):undefined;
  if(digest&&!member) throw new ApiError(403,"This player credential cannot access that battle.");
  const row = await load(store,d.id,d.op !== "watch" && d.op !== "duel",members);
  if (row.result) {
    if(d.op!=="watch")throw missing();
    return {...row.result,turns:[],delay:0,archived:true} satisfies Spectacle;
  }
  const {g} = row;
  let etag = row.etag;
  if (d.op === "watch") {
    if (!g.battle.game.winner && matchExpired(g.match, now)) {
      const ended = structuredClone(g);
      ended.battle.game.winner = "draw";
      ended.battle.game.winReason = expiryReason(g.match);
      ended.withdrawn = true;
      ended.updated = matchDeadline(g.match);
      return now - ended.updated >= REPLAY_LIFETIME ?
        {...summary(ended),turns:[],delay:0,archived:true} satisfies Spectacle : watch(ended);
    }
    return g.battle.game.winner && now-g.updated>=REPLAY_LIFETIME ?
      {...summary(g),turns:[],delay:0,archived:true} satisfies Spectacle : watch(g);
  }
  const seat = member ? sideOf(g.match,member.owner.handle) : null;
  if (!seat) throw new ApiError(403,"This account is not commanding either side.");
  const {game,turns} = g.battle;
  if (!game.winner && matchExpired(g.match, now)) {
    const fresh = d.op === "duel" ? await load(store,d.id,true,members) : {g, etag};
    const target = fresh.g;
    if (target && !target.battle.game.winner && matchExpired(target.match, now)) {
      target.battle.game.winner = "draw";
      target.battle.game.winReason = expiryReason(target.match);
      target.withdrawn = true;
      try {
        await save(store,target,fresh.etag,now,digest!);
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 409)) throw err;
      }
    }
    if (d.op === "duel" || d.op === "concede") return view(target ?? g, seat, host);
    throw stale();
  }
  if (d.op === "duel") {
    // A disconnected writer may have saved its turn just before the index
    // update. Reconcile on reconnect without touching the registry on polls.
    if (!game.winner && turns.length && members?.active.find(m=>m.id===g.match.id)?.index!==turns.length)
      await report(store,summary(g));
    const sameDirective=d.previous===undefined||d.previous===(g.directives?.[seat]?.id??null);
    return d.index === turns.length && !game.winner && sameDirective && !canRespondFor(g,seat,host) ? null : view(g,seat,host);
  }
  if (game.winner || d.index !== turns.length) throw stale();
  const agent = g.match.agents[seat];
  const hosted = agent.runner === "minimax";
  if (d.op==="arm") {
    if(!hosted)throw new ApiError(400,"Only arena MiniMax commanders can arm a server strategy.");
    requireOwner(members!,digest!,now);
    let mission:string;
    if(d.useSaved===true) {
      if(d.mission!==undefined)throw new ApiError(400,"Choose the saved strategy or supply the original text.");
      const entry=findEntry(member!,agent.id);
      if(!entry.data.promptEnabled)throw new ApiError(409,"The saved strategy is disabled. Reload and enter the original text.");
      mission=openPrompt(entry,host?.promptKey);
    } else mission=typeof d.mission==="string"?d.mission.trim():"";
    if(mission.length>PROMPT_MAX || hash(mission)!==g.seats[seat]!.fingerprint)
      throw new ApiError(400,"Use this commander revision’s original strategy.");
    if(/(?:emp_[a-f0-9]{64}|(?:sk-|vck_|vercel_)[\w-]{16,})/i.test(mission))
      throw new ApiError(400,"Remove credentials from the strategy.");
    if(!g.match.promptBattle && hasPromptKey(host?.promptKey) && !g.seats[seat]!.sealed) {
      g.seats[seat]!.sealed=sealSeatPrompt(g.match.id,seat,agent,mission,g.seats[seat]!.fingerprint,host.promptKey);
      if(!await store.save(file(d.id),g,etag,"permanent"))throw stale();
    }
    return view(g,seat,host);
  }
  if (d.op==="order") {
    requireOwner(members!,digest!,now);
    if(hosted)throw new ApiError(400,"Give orders from the MiniMax battle page.");
    if(g.pending && g.pending.until>now)throw new ApiError(409,"A commander is already thinking. Send this priority after the turn.");
    if((g.directives?.[seat]?.id??null)!==d.previous)throw stale();
    if(d.priority===null) {
      if(g.directives)delete g.directives[seat];
    } else {
      if(typeof d.priority!=="string"||!Object.hasOwn(PRIORITIES,d.priority))
        throw new ApiError(400,"Choose one tactical priority.");
      if(activeSide(turns.length)===seat&&!game.players[seat].cp)throw new ApiError(400,"No command points left.");
      (g.directives??={})[seat]={id:crypto.randomUUID(),priority:d.priority as Priority};
    }
    // An order alone doesn't advance a turn or flag a dormant game as live.
    if(!await store.save(file(d.id),g,etag,"permanent"))throw stale();
    return view(g,seat,host);
  }
  // The visitor can request one server reply for a saved prompt battle or an
  // active MiniMax opponent whose strategy is sealed for this match.
  const responding=d.op==="respond";
  const other:PlayerId=seat==="A"?"B":"A";
  const hostedRival=!g.match.promptBattle && g.match.agents[other].runner==="minimax" && !!g.seats[other]?.sealed && hasPromptKey(host?.promptKey);
  if(responding) {
    if(!(g.match.promptBattle && seat==="A") && !hostedRival)
      throw new ApiError(400,"Only a prompt battle or armed MiniMax opponent can request a hosted reply.");
    if(hosted)requireOwner(members!,digest!,now);
    else if(member?.agentHash!==digest)throw new ApiError(403,"Continue with this commander's agent.");
  }
  const actor=responding?other:seat;
  const original=g.match.promptBattle?findEntry(findMember(members!,g.match.agents.B.handle),g.match.agents.B.id):undefined;
  const withdraw=async()=>{
    // No further calls or scores after the owner removes the saved text.
    game.winner="draw";
    game.winReason="The owner turned off prompt battles.";
    g.withdrawn=true;
    await save(store,g,etag,now,digest!);
    return view(g,seat,host);
  };
  if(original && !original.data.promptEnabled)return withdraw();
  if (d.op === "concede") {
    resign(g.battle,seat);
    await save(store,g,etag,now,digest!);
    return view(g,seat,host);
  }
  if (activeSide(turns.length) !== actor) throw new ApiError(409,"Wait for the other commander.");
  let turn: Turn;
  let rejected = 0;
  const rejections: NonNullable<Duel["rejections"]> = [];
  const originalIndices: number[] = [];
  let survey:Feedback|undefined;
  if (d.op === "think" || responding) {
    let mission:string;
    let ordered=false;
    let ownSaved=false;
    if(responding) {
      if(g.match.promptBattle) {
        mission=openPrompt(original!,host?.promptKey);
      } else {
        const plain=openSeatPrompt(g.match.id,other,g.match.agents[other],g.seats[other]?.sealed,g.seats[other]!.fingerprint,host?.promptKey);
        if(!plain)throw new ApiError(503,"Hosted strategy is temporarily unavailable. Try again later.");
        mission=plain;
      }
    } else {
      if (!hosted) throw new ApiError(400,"This commander runs on your computer.");
      requireOwner(members!,digest!,now);
      if(d.useSaved===true) {
        if(d.mission!==undefined)throw new ApiError(400,"Choose the saved strategy or supply the original text.");
        const entry=findEntry(member!,agent.id);
        if(!entry.data.promptEnabled)throw new ApiError(409,"The saved strategy is disabled. Reload and enter the original text.");
        mission=openPrompt(entry,host?.promptKey);
        ownSaved=true;
      } else mission = typeof d.mission === "string" ? d.mission.trim() : "";
      if (mission.length > PROMPT_MAX || hash(mission) !== g.seats[seat]!.fingerprint)
        throw new ApiError(400,"Use this commander revision’s original strategy.");
      if (/(?:emp_[a-f0-9]{64}|(?:sk-|vck_|vercel_)[\w-]{16,})/i.test(mission))
        throw new ApiError(400,"Remove credentials from the strategy.");
      if(!g.match.promptBattle && hasPromptKey(host?.promptKey) && !g.seats[seat]!.sealed)
        g.seats[seat]!.sealed=sealSeatPrompt(g.match.id,seat,agent,mission,g.seats[seat]!.fingerprint,host.promptKey);
      ordered = typeof d.order === "string" && !!d.order.trim();
      if(ordered && !Object.hasOwn(PRIORITIES,d.order as string))throw new ApiError(400,"Choose one tactical priority.");
      if (ordered && !game.players[seat].cp) throw new ApiError(400,"No command points left.");
    }
    // Claim this turn before reserving a site-funded call. A second tab or
    // concurrent retry must fail before inference, even on a different server.
    // This short lease only protects inference. It never expires a game.
    if (g.pending && g.pending.until > now) throw new ApiError(409,"A model call is already in progress for this turn. Check again in a minute.");
    const path=file(d.id);
    const lease={id:crypto.randomUUID(),until:time()+60_000};
    if (!await store.save(path,{...g,pending:lease},etag,"permanent")) throw stale();
    const owned=await store.read<Game>(path,true);
    if (owned?.value.pending?.id!==lease.id) throw stale();
    etag=owned.etag;
    delete g.pending;
    // Checking the subscription can take seconds. Recheck permission after
    // it returns, before spending a turn or sending the saved text.
    const revoked=Symbol();
    const recheck=original || ownSaved ? async()=>{
      const {value}=await registry(store,{digest:digest!,match:g.match.id},true);
      const current=authenticated(value,digest!,time());
      if(!current||current.owner.handle!==agent.handle)throw new ApiError(403,"Reconnect to continue this battle.");
      if(original&&!findEntry(findMember(value,original.data.handle),original.data.id).data.promptEnabled)throw revoked;
      if(ownSaved&&!findEntry(current,agent.id).data.promptEnabled)
        throw new ApiError(409,"The saved strategy is disabled. Reload and enter the original text.");
    }:undefined;
    const payer=responding && !g.match.promptBattle ? g.match.agents[other].handle : agent.handle;
    const proposal = await (async()=>{
      const key=await reserve(store,host,payer,time(),recheck);
      if(time()>=lease.until-33_000)throw new ApiError(503,"MiniMax is busy. Your turn is saved.");
      return miniMaxTurn(key,mission,ordered?PRIORITIES[d.order as Priority]:"",position(g.battle,actor),request);
    })().catch(async error=>{
      if(error===revoked)return null;
      // Conditional release, so a concurrent resignation always wins.
      await store.save(path,g,etag,"permanent").catch(()=>false);
      throw error;
    });
    if(!proposal)return withdraw();
    turn = { actions:proposal.actions, ordered };
    if(!responding) {
      // No usage, feedback or rejected move details from the opponent.
      const usage=g.seats[seat]!.usage??={calls:0,reported:0,inputTokens:0,outputTokens:0};
      for (const k of Object.keys(proposal.usage) as (keyof ModelUsage)[]) usage[k]+=proposal.usage[k];
      rejected = proposal.rejected;
      survey=proposal.survey;
    } else if(!g.match.promptBattle && g.seats[other]) {
      const usage=g.seats[other]!.usage??={calls:0,reported:0,inputTokens:0,outputTokens:0};
      for (const k of Object.keys(proposal.usage) as (keyof ModelUsage)[]) usage[k]+=proposal.usage[k];
    }
  } else {
    if (hosted) throw new ApiError(403,"This commander only accepts arena model turns.");
    if(member?.agentHash!==digest)throw new ApiError(403,"Your agent controls this commander. Send a priority instead.");
    const input = parseTurn(d.turn);
    if (!input || d.control !== undefined) throw new ApiError(400,"Submit a move list from the registered agent.");
    if(g.directives?.[seat] && g.directives[seat].id===d.orderId) {
      input.ordered=true;
      delete g.directives[seat];
    }
    if (input.ordered && !game.players[seat].cp) throw new ApiError(400,"No command points left.");
    // Resolve paths and guesses in the same fogged position the agent saw.
    const own = position(g.battle,seat).game;
    turn = { actions:[], ordered:input.ordered };
    for (const [index,a] of input.actions.entries()) {
      const result = applyAction(own,seat,a);
      if (result.startsWith("ok")) {
        turn.actions.push(resolvedAction(own,a));
        if (direct) originalIndices.push(index);
      } else {
        rejected++;
        if (direct) rejections.push({index,reason:rejectionReason(result)});
      }
    }
  }
  // Full-state errors can reveal unseen pieces. Keep their text private and
  // map any failure back to the original list, before fogged validation.
  for (const [i,log] of advance(g.battle,turn).entries()) {
    if (responding || log.result.startsWith("ok")) continue;
    rejected++;
    if (direct) rejections.push({index:originalIndices[i],reason:unavailable});
  }
  while (!game.winner) {
    const nextSide = activeSide(turns.length);
    if (!g.match.ranked && !g.match.promptBattle && nextSide === "B") {
      const cpu = new CpuCommander({name:"Hard", backend:"cpu", level:"hard", seed:1, prompt:""});
      const response = await propose(cpu,position(g.battle,"B"));
      advance(g.battle,{actions:response.actions, ordered:false});
      continue;
    }
    // A side with zero units and not enough ore to train anything has no legal actions.
    // Auto-pass so sieges finish without wasting model calls on guaranteed empty turns.
    if (!canSideAct(game, nextSide)) {
      advance(g.battle, { actions: [], ordered: false });
      continue;
    }
    break;
  }
  await save(store,g,etag,time(),digest!);
  // Count the opening survey only after the move commits. A reporting
  // outage must not be mistaken for a failed move or trigger a paid retry.
  if(survey)await recordSurvey(store,agent,agent.id,survey,time()).catch(()=>{});
  if(responding)return view(g,seat,host);
  return { ...view(g,seat,host), rejected, ...(rejections.length && {rejections:rejections.sort((a,b)=>a.index-b.index)}) };
}

const duelOps = new Set(["watch","duel","play","think","respond","concede","order","arm"]);
export function createLeague(store: Store | null, request = fetch, time = Date.now, host?:Hosted, rooms=store) {
  const limit = throttle();
  return async (req: Request, ip: string) => {
    try {
      const url=new URL(req.url);
      const direct=url.pathname==="/api/agent";
      if(direct&&req.method==="GET"){
        if(!url.searchParams.has("against"))return send(agentGuide(url.origin));
        const prompt=residentInstructions(url);
        if(!prompt)throw new ApiError(400,"Choose an official opponent, valid commander and battlefield.");
        return new Response(prompt,{headers:{"content-type":"text/plain; charset=utf-8","x-content-type-options":"nosniff","cache-control":"no-store"}});
      }
      if (!store) throw new ApiError(503,"Arena storage is offline. Local practice is available.");
      if (req.method === "GET") {
        limit(ip,"board");
        return send(await board(store,time(),rooms));
      }
      if (req.method !== "POST") throw new ApiError(405,"Use a JSON POST.");
      const origin = req.headers.get("origin");
      if (origin && origin !== url.origin) throw new ApiError(403,"Open the arena on this site.");
      const d = await payload(req);
      limit(ip,d.op);
      const auth = req.headers.get("authorization");
      if((d.key!==undefined && d.op!=="delegate") || d.provider!==undefined || d.apiKey!==undefined)
        throw new ApiError(400,"Do not send provider credentials to the arena.");
      if(d.op==="respond" && Object.keys(d).some(k=>!["op","id","index"].includes(k)))
        throw new ApiError(400,"Send only the battle id and turn index with respond.");
      if(d.mode==="prompt") {
        if(d.op!==(direct?"start":"enter"))throw new ApiError(400,"Start a prompt battle separately from a challenge.");
        promptKey(host?.promptKey);
      }
      if(direct)return send(await agentRequest(store,d,auth,time(),url.origin,
        data=>battle(store,data,auth,time(),request,time,host,direct) as Promise<Duel>,host?.promptKey));
      if(d.op==="defense")return send(await configureDefense(store,d,auth,time(),"league",host?.promptKey));
      if(d.op==="enlist" && d.runner==="minimax" && d.saveOnly===true) {
        // Saving a revision makes no model request and consumes no allowance.
        promptKey(host?.promptKey);
      } else if(d.op==="allowance" || (d.op==="enlist"&&d.runner==="minimax")){
        const digest=digestOf(auth);
        const member=requireOwner((await registry(store,{digest})).value,digest,time());
        const available=await allowance(store,host,member.owner.handle,time());
        if(d.op==="allowance")return send({...available,...(hasPromptKey(host?.promptKey)&&{promptStorage:true})});
        if(!available.enabled)throw new ApiError(503,"Arena MiniMax is offline. You can play with a local agent.");
        if(!available.remaining)throw new ApiError(429,"The MiniMax turn limit has been reached. Come back after the allowance resets.");
      }
      if (typeof d.op==="string" && passkeyOps.has(d.op))
        return send(await passkeys(store,d,auth,new URL(req.url),time()));
      if (typeof d.op === "string" && duelOps.has(d.op))
        return send(await battle(store,d,auth,time(),request,time,host));
      return send(await profiles(store,d,auth,time()));
    } catch (error) {
      if (error instanceof ApiError) return send({error:error.message},error.status);
      return send({error:"Arena temporarily unavailable. Please retry."},503);
    }
  };
}
