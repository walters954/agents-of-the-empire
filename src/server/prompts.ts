import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Identity } from "../arena/league.ts";
import { ApiError } from "../arena/protocol.ts";
import type { PlayerId } from "../rules.ts";
import { hash } from "./rooms.ts";
import type { Entry } from "./rankings.ts";

// The encryption key is independent of model credentials and the database.
// Bind every envelope to one player's immutable commander revision.
const unavailable=()=>new ApiError(503,"Saved prompt battles are temporarily unavailable. Try again later.");
export const hasPromptKey=(key?:string):key is string=>!!key && /^[a-f0-9]{64}$/i.test(key);
export function promptKey(key?:string) {
  if(!hasPromptKey(key))throw unavailable();
  return Buffer.from(key,"hex");
}
const context=({data,fingerprint}:Entry)=>Buffer.from(`empire:v1:${data.handle}:${data.id}:${fingerprint}`);

export function sealPrompt(entry:Entry,text:string,key?:string) {
  const nonce=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",promptKey(key),nonce);
  cipher.setAAD(context(entry));
  const encrypted=Buffer.concat([cipher.update(text,"utf8"),cipher.final()]);
  return "v1."+Buffer.concat([nonce,cipher.getAuthTag(),encrypted]).toString("base64url");
}

export function openPrompt(entry:Entry,key?:string) {
  if(!entry.data.promptEnabled || !entry.sealedPrompt?.startsWith("v1."))throw unavailable();
  try {
    const bytes=Buffer.from(entry.sealedPrompt.slice(3),"base64url");
    const cipher=createDecipheriv("aes-256-gcm",promptKey(key),bytes.subarray(0,12));
    cipher.setAAD(context(entry));
    cipher.setAuthTag(bytes.subarray(12,28));
    const plain=Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString("utf8");
    if(hash(plain)!==entry.fingerprint)throw unavailable();
    return plain;
  } catch {
    throw unavailable();
  }
}

const seatContext=(matchId:string,seat:PlayerId,agent:Identity,fingerprint:string)=>
  Buffer.from(`empire:match:v1:${matchId}:${seat}:${agent.handle}:${agent.id}:${fingerprint}`);

// Match-scoped copy for active browser MiniMax commanders so a battle keeps
// playing if the owner closes their tab. Deleted when the match finishes.
export function sealSeatPrompt(matchId:string,seat:PlayerId,agent:Identity,text:string,fingerprint:string,key?:string) {
  if(!hasPromptKey(key))return undefined;
  const nonce=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",promptKey(key),nonce);
  cipher.setAAD(seatContext(matchId,seat,agent,fingerprint));
  const encrypted=Buffer.concat([cipher.update(text,"utf8"),cipher.final()]);
  return "m1."+Buffer.concat([nonce,cipher.getAuthTag(),encrypted]).toString("base64url");
}

export function openSeatPrompt(matchId:string,seat:PlayerId,agent:Identity,sealed:string|undefined,fingerprint:string,key?:string) {
  if(!hasPromptKey(key)||!sealed?.startsWith("m1."))return undefined;
  try {
    const bytes=Buffer.from(sealed.slice(3),"base64url");
    const cipher=createDecipheriv("aes-256-gcm",promptKey(key),bytes.subarray(0,12));
    cipher.setAAD(seatContext(matchId,seat,agent,fingerprint));
    cipher.setAuthTag(bytes.subarray(12,28));
    const plain=Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString("utf8");
    if(hash(plain)!==fingerprint)return undefined;
    return plain;
  } catch {
    return undefined;
  }
}
