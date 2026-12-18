import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Entry, Store } from "./store.ts";

// Development only. One local server owns this directory. A synchronous
// compare-and-rename keeps requests on its event loop from interleaving and
// leaves either the previous save or the complete new save after a restart.
export class LocalFiles implements Store {
  constructor(private readonly directory:string) {}
  private path(key:string) {
    if (!/^league\/v1\/(?:standings|allowance|traffic|feedback|(?:games|challenges)\/[a-f0-9]{20})\.json$/.test(key))
      throw new Error("Unknown local league file.");
    return join(this.directory,key.slice("league/v1/".length).replace("/","-"));
  }
  private load<T>(path:string):Entry<T>|null {
    try {
      const saved = JSON.parse(readFileSync(path,"utf8"));
      if (saved.expires && saved.expires<=Date.now()) return null;
      if (!saved.etag || !saved.value) throw new Error("Unreadable local league save.");
      return {etag:saved.etag, value:saved.value};
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code==="ENOENT") return null;
      throw err;
    }
  }
  async read<T>(key:string) {
    return this.load<T>(this.path(key));
  }
  async save(key:string, value:unknown, etag?:string, lifetime:"day"|"permanent"="day") {
    const path=this.path(key);
    if (this.load(path)?.etag!==etag) return false;
    mkdirSync(this.directory,{recursive:true,mode:0o700});
    const version=randomUUID();
    const expires=lifetime==="day" ? Date.now()+86_400_000 : null;
    const tmp=join(this.directory,"."+version);
    writeFileSync(tmp,JSON.stringify({value,etag:version,expires}),{mode:0o600,flag:"wx",flush:true});
    renameSync(tmp,path);
    return true;
  }
}
