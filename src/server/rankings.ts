import { isFormerResident, isResident, MAX_GAMES } from "../arena/residents.ts";
import { randomBytes, randomInt } from "node:crypto";
import { FIELD_IDS, isField, type Field } from "../arena/match.ts";
import { newHandle } from "../arena/handles.ts";
import { ApiError } from "../arena/protocol.ts";
import {
  ACCOUNT_KEY, AGENT_NAME, ASYNC_QUEUE_TTL, BATTLE_ID, CLAIM_CODE, CLAIM_TTL, HANDLE, HARNESS, HOSTED_MODEL, LIVE_WINDOW, MATCH_TTL, MODEL, PROMPT_MAX, QUEUE_TTL, REPLAY_LIFETIME, ROUNDS, RUNNERS, START_RATING,
  games, globalRecord, matchExpired, normalizeClaim, sideOf, type Account, type BattleHistory, type Claim, type ClaimInfo, type Commander, type CommanderPage, type Directory, type Identity,
  type Leaderboard, type MatchSummary, type ModelStanding, type Owner, type Profile, type PromptDirectory, type PromptOpponent, type RecordLine, type Standing, type Standings, type Ticket,
} from "../arena/league.ts";
import { hash } from "./rooms.ts";
import { sealPrompt } from "./prompts.ts";
import type { Store } from "./store.ts";

export interface Entry {
  // The digest alone identifies a revision by default. Publishing the text
  // and saving an encrypted copy for MiniMax are separate, explicit choices.
  data: Commander;
  fingerprint: string;
  prompt?: string;
  sealedPrompt?: string;
  promptLocked?: true;
}
type Handoff = {id:string; digest:string; until:number; attempts:number};
export interface Member {
  resident?: {preferred:string; active:string[]; enabled:boolean};
  tokenHash?: string;
  agentHash?: string;
  claim?: Handoff;
  pair?: Handoff;
  passkey?: {id:string; publicKey:string; counter:number; userId:string; origin:string};
  sessions?: {digest:string; until:number}[];
  owner: Owner;
  entries: Entry[];
  waiting?: Ticket;
  results?: MatchSummary[];
}
export interface Registry {
  members: Member[];
  active: MatchSummary[];
  recent: MatchSummary[];
}
export type Message = Record<string, unknown>;

const indexPath = "league/v1/standings.json";
const id = () => randomBytes(10).toString("hex");
const empty = (): RecordLine => ({ wins: 0, losses: 0, draws: 0 });
const start = () => ({ ...empty(), rating: START_RATING, practice: empty() });
const missing = () => new ApiError(404, "Commander not found.");
const expired = () => new ApiError(401, "Sign in again or reconnect your agent.");
const ownerOnly = () => new ApiError(403,"Only the owner can do that. Claim your player and sign in.");
const invalidClaim = () => new ApiError(400,"Invalid or expired claim. Check the code or ask your agent for a fresh one.");
const handleOf = (s: unknown) => typeof s === "string" ? s.trim().toLowerCase() : "";
const credential=/(?:emp_[a-f0-9]{64}|(?:sk-|vck_|vercel_)[\w-]{16,})/i;
const recent = (r: Registry, now: number) => r.recent.filter(m => m.updated > now - REPLAY_LIFETIME);
export const identity = ({id, handle, name, revision, runner, model, harness}: Identity):Identity => ({
  id, handle, name, revision, runner, model, ...(harness !== undefined && {harness}),
});
export const digestOf = (auth: string | null) => {
  if (!auth?.startsWith("Bearer ") || !ACCOUNT_KEY.test(auth.slice(7))) throw expired();
  return hash(auth.slice(7));
};
export function authenticated(r:Registry,digest:string,now=Date.now()) {
  return r.members.find(m=>m.tokenHash===digest || m.agentHash===digest || m.sessions?.some(s=>s.digest===digest && s.until>now));
}
export function requireOwner(r:Registry,digest:string,now:number) {
  const m=authenticated(r,digest,now);
  if(!m)throw expired();
  if(!m.tokenHash||m.agentHash===digest)throw ownerOnly();
  return m;
}

export interface Lookup {
  digest?:string;
  otherDigest?:string;
  handles?:string[];
  claim?:string;
  passkey?:string;
  commander?:string;
  match?:string;
  queueAt?:number;
  account?:boolean;
  /** Defer reading encrypted text on profile, spectator and status requests. */
  withSavedPrompts?:boolean;
}
export type Mutation<T> = (r:Registry)=>{result:T;save:boolean};
function scope(digest:string,d:Message,now:number):Lookup{
  const against=handleOf(d.against).replace(/^@/,"");
  const handles=[handleOf(d.handle),against].filter(s=>HANDLE.test(s));
  const pairing=d.op==="start" || d.op==="enter";
  const open=pairing&&!against&&d.mode!=="practice"&&d.mode!=="prompt";
  const commander=pairing&&d.mode==="prompt"&&typeof d.opponentId==="string"&&BATTLE_ID.test(d.opponentId)?d.opponentId:undefined;
  const otherDigest=d.op==="delegate"&&typeof d.key==="string"?hash(d.key):undefined;
  return {digest,handles,account:true,otherDigest,commander,queueAt:open?now:undefined,withSavedPrompts:!!commander};
}
export async function registry(store: Store, query:Lookup={},write=false) {
  if(store.league)return {value:await store.league.readRegistry(query),etag:undefined};
  const row = await store.read<Registry>(indexPath, write);
  return { value: row?.value ?? { members: [], active: [], recent: [] } as Registry, etag: row?.etag };
}

// SQL mutations see just the involved players. Local and legacy storage
// use a versioned aggregate and retry the same side-effect-free rules.
export async function change<T>(store: Store,query:Lookup,apply: Mutation<T>): Promise<T> {
  if(store.league)return store.league.changeRegistry(query,apply);
  for (let attempt = 0; attempt < 7; attempt++) {
    const row = await registry(store,query,true);
    const { result, save } = apply(row.value);
    if (!save || await store.save(indexPath, row.value, row.etag, "permanent")) return result;
    await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1) + randomInt(30)));
  }
  throw new ApiError(503, "Several matches just changed. Try again.");
}

