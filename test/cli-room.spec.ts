import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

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
    await page.locator('#rounds [data-option="15"]').click();
    await page.locator("#begin").click();
    await expect(page.locator("#copy-code")).toBeVisible();
    const link = page.url();
    await page.locator(".cli-invite summary").click();
    await expect(page.locator(".cli-invite code")).toContainText(link.split("room=")[1]);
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
