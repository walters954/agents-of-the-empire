/// <reference types="node" />

import { createApi } from "../src/server/api.ts";
import { waitUntil } from "@vercel/functions";
import { observer } from "../src/server/traffic.ts";
import { gameStore } from "../src/server/runtime.ts";

const arena = createApi(gameStore);
const observe=observer(gameStore,waitUntil);
const handle=observe("arena",arena);
export default {
  fetch(request: Request) {
    const ip = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    return handle(request,ip);
  },
};