function history(r:Registry,m:Member,now:number) {
  const matches=recent(r,now).filter(match=>sideOf(match,m.owner.handle));
  const seen=new Set(matches.map(match=>match.id));
  return matches.concat((m.results||[]).filter(match=>!seen.has(match.id)));
}
function profile(r: Registry, m: Member, now: number): Profile {
  return { owner: m.owner, commanders: m.entries.map(e => e.data),
    recent: history(r,m,now) };
}
export function account(r: Registry, m: Member, now: number, digest:string, commander?:unknown): Account {
  const h=m.owner.handle;
  const ongoing=r.active.filter(match => !matchExpired(match,now) && sideOf(match,h)).sort((a,b)=>b.started-a.started);
  const waiting=m.waiting && m.waiting.until > now ? m.waiting : null;
  const active=commander ? ongoing.find(match=>match.agents[sideOf(match,h)!].id===commander) ?? null :
    !waiting && ongoing.length===1 ? ongoing[0] : null;
  const invitations=r.members.filter(o=>o.waiting?.against===h && o.waiting.until>now)
    .map(o=>{
      const c=findEntry(o,o.waiting!.commander).data;
      return {id:o.waiting!.id,handle:o.owner.handle,name:c.name,runner:c.runner,model:c.model,
        ...(c.harness!==undefined&&{harness:c.harness}),
        rounds:ROUNDS,until:o.waiting!.until,
        ...(o.waiting!.map&&{map:o.waiting!.map})};
    });
  const access=!m.tokenHash?"unclaimed":m.agentHash===digest?"agent":"owner";
  return { ...profile(r,m,now), access, linked:!!m.agentHash, passkey:!!m.passkey, temporary:access==="owner"&&m.tokenHash!==digest,
    linkUntil:access==="owner"&&m.pair&&m.pair.until>now?m.pair.until:undefined,
    active, ongoing, waiting, invitations };
}

// Keep the public fields explicit for both storage backends, including when
// a practice-only player or commander appears on a board for the first time.
const record = ({wins, losses, draws}:RecordLine) => ({wins, losses, draws});
export const publicOwner = (p:Owner):Owner => ({
  handle:p.handle, rating:p.rating, ...record(p), practice:record(p.practice),
});
export function publicStandings({players, commanders, models}:Standings):Standings {
  return {
    players:players.map(publicOwner),
    commanders:commanders.map(c=>({...publicOwner(c), ...identity(c), published:c.published,
      ...(c.promptEnabled && {promptEnabled:true}), ...(c.defense && {defense:record(c.defense)})})),
    models,
  };
}

// Only records with a counted game are eligible. A stable sort keeps member
// and revision order for exact ties, including the first appearance of a model.
function winOrder(a:RecordLine, b:RecordLine) {
  return b.wins-a.wins || b.wins/games(b)-a.wins/games(a) || b.draws-a.draws;
}

// Each commander contributes its counted appearances in this mode. Aggregate
// the known arena model separately from any self-reported model of that name.
export function modelStandings(r:Registry, mode:"ranked"|"practice"|"global"="ranked"):ModelStanding[] {
  type Group={row:ModelStanding; owners:Set<string>; harnesses:Set<string>};
  const byModel=new Map<string,Group>();
  for(const {entries} of r.members)for(const {data:c} of entries){
    const line=mode==="global"?globalRecord(c):mode==="practice"?c.practice:c;
    if(!games(line)||/^(local|unknown|unspecified|agent|compatible|other)$/i.test(c.model))continue;
    const hosted=c.runner==="minimax"||c.runner==="resident";
    const key=String(hosted)+"/"+c.model.toLowerCase();
    let group=byModel.get(key);
    if(!group) {
      group={row:{...empty(),model:c.model,hosted,points:0,commanders:0,players:0,harnesses:[]},
        owners:new Set(),harnesses:new Set()};
      byModel.set(key,group);
    }
    const {row,owners,harnesses}=group;
    owners.add(c.handle);
    const harness=c.harness||(c.runner!=="agent"&&c.runner!=="minimax"?c.runner:"");
    if(harness)harnesses.add(harness);
    row.commanders++;row.players=owners.size;
    row.wins+=line.wins;row.losses+=line.losses;row.draws+=line.draws;
    row.points+=3*line.wins+line.draws;
  }
  return [...byModel.values()].map(({row,harnesses})=>({...row,harnesses:[...harnesses].sort().slice(0,6)}))
    .sort(mode==="ranked"?(a,b)=>b.points-a.points||b.wins/games(b)-a.wins/games(a)||a.model.localeCompare(b.model):winOrder)
    .slice(0,100);
}

