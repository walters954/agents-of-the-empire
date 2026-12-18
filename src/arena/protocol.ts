import type { Position } from "./match.ts";
import type { PlayerId } from "../rules.ts";

export const CONTROLS = ["Manual", "Built-in", "AI model", "CLI"] as const;
export type Control = typeof CONTROLS[number];
export interface Seat { name: string; control: Control }
export const CODE = /^[A-HJ-NP-Z2-9]{8}$/;
export const normalizeCode = (code: string) => code.toUpperCase().replace(/[\s-]/g, "");
export const prettyCode = (code: string) => code.slice(0, 4) + "-" + code.slice(4);
export const NAME = /^[\p{L}\p{N} ._'-]{1,22}$/u;
export const ROOM_LIFETIME = 24 * 60 * 60_000;

export interface RoomView extends Position {
  code: string;
  seat: PlayerId;
  players: { A: Seat; B: Seat | null };
  version: number;
  match: number;
  startedAt?: string;
  rematch: PlayerId[];
  expires: number;
  rejected?: number;
}

export const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export interface Capabilities {
  rooms: boolean;
  sharedModel: string | null;
  local: boolean;
}

// Keep cancellation and time limits on browsers that have AbortController
// but don't yet provide both static AbortSignal helpers.
export function deadline(ms: number, parent?: AbortSignal): AbortSignal {
  if (parent?.aborted) return parent;
  if (typeof AbortSignal.timeout === "function" && (!parent || typeof AbortSignal.any === "function")) {
    const timeout = AbortSignal.timeout(ms);
    return parent ? AbortSignal.any([parent,timeout]) : timeout;
  }
  const controller = new AbortController();
  const cancel = () => { clearTimeout(timer); controller.abort(parent?.reason); };
  const timer = setTimeout(() => {
    parent?.removeEventListener("abort",cancel);
    controller.abort(new DOMException("Request timed out","TimeoutError"));
  },ms);
  parent?.addEventListener("abort",cancel,{once:true});
  return controller.signal;
}

/** Use the same protocol for the local CLI and the browser. The link contains
 * the invite code only. The seat token always travels in a request header. */
export async function post<T>(body: object, token?: string, url = "/api/arena", signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    cache: "no-store", redirect: "error", body: JSON.stringify(body),
    signal: signal ?? deadline(40_000),
  });
  if (res.status === 204) return null as T;
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) throw new ApiError(res.status, data?.error || "Couldn’t reach the game server. Try again.");
  return data;
}
