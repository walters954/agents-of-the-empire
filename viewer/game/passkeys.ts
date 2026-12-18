import { browserSupportsWebAuthn, startAuthentication, startRegistration,
  type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { newToken } from "../../src/arena/protocol.ts";
import type { Account } from "../../src/arena/league.ts";
import { request, signIn } from "./league.ts";

export const canUsePasskeys=()=>isSecureContext && browserSupportsWebAuthn() &&
  (location.protocol==="https:"||location.hostname==="localhost");
type Ceremony<T>={id:string;options:T};

export async function savePasskey() {
  const {id,options}=await request<Ceremony<PublicKeyCredentialCreationOptionsJSON>>({op:"registerOptions"});
  const response=await startRegistration({optionsJSON:options});
  return request<Account>({op:"registerKey",id,response});
}
export async function loginPasskey(signal:AbortSignal) {
  const session="emp_"+newToken();
  const {id,options}=await request<Ceremony<PublicKeyCredentialRequestOptionsJSON>>({op:"loginOptions"},session,signal);
  const response=await startAuthentication({optionsJSON:options});
  const next=await request<Account>({op:"loginKey",id,response},session,signal);
  if(!signal.aborted)signIn(next.owner.handle,session);
  return next;
}
export const passkeyError=(e:unknown)=>e instanceof Error && (e.name==="NotAllowedError"||e.name==="AbortError")?
  new Error("Passkey action cancelled. You can use an owner file instead."):e;