export function standings(r: Registry, now: number):Leaderboard {
  const ranked = <T extends Standing>(a: T[]) => a.filter(games)
    .sort((x,y) => y.rating - x.rating || y.wins - x.wins || x.losses - y.losses).slice(0,100);
  const global = <T extends Owner>(a: T[]) => a.map(p=>({...p,...globalRecord(p)}))
    .filter(games).sort(winOrder).slice(0,100);
  const practiced = <T extends Owner>(a: T[]) => a.filter(x=>games(x.practice))
    .sort((x,y)=>winOrder(x.practice,y.practice)).slice(0,100);
  const players=r.members.map(m=>m.owner);
  const commanders=r.members.flatMap(m=>m.entries.map(e=>e.data));
  const sorted=r.active.filter(m=>!matchExpired(m,now)).sort((a,b)=>b.updated-a.updated);
  return {
    live: sorted.filter(m=>now-m.updated<LIVE_WINDOW).slice(0,100),
    paused: sorted.filter(m=>now-m.updated>=LIVE_WINDOW).slice(0,100),
    ...publicStandings({players:ranked(players), commanders:ranked(commanders), models:modelStandings(r)}),
    global:publicStandings({players:global(players), commanders:global(commanders), models:modelStandings(r,"global")}),
    practice:publicStandings({players:practiced(players), commanders:practiced(commanders), models:modelStandings(r,"practice")}),
    recent: recent(r,now),
    waiting: r.members.filter(m => m.waiting && !m.waiting.against && m.waiting.until > now).length,
  };
}
// The directory includes players who haven't finished a ranked match yet.
// Never expose authentication state or the contents of a pending challenge.
export function directoryQuery(d:Message){
  const q=typeof d.query==="string"?handleOf(d.query).replace(/^@/,""):"";
  const offset=d.offset??0;
  if ((d.query!==undefined && typeof d.query!=="string") || !/^[a-z0-9_-]{0,20}$/.test(q) ||
      typeof offset!=="number" || !Number.isSafeInteger(offset) || offset<0)
    throw new ApiError(400,"Search by player name using letters, numbers, underscores or hyphens.");
  return {q,offset,exclude:handleOf(d.exclude)};
}
export function directory(r: Registry, d: Message): Directory {
  const {q,offset,exclude}=directoryQuery(d);
  const matches=r.members.map(m=>m.owner).filter(p=>p.handle!==exclude&&p.handle.includes(q));
  const order=(s:string)=>s===q?0:s.startsWith(q)?1:2;
  matches.sort((a,b)=>order(a.handle)-order(b.handle)||a.handle.localeCompare(b.handle,"en"));
  const players=matches.slice(offset,offset+12);
  return {players,total:matches.length,next:offset+12<matches.length?offset+12:null};
}
// Opted-in newcomers should be discoverable before their first real game.
export const historyPageSize=30;
export function historyOffset(d:Message) {
  const offset=d.offset??0;
  if(typeof offset!=="number"||!Number.isSafeInteger(offset)||offset<0)throw new ApiError(400,"Use a valid page offset.");
  return offset;
}
// Local storage only keeps the latest results. Postgres keeps them all.
function battles(r:Registry,d:Message):BattleHistory {
  const offset=historyOffset(d),end=offset+historyPageSize;
  return {matches:r.recent.slice(offset,end),total:r.recent.length,next:end<r.recent.length?end:null};
}
export const promptPageSize=12;
export function promptQuery(d:Message) {
  const q=handleOf(d.query).replace(/^@/,"");
  const offset=d.offset??0;
  if((d.query!==undefined && typeof d.query!=="string") || (q && !AGENT_NAME.test(q)) ||
     typeof offset!=="number" || !Number.isSafeInteger(offset) || offset<0)
    throw new ApiError(400,"Search by commander name or player handle.");
  return {q,offset};
}
export const publicPrompt=({id,name,revision,handle,defense}:Commander):PromptOpponent=>({
  commanderId:id,name,revision,handle,defense:defense?record(defense):empty(),
});
function prompts(r:Registry,d:Message):PromptDirectory {
  const {q,offset}=promptQuery(d);
  const rows=r.members.flatMap(m=>m.entries).filter(e=>e.data.promptEnabled && e.sealedPrompt &&
    (e.data.name.toLowerCase().includes(q)||e.data.handle.includes(q))).map(e=>publicPrompt(e.data));
  rows.sort((a,b)=>b.defense.wins-a.defense.wins || (a.commanderId<b.commanderId?-1:1));
  const end=offset+promptPageSize;
  return {commanders:rows.slice(offset,end),total:rows.length,next:end<rows.length?end:null};
}

export function findMember(r: Registry, handle: unknown) {
  const name = handleOf(handle);
  const m = r.members.find(m => m.owner.handle === name);
  if (!m) throw new ApiError(404, "Player not found.");
  return m;
}
export function findEntry(m: Member, key: unknown): Entry {
  const e = m.entries.find(entry => entry.data.id === key);
  if (!e) throw missing();
  return e;
}

// A runner needs both a current credential and the exact strategy. If the
// owner opts out, even a still-linked runner cannot reverse that decision.
export async function configureDefense(store:Store,d:Message,auth:string|null,now:number,source:"agent"|"league",key?:string) {
  const digest=digestOf(auth);
  if(typeof d.commanderId!=="string" || !BATTLE_ID.test(d.commanderId) || typeof d.enabled!=="boolean" ||
     Object.keys(d).some(k=>!["op","commanderId","enabled","prompt"].includes(k)) || (!d.enabled && d.prompt!==undefined))
    throw new ApiError(400,"Supply a commanderId and enabled flag. Include the original prompt only when enabling.");
  return change(store,{digest,account:true,withSavedPrompts:true},r=>{
    const m=source==="league"?requireOwner(r,digest,now):authenticated(r,digest,now);
    if(!m)throw expired();
    const entry=findEntry(m,d.commanderId);
    if(source==="agent") {
      if(m.agentHash!==digest || entry.data.runner!=="agent")
        throw new ApiError(403,"Use the play key for your own local agent commander.");
      if(entry.promptLocked && d.enabled)throw new ApiError(403,"Only the owner can turn prompt battles back on.");
    }
    if(d.enabled){
      const text=typeof d.prompt==="string"?d.prompt.trim():"";
      if(!text || text.length>PROMPT_MAX || hash(text)!==entry.fingerprint)
        throw new ApiError(400,"Use this commander's original strategy to enable prompt battles.");
      if(credential.test(text))throw new ApiError(400,"Remove credentials from the strategy.");
      entry.sealedPrompt=sealPrompt(entry,text,key);
      entry.data.promptEnabled=true;
      delete entry.promptLocked;
    } else {
      delete entry.sealedPrompt;
      delete entry.data.promptEnabled;
      if(source==="league")entry.promptLocked=true;
    }
    return {result:account(r,m,now,digest),save:true};
  });
}

