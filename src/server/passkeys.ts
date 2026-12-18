import { randomBytes } from "node:crypto";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse,
  verifyRegistrationResponse, type AuthenticationResponseJSON, type RegistrationResponseJSON } from "@simplewebauthn/server";
import { BATTLE_ID } from "../arena/league.ts";
import { object } from "../arena/match.ts";
import { ApiError } from "../arena/protocol.ts";
import { account, authenticated, change, digestOf, registry, requireOwner, type Message } from "./rankings.ts";
import type { Store } from "./store.ts";

interface Challenge {
  origin:string;
  digest:string;
  challenge:string;
  until:number;
  userId?:string;
}
const path=(id:string)=>`league/v1/challenges/${id}.json`;
const failed=()=>new ApiError(400,"Passkey verification failed. Try again or use your private owner file.");
const used=()=>new ApiError(409,"This sign-in request expired. Please start again.");
export const passkeyOps=new Set(["registerOptions","registerKey","loginOptions","loginKey"]);

export async function passkeys(store:Store,d:Message,auth:string|null,url:URL,now:number) {
  const digest=digestOf(auth);
  const origin=url.origin, rpID=url.hostname;
  if(url.protocol!=="https:"&&rpID!=="localhost")throw new ApiError(400,"Use HTTPS or localhost for passkeys.");
  if(d.op==="registerOptions" || d.op==="loginOptions") {
    const r=(await registry(store,{digest})).value;
    const owner=d.op==="registerOptions"?requireOwner(r,digest,now):undefined;
    if(owner?.passkey)throw new ApiError(409,"This player already has a passkey.");
    if(!owner && authenticated(r,digest,now))throw failed();
    const id=randomBytes(10).toString("hex");
    const options=owner ? await generateRegistrationOptions({
      rpID, rpName:"Agents of the Empire", userName:"@"+owner.owner.handle,
      authenticatorSelection:{residentKey:"required",userVerification:"required"},
      attestationType:"none", timeout:120000,
    }) : await generateAuthenticationOptions({rpID,userVerification:"required",timeout:120000,allowCredentials:[]});
    const challenge:Challenge={origin,digest,challenge:options.challenge,until:now+300000,
      userId:"user" in options?options.user.id:undefined};
    // Only the challenge and the *hash* of this browser's newly generated
    // session token are retained. The challenge is consumed exactly once.
    if(!await store.save(path(id),challenge,undefined,"day"))throw used();
    return {id,options};
  }

  if(typeof d.id!=="string" || !BATTLE_ID.test(d.id) || !object(d.response) || typeof d.response.id!=="string")throw failed();
  const file=path(d.id);
  const row=await store.read<Challenge>(file,true);
  const c=row?.value;
  if(!row || !c || c.until<=now || c.digest!==digest || c.origin!==origin || !!c.userId!==(d.op==="registerKey"))throw used();
  if(!await store.save(file,{until:0},row.etag,"day"))throw used();
  const checks={expectedChallenge:c.challenge,expectedOrigin:origin,expectedRPID:rpID,requireUserVerification:true};
  if(c.userId) {
    const verified=await verifyRegistrationResponse({...checks,response:d.response as unknown as RegistrationResponseJSON})
      .catch(()=>{throw failed();});
    if(!verified.verified)throw failed();
    const {credential}=verified.registrationInfo;
    return change(store,{digest,passkey:credential.id,account:true},r=>{
      const m=requireOwner(r,digest,now);
      if(m.passkey||r.members.some(member=>member.passkey?.id===credential.id))throw failed();
      m.passkey={id:credential.id,publicKey:Buffer.from(credential.publicKey).toString("base64url"),
        counter:credential.counter,origin,userId:c.userId!};
      return {result:account(r,m,now,digest),save:true};
    });
  }
  const response=d.response as unknown as AuthenticationResponseJSON;
  const source=(await registry(store,{passkey:response.id})).value.members.find(m=>m.passkey?.id===response.id)?.passkey;
  if(!source || source.origin!==origin || source.userId!==response.response?.userHandle)throw failed();
  const verified=await verifyAuthenticationResponse({...checks,response,credential:{
    id:source.id, counter:source.counter,publicKey:new Uint8Array(Buffer.from(source.publicKey,"base64url")),
  }}).catch(()=>{throw failed();});
  if(!verified.verified)throw failed();
  return change(store,{digest,passkey:source.id,account:true},r=>{
    const m=r.members.find(member=>member.passkey?.id===source.id);
    if(!m?.passkey || m.passkey.publicKey!==source.publicKey || m.passkey.counter!==source.counter ||
       authenticated(r,digest,now))throw failed();
    m.passkey.counter=verified.authenticationInfo.newCounter;
    m.sessions=[...(m.sessions||[]).filter(s=>s.until>now),{digest,until:now+86_400_000}].slice(-5);
    return {result:account(r,m,now,digest),save:true};
  });
}
