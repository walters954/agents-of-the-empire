import { activeSide, advance, begin, parseTurn, position, resign, resolvedAction, type Battle, type Turn } from "../arena/match.ts";
import { BATTLE_ID, DELAY, PRIORITIES, PROMPT_MAX, REPLAY_LIFETIME, sideOf, type Directive, type Duel, type Leaderboard, type MatchInfo, type MatchSummary, type Priority, type Spectacle } from "../arena/league.ts";
import { propose } from "../arena/commander.ts";
import { ApiError } from "../arena/protocol.ts";
import { CpuCommander } from "../cpu.ts";
import type { PlayerId } from "../rules.ts";
import { applyAction, score } from "../sim.ts";
import { personalTurn } from "./ai.ts";
import { passkeyOps, passkeys } from "./passkeys.ts";
import { payload, send, throttle } from "./api.ts";
import { authenticated, digestOf, findEntry, findMember, profiles, registry, report, requireOwner, standings, type Message, type Registry } from "./rankings.ts";
import { hash } from "./rooms.ts";
import type { Store } from "./store.ts";

type Secret = { fingerprint: string };
interface Game {
  match: MatchInfo;
  seats: {A: Secret; B: Secret | null};
  battle: Battle;
  updated: number;
  pending?: {id:string; until:number};
  settled?: true;
  directives?:Partial<Record<PlayerId,Directive>>;
}
const file = (id: string) => `league/v1/games/${id}.json`;
const stale = () => new ApiError(409,"The turn changed. Fetch the latest position.");
const missing = () => new ApiError(404,"Battle not found. Recordings last 24 hours.");