function enlist(m: Member, d: Message) {
  const name = typeof d.name === "string" ? d.name.trim() : "";
  const model = typeof d.model === "string" ? d.model.trim() : "";
  const runner = RUNNERS.find(s => d.runner === s);
  const fingerprint = d.fingerprint;
  const harness=runner==="minimax"?"arena":typeof d.harness==="string"?d.harness.trim().toLowerCase():undefined;
  if(d.harness!==undefined && (!harness||!HARNESS.test(harness)||/^(?:sk-|emp_|vck_|vercel_|arena$)/i.test(harness)||credential.test(harness)))
    throw new ApiError(400,"Use a short public harness label like opencode. Omit it if unknown.");
  if (!AGENT_NAME.test(name)||credential.test(name)) throw new ApiError(400, "Choose a public commander name of 1–22 characters starting with a letter or number.");
  if (!runner || !MODEL.test(model) || model.length > 120 || /^(?:sk-|emp_|vck_|vercel_)/i.test(model)||credential.test(model))
    throw new ApiError(400, "Choose a runner and a valid model name. Never use a key as a name.");
  if (runner==="minimax" && model!==HOSTED_MODEL) throw new ApiError(400,"Choose the current arena model.");
  if (typeof fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(fingerprint) || fingerprint === hash(""))
    throw new ApiError(400, "A non-empty strategy fingerprint is required.");
  const named = m.entries.filter(e => e.data.name.toLowerCase() === name.toLowerCase());
  const existing = named.find(e => e.fingerprint === fingerprint && e.data.runner === runner && e.data.model === model && (!harness || e.data.harness===harness));
  if (d.expected !== undefined && (!existing || existing.data.id !== d.expected))
    throw new ApiError(400, "Use this revision’s original strategy or create a new revision.");
  if (existing) return {commander:existing.data.id,added:false};
  if (m.entries.length >= 32) throw new ApiError(409, "This account has reached 32 commander revisions.");
  const data: Commander = {
    id:id(), name, revision:named.length + 1, handle:m.owner.handle,
    runner, model, harness, published:false, ...start(),
  };
  m.entries.push({ data, fingerprint });
  return {commander:data.id,added:true};
}

const staleInvite=()=>new ApiError(409,"That invitation changed or expired. Check status for current invitations.");
function opponentHandle(m:Member,d:Message) {
  const required=d.op==="challenge"||d.op==="accept"||d.op==="decline"||d.invitationId!==undefined;
  if(!required && (d.against===undefined || (d.op==="enter"&&d.against==="")))return "";
  const against=handleOf(d.against).replace(/^@/,"");
  if(!HANDLE.test(against)||against===m.owner.handle)throw new ApiError(400,"Choose another player's handle in against.");
  return against;
}
function invitationId(value:unknown) {
  if(typeof value!=="string"||!BATTLE_ID.test(value))throw new ApiError(400,"Use the invitationId from status.");
  return value;
}
// A retry can find exactly the battle that consumed this ticket, even after
// the turn advances. Keep the invitation ID out of public match data.
const invitedMatch=(recipient:string,ticket:string)=>hash("challenge:"+recipient+":"+ticket).slice(0,20);

function cancelExpired(r: Registry, now: number) {
  const before = r.active.length;
  r.active = r.active.filter(match => !matchExpired(match, now));
  return r.active.length !== before;
}

