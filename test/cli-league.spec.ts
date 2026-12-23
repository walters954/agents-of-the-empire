import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createLeague } from "../src/server/league.ts";
import { LocalFiles } from "../src/server/local-files.ts";
import { newToken, post } from "../src/arena/protocol.ts";

// Each call gets a fresh CLI process. Each HTTP request gets a fresh server
// instance, so a stale singleton cannot quietly pass a cold-start test.
test("two offline CLI players can return, play by ID, copy an account and publish only the exact strategy",async({},info)=>{
  // The full 40-round practice run launches a fresh commander process per turn.
  test.setTimeout(120_000);
  const folder=info.outputPath("league");
  let defenseCalls=0;
  const server=createServer(async(req,res)=>{
    const api=createLeague(new LocalFiles(folder),async()=>{
      defenseCalls++;
      return Response.json({choices:[{message:{content:'{"actions":[]}'}}]});
    },Date.now,{key:"test",promptKey:"bf".repeat(32),checkPlan:async()=>{}});
    let data="";
    for await (const chunk of req) data+=chunk;
    const request=new Request("http://"+req.headers.host+req.url,{
      method:req.method,headers:{"content-type":"application/json",authorization:req.headers.authorization||""},
      body:data||undefined,
    });
    const reply=await api(request,"test");
    res.writeHead(reply.status,Object.fromEntries(reply.headers)).end(await reply.text());
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const url="http://127.0.0.1:"+(server.address() as AddressInfo).port;
  const secret="An original private strategy for testing.";
  const prompt=info.outputPath("plan.txt");
  await writeFile(prompt,secret);
  async function run(profile:string,command:string[],input="",exitCode=0) {
    const child=spawn(process.execPath,["--import","tsx","src/arena-cli.ts",...command,"--url",url],{
      env:{...process.env,EMPIRE_HOME:info.outputPath(profile)},
      stdio:["pipe","pipe","pipe"],
    });
    let output="";
    child.stdout.on("data",chunk=>output+=chunk);
    child.stderr.on("data",chunk=>output+=chunk);
    child.stdin.end(input);
    const [code]=await once(child,"close");
    expect(output).not.toContain(secret);
    expect(output).not.toMatch(/emp_[a-f0-9]{64}/i);
    expect(code,output).toBe(exitCode);
    return output;
  }
  const start=["start","--once","--name","Nightfall","--prompt-file",prompt];
  try {
    await run("blue",["signup","--handle","blue"]);
    expect(await run("red",[...start,"--map","pass"],"",1)).toContain("start --against PLAYER");
    const invite=await run("red",[...start,"--handle","red","--against","blue","--map","pass"]);
    expect(invite).toContain("Iron Pass");
    expect(invite).toContain("seven days");
    expect(await run("blue",["status"])).toContain("Challenge from @red · Nightfall · Iron Pass");
    const joined=await run("blue",[...start,"--against","red"]);
    const id=joined.match(/#watch=([a-f0-9]{20})/)![1];
    const [a,b]=joined.includes("side A")?["blue","red"]:["red","blue"];
    const first=await run(a,["resume","--id",id,"--once"]);
    expect(first).toContain("Next turn JSON");
    const turn=JSON.parse(first.trim().split("\n").at(-1)!);
    expect(turn).toEqual({id,index:0,actions:[]});
    turn.actions=[{type:"gather",unit_id:"Aw2"}];
    const played=await run(a,["move","--once"],JSON.stringify(turn));
    expect(played).toContain("No turn deadline");
    expect(await run(a,["move","--once"],JSON.stringify(turn),1)).toContain("latest id and index");
    const next=await run(b,["observe","--once","--id",id]);
    expect(next).toContain('"index":1');
    await run(b,["move","--once"],JSON.stringify({id,index:1,actions:[]}));
    const status=await run(a,["status"]);
    const commander=status.match(/#commander=([a-f0-9]{20})/)![1];
    const dir=join(info.outputPath(a),(await readdir(info.outputPath(a)))[0]);
    const player=join(dir,"account.json");
    const strategy=join(dir,"commander-"+commander+".json");
    for(const file of [player,strategy])expect((await stat(file)).mode&0o777).toBe(0o600);
    expect(JSON.parse(await readFile(strategy,"utf8")).prompt).toBe(secret);
    const claim=await run(a,["claim"]);
    const ref=claim.match(/#claim=([a-f0-9]{20})/)![1];
    const code=claim.match(/One-time code ([A-F0-9-]{11})/)![1];
    const owner="emp_"+newToken();
    const ownerFile=info.outputPath("owner.json");
    await post({op:"claim",id:ref,handle:a,code,keepAgent:true},owner,url+"/api/league");
    await writeFile(ownerFile,JSON.stringify({site:url,handle:a,key:owner}),{mode:0o600});
    expect(await run(a,["status"])).toContain("Agent play enabled.");
    expect(await run(a,["publish","--id",commander,"--prompt-file",prompt],"",1)).toContain("Only the owner");
    await run("newdevice",["login"],await readFile(player,"utf8"));
    expect(await run("newdevice",["status"])).toContain("#watch="+id);
    expect(await run(b,["concede","--id",id])).toContain("Defeat");
    expect(await run("newdevice",["observe","--id",id])).toContain("Victory");
    expect(await run(a,["publish","--id",commander,"--prompt-file",prompt,"--owner-file",ownerFile])).toContain("public");
    expect(await run("newdevice",["private","--id",commander,"--owner-file",ownerFile])).toContain("private ·");
    expect(JSON.stringify(await (await fetch(url+"/api/league")).json())).not.toContain(secret);
    const card="commanders/examples/fortress/fortress.json";
    const practice=await run(a,["start","--practice","--card",card,"--once"]);
    expect(practice).toContain("Round 1");
    expect(practice).toContain("--card /path/to/original-card.json");
    expect(await run(a,["resume","--once"],"",1)).toContain("trusted --card");
    expect(await run(a,["resume","--once","--card",card])).toContain("Round 2");
    await post({op:"revoke"},owner,url+"/api/league");
    expect(await run(a,["status"],"",1)).toContain("Sign in");
    await run(a,["login"],await readFile(ownerFile,"utf8"));
    expect(await readFile(player,"utf8")).not.toContain(owner);
    expect(await run(a,["resume","--once","--card",card])).toContain("Round 3");
    const finished=await run(a,["resume","--follow","--card",card]);
    expect(finished).toContain("Replay ");
    const direct=await run(a,["start","--practice","--once","--name","Heron"]);
    const match=direct.match(/#watch=([a-f0-9]{20})/)![1];
    await post({op:"order",id:match,index:0,priority:"protect",previous:null},owner,url+"/api/league");
    const view=await run(a,["observe","--id",match,"--once"]);
    expect(view).toContain("protect the workers.");
    const ordered=JSON.parse(view.trim().split("\n").at(-1)!);
    expect(ordered.orderId).toBeTruthy();
    await run(a,["move","--once"],JSON.stringify(ordered));
    expect(await run(a,["observe","--id",match,"--once"])).not.toContain("protect the workers.");

    await post({op:"defense",commanderId:commander,enabled:true,prompt:secret},owner,url+"/api/league");
    const promptStart=await run(b,[...start,"--battle-prompt",commander,"--map","reach"]);
    expect(promptStart).toContain("Unranked · MiniMax plays the saved prompt of Nightfall");
    const opening=JSON.parse(promptStart.trim().split("\n").at(-1)!);
    const response=["respond","--id",opening.id,"--index"];
    expect(await run(b,["move"],JSON.stringify(opening))).toContain("--index 1");
    expect(await run(b,["observe","--id",opening.id])).toContain("Saved prompt turn");
    expect(defenseCalls).toBe(0);
    expect(await run(b,[...response,"1"])).toContain("--index 2");
    expect(await run(b,[...response,"1"],"",1)).toContain("current saved prompt turn");
    expect(defenseCalls).toBe(1);
    expect(await run(b,[...response,"2"])).toContain("Next turn JSON");
    expect(defenseCalls).toBe(2);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
