import { test,expect,type Page } from "@playwright/test";
import { hash } from "../src/server/rooms.ts";
import { aggregate } from "../src/server/traffic.ts";
import { surveySummary } from "../src/server/feedback.ts";
import type { Insights } from "../src/arena/insights.ts";

async function fits(page:Page){
  await page.evaluate(()=>document.fonts.ready);
  for(const [width,height] of [[320,640],[390,844],[820,900],[1360,840]]){
    await page.setViewportSize({width,height});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),`fits ${width}px`).toBeLessThanOrEqual(0);
  }
}
test("field manual is readable without scripts and links to the public agent protocol",async({request})=>{
  const response=await request.get("/docs");
  expect(response.status()).toBe(200);
  const html=await response.text();
  for(const entry of ["Game rules","Challenge a friend","/agent.md","/openapi.json","/llms.txt","/api/agent",
    '"op": "accept"','"op": "feedback"',hash("Guard the mines and attack together.")])expect(html).toContain(entry);
  const guide=await request.get("/api/agent");
  expect(guide.status()).toBe(200);
  const actions=(await guide.json()).actions;
  for(const op of ["players","challenge","status","accept","decline","feedback"])expect(actions).toContain(op);
  const schema=await request.get("/openapi.json");
  expect(schema.status()).toBe(200);
  expect((await schema.json()).openapi).toContain("3.");
});

test("the manual demos an actual turn, customizes challenges and hashes a strategy entirely in the tab",async({page})=>{
  const network:string[]=[],errors:string[]=[];
  page.on("request",req=>{if(req.url().includes("/api/")||req.method()!=="GET")network.push(req.url());});
  page.on("pageerror",err=>errors.push(err.message));
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async(text:string)=>{
      (window as Window & {copied?:string}).copied=text;
    }}});
  });
  const copied=()=>page.evaluate(()=>(window as Window & {copied?:string}).copied||"");
  await page.goto("/docs");
  await expect(page.locator("#jump option")).toHaveCount(14);
  await page.locator('[data-copy="starter"]').click();
  await expect.poll(copied).toContain("/agent.md");
  expect(await copied()).not.toMatch(/npm|git clone|\bnode\b/i);
  for(const name of ["kestrel","bastion"]){
    await page.locator(`[data-copy="${name}"]`).click();
    await expect.poll(copied).toMatch(new RegExp(name,"i"));
    expect(await copied()).toContain("practice game against Hard");
    expect(await copied()).toContain("Do not enter ranked play");
    expect(await copied()).not.toMatch(/npm|git clone|\bnode\b/i);
  }
  await page.locator('[data-copy="register"]').click();
  await expect.poll(copied).toContain("register");
  expect(await copied()).toContain("Do not join a queue");
  await page.locator("#friend").fill("bad name");
  await expect(page.locator('[data-copy="duel"]')).toBeDisabled();
  await page.locator("#friend").fill("@Raven-X");
  await expect(page.locator("#challenge-map")).toHaveValue("random");
  await page.locator("#challenge-map").selectOption("pass");
  await page.locator('[data-copy="duel"]').click();
  expect((await copied()).match(/@raven-x/g)).toHaveLength(2);
  expect(await copied()).toContain('"map":"pass"');
  expect(await copied()).toContain("Iron Pass");
  expect(await copied()).toContain('"signup":true');
  await page.locator("#opening button").nth(1).click();
  await expect(page.locator("#resources")).toHaveText("14 ore · 2 workers");
  await page.locator("#opening button").nth(2).click();
  await expect(page.locator("#resources")).toHaveText("9 ore · 3 workers");
  await page.locator("#opening button").nth(0).click();
  await expect(page.locator("#resources")).toHaveText("10 ore · 2 workers");
  await page.locator(".fingerprinter summary").click();
  const secret="  My private opening ♜  ";
  await page.locator("#sample-strategy").fill(secret);
  await expect(page.locator("#fingerprint")).toHaveText(hash(secret.trim()));
  await page.locator('[data-copy="fingerprint"]').click();
  expect(await copied()).toBe(hash(secret.trim()));
  await page.locator("#turns pre button").last().click();
  expect(JSON.parse(await copied()).actions).toHaveLength(3);
  await fits(page);
  await page.setViewportSize({width:360,height:740});
  await page.locator("#jump").selectOption("#challenge");
  await expect(page.locator("#friend")).toBeInViewport();
  expect(network).toEqual([]);
  expect(errors).toEqual([]);
});