function enter(r: Registry, m: Member, d: Message, now: number, against=opponentHandle(m,d),directAgent=false): boolean {
  const expiredRemoved = cancelExpired(r, now);
  const {handle} = m.owner;
  const mine = findEntry(m,d.commander).data;
  const promptBattle=d.mode==="prompt";
  if (d.mode !== "ranked" && d.mode !== "practice" && !promptBattle) throw new ApiError(400, "Choose ranked, practice or prompt.");
  if (promptBattle) {
    if ((d.op!=="enter" && d.op!=="start") || d.against!==undefined || against || d.invitationId!==undefined ||
        d.ticket!==undefined || typeof d.opponentId!=="string" || !BATTLE_ID.test(d.opponentId))
      throw new ApiError(400,"Choose an enabled opponentId for a prompt battle without a challenge or queue ticket.");
  } else if(d.opponentId!==undefined)throw new ApiError(400,"Use mode prompt with an opponentId.");
  if(d.residentCommander!==undefined && (!isResident(against)||typeof d.residentCommander!=="string"||!BATTLE_ID.test(d.residentCommander)))
    throw new ApiError(400,"Select an active official commander and its player.");
  const ranked = d.mode === "ranked";
  if (against && !ranked) throw new ApiError(400,"Challenges require ranked matchmaking.");
  const ticket=d.op==="accept"||d.invitationId!==undefined?invitationId(d.invitationId):undefined;
  let chosen:Field|undefined;
  if(d.map!==undefined) {
    if(!promptBattle && (!ranked || !against || ticket || !["challenge","start","enter"].includes(String(d.op))))
      throw new ApiError(400,"Choose a map when sending a direct challenge or starting a prompt battle.");
    if(d.map!=="random") {
      if(!isField(d.map))throw new ApiError(400,"Choose random, valley, pass or reach for the map.");
      chosen=d.map;
    }
  }
  // Keep one game per commander so a retry cannot accidentally start a
  // second battle. Other commanders on this account remain available.
  const active = r.active.find(match => match.agents.A.id === mine.id || (!match.promptBattle && match.agents.B.id === mine.id));
  if (active) {
    if (active.ranked!==ranked || !!active.promptBattle!==promptBattle || (promptBattle && active.agents.B.id!==d.opponentId) ||
        (d.residentCommander && !Object.values(active.agents).some(a=>a.id===d.residentCommander)) || (against && !sideOf(active,against)) || (ticket && active.id!==invitedMatch(handle,ticket)) ||
        (chosen && chosen!==active.options.field))
      throw new ApiError(409,"This commander is already in another battle. Check status.");
    return expiredRemoved;
  }
  const current = m.waiting && m.waiting.until > now ? m.waiting : null;
  if (current && (promptBattle || current.commander !== mine.id || current.against !== against))
    throw new ApiError(409,"Leave the current queue before changing commanders or opponents.");
  if(current && !ranked && d.op==="start")
    throw new ApiError(409,"Switch an open queue to practice with the practice operation and its current ticket.");
  if(current && d.map!==undefined && current.map!==chosen)
    throw new ApiError(409,"Cancel the existing invitation before changing its map.");
  let rival: Identity;
  let matchId:string|undefined;
  if(isFormerResident(against))throw new ApiError(409,"This player has left the official league. Choose another opponent.");
  const official=ranked && isResident(against);
  if (official) {
    if(ticket || (!m.tokenHash && !directAgent) || (mine.runner!=="agent" && mine.runner!=="minimax"))
      throw new ApiError(403,"Challenge an official player through the agent API or sign in for browser play.");
    const target=findMember(r,against), info=target.resident;
    if(!info?.enabled)throw new ApiError(409,"This official player is offline.");
    if(r.active.filter(game=>sideOf(game,against)).length>=MAX_GAMES)
      throw new ApiError(409,"This player has five games in progress. Try again later.");
    const selected=typeof d.residentCommander==="string"?d.residentCommander:info.preferred;
    if(!info.active.includes(selected))throw new ApiError(409,"Choose an active official commander.");
    rival=findEntry(target,selected).data;
    if(rival.runner!=="resident")throw missing();
  } else if (ranked) {
    const target=against?findMember(r,against):undefined;
    const opponent = target ? (target.waiting?.against===handle && target.waiting.until>now ? target : undefined) :
      r.members.filter(o => o !== m && o.waiting && o.waiting.until > now && !o.waiting.against)
      .sort((x,y) => x.waiting!.until - y.waiting!.until)[0];
    if(ticket && opponent?.waiting?.id!==ticket)throw staleInvite();
    if (!opponent) {
      const ttl = against || d.correspondence === true ? ASYNC_QUEUE_TTL : QUEUE_TTL;
      if (current && (against || current.until - now > ttl / 2)) return expiredRemoved;
      m.waiting = { id: current?.id ?? id(), commander:mine.id, against, until:now + ttl, ...(chosen&&{map:chosen}) };
      return true;
    }
    if(against) {
      // A reciprocal challenge also accepts the first ticket. Neither
      // player can quietly change its terms once issued.
      if(d.map!==undefined && opponent.waiting!.map!==chosen)
        throw new ApiError(409,"The incoming invitation has different map settings. Check status before accepting.");
      chosen=opponent.waiting!.map;
      matchId=invitedMatch(handle,opponent.waiting!.id);
    }
    rival = findEntry(opponent,opponent.waiting!.commander).data;
    delete opponent.waiting;
  } else if(promptBattle) {
    const target=r.members.flatMap(p=>p.entries).find(e=>e.data.id===d.opponentId);
    if(!target)throw missing();
    if(target.data.handle===handle)throw new ApiError(400,"Choose another player's saved prompt.");
    if(!target.data.promptEnabled || !target.sealedPrompt)
      throw new ApiError(409,"This commander is not available for prompt battles.");
    rival={...identity(target.data),runner:"minimax",model:HOSTED_MODEL,harness:"arena"};
  } else {
    rival = { id:"hard", name:"Hard", runner:"cpu", revision:1, model:"hard", handle:"" };
  }
  delete m.waiting;
  const [A,B] = ranked && randomInt(2) ? [identity(rival),identity(mine)] : [identity(mine),identity(rival)];
  const field = ranked || promptBattle ? (chosen??FIELD_IDS[randomInt(FIELD_IDS.length)]) : "valley";
  // Both sides charge one player here: 80 successful turns exceed the 60-attempt weekly limit.
  const extraWeek = promptBattle && A.runner==="minimax";
  r.active.push({ id:matchId??id(), agents:{A,B}, options:{field,rounds:ROUNDS}, ranked, ...(promptBattle && {promptBattle:true}), started:now,
    ...(official && {resident:"challenge",residentStatus:A.runner==="resident"?"queued":"opponent"}),
    ...(extraWeek && {expiresAt:now+2*MATCH_TTL}), index:0, round:1, updated:now, next:"A", winner:null });
  return true;
}

function claimTarget(r:Registry, ref:unknown, now:number, mode:"claim"|"login"|"any"="claim") {
  if(typeof ref!=="string"||!BATTLE_ID.test(ref))throw invalidClaim();
  const m=r.members.find(m=>m.claim?.id===ref);
  if(!m?.claim || m.claim.until<=now || m.claim.attempts<=0) throw invalidClaim();
  if(mode==="claim" && m.tokenHash) throw invalidClaim();
  if(mode==="login" && (!m.tokenHash || !m.agentHash)) throw invalidClaim();
  if(mode==="any" && m.tokenHash && !m.agentHash) throw invalidClaim();
  return m;
}

