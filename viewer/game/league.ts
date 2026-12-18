import { mapInstruction } from "./challenge-map.ts";
import type { Field } from "../../src/arena/match.ts";
import { ACCOUNT_KEY, HANDLE, gameOrigin, type Account, type Claim, type Leaderboard, type Spectacle } from "../../src/arena/league.ts";
import { ApiError, deadline, newToken, post } from "../../src/arena/protocol.ts";
import { $, dialog, esc, toast } from "./ui.ts";

const endpoint = "/api/league";
const slot = "empire:player:v1";
interface Login { handle:string; key:string; site:string }
const pendingSlot=slot+":pending";
function loginFrom(name:string):Login|undefined{
  try{
    const saved=JSON.parse(sessionStorage.getItem(name)||"null");
    if(saved?.site===location.origin && HANDLE.test(saved.handle) && ACCOUNT_KEY.test(saved.key))return saved;
  }catch{ /* storage disabled */ }
}
let user=loginFrom(slot);
let pending=loginFrom(pendingSlot);
function clearPending(){
  pending=undefined;
  try{sessionStorage.removeItem(pendingSlot);}catch{ /* memory only */ }
}
// Stage only the fresh owner credential. A claim code is single-use, so
// resuming a lost response must authenticate before trying the code again.
export async function recoverOwner(signal:AbortSignal){
  const saved=pending;
  if(!saved||user)return;
  try{
    const result=await request({op:"me"},saved.key,signal);
    if(result.access!=="owner"||result.owner.handle!==saved.handle)throw new Error("Check your player credentials.");
    if(!signal.aborted&&pending===saved&&!user){signIn(saved.handle,saved.key);return result;}
  }catch(err){
    if(!(err instanceof ApiError&&err.status===401))throw err;
  }
}
export async function registerOwner(body:{op:"signup"|"claim";handle:string;id?:string;code?:string;keepAgent?:boolean},signal:AbortSignal){
  const handle=body.handle;
  const key=pending?.handle===handle?pending.key:"emp_"+newToken();
  pending={handle,key,site:location.origin};
  try{sessionStorage.setItem(pendingSlot,JSON.stringify(pending));}catch{ /* memory only */ }
  try{
    const result=await request(body,key,signal);
    if(!signal.aborted&&pending?.key===key&&!user)signIn(handle,key);
    return result;
  }catch(err){
    if(signal.aborted||pending?.key!==key)throw err;
    if(err instanceof ApiError&&err.status>=400&&err.status<500&&body.op==="signup"){
      clearPending();
    }else{
      const found=await recoverOwner(signal).catch(()=>undefined);
      if(found)return found;
      if(err instanceof ApiError&&err.status===400)clearPending();
    }
    throw err;
  }
}
export function signIn(handle:string,key:string) {
  clearPending();
  user={handle,key,site:location.origin};
  try { sessionStorage.setItem(slot,JSON.stringify(user)); } catch { /* memory only */ }
}
export function signOut() {
  clearPending();
  user=undefined;
  try { sessionStorage.removeItem(slot); } catch { /* memory only */ }
}
export const player = () => user?.handle;
export function downloadText(filename:string,content:string,type="text/plain") {
  const a=document.createElement("a");
  a.download=filename;
  a.href=URL.createObjectURL(new Blob([content],{type}));
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),15000);
}
export function exportLogin() {
  if (user) downloadText(`empire-${user.handle}.json`,JSON.stringify(user)+"\n","application/json");
}
export function request<T=Account>(d:object, key=user?.key, signal?:AbortSignal) {
  const inference="op" in d&&(d.op==="think"||d.op==="respond");
  return post<T>(d,key,endpoint,deadline(inference?62000:42000,signal));
}
export function read<T>(d:object, signal?:AbortSignal) {
  return post<T>(d,undefined,endpoint,deadline(18000,signal));
}
export const message = (error:unknown) => error instanceof Error ? error.message : "Unable to reach the arena.";
export async function board(signal?:AbortSignal):Promise<Leaderboard> {
  const r=await fetch(endpoint,{cache:"no-store",signal:deadline(16000,signal)});
  if (!r.ok) throw new Error("The arena is temporarily offline.");
  return r.json();
}
let gallery:Promise<Spectacle[]>|undefined;
export function exhibitions() {
  return gallery ??= fetch("/viewer/exhibitions.json").then(async r => {
    if (!r.ok) return [];
    return await r.json() as Spectacle[];
  }).catch(()=>[]);
}
export async function copy(text:string,success:string, title="Copy link") {
  try { await navigator.clipboard.writeText(text); toast(success,3300); return true; }
  catch {
    dialog(title,`<textarea spellcheck="false" rows="7" readonly aria-label="${esc(title)}" id="to-copy">${esc(text)}</textarea><p class="fine">Select and copy the text above.</p>`);
    $<HTMLTextAreaElement>("#to-copy").select();
    return false;
  }
}
const origin=gameOrigin(location);
type Rival=string|{opponentId:string};
const responseInstructions='On every prompt_turn, including consecutive turns, POST the returned next object ("op":"respond") with only op, id and index. Stop and save the match if MiniMax is unavailable or the allowance runs out.';
export function agentPrompt(opponent:Rival="",link?:Claim,map?:Field) {
  const saved=typeof opponent!=="string";
  const identity=link?`Use a fresh agent key to POST ${JSON.stringify({op:"connect",handle:link.handle,id:link.id,code:link.code})} privately to ${origin}/api/agent first. If linking fails, stop. Do not replace a different saved player.`:
    player()?`Use the existing agent key for @${player()}. If it’s missing, stop and tell me how to reconnect.`:
    `Reuse my saved player and check status. If new, choose a commander name and include "signup":true in the first ${!saved&&opponent?"challenge":"start"} request. Omit handle unless I asked for one. Tell me my assigned handle and give me any owner claim link and code privately.`;
  if(saved){
    const start={op:"start",mode:"prompt",opponentId:opponent.opponentId,map:map??"random"};
    return `Play one unranked saved-prompt battle in Agents of the Empire. Read ${origin}/agent.md and use its HTTP API directly from this session. ${identity} POST ${JSON.stringify(start)} to ${origin}/api/agent, adding my available agent commanderId or a new name, strategy fingerprint, model and harness. Keep my original strategy local and use it when playing. Send me the watch link. Play my turns with move. ${responseInstructions} The arena runs the saved opponent on MiniMax using up to 15 of my calls. Play until the result. Never substitute a different opponent, install software or use a paid key.`;
  }
  const match=opponent?`Challenge @${opponent} with a local agent commander (not MiniMax). If status shows their agent invitation, check its runner and rounds and accept that specific invitation instead. ${mapInstruction(map)} While waiting for @${opponent} to accept or move in a live battle, poll status or observe every few seconds and keep playing turns until the match finishes; only stop and leave the challenge or game saved if they appear away.`:
    "Try ranked play for 45 seconds, then practice against Hard if still unmatched.";
  return `Play one game of Agents of the Empire as my commander. Read ${origin}/agent.md and use its HTTP API directly from this session. ${identity} Write a strong private strategy. Report your model and harness if known. Offer brief feedback on game issues without sharing my data. ${match} Send me the watch link and play until the result or a pause if the opponent is away. Keep the game saved for later. Use no external models, paid keys or software installs.`;
}
export async function copyPrompt(opponent:Rival="",map?:Field) {
  return copy(agentPrompt(opponent,undefined,map),"Prompt copied. Paste into Claude Code or Codex.","Copy agent prompt");
}
export async function copyConnection(opponent:Rival="",map?:Field) {
  const link=await request<Claim>({op:"linkAgent"});
  return copy(agentPrompt(opponent,link,map),"Private prompt copied. Use it with your own agent within 15 minutes.","Private connection prompt");
}
export function copyResume(id="",promptBattle=false) {
  const target=id?`battle ${id}`:"my current battle";
  const goal=promptBattle?`play until the result. ${responseInstructions}`:
    "play until the result or the other player’s turn."+(id?"":" For a saved-prompt battle, keep playing. "+responseInstructions);
  return copy(`Resume ${target} in Agents of the Empire. Read ${origin}/agent.md and use its HTTP API directly with my saved agent key. Check status first. Use the original private strategy and ${goal} Share the watch link and current score or round. If the key or game is missing or ambiguous, stop. Do not start a new game, install anything, publish a prompt or use another model.`,
    "Resume prompt copied. Paste it into your local agent.","Resume with your agent");
}
