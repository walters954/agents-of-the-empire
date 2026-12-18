import { randomUUID } from "node:crypto";
import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from "@vercel/blob";

export type Entry<T> = { value: T; etag: string };
export interface Store {
  read<T>(key: string, forUpdate?: boolean): Promise<Entry<T> | null>;
  /** No etag means create-only. A mismatched version must never overwrite a turn. */
  save(key: string, value: unknown, etag?: string): Promise<boolean>;
}

// A plain Node server runs all games in one process. Never use a process
// global as the source of truth on a serverless host.
export class LocalStore implements Store {
  private data = new Map<string, Entry<unknown> & { expires: number }>();
  async read<T>(key: string) {
    const hit = this.data.get(key);
    if (!hit || hit.expires < Date.now()) return null;
    return { etag: hit.etag, value: structuredClone(hit.value) as T };
  }
  async save(key: string, value: unknown, etag?: string) {
    for (const [k, v] of this.data) if (v.expires < Date.now()) this.data.delete(k);
    if (this.data.get(key)?.etag !== etag) return false;
    if (!etag && this.data.size >= 3000) throw new Error("Room capacity reached");
    this.data.set(key, { etag: randomUUID(), value: structuredClone(value), expires: Date.now() + 86_400_000 });
    return true;
  }
}

let diagnosed = false;
export const blobStore: Store = {
  async read<T>(key: string, forUpdate = true) {
    // A download can carry a weak HTTP validator for compressed content.
    // Capture the storage API's write validator *before* reading the body.
    // If another write lands in between, our conditional put fails safely.
    const abortSignal = AbortSignal.timeout(8000);
    let validator: string | undefined;
    if (forUpdate) {
      try {
        validator = (await head(key, { abortSignal })).etag;
        if (!validator) throw new Error("Missing write validator");
      } catch (error) {
        if (error instanceof BlobNotFoundError) return null;
        throw error;
      }
    }
    // Bypass the CDN so that an opponent sees the committed turn immediately.
    const hit = await get(key, { access: "private", useCache: false, abortSignal });
    if (!hit || hit.statusCode !== 200) return null;
    if (validator && !diagnosed) {
      diagnosed = true;
      const download = hit.blob.etag;
      console.info("Blob validator format", {
        same: validator === download, weak: download.startsWith("W/"),
        readLength: download.length, writeLength: validator.length,
        encoded: hit.headers.has("content-encoding"),
      });
    }
    return { etag: validator ?? hit.blob.etag, value: await new Response(hit.stream).json() as T };
  },
  async save(key, value, etag) {
    try {
      await put(key, JSON.stringify(value), {
        access: "private", contentType: "application/json", addRandomSuffix: false,
        allowOverwrite: !!etag, ifMatch: etag, ttlDays: 1, abortSignal: AbortSignal.timeout(8000),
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
