import agent from "../../api/agent.ts";
import arena from "../../api/arena.ts";
import calls from "../../api/calls.ts";
import league from "../../api/league.ts";
import residents from "../../api/residents.ts";

// The game API runs as one service next to the static site and the eve agent.
const routes:Record<string,{fetch(req:Request):Response|Promise<Response>}>={
  "/api/agent":agent,"/api/arena":arena,"/api/calls":calls,"/api/league":league,"/api/residents":residents,
};
export default {
  fetch(req:Request){
    const path=new URL(req.url).pathname.replace(/\/$/,"");
    return Object.hasOwn(routes,path)?routes[path].fetch(req):Response.json({error:"Not found."},{status:404});
  },
};