function createGame(r: Registry, id: string): Game {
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
function summary(g: Game): MatchSummary {
  const {game,turns} = g.battle;
  const {winner} = game;
  const {id,agents,options,ranked,started}=g.match;
  const result: MatchSummary = { id, agents, options, ranked, started, round:game.turn, updated:g.updated,
    index:turns.length, next:winner?undefined:activeSide(turns.length), winner };
  if (winner) {
    // Both commanders must have taken a turn for a forfeit to count.
    result.counted = turns.length >= 2;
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

async function save(store: Store, g: Game, etag: string | undefined, now: number) {
  g.updated = now;
  delete g.pending;
  if(g.battle.game.winner)delete g.directives;
  g.battle.game.events = g.battle.game.events.slice(-120);
  if (!await store.save(file(g.match.id),g,etag,"permanent")) throw stale();
  if (g.battle.game.winner) await settle(store,g);
  else await report(store,summary(g));
}

async function load(store: Store, id: string, write: boolean, known?:Registry) {
  const row = await store.read<Game>(file(id),write);
  let g = row?.value;
  if (!g) {
    const r=known??(await registry(store)).value;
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

async function board(store: Store, now: number): Promise<Leaderboard> {
  return standings((await registry(store)).value,now);
}

function watch(g: Game): Spectacle {
  // No partial turn, agent observation, order text, prompt or thinking is public.
  const {game,turns} = g.battle;
  const delay = game.winner ? 0 : DELAY;
  const count = game.winner ? turns.length : Math.max(0,Math.floor(turns.length / 2) - delay) * 2;
  return { ...summary(g), turns:turns.slice(0,count), delay };
}

function view(g: Game, seat: PlayerId): Duel {
  return { seat, match:summary(g), ...position(g.battle,seat), directive:g.directives?.[seat] };
}

async function battle(store: Store, d: Message, auth: string | null, now: number, request: typeof fetch, time: () => number) {
  if (typeof d.id !== "string" || !BATTLE_ID.test(d.id)) throw missing();
  const digest = d.op === "watch" ? undefined : digestOf(auth);
  // Membership is checked for each authenticated request. Revoking a
  // runner immediately removes access to games already in progress.
  const members=digest ? (await registry(store)).value : undefined;
  const member=members&&digest?authenticated(members,digest,now):undefined;
  if(digest&&!member) throw new ApiError(403,"This player credential cannot access that battle.");
  const row = await load(store,d.id,d.op !== "watch" && d.op !== "duel",members);
  if (row.result) {
    if(d.op!=="watch")throw missing();
    return {...row.result,turns:[],delay:0,archived:true} satisfies Spectacle;
  }
  const {g} = row;
  let etag = row.etag;
  if (d.op === "watch") return g.battle.game.winner && now-g.updated>=REPLAY_LIFETIME ?
    {...summary(g),turns:[],delay:0,archived:true} satisfies Spectacle : watch(g);
  const seat = member ? sideOf(g.match,member.owner.handle) : null;
  if (!seat) throw new ApiError(403,"This account is not commanding either side.");
  const {game,turns} = g.battle;
  if (d.op === "duel") {
    // A disconnected writer may have saved its turn just before the index
    // update. Reconcile on reconnect without touching the registry on polls.
    if (!game.winner && turns.length && members?.active.find(m=>m.id===g.match.id)?.index!==turns.length)
      await report(store,summary(g));
    const sameDirective=d.previous===undefined||d.previous===(g.directives?.[seat]?.id??null);
    return d.index === turns.length && !game.winner && sameDirective ? null : view(g,seat);
  }
  if (game.winner || d.index !== turns.length) throw stale();
  const agent = g.match.agents[seat];
  const hosted = ["gateway","anthropic","openai"].includes(agent.runner);
  if (d.op==="order") {
    requireOwner(members!,digest!,now);
    if(hosted)throw new ApiError(400,"Give orders from the connected browser model.");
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
    return view(g,seat);
  }
  if (d.op === "concede") {
    resign(g.battle,seat);
    await save(store,g,etag,now);
    return view(g,seat);
  }
  if (activeSide(turns.length) !== seat) throw new ApiError(409,"Wait for the other commander.");
  let turn: Turn;
  let plan: string | undefined;
  let rejected = 0;
  if (d.op === "think") {
    if (!hosted) throw new ApiError(400,"This commander runs on your computer.");
    const mission = typeof d.mission === "string" ? d.mission.trim() : "";
    if (mission.length > PROMPT_MAX || hash(mission) !== g.seats[seat]!.fingerprint)
      throw new ApiError(400,"Use this commander revision’s original strategy.");
    const ordered = typeof d.order === "string" && !!d.order.trim();
    if (ordered && !game.players[seat].cp) throw new ApiError(400,"No command points left.");
    // Claim this turn before billing the player's provider. A second tab or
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
    const proposal = await personalTurn({
      provider:agent.runner, model:agent.model, key:d.key, mission, order:d.order, plan:d.plan,
    },position(g.battle,seat),request).catch(async error=>{
      // Conditional release, so a concurrent resignation always wins.
      await store.save(path,g,etag,"permanent").catch(()=>false);
      throw error;
    });
    turn = { actions:proposal.actions, ordered };
    plan = proposal.plan;
    rejected = proposal.rejected;
  } else {
    if (hosted) throw new ApiError(403,"This commander only accepts model turns.");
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
    for (const a of input.actions) {
      if (applyAction(own,seat,a).startsWith("ok")) turn.actions.push(resolvedAction(own,a));
      else rejected++;
    }
  }
  rejected += advance(g.battle,turn).filter(log => !log.result.startsWith("ok")).length;
  while (!g.match.ranked && !game.winner && activeSide(turns.length) === "B") {
    const cpu = new CpuCommander({name:"Hard", backend:"cpu", level:"hard", seed:1, prompt:""});
    const response = await propose(cpu,position(g.battle,"B"));
    advance(g.battle,{actions:response.actions, ordered:false});
  }
  await save(store,g,etag,time());
  return { ...view(g,seat), rejected, plan };
}

const duelOps = new Set(["watch","duel","play","think","concede","order"]);
export function createLeague(store: Store | null, request = fetch, time = Date.now) {
  const limit = throttle();
  return async (req: Request, ip: string) => {
    try {
      if (!store) throw new ApiError(503,"Arena storage is offline. Local practice is available.");
      if (req.method === "GET") {
        limit(ip,"board");
        return send(await board(store,time()));
      }
      if (req.method !== "POST") throw new ApiError(405,"Use a JSON POST.");
      const origin = req.headers.get("origin");
      if (origin && origin !== new URL(req.url).origin) throw new ApiError(403,"Open the arena on this site.");
      const d = await payload(req);
      limit(ip,d.op);
      const auth = req.headers.get("authorization");
      if (typeof d.op==="string" && passkeyOps.has(d.op))
        return send(await passkeys(store,d,auth,new URL(req.url),time()));
      if (typeof d.op === "string" && duelOps.has(d.op))
        return send(await battle(store,d,auth,time(),request,time));
      return send(await profiles(store,d,auth,time()));
    } catch (error) {
      if (error instanceof ApiError) return send({error:error.message},error.status);
      return send({error:"Arena temporarily unavailable. Please retry."},503);
    }
  };
}
