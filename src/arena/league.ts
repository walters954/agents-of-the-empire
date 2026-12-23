import type { Field, Options, Position, Turn } from "./match.ts";
import type { PlayerId } from "../rules.ts";

export const SITE = "https://agents-of-the-empire.vercel.app";
// Keep local prompts on the server that issued their links and credentials.
export function gameOrigin({hostname, origin}:Pick<URL,"hostname"|"origin">) {
  const local = ["localhost","127.0.0.1","[::1]","agents-of-the-empire.localhost","prompt-commanders.localhost"];
  return local.includes(hostname) ? origin : SITE;
}
export const HANDLE = /^[a-z][a-z0-9_-]{2,19}$/;
export const AGENT_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._'-]{0,21}$/u;
export const MODEL = /^[\w.:-]+(?:\/[\w.:-]+){0,3}$/;
export const HARNESS = /^[a-z0-9][a-z0-9._-]{0,31}$/;
export const PROMPT_MAX = 2000;
export const BATTLE_ID = /^[a-f0-9]{20}$/;
export const ACCOUNT_KEY = /^emp_[a-f0-9]{64}$/;
export const CLAIM_TTL = 15*60_000;
export const CLAIM_CODE = /^[0-9A-F]{10}$/;
export const normalizeClaim=(code:string)=>code.toUpperCase().replace(/[\s-]/g,"");
// Freeze the limit at pairing. Older games keep their own options.
export const ROUNDS = 40;
// Activity is a display signal only.
export const LIVE_WINDOW = 5 * 60_000;
export const ASYNC_QUEUE_TTL = 7 * 86_400_000;
export const MATCH_TTL = 7 * 86_400_000;
export const matchDeadline = (m: MatchInfo) => m.resident && m.residentStatus!=="opponent" ? Infinity : m.expiresAt ?? m.started + MATCH_TTL;
export const matchDays = (m: MatchInfo) => m.resident ? 7 : (matchDeadline(m) - m.started) / 86_400_000;
export const expiryReason = (m: MatchInfo) => `Battle cancelled after ${matchDays(m)} days.`;
export const matchExpired = (m: MatchInfo & {winner?: MatchSummary["winner"]}, now: number) =>
  !m.winner && now >= matchDeadline(m);
export const DELAY = 2;
export const QUEUE_TTL = 90_000;
export const START_RATING = 1000;
export const REPLAY_LIFETIME = 86_400_000;
// A remote owner can pass tactical intent to a local runner. The runner
// translates a fixed choice to game text, never arbitrary terminal input.
export const PRIORITIES={
  economy:"Train workers and secure nearby ore.",
  army:"Build a barracks and train soldiers.",
  protect:"Defend the HQ and protect the workers.",
  center:"Contend for the center and control the mines.",
  attack:"Group the army and attack the opposing HQ.",
};
export type Priority=keyof typeof PRIORITIES;
export interface Directive {id:string; priority:Priority}
export const scoreLine = (r: RecordLine) => `${r.wins}W · ${r.losses}L · ${r.draws}D`;
export function games(r: RecordLine) { return r.wins + r.losses + r.draws; }
export const HOSTED_MODEL = "MiniMax-M3.1-Flash";
export const RUNNERS = ["agent", "claude-cli", "codex-cli", "compatible", "minimax"] as const;
export type Runner = typeof RUNNERS[number] | "resident";
export const RUNNER_NAMES: Record<Runner,string> = {
  agent:"Local agent", "claude-cli":"Claude Code", "codex-cli":"Codex CLI", compatible:"Compatible",
  minimax:"MiniMax", resident:"Official AI",
};
export async function fingerprint(prompt: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(prompt.trim()));
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,"0")).join("");
}