async function ownership(store:Store,d:Message,digest:string,now:number) {
  if(d.op==="claimStart" || d.op==="loginStart") {
    return change(store,{digest},r=>{
      const m=authenticated(r,digest,now);
      if(!m)throw expired();
      if(d.op==="claimStart") {
        if(m.tokenHash)throw new ApiError(409,"This player already has an owner.");
        return {result:{...issueClaim(m,now),kind:"claim" as const},save:true};
      }
      if(m.agentHash!==digest)throw new ApiError(403,"Use a connected agent credential to issue a browser login link.");
      return {result:{...issueClaim(m,now),kind:m.tokenHash?"login" as const:"claim" as const},save:true};
    });
  }
  const isLogin=d.op==="agentLogin";
  // A new browser key is generated in the human's browser. The CLI never
  // learns it. A failed attempt and a successful handoff both commit by CAS.
  const result=await change<Account|null>(store,{digest,claim:typeof d.id==="string"?d.id:undefined,account:true},r=>{
    const m=claimTarget(r,d.id,now,isLogin?"login":"claim");
    if(authenticated(r,digest,now))throw new ApiError(409,"Use a fresh owner credential.");
    const code=typeof d.code==="string"?normalizeClaim(d.code):"";
    if(d.handle!==m.owner.handle || !CLAIM_CODE.test(code) || hash(m.claim!.id+code)!==m.claim!.digest) {
      if(--m.claim!.attempts===0)delete m.claim;
      return {result:null,save:true};
    }
    if(isLogin) {
      m.sessions=[...(m.sessions||[]).filter(s=>s.until>now),{digest,until:now+86_400_000}].slice(-5);
    } else {
      if(typeof d.keepAgent!=="boolean")throw new ApiError(400,"Choose whether the agent may continue playing.");
      m.tokenHash=digest;
      if(!d.keepAgent)delete m.agentHash;
    }
    delete m.claim;
    return {result:account(r,m,now,digest),save:true};
  });
  if(!result)throw invalidClaim();
  return result;
}

function issueClaim(m:Member,now:number,kind:"claim"|"pair"="claim"):Claim {
  const ref=id();
  const code=randomBytes(5).toString("hex").toUpperCase();
  const until=now+CLAIM_TTL;
  m[kind]={id:ref,digest:hash(ref+code),until,attempts:5};
  return {id:ref,handle:m.owner.handle,until,code:code.slice(0,5)+"-"+code.slice(5)};
}

// Existing owners can pair a fresh agent in one private prompt without
// giving the agent an owner key, requiring a download or sharing a login.
export async function connectAgent(store:Store,d:Message,auth:string|null,now:number) {
  const digest=digestOf(auth);
  const failed=()=>new ApiError(400,"Invalid or expired connection. Ask the owner for a fresh connection prompt.");
  const result=await change<Account|null>(store,scope(digest,d,now),r=>{
    const m=r.members.find(m=>m.owner.handle===d.handle);
    if(m?.agentHash===digest)return {result:account(r,m,now,digest),save:false};
    if(!m?.tokenHash||m.agentHash||!m.pair||m.pair.id!==d.id||m.pair.until<=now||authenticated(r,digest,now))throw failed();
    const code=typeof d.code==="string"?normalizeClaim(d.code):"";
    if(!CLAIM_CODE.test(code)||hash(m.pair.id+code)!==m.pair.digest) {
      if(--m.pair.attempts===0)delete m.pair;
      return {result:null,save:true};
    }
    m.agentHash=digest;
    delete m.pair;
    return {result:account(r,m,now,digest),save:true};
  });
  if(!result)throw failed();
  return result;
}

function selectCommander(r:Registry,m:Member,d:Message,against:string,now:number) {
  if(d.commanderId!==undefined) {
    if(typeof d.commanderId!=="string"||!BATTLE_ID.test(d.commanderId))
      throw new ApiError(400,"Use the commanderId from status.");
    return d.commanderId;
  }
  // A retry without a commanderId must resume its original ticket or game
  // before considering a different commander that might now be free.
  const handle=m.owner.handle;
  const ticket=d.op==="accept"?invitationId(d.invitationId):undefined;
  const waiting=m.waiting && m.waiting.until>now ? m.waiting : undefined;
  if(!ticket && waiting?.against===against)return waiting.commander;
  const busy=new Set<string>(), matching:string[]=[];
  for(const match of r.active) {
    if(matchExpired(match,now))continue;
    const side=sideOf(match,handle);
    if(!side)continue;
    const agent=match.agents[side];
    busy.add(agent.id);
    if(agent.runner==="agent" && sideOf(match,against) && (!ticket || match.id===invitedMatch(handle,ticket)))
      matching.push(agent.id);
  }
  if(matching.length===1)return matching[0];
  const available=m.entries.filter(({data})=>data.runner==="agent" && data.id!==waiting?.commander && !busy.has(data.id));
  if(matching.length || available.length!==1)
    throw new ApiError(409,"Choose one available agent commanderId from status or supply a new name and fingerprint.");
  return available[0].data.id;
}

