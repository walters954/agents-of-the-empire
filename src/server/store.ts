import type { PgInsights } from "./pg-insights.ts";
import type { PgStore } from "./postgres.ts";
import { activeRoom } from "./rooms.ts";
import { randomUUID } from "node:crypto";
import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from "@vercel/blob";

export type Entry<T> = { value: T; etag: string };
export interface Store {
  /** Postgres uses indexed lookups and a single match+rating transaction. */
  insights?:PgInsights;
  league?:Pick<PgStore,"readRegistry"|"changeRegistry"|"directory"|"prompts"|"standings"|"battles"|"result"|"commitBattle">;
  privateActive?(now:number):number;
  read<T>(key: string, forUpdate?: boolean): Promise<Entry<T> | null>;
  /** No etag means create-only. A mismatched version must never overwrite a turn. */
  save(key: string, value: unknown, etag?: string, lifetime?: "day" | "permanent"): Promise<boolean>;
}

// A plain Node server runs all games in one process. Never use a process
// global as the source of truth on a serverless host.
export class LocalStore implements Store {
  private data = new Map<string, Entry<unknown> & { expires: number }>();
  privateActive(now:number) {
    let count=0;
    for (const [path,entry] of this.data) if (activeRoom(path,entry.value,now)) count++;
    return count;
  }
  async read<T>(key: string) {
    const hit = this.data.get(key);
    if (!hit || hit.expires < Date.now()) return null;
    return { etag: hit.etag, value: structuredClone(hit.value) as T };
  }
  async save(key: string, value: unknown, etag?: string, lifetime: "day" | "permanent" = "day") {
    for (const [k, v] of this.data) if (v.expires < Date.now()) this.data.delete(k);
    if (this.data.get(key)?.etag !== etag) return false;
    if (!etag && this.data.size >= 3000) throw new Error("Room capacity reached");
    const expires = lifetime === "permanent" ? Infinity : Date.now() + 86_400_000;
    this.data.set(key, { etag: randomUUID(), value: structuredClone(value), expires });
    return true;
  }
}

// Blob may return a weak ETag for HTTP-compressed downloads. A conditional
// put needs a strong storage validator. Never strip W/ or unconditionally
// overwrite. If compression was forced, read metadata *before* a fresh body
// so that a concurrent write can only cause a conflict, never a lost turn.
export async function readForUpdate<T>(
  download: () => Promise<Entry<T> | null>,
  metadata: () => Promise<string>,
): Promise<Entry<T> | null> {
  const first = await download();
  if (!first || (first.etag && !first.etag.startsWith("W/"))) return first;
  const etag = await metadata();
  if (!etag || etag.startsWith("W/")) throw new Error("Missing write validator");
  const fresh = await download();
  return fresh && { value: fresh.value, etag };
}

export const blobStore: Store = {
  async read<T>(key: string, forUpdate = true) {
    const abortSignal = AbortSignal.timeout(8000);
    const download = async () => {
      const hit = await get(key, {
        access: "private", useCache: false, abortSignal,
        headers: forUpdate ? { "Accept-Encoding": "identity" } : undefined,
      });
      if (!hit || hit.statusCode !== 200) return null;
      return { etag: hit.blob.etag, value: await new Response(hit.stream).json() as T };
    };
    if (!forUpdate) return download();
    try {
      return await readForUpdate(download, async () => (await head(key, { abortSignal })).etag);
    } catch (error) {
      if (error instanceof BlobNotFoundError) return null;
      throw error;
    }
  },
  async save(key, value, etag, lifetime = "day") {
    try {
      await put(key, JSON.stringify(value), {
        access: "private", contentType: "application/json", addRandomSuffix: false,
        allowOverwrite: !!etag, ifMatch: etag, ...(lifetime === "day" && { ttlDays: 1 }),
        abortSignal: AbortSignal.timeout(8000),
      });
      return true;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError) return false;
      // The SDK can report a racing create as a generic "already exists".
      if (!etag && error instanceof Error && /already exists/i.test(error.message)) return false;
      throw error;
    }
  },
};
