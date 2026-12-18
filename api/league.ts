/// <reference types="node" />
import { hostedConfig } from "../src/server/allowance.ts";
import { createLeague } from "../src/server/league.ts";
import { waitUntil } from "@vercel/functions";
import { observer } from "../src/server/traffic.ts";
import { gameStore } from "../src/server/runtime.ts";

const league = createLeague(gameStore,fetch,Date.now,hostedConfig());
const observe=observer(gameStore,waitUntil);
const handle=observe("league",league);
const direct=observe("agent",league);
export default {
  fetch(request: Request) {
    const ip = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    return new URL(request.url).pathname==="/api/agent"?direct(request,ip):handle(request,ip);
  },
};
