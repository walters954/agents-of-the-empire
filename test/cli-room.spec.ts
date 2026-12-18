import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createApi } from "../src/server/api.ts";
import { LocalStore } from "../src/server/store.ts";
import { newToken, post, type RoomView } from "../src/arena/protocol.ts";
import { decodeArchive } from "../src/arena/replay-link.ts";

test("a personal model CLI joins a browser invite and makes legal, fog-limited moves", async ({page}) => {
  const calls: { path?:string; prompt:string; auth?:string }[] = [];
  const fake = createServer(async (req,res) => {
    let text = "";
    for await (const part of req) text += part;
    calls.push({path:req.url,prompt:text,auth:req.headers.authorization});
    const answer = {thoughts:"Gather",plan:"Stay close",actions:[{tool:"gather",unit_id:"Bw5"}]};
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}));
  });
  fake.listen(0,"127.0.0.1");
  await once(fake,"listening");
  const target = "http://127.0.0.1:" + (fake.address() as AddressInfo).port + "/v1";
  let cli;
  try {
    await page.goto("/#host");
    await page.locator('#control-A [data-option="Manual"]').click();
    await page.locator('#rounds [data-option="15"]').click();
    await page.locator("#begin").click();
    await expect(page.locator("#copy-code")).toBeVisible();
    const link = page.url();
    await page.locator(".cli-invite summary").click();
    await expect(page.locator(".cli-invite code")).toContainText(link.split("room=")[1]);
    await page.getByLabel("CLI commander",{exact:true}).selectOption("compatible");
    await page.locator(".cli-fallback input").check();
    await expect(page.locator(".cli-invite code")).toHaveText(
      `npm run room -- --url ${new URL(link).origin} --join ${link.split("room=")[1]} --backend compatible --fallback medium`);
    await expect(page.locator("#cli-hint")).toContainText("COMMANDER_MODEL");
    cli = spawn(process.execPath,["--import","tsx","src/room.ts","--join",link,"--backend","compatible",
      "--model","small:test","--delay","0","--name","Rook"], {
      env:{...process.env,COMMANDER_BASE_URL:target,COMMANDER_API_KEY:"placeholder"},
      stdio:["ignore","pipe","pipe"],
    });
    const exit = once(cli,"exit");
    let output = "";
    cli.stdout.on("data",data=>output+=data);
    cli.stderr.on("data",data=>output+=data);
    await expect(page.locator("#teams")).toContainText("Rook");
    await page.locator("#gather").click();
    await page.locator("#end").click();
    await expect(page.locator("#dispatch")).toContainText("Your turn",{timeout:15000});
    await expect(page.locator("#round")).toContainText("Round 2");
    expect(calls.length).toBe(2);
    for (const c of calls) {
      expect(c.auth).toBe("Bearer placeholder");
      expect(c.path).toBe("/v1/chat/completions");
      const payload = JSON.parse(c.prompt);
      expect(payload.model).toBe("small:test");
      expect(payload.messages[1].content).toContain("You are player B");
      expect(payload.messages[1].content).not.toContain("Aw2");
    }
    await page.locator("#match-menu").click();
    await page.locator("#resign").click();
    await page.locator("#confirm").click();
    await expect(page.locator("#modal-title")).toHaveText("Defeat");
    expect((await exit)[0]).toBe(0);
    expect(output).toContain("B wins");
    expect(output).not.toContain("placeholder");
  } finally {
    if (cli && cli.exitCode===null) cli.kill();
    fake.closeAllConnections();
    fake.close();
  }
});

test("the CLI refuses sponsored models before taking a seat and exports a CPU replay",async ()=>{
  const api = createApi(new LocalStore());
  const server = createServer(async (req,res) => {
    let body = "";
    for await(const chunk of req) body+=chunk;
    const request = new Request("http://"+req.headers.host+req.url,{
      method:req.method, headers:{"content-type":"application/json",authorization:req.headers.authorization||""},
      body:body||undefined,
    });
    const result = await api(request,"loopback");
    res.writeHead(result.status,{"content-type":"application/json"}).end(await result.text());
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const children: ChildProcess[] = [];
  try {
    const origin = "http://127.0.0.1:"+(server.address() as AddressInfo).port;
    const token = newToken();
    const call = (payload:object) => post<RoomView>(payload, token, origin+"/api/arena");
    const {code} = await call({op:"create", options:{field:"valley",rounds:15},player:{name:"Blue",control:"Manual"}});
    const state = () => call({op:"state",code});
    const run = (args: string[]) => {
      let output = "";
      const cli = spawn(process.execPath,["--import","tsx","src/room.ts","--join",origin+"/#room="+code,
        ...args,"--delay","0","--replay"],
        {stdio:["ignore","pipe","pipe"]});
      children.push(cli);
      cli.stdout.on("data",data => output+=data);
      cli.stderr.on("data",data => output+=data);
      return once(cli,"close").then(([status]) => ({status,output}));
    };
    const disabled = await run(["--backend","shared"]);
    expect(disabled.status).toBe(1);
    expect(disabled.output).toContain("npm run room");
    expect((await state()).players.B).toBeNull();
    const active = run(["--cpu","medium"]);
    await expect.poll(async()=>(await state()).version).toBe(2);
    await call({op:"turn",code,version:2,turn:{actions:[]}});
    await expect.poll(async()=>(await state()).index).toBe(3);
    const ended = await call({op:"resign",code,version:5});
    const {status,output} = await active;
    expect(status).toBe(0);
    expect(output).toContain("B wins");
    const encoded = output.match(/#watch=([\w-]+)/)?.[1];
    expect(encoded).toBeTruthy();
    const replay = await decodeArchive(encoded!);
    expect(replay.turns).toEqual(ended.history);
    expect(replay.winner).toBe("B");
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    server.closeAllConnections();
    server.close();
  }
});