// Registration can stand alone or include matchmaking in the same conditional
// write. Invalid commands leave no empty account or stray revision behind.
export async function agentStart(store:Store,d:Message,auth:string|null,now:number) {
  const digest=digestOf(auth);
  const register=d.op==="register";
  if(register && Object.keys(d).some(k=>!["op","signup","handle","name","fingerprint","model","harness"].includes(k)))
    throw new ApiError(400,"Register only accepts signup, handle, name, fingerprint, model and harness. Send matchmaking requests separately.");
  return change(store,scope(digest,d,now),r=>{
    let m=authenticated(r,digest,now);
    let claim:Claim|undefined;
    let save=false;
    if(!m){
      if(d.signup!==true || (!register&&d.op!=="start"&&d.op!=="challenge"))throw expired();
      let handle=d.handle===undefined?newHandle():handleOf(d.handle);
      if(d.handle===undefined) {
        // A conflicting SQL insert retries the transaction. File-backed
        // sessions also have all the taken handles in this snapshot.
        for(let attempt=0;attempt<5 && r.members.some(p=>p.owner.handle===handle);attempt++)handle=newHandle();
      }
      if(!HANDLE.test(handle))throw new ApiError(400,"Choose a player name of 3–20 characters starting with a letter.");
      if(isResident(handle)||r.members.some(p=>p.owner.handle===handle))throw new ApiError(409,"That player name is taken.");
      m={agentHash:digest,owner:{handle,...start()},entries:[]};
      r.members.push(m);
      claim=issueClaim(m,now);
      save=true;
    }
    if(m.agentHash!==digest)throw new ApiError(403,"Use a separate agent credential for play.");
    if(d.handle!==undefined && handleOf(d.handle)!==m.owner.handle)throw new ApiError(409,"This agent already has a player. Check status.");
    const against=opponentHandle(m,d);
    if(d.invitationId!==undefined && d.op!=="accept")throw new ApiError(400,"Use accept with an invitationId.");
    const direct=d.op==="challenge"||d.op==="accept";
    const specProvided=d.name!==undefined||d.fingerprint!==undefined||d.model!==undefined||d.harness!==undefined;
    if(claim&&!specProvided)throw new ApiError(400,"Supply a name and fingerprint for your first commander.");
    if(d.commanderId!==undefined && (specProvided || (!direct && d.op!=="start")))
      throw new ApiError(400,"For start, challenge or accept use a saved commanderId or supply a new name and fingerprint.");
    if(d.op==="start" && d.commanderId!==undefined && d.signup===true)
      throw new ApiError(400,"Omit signup when starting with a saved commanderId.");
    if(d.op==="start" && !specProvided && d.commanderId===undefined)
      throw new ApiError(400,"Choose a commanderId from status or send a name and strategy fingerprint.");
    let commander:string;
    let mode=d.mode??"ranked";
    if(d.op==="practice") {
      if(!m.waiting || m.waiting.id!==d.ticket || m.waiting.against || m.waiting.until<=now)
        throw new ApiError(409,"The queue changed. Check status before trying again.");
      commander=m.waiting.commander;
      mode="practice";
    } else if(d.commanderId!==undefined || (direct && !specProvided)) {
      commander=selectCommander(r,m,d,against,now);
    } else {
      const spec={runner:"agent",model:d.model??"local",harness:d.harness,name:d.name,fingerprint:d.fingerprint};
      const enrolled=enlist(m,spec);
      save=save||enrolled.added;
      commander=enrolled.commander;
    }
    if(findEntry(m,commander).data.runner!=="agent")throw new ApiError(403,"Choose a local agent commander from status.");
    const changed=!register && enter(r,m,{op:d.op,commander,mode,map:d.map,against:d.against,opponentId:d.opponentId,residentCommander:d.residentCommander,
      ticket:d.ticket,invitationId:d.invitationId,correspondence:true},now,against,true);
    return {result:{account:account(r,m,now,digest,commander),claim,commander},save:save||changed};
  });
}

// Withdrawal and refusal share the same atomic check as pairing. Only
// the named recipient can remove another member's outgoing invitation.
export async function cancelTicket(store:Store,d:Message,auth:string|null,now:number,source:"agent"|"league") {
  const digest=digestOf(auth);
  return change(store,scope(digest,d,now),r=>{
    const m=authenticated(r,digest,now);
    if(!m)throw expired();
    if(source==="agent" && m.agentHash!==digest)throw new ApiError(403,"Use a separate agent credential for play.");
    let save=false;
    if(d.op==="decline") {
      const sender=findMember(r,opponentHandle(m,d));
      const ticket=invitationId(d.invitationId);
      if(sender.waiting?.id!==ticket || sender.waiting.against!==m.owner.handle || sender.waiting.until<=now)
        throw staleInvite();
      delete sender.waiting;
      save=true;
    } else if(d.op==="leave") {
      if(source==="agent" && (typeof d.ticket!=="string"||!BATTLE_ID.test(d.ticket)))
        throw new ApiError(400,"Use the waiting ticket id from status.");
      if(m.waiting && m.waiting.id===d.ticket) {
        delete m.waiting;
        save=true;
      }
    } else throw new ApiError(400,"Choose leave or decline.");
    return {result:account(r,m,now,digest),save};
  });
}

