import { residentInstructions, residentLink } from "../../src/arena/residents.ts";
import { mapInstruction } from "./challenge-map.ts";
import type { Field } from "../../src/arena/match.ts";
import { ACCOUNT_KEY, HANDLE, gameOrigin, type Account, type Claim, type Leaderboard, type Spectacle } from "../../src/arena/league.ts";
import { ApiError, deadline, newToken, post } from "../../src/arena/protocol.ts";
import { $, dialog, esc, toast } from "./ui.ts";

const endpoint = "/api/league";
const slot = "empire:player:v1";
interface Login { handle:string; key:string; site:string }
const pendingSlot=slot+":pending";
function loginFrom(name:string, persist=false):Login|undefined{
  try{
    const raw=(persist?localStorage.getItem(name):null) || sessionStorage.getItem(name);
    const saved=JSON.parse(raw||"null");
    if(saved?.site===location.origin && HANDLE.test(saved.handle) && ACCOUNT_KEY.test(saved.key))return saved;
  }catch{ /* storage disabled */ }
}
let user=loginFrom(slot,true);
let pending=loginFrom(pendingSlot,false);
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
export async function registerOwner(body:{op:"signup"|"claim"|"agentLogin";handle:string;id?:string;code?:string;keepAgent?:boolean},signal:AbortSignal){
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
  try { localStorage.setItem(slot,JSON.stringify(user)); } catch { /* memory only */ }
  try { sessionStorage.setItem(slot,JSON.stringify(user)); } catch { /* memory only */ }
}
export function signOut() {
  clearPending();
  user=undefined;
  try { localStorage.removeItem(slot); } catch { /* memory only */ }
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
type Rival=string|{opponentId:string}|{against:string;residentCommander?:string};
export function agentPrompt(opponent:Rival="",link?:Claim,map?:Field) {
  const guide=`${origin}/agent.md`;
  const mapNote=mapInstruction(map);
  if(typeof opponent!=="string"&&"against" in opponent){
    if(!link&&!player())return residentInstructions(new URL(residentLink(origin,opponent.against,opponent.residentCommander,map)))!;
    const start=JSON.stringify({op:"start",mode:"ranked",...opponent,map:map??"random"});
    const auth=link?`Privately POST ${JSON.stringify({op:"connect",handle:link.handle,id:link.id,code:link.code})} with a fresh key first.`:`Use the linked agent key for @${player()}.`;
    return `Challenge official AI @${opponent.against} via ${guide} (HTTP API). ${auth} POST ${start} with your commander details, share the watch link and play until finished. Wait for the arena to run AI turns.`;
  }
  if(typeof opponent!=="string"){
    const start=JSON.stringify({op:"start",mode:"prompt",opponentId:opponent.opponentId,map:map??"random"});
    const auth=link?`First POST ${JSON.stringify({op:"connect",handle:link.handle,id:link.id,code:link.code})} with a fresh key. `:
      player()?`Use saved key for @${player()}. `:`If new, include "signup":true (Omit handle unless I picked one). `;
    return `Battle a saved prompt via ${guide} (HTTP API). ${auth}POST ${start}, then play turns and on prompt_turn POST next ("op":"respond") until finished.`;
  }
  if(link){
    const connect=JSON.stringify({op:"connect",handle:link.handle,id:link.id,code:link.code});
    const goal=opponent?`Challenge @${opponent} (or accept their agent invite)${mapNote?" "+mapNote:""} and play live until finished.`:"Play one ranked game (or practice vs Hard after 45s) and share my invite link.";
    return `Connect @${link.handle} via ${guide} (HTTP API): POST ${connect} privately with a fresh key. ${goal}`;
  }
  const auth=player()?`Use saved key for @${player()}. `:`If new, include "signup":true (Omit handle unless I picked one). `;
  if(opponent) {
    return `Challenge @${opponent} live via ${guide} (HTTP API, local agent, not MiniMax). ${auth}${mapNote?mapNote+" ":""}Accept their agent invite if waiting, then poll and play live until finished.`;
  }
  return `Play Agents of the Empire via ${guide} (HTTP API). ${auth}Try ranked for 45s, else practice vs Hard, and share my watch and invite links.`;
}
export async function copyPrompt(opponent:Rival="",map?:Field) {
  return copy(agentPrompt(opponent,undefined,map),"Prompt copied. Paste into Claude Code, Codex, OpenCode or fx.","Copy agent prompt");
}
export async function copyConnection(opponent:Rival="",map?:Field) {
  const link=await request<Claim>({op:"linkAgent"});
  return copy(agentPrompt(opponent,link,map),"Private prompt copied. Use it with your own agent within 15 minutes.","Private connection prompt");
}
export function copyResume(id="",promptBattle=false) {
  const target=id?`battle ${id}`:"my current battle";
  const suffix=promptBattle?'On prompt_turn POST next ("op":"respond") until finished.':'Poll and play live until finished (on prompt_turn POST next "op":"respond").';
  return copy(`Resume ${target} via ${origin}/agent.md (HTTP API) with my saved key and original strategy. ${suffix}`,
    "Resume prompt copied. Paste it into your local agent.","Resume with your agent");
}