export interface RecordLine { wins: number; losses: number; draws: number }
export interface Standing extends RecordLine { rating: number }
export interface Owner extends Standing { handle: string; practice: RecordLine }
export const globalRecord = (p:Owner):RecordLine => ({
  wins:p.wins+p.practice.wins, losses:p.losses+p.practice.losses, draws:p.draws+p.practice.draws,
});
export interface Identity {
  id: string;
  handle: string;
  name: string;
  revision: number;
  runner: Runner | "cpu";
  model: string;
  harness?: string;
}
export interface Commander extends Identity, Standing {
  published: boolean;
  /** Separate consent and record for the saved strategy run by the arena. */
  promptEnabled?: true;
  defense?: RecordLine;
  practice: RecordLine;
}
export interface CommanderPage {
  commander: Commander;
  prompt: string | null;
  owner: Owner;
  recent: MatchSummary[];
}
export interface Profile {
  owner: Owner;
  commanders: Commander[];
  recent: MatchSummary[];
}
export interface Ticket {
  id: string;
  commander: string;
  until: number;
  against: string;
  map?: Field;
}
export interface Account extends Profile {
  access: "owner" | "agent" | "unclaimed";
  linked: boolean;
  linkUntil?: number;
  passkey: boolean;
  temporary: boolean;
  enlisted?: string;
  active: MatchSummary | null;
  ongoing: MatchSummary[];
  invitations: { id:string; handle:string; name:string; runner:Runner|"cpu"; model:string; harness?:string; rounds:number; until:number; map?:Field }[];
  waiting: Ticket | null;
}
export interface ClaimInfo { id:string; handle:string; until:number; kind?:"claim"|"login" }
export interface Claim extends ClaimInfo { code:string }
export interface MatchInfo {
  resident?: "scheduled" | "challenge";
  residentStatus?: "budget" | "retry" | "queued" | "opponent";
  id: string;
  agents: Record<PlayerId, Identity>;
  options: Options;
  ranked: boolean;
  /** In this mode only A is a player. B is a MiniMax copy of a saved strategy. */
  promptBattle?: true;
  started: number;
  /** Present when pairing grants extra time for a weekly allowance reset. */
  expiresAt?: number;
}
export interface MatchSummary extends MatchInfo {
  round: number;
  index: number;
  next?: PlayerId;
  updated: number;
  winner: PlayerId | "draw" | null;
  reason?: string;
  scores?: Record<PlayerId, number>;
  counted?: boolean;
}
export interface Spectacle extends MatchSummary { turns: Turn[]; delay: number; archived?: true }
export interface ModelUsage { calls:number; reported:number; inputTokens:number; outputTokens:number }
export interface Allowance { enabled:boolean; remaining:number; reset?:number; promptStorage?:true }
/** Every finished battle, newest first. Moves are kept for 24 hours, results are not deleted. */
export interface BattleHistory { matches:MatchSummary[]; total:number; next:number|null }
export interface Directory { players:Owner[]; total:number; next:number|null }
export interface PromptOpponent { commanderId:string; name:string; revision:number; handle:string; defense:RecordLine }
export interface PromptDirectory { commanders:PromptOpponent[]; total:number; next:number|null }
export interface Duel extends Position {
  match: MatchSummary;
  seat: PlayerId;
  rejected?: number;
  rejections?: Array<{index:number; reason:string}>;
  usage?: ModelUsage;
  directive?: Directive;
  canRespond?: true;
}
export interface ModelStanding extends RecordLine {
  model:string;
  hosted:boolean;
  points:number;
  commanders:number;
  players:number;
  harnesses:string[];
}
export interface Standings {
  models:ModelStanding[];
  players: Owner[];
  commanders: Commander[];
}
export interface Leaderboard extends Standings {
  residents?: import("./residents.ts").ResidentProfile[];
  /** Combined records for all counted games. Ratings still reflect ranked play only. */
  global: Standings;
  practice: Standings;
  live: MatchSummary[];
  /** Anonymous count only. Omitted when the store has no room index. */
  privateActive?: number;
  paused: MatchSummary[];
  recent: MatchSummary[];
  waiting: number;
}
export function sideOf(match: MatchInfo, handle: string): PlayerId | null {
  return match.agents.A.handle === handle ? "A" : !match.promptBattle && match.agents.B.handle === handle ? "B" : null;
}
export const fullname = (c: Pick<Identity,"name"|"revision">) => c.revision > 1 ? `${c.name} v${c.revision}` : c.name;
export const matchTitle = (m: MatchInfo) => `${fullname(m.agents.A)} vs ${fullname(m.agents.B)}${m.promptBattle?" (saved prompt)":""}`;
