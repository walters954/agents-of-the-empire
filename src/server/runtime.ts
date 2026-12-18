import { attachDatabasePool } from "@vercel/functions";
import { PgStore } from "./postgres.ts";
import { databaseUrl, openPool } from "./pg-pool.ts";
import { blobStore, type Store } from "./store.ts";

// Share one small pooled connection group per warm function instance. Never
// silently divert writes to a second store after an outage or a missing URL.
function storage():Store|null{
  const env=process.env;
  const preview=env.VERCEL_ENV==="preview";
  const url=preview?env.EMPIRE_PREVIEW_DATABASE_URL:databaseUrl(env);
  if(url){
    const pool=openPool(url);
    attachDatabasePool(pool);
    return new PgStore(pool);
  }
  if(!preview && env.EMPIRE_LEGACY_BLOB==="1" && (env.BLOB_READ_WRITE_TOKEN||env.BLOB_STORE_ID))return blobStore;
  return null;
}
export const gameStore=storage();
