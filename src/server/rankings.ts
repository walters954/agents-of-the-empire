import { randomBytes, randomInt } from "node:crypto";
import { ApiError } from "../arena/protocol.ts";
import {
  ACCOUNT_KEY, AGENT_NAME, ASYNC_QUEUE_TTL, BATTLE_ID, CLAIM_CODE, CLAIM_TTL, HANDLE, LIVE_WINDOW, MODEL, PROMPT_MAX, QUEUE_TTL, REPLAY_LIFETIME, ROUNDS, RUNNERS, START_RATING,
  games, normalizeClaim, sideOf, type Account, type Claim, type ClaimInfo, type Commander, type CommanderPage, type Identity,
  type MatchSummary, type Owner, type Profile, type RecordLine, type Standing, type Ticket,
} from "../arena/league.ts";
import { hash } from "./rooms.ts";
import type { Store } from "./store.ts";

interface Entry {
  // A private strategy stays on the participant's machine. The digest
  // identifies a revision and prevents substituting text when publishing.
  data: Commander;
  fingerprint: string;
  prompt?: string;
}
interface Member {
  tokenHash?: string;
  agentHash?: string;
  claim?: {id:string; digest:string; until:number; attempts:number};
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
const expired = () => new ApiError(401, "Sign in with the account key saved at signup.");
const ownerOnly = () => new ApiError(403,"Only the owner can do that. Claim your player and use the owner account file.");
const invalidClaim = () => new ApiError(400,"Invalid or expired claim. Check the code or request a fresh one in the CLI.");
const handleOf = (s: unknown) => typeof s === "string" ? s.trim().toLowerCase() : "";
const recent = (r: Registry, now: number) => r.recent.filter(m => m.updated > now - REPLAY_LIFETIME);
const identity = ({id, handle, name, revision, runner, model}: Identity): Identity => ({id, handle, name, revision, runner, model});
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

export async function registry(store: Store, write = false) {
  const row = await store.read<Registry>(indexPath, write);
  return { value: row?.value ?? { members: [], active: [], recent: [] } as Registry, etag: row?.etag };
}

// An enrollment, match pairing or result changes one durable aggregate.
// Full game state belongs to separate files. Retry only pure updates.
export async function change<T>(store: Store, apply: (r: Registry) => { result: T; save: boolean }): Promise<T> {
  for (let attempt = 0; attempt < 7; attempt++) {
    const row = await registry(store, true);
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
  const ongoing=r.active.filter(match => sideOf(match,h)).sort((a,b)=>b.started-a.started);
  const waiting=m.waiting && m.waiting.until > now ? m.waiting : null;
  const active=commander ? ongoing.find(match=>match.agents[sideOf(match,h)!].id===commander) ?? null :
    !waiting && ongoing.length===1 ? ongoing[0] : null;
  const invitations=r.members.filter(o=>o.waiting?.against===h && o.waiting.until>now)
    .map(o=>({handle:o.owner.handle,name:findEntry(o,o.waiting!.commander).data.name,until:o.waiting!.until}));
  const access=!m.tokenHash?"unclaimed":m.agentHash===digest?"agent":"owner";
  return { ...profile(r,m,now), access, linked:!!m.agentHash, passkey:!!m.passkey, temporary:access==="owner"&&m.tokenHash!==digest,
    active, ongoing, waiting, invitations };
}

export function standings(r: Registry, now: number) {
  const ranked = <T extends Standing>(a: T[]) => a.filter(games)
    .sort((x,y) => y.rating - x.rating || y.wins - x.wins || x.losses - y.losses).slice(0,100);
  const sorted=r.active.slice().sort((a,b)=>b.updated-a.updated);
  return {
    live: sorted.filter(m=>now-m.updated<LIVE_WINDOW).slice(0,100),
    paused: sorted.filter(m=>now-m.updated>=LIVE_WINDOW).slice(0,100),
    players: ranked(r.members.map(m => m.owner)),
    commanders: ranked(r.members.flatMap(m => m.entries.map(e => e.data))),
    recent: recent(r,now),
    waiting: r.members.filter(m => m.waiting && !m.waiting.against && m.waiting.until > now).length,
  };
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

function enlist(m: Member, d: Message): boolean {
  const name = typeof d.name === "string" ? d.name.trim() : "";
  const model = typeof d.model === "string" ? d.model.trim() : "";
  const runner = RUNNERS.find(s => d.runner === s);
  const fingerprint = d.fingerprint;
  if (!AGENT_NAME.test(name)) throw new ApiError(400, "Choose a commander name of 1–22 characters starting with a letter or number.");
  if (!runner || !MODEL.test(model) || model.length > 120 || /^(?:sk-|emp_|vck_|vercel_)/i.test(model))
    throw new ApiError(400, "Choose a runner and a valid model name. Never use a key as a name.");
  if (runner === "gateway" && !model.includes("/")) throw new ApiError(400, "Use a provider/model ID for AI Gateway.");
  if ((runner === "anthropic" || runner === "openai") && model.includes("/")) throw new ApiError(400,"Use the model ID without a provider prefix.");
  if (typeof fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(fingerprint) || fingerprint === hash(""))
    throw new ApiError(400, "A non-empty strategy fingerprint is required.");
  const named = m.entries.filter(e => e.data.name.toLowerCase() === name.toLowerCase());
  const existing = named.find(e => e.fingerprint === fingerprint && e.data.runner === runner && e.data.model === model);
  if (d.expected !== undefined && (!existing || existing.data.id !== d.expected))
    throw new ApiError(400, "Use this revision’s original strategy or create a new revision.");
  if (existing) return false;
  if (m.entries.length >= 32) throw new ApiError(409, "This account has reached 32 commander revisions.");
  const data: Commander = {
    id:id(), name, revision:named.length + 1, handle:m.owner.handle,
    runner, model, published:false, ...start(),
  };
  m.entries.push({ data, fingerprint });
  return true;
}

function enter(r: Registry, m: Member, d: Message, now: number): boolean {
  const {handle} = m.owner;
  const mine = findEntry(m,d.commander).data;
  // Keep one game per commander so a retry cannot accidentally start a
  // second battle. Other commanders on this account remain available.
  const active = r.active.find(match => match.agents.A.id === mine.id || match.agents.B.id === mine.id);
  if (active) return false;
  const against = handleOf(d.against);
  if (against === handle) throw new ApiError(400, "Choose another player.");
  if (against) findMember(r,against);
  if (d.mode !== "ranked" && d.mode !== "practice") throw new ApiError(400, "Choose ranked or practice.");
  const ranked = d.mode === "ranked";
  if (against && !ranked) throw new ApiError(400,"Challenges require ranked matchmaking.");
  const current = m.waiting && m.waiting.until > now ? m.waiting : null;
  if (current && (current.commander !== mine.id || (ranked && current.against !== against)))
    throw new ApiError(409,"Leave the current queue before changing commanders or opponents.");
  let rival: Identity;
  if (ranked) {
    const opponent = r.members.filter(o => o !== m && o.waiting && o.waiting.until > now &&
      (against ? o.owner.handle === against && o.waiting.against === handle : !o.waiting.against))
      .sort((x,y) => x.waiting!.until - y.waiting!.until)[0];
    if (!opponent) {
      const ttl = against || d.correspondence === true ? ASYNC_QUEUE_TTL : QUEUE_TTL;
      if (current && current.until - now > ttl / 2) return false;
      m.waiting = { id: current?.id ?? id(), commander:mine.id, against, until:now + ttl };
      return true;
    }
    rival = findEntry(opponent,opponent.waiting!.commander).data;
    delete opponent.waiting;
  } else {
    rival = { id:"hard", name:"Hard", runner:"cpu", revision:1, model:"hard", handle:"" };
  }
  delete m.waiting;
  const [A,B] = ranked && randomInt(2) ? [identity(rival),identity(mine)] : [identity(mine),identity(rival)];
  const field = ranked ? (["valley","pass","reach"] as const)[randomInt(3)] : "valley";
  r.active.push({ id:id(), agents:{A,B}, options:{field,rounds:ROUNDS}, ranked, started:now,
    index:0, round:1, updated:now, next:"A", winner:null });
  return true;
}

function claimTarget(r:Registry, ref:unknown, now:number) {
  if(typeof ref!=="string"||!BATTLE_ID.test(ref))throw invalidClaim();
  const m=r.members.find(m=>m.claim?.id===ref);
  if(!m?.claim || m.tokenHash || m.claim.until<=now || m.claim.attempts<=0) throw invalidClaim();
  return m;
}

async function ownership(store:Store,d:Message,digest:string,now:number) {
  if(d.op==="claimStart") {
    return change(store,r=>{
      const m=authenticated(r,digest,now);
      if(!m)throw expired();
      if(m.tokenHash)throw new ApiError(409,"This player already has an owner.");
      const ref=id();
      const code=randomBytes(5).toString("hex").toUpperCase();
      const until=now+CLAIM_TTL;
      m.claim={id:ref,digest:hash(ref+code),until,attempts:5};
      const result:Claim={id:ref,handle:m.owner.handle,until,code:code.slice(0,5)+"-"+code.slice(5)};
      return {result,save:true};
    });
  }
  // A new owner key is generated in the human's browser. The CLI never
  // learns it. A failed attempt and a successful claim both commit by CAS.
  const result=await change<Account|null>(store,r=>{
    const m=claimTarget(r,d.id,now);
    if(authenticated(r,digest,now))throw new ApiError(409,"Use a fresh owner credential.");
    const code=typeof d.code==="string"?normalizeClaim(d.code):"";
    if(d.handle!==m.owner.handle || !CLAIM_CODE.test(code) || hash(m.claim!.id+code)!==m.claim!.digest) {
      if(--m.claim!.attempts===0)delete m.claim;
      return {result:null,save:true};
    }
    if(typeof d.keepAgent!=="boolean")throw new ApiError(400,"Choose whether the agent may continue playing.");
    m.tokenHash=digest;
    if(!d.keepAgent)delete m.agentHash;
    delete m.claim;
    return {result:account(r,m,now,digest),save:true};
  });
  if(!result)throw invalidClaim();
  return result;
}

export async function profiles(store: Store, d: Message, auth: string | null, now: number) {
  if(d.op==="claimInfo") {
    const m=claimTarget((await registry(store)).value,d.id,now);
    return {id:m.claim!.id,handle:m.owner.handle,until:m.claim!.until} satisfies ClaimInfo;
  }
  if (d.op === "profile" || d.op === "commander") {
    const {value:r} = await registry(store);
    if (d.op === "profile") return profile(r,findMember(r,d.handle),now);
    const owner = r.members.find(m => m.entries.some(e => e.data.id === d.id));
    if (!owner) throw missing();
    const entry = findEntry(owner,d.id);
    return { owner: owner.owner, commander: entry.data, prompt: entry.data.published ? entry.prompt ?? null : null,
      recent: history(r,owner,now).filter(match => match.agents.A.id === d.id || match.agents.B.id === d.id) } satisfies CommanderPage;
  }
  const tokenHash = digestOf(auth);
  if(d.op==="claimStart" || d.op==="claim")return ownership(store,d,tokenHash,now);
  if (d.op === "me") {
    const {value:r} = await registry(store);
    const m = authenticated(r,tokenHash,now);
    if (!m) throw expired();
    return account(r,m,now,tokenHash);
  }
  return change(store,r => {
    let m = authenticated(r,tokenHash,now);
    let save = false;
    if (d.op === "signup") {
      const handle = handleOf(d.handle);
      if (!HANDLE.test(handle)) throw new ApiError(400,"Use 3–20 lowercase letters, digits, underscores or hyphens. Start with a letter.");
      if (m && m.owner.handle !== handle) throw new ApiError(409,"This key already belongs to another player.");
      if (!m) {
        if (r.members.some(m => m.owner.handle === handle)) throw new ApiError(409,"That player name is taken.");
        const credential=d.as==="agent"?{agentHash:tokenHash}:{tokenHash};
        m = {...credential, owner:{ handle, ...start() }, entries:[]};
        r.members.push(m);
        save = true;
      }
    } else if (!m) throw expired();
    else if (d.op === "enlist") save = enlist(m,d);
    else if (d.op === "delegate" || d.op === "revoke") {
      requireOwner(r,tokenHash,now);
      if(d.op==="delegate") {
        if(m.agentHash)throw new ApiError(409,"This player already has an agent key. Disconnect it on your player page before linking a replacement.");
        if(typeof d.key!=="string" || !ACCOUNT_KEY.test(d.key) || authenticated(r,hash(d.key),now))
          throw new ApiError(400,"Generate a fresh agent credential.");
        m.agentHash=hash(d.key);
      } else delete m.agentHash;
      save=true;
    }
    else if (d.op === "replaceOwnerFile" || d.op === "removePasskey" || d.op === "logout") {
      requireOwner(r,tokenHash,now);
      if(d.op==="replaceOwnerFile") {
        if(m.tokenHash===tokenHash)throw new ApiError(400,"Sign in with your passkey to replace your owner file.");
        m.tokenHash=tokenHash;
        delete m.sessions;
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
        if (/(?:emp_[a-f0-9]{64}|(?:sk-|vck_|vercel_)[\w-]{16,})/i.test(d.prompt))
          throw new ApiError(400,"This text looks like it contains a key. Keep the strategy private.");
        entry.prompt = d.prompt.trim();
      } else if (d.publish === false) delete entry.prompt;
      else throw new ApiError(400,"Choose whether to publish this prompt.");
      entry.data.published = d.publish;
      save = true;
    } else if (d.op === "enter") save = enter(r,m,d,now);
    else if (d.op === "leave") {
      if (m.waiting && m.waiting.id === d.ticket) {
        delete m.waiting;
        save = true;
      }
    } else throw new ApiError(400,"Unknown league action.");
    const result = account(r,m,now,tokenHash,d.op==="enter" ? d.commander : undefined);
    if (d.op === "enlist") result.enlisted = m.entries.find(e => e.fingerprint === d.fingerprint &&
      e.data.name.toLowerCase() === String(d.name).trim().toLowerCase() &&
      e.data.runner === d.runner && e.data.model === String(d.model).trim())!.data.id;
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
  return change(store,r => {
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
      }
      r.recent = [match, ...recent(r,match.updated)].sort((a,b) => b.updated - a.updated).slice(0,40);
    }
    return {result:undefined,save:true};
  });
}