export async function profiles(store: Store, d: Message, auth: string | null, now: number) {
  if(d.op==="battles")return store.league?store.league.battles(d):battles((await registry(store)).value,d);
  if(d.op==="prompts")return store.league?store.league.prompts(d):prompts((await registry(store)).value,d);
  if(d.op==="players")return store.league?store.league.directory(d):directory((await registry(store)).value,d);
  if(d.op==="decline"||d.op==="leave")return cancelTicket(store,d,auth,now,"league");
  if(d.op==="claimInfo") {
    const m=claimTarget((await registry(store,{claim:typeof d.id==="string"?d.id:undefined})).value,d.id,now,"any");
    return {id:m.claim!.id,handle:m.owner.handle,until:m.claim!.until,...(m.tokenHash&&{kind:"login" as const})} satisfies ClaimInfo;
  }
  if (d.op === "profile" || d.op === "commander") {
    const {value:r} = await registry(store,{handles:[handleOf(d.handle)],commander:typeof d.id==="string"?d.id:undefined,account:true});
    if (d.op === "profile") return profile(r,findMember(r,d.handle),now);
    const owner = r.members.find(m => m.entries.some(e => e.data.id === d.id));
    if (!owner) throw missing();
    const entry = findEntry(owner,d.id);
    return { owner: owner.owner, commander: entry.data, prompt: entry.data.published ? entry.prompt ?? null : null,
      recent: history(r,owner,now).filter(match => match.agents.A.id === d.id || match.agents.B.id === d.id) } satisfies CommanderPage;
  }
  const tokenHash = digestOf(auth);
  if(d.op==="claimStart" || d.op==="claim" || d.op==="loginStart" || d.op==="agentLogin")return ownership(store,d,tokenHash,now);
  if(d.op==="linkAgent") return change(store,{digest:tokenHash},r=>{
    const m=requireOwner(r,tokenHash,now);
    if(m.agentHash)throw new ApiError(409,"Disconnect the existing agent before linking a new one.");
    return {result:issueClaim(m,now,"pair"),save:true};
  });
  if (d.op === "me") {
    const {value:r} = await registry(store,{digest:tokenHash,account:true});
    const m = authenticated(r,tokenHash,now);
    if (!m) throw expired();
    return account(r,m,now,tokenHash);
  }
  return change(store,scope(tokenHash,d,now),r => {
    let m = authenticated(r,tokenHash,now);
    let save = false;
    let enlisted:string|undefined;
    if (d.op === "signup") {
      const handle = handleOf(d.handle);
      if (!HANDLE.test(handle)) throw new ApiError(400,"Use 3–20 lowercase letters, digits, underscores or hyphens. Start with a letter.");
      if (m && m.owner.handle !== handle) throw new ApiError(409,"This key already belongs to another player.");
      if (!m) {
        if (isResident(handle)||r.members.some(m => m.owner.handle === handle)) throw new ApiError(409,"That player name is taken.");
        const credential=d.as==="agent"?{agentHash:tokenHash}:{tokenHash};
        m = {...credential, owner:{ handle, ...start() }, entries:[]};
        r.members.push(m);
        save = true;
      }
    } else if (!m) throw expired();
    else if (d.op === "enlist") {
      if(d.runner==="minimax")requireOwner(r,tokenHash,now);
      const entry=enlist(m,d);
      save=entry.added;
      enlisted=entry.commander;
    }
    else if (d.op === "delegate" || d.op === "revoke" || d.op==="cancelLink") {
      requireOwner(r,tokenHash,now);
      if(d.op==="delegate") {
        if(m.agentHash)throw new ApiError(409,"This player already has an agent key. Disconnect it on your player page before linking a replacement.");
        if(typeof d.key!=="string" || !ACCOUNT_KEY.test(d.key) || authenticated(r,hash(d.key),now))
          throw new ApiError(400,"Generate a fresh agent credential.");
        m.agentHash=hash(d.key);
      } else if(d.op==="revoke") { delete m.agentHash; delete m.claim; }
      delete m.pair;
      save=true;
    }
    else if (d.op === "replaceOwnerFile" || d.op === "removePasskey" || d.op === "logout") {
      requireOwner(r,tokenHash,now);
      if(d.op==="replaceOwnerFile") {
        if(m.tokenHash===tokenHash)throw new ApiError(400,"Sign in with your passkey to replace your owner file.");
        m.tokenHash=tokenHash;
        delete m.sessions;
        delete m.pair;
      } else if(d.op==="removePasskey") {
        if(m.tokenHash!==tokenHash)throw new ApiError(400,"Download a replacement owner file before removing your passkey.");
        delete m.passkey;
        delete m.sessions;
      } else {
        const result=account(r,m,now,tokenHash);
        m.sessions=m.sessions?.filter(s=>s.digest!==tokenHash && s.until>now);
        return {result,save:true};
      }
      save=true;
    }
    else if (d.op === "visibility") {
      requireOwner(r,tokenHash,now);
      const entry = findEntry(m,d.commander);
      if (d.publish === true) {
        if (typeof d.prompt !== "string" || d.prompt.trim().length > PROMPT_MAX || hash(d.prompt.trim()) !== entry.fingerprint)
          throw new ApiError(400, "Use this revision’s original prompt to publish.");
        if (credential.test(d.prompt))
          throw new ApiError(400,"This text looks like it contains a key. Keep the strategy private.");
        entry.prompt = d.prompt.trim();
      } else if (d.publish === false) delete entry.prompt;
      else throw new ApiError(400,"Choose whether to publish this prompt.");
      entry.data.published = d.publish;
      save = true;
    } else if (d.op === "enter") {
      if(findEntry(m,d.commander).data.runner==="minimax")requireOwner(r,tokenHash,now);
      save = enter(r,m,d,now);
    } else throw new ApiError(400,"Unknown league action.");
    const result = account(r,m,now,tokenHash,d.op==="enter" ? d.commander : undefined);
    if (enlisted) result.enlisted=enlisted;
    return {result, save};
  });
}

function add(line: RecordLine, side: "A" | "B", winner: MatchSummary["winner"]) {
  if (winner === "draw") line.draws++;
  else if (winner === side) line.wins++;
  else line.losses++;
}
function rate(a: Standing, b: Standing, winner: MatchSummary["winner"]) {
  const expected = 1 / (1 + 10 ** ((b.rating - a.rating) / 400));
  const shift = Math.round(32 * ((winner === "draw" ? 0.5 : winner === "A" ? 1 : 0) - expected));
  a.rating += shift;
  b.rating -= shift;
  add(a,"A",winner);
  add(b,"B",winner);
}

// Remove the active ID and change both leaderboards in the same CAS. A
// retry after a lost response or a simultaneous spectator poll cannot score twice.
export async function report(store: Store, match: MatchSummary) {
  return change(store,{match:match.id},r=>applyResult(r,match));
}
export function applyResult(r:Registry,match:MatchSummary) {
    const i = r.active.findIndex(m => m.id === match.id);
    if (i < 0) return {result:undefined, save:false};
    if (!match.winner) {
      // An earlier index may arrive late after a concurrent spectator or
      // commander has already seen a newer state.
      if (match.index <= r.active[i].index) return {result:undefined,save:false};
      r.active[i] = match;
      return {result:undefined,save:true};
    }
    const {A,B} = r.active.splice(i,1)[0].agents;
    if (match.counted) {
      // A player who returns days after the final move should still see
      // who won, even after the public replay has expired.
      const remember=(m:Member)=>{
        m.results=[match,...(m.results||[])].sort((a,b)=>b.updated-a.updated).slice(0,8);
      };
      const a = findMember(r,A.handle), commander = findEntry(a,A.id).data;
      remember(a);
      if (match.ranked) {
        const b = findMember(r,B.handle);
        remember(b);
        rate(a.owner,b.owner,match.winner);
        rate(commander,findEntry(b,B.id).data,match.winner);
      } else {
        add(a.owner.practice,"A",match.winner);
        add(commander.practice,"A",match.winner);
        if(match.promptBattle) {
          // The saved copy has a separate score. The owner's agent, real
          // model, player record and Elo never participated in this match.
          const original=findEntry(findMember(r,B.handle),B.id).data;
          add(original.defense??=empty(),"B",match.winner);
        }
      }
      r.recent = [match, ...recent(r,match.updated)].sort((a,b) => b.updated - a.updated).slice(0,40);
    }
    return {result:undefined,save:true};
}
