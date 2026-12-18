import { callsEndpoint } from "../src/server/traffic.ts";
import { gameStore } from "../src/server/runtime.ts";

const calls=callsEndpoint(gameStore);
export default {
  fetch(request:Request) {
    const ip=request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim()||"unknown";
    return calls(request,ip);
  },
};
