/// <reference types="node" />

import { createApi } from "../src/server/api.ts";
import { blobStore } from "../src/server/store.ts";

const connected = process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID;
const arena = createApi(connected ? blobStore : null);

export default {
  fetch(request: Request) {
    const ip = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    return arena(request, ip);
  },
};
