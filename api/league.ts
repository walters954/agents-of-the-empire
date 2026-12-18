/// <reference types="node" />
import { createLeague } from "../src/server/league.ts";
import { blobStore } from "../src/server/store.ts";

const connected = process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID;
const league = createLeague(connected ? blobStore : null);
export default {
  fetch(request: Request) {
    const ip = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    return league(request,ip);
  },
};