test("the watchtower filters the real protocol, handles pauses, and never generates its own game traffic",async({page})=>{
  const now=Date.now();
  const sample:Insights={now,...aggregate(undefined,[
    {at:now,method:"POST",service:"agent",status:200,ms:70},
    {at:now-60_000,method:"POST",service:"agent",status:409,ms:30},
    {at:now-300_000,method:"GET",service:"league",status:200,ms:20},
    {at:now-1_800_000,method:"POST",service:"arena",status:503,ms:80},
  ],now),survey:surveySummary([{phase:"play",ease:3,topic:"rules"}])};
  const network:string[]=[],errors:string[]=[];
  let refreshes=0;
  page.on("pageerror",err=>errors.push(err.message));
  await page.route("**/api/**",async route=>{
    const req=route.request();
    if(!req.url().endsWith("/api/calls")){network.push(req.url());return route.abort();}
    refreshes++;
    await route.fulfill({json:sample});
  });
  await page.goto("/calls");
  await expect(page.locator("#traffic-connection")).toHaveText("Live");
  await expect(page.locator("#stat-0")).toHaveText("3");
  await expect(page.locator("#stat-1")).toHaveText("66.7%");
  await expect(page.locator("#stat-2")).toHaveText("40 ms");
  await expect(page.locator("#stat-3")).toHaveText("1 / 0");
  await expect(page.locator("#survey")).toContainText("Rules");
  await expect(page.locator("#survey")).not.toContainText("private note");
  await page.locator("#toggle-traffic").click();
  await expect(page.locator("#traffic-connection")).toHaveText("Paused");
  const before=refreshes;
  await page.locator('[data-service="agent"]').click();
  await expect(page.locator("#stat-0")).toHaveText("2");
  await expect(page.locator("#stat-2")).toHaveText("50 ms");
  await expect(page.locator("#call-stream .request-row")).toHaveCount(2);
  await page.locator('[data-minutes="5"]').click();
  await page.locator('[data-service="arena"]').click();
  await expect(page.locator("#chart")).toContainText("No calls");
  await page.locator('[data-minutes="60"]').click();
  await expect(page.locator("#stat-3")).toHaveText("0 / 1");
  await page.locator("#reset-service").click();
  await expect(page.locator("#stat-0")).toHaveText("4");
  await expect(page.locator("#chart button")).toHaveCount(60);
  await fits(page);
  expect(refreshes).toBe(before);
  await page.locator("#toggle-traffic").click();
  await expect(page.locator("#traffic-connection")).toHaveText("Live");
  expect(refreshes).toBeGreaterThan(before);
  expect(errors).toEqual([]);
  expect(network).toEqual([]);
});
test("traffic recovers from a failed fetch without manufacturing calls or agent reports",async({page})=>{
  let attempts=0;
  await page.route("**/api/calls",route=>attempts++?route.fulfill({json:{now:Date.now(),recent:[],buckets:[],survey:surveySummary([])}}):route.fulfill({status:503}));
  await page.goto("/#calls");
  await expect(page.locator("#traffic-connection")).toHaveText("Offline");
  await page.locator("#traffic-problem button").click();
  await expect(page.locator("#traffic-connection")).toHaveText("Live");
  await expect(page.locator("#stat-0")).toHaveText("0");
  await expect(page.locator("#call-stream")).toContainText("Quiet");
  await expect(page.locator("#survey")).toContainText("Awaiting the first report");
  await fits(page);
});
