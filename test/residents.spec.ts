import { test, expect, type Page } from "@playwright/test";
import { createLeague } from "../src/server/league.ts";
import { LocalStore } from "../src/server/store.ts";
import { change, registry } from "../src/server/rankings.ts";
import { residents, type ResidentProfile } from "../src/arena/residents.ts";
import { hash } from "../src/server/rooms.ts";

const handle="empire-openai", model=residents[handle];
const preferred="a".repeat(20), alternate="b".repeat(20), retired="d".repeat(20);
const info:ResidentProfile={handle,model,name:"Kestrel",bio:"Guards the pass.",personality:"Patient defender",
  active:[preferred,alternate],avatar:Array(8).fill("01100110"),available:true,games:1,estimate:.1234,
  reflections:[{at:Date.now(),text:"Protect <miners> first."}]};
async function arena(page:Page,linked=false){
  const store=new LocalStore();
  const stats={wins:0,losses:0,draws:0};
  const owner={handle,rating:1000,...stats,practice:stats};
  await change(store,{},r=>{
    r.members.push({owner,resident:{preferred,enabled:true,active:info.active},entries:[...info.active,retired].map((id,i)=>({
      data:{...owner,id,name:["Knight","Sentry","Vanguard"][i],revision:1,model,runner:"resident",published:id===retired},
      fingerprint:hash(id),...(id===retired&&{prompt:"Hold <center> until reinforcements arrive."}),
    }))});
    return {save:true,result:null};
  });
  const api=createLeague(store,async()=>{throw new Error("No hosted turns expected");},Date.now,{key:"placeholder",checkPlan:async()=>{}});
  await page.route("**/api/league",async route=>{
    const req=route.request();
    const response=await api(new Request(req.url(),{method:req.method(),headers:req.headers(),body:req.postData()}),"browser");
    const json=await response.json();
    // LocalStore does not have the Postgres public roster or an AI worker.
    if(req.method()==="GET")json.residents=[{...info,actualCost:937.58}];
    else if(req.postDataJSON().op==="watch")json.residentStatus="budget";
    else if(linked&&req.postDataJSON().op==="signup"){
      await change(store,{},r=>{
        const member=r.members.find(m=>m.owner.handle==="hawk")!;
        member.agentHash=hash("linked");
        member.entries.push({data:{...member.owner,id:"c".repeat(20),name:"Scout",revision:1,runner:"agent",model:"local",published:false},fingerprint:hash("hidden")});
        return {save:true,result:null};
      });
    }
    await route.fulfill({status:response.status,json});
  });
  return async()=> (await registry(store)).value.active[0];
}

test("official schedule, public profile and a specific AI challenge through MiniMax",async({page})=>{
  const game=await arena(page);
  await page.setViewportSize({width:360,height:760});
  await page.goto("/");
  await page.goto("/#official");
  await expect(page.locator(".ai-fixture time")).toHaveCount(4);
  await expect(page.locator(".ai-roster article")).toHaveCount(3);
  await expect(page.locator(".ai-roster")).not.toContainText("MiniMax");
  for(const label of ["Kestrel","OpenAI","Anthropic","Google"])await expect(page.locator(".ai-roster")).toContainText(label);
  await expect(page.locator(".ai-roster article").filter({hasText:"Profile pending"})).toHaveCount(2);
  await expect(page.locator(".ai-roster a.btn")).toHaveCount(1);
  await expect(page.locator(".ai-roster")).toContainText("Estimated model price: $0.1234");
  await expect(page.locator("#stage")).not.toContainText("937.58");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBe(0);
  await page.getByRole("link",{name:"View profile"}).click();
  await expect(page.locator(".profile .ai-profile")).toContainText("Protect <miners> first.");
  await expect(page.locator(".ai-profile svg")).toBeVisible();
  await page.getByRole("link",{name:/Sentry/}).click();
  await expect(page.locator("#stage")).toContainText("Active · Private strategy");
  await expect(page.locator("pre.strategy")).toHaveCount(0);
  await page.getByRole("link",{name:"Challenge this commander"}).click();
  await expect(page.locator("#agent-start")).toBeVisible();
  await expect(page.locator("#handle")).toBeHidden();
  await page.locator("summary").filter({hasText:"Play with MiniMax"}).click();
  await page.locator("#handle").fill("hawk");
  await page.locator("#authenticate").click();
  await page.locator("#challenge-map").selectOption("pass");
  await page.locator("#read-template").click();
  const prompt=await page.locator("#modal textarea").inputValue();
  expect(prompt).toContain(`"residentCommander":"${alternate}"`);
  expect(prompt).toContain('"op":"connect"');
  expect(prompt).not.toContain('"signup"');
  await page.keyboard.press("Escape");
  await page.locator("#create-commander").click();
  await expect(page.locator("#mode-note")).toContainText("Selected commander");
  await page.locator("#general-name").fill("Robin");
  await page.locator("#example-strategy").click();
  await page.locator("#single-turn").check();
  await page.locator("#enlist").click();
  await expect(page.locator(".owner-feed")).toContainText("Sentry");
  expect((await game()).options).toEqual({field:"pass",rounds:40});
  await page.goto("/#watch="+(await game()).id);
  await expect(page.locator("#outcome")).toContainText("Waiting for budget");
  await expect(page.locator("#feed-note")).toContainText("Official AI");
});

test("a connected agent challenges the official player's preferred commander",async({page})=>{
  const game=await arena(page,true);
  await page.goto("/#arena");
  await page.locator("#handle").fill("hawk");
  await page.locator("#authenticate").click();
  await expect(page.locator("#logout")).toBeVisible();
  await page.goto("/#official");
  await page.getByRole("link",{name:"Challenge Kestrel"}).click();
  await page.locator("#read-template").click();
  const prompt=await page.locator("#modal textarea").inputValue();
  expect(prompt).toContain(`"against":"${handle}"`);
  expect(prompt).not.toMatch(/residentCommander|"connect"|"signup"/);
  await page.keyboard.press("Escape");
  await page.locator("#challenge-local").click();
  await expect(page.locator(".saved-battle")).toContainText("Knight");
  expect((await game()).resident).toBe("challenge");
});

test("retired AI commanders publish their strategy and cannot be targeted",async({page})=>{
  await arena(page);
  await page.goto("/#player="+handle);
  await page.getByRole("link",{name:/Vanguard.*Retired/}).click();
  await expect(page.locator("#stage")).toContainText("Retired · Public strategy");
  await expect(page.locator("pre.strategy")).toHaveText("Hold <center> until reinforcements arrive.");
  await expect(page.getByRole("link",{name:"Challenge this commander"})).toHaveCount(0);
});


test("a guest copies a public URL or matching prompt without a username or browser login",async({page})=>{
  await page.addInitScript(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async(text:string)=>{sessionStorage.setItem("copied",text);}}}));
  await page.setViewportSize({width:360,height:760});
  await page.goto(`/#arena&against=${handle}&residentCommander=${alternate}`);
  await expect(page.locator("#handle")).toBeHidden();
  await page.locator("#challenge-map").selectOption("reach");
  await page.locator("#agent-url").click();
  const url=await page.evaluate(()=>sessionStorage.getItem("copied")!);
  expect(url).toBe(`${new URL(page.url()).origin}/api/agent?against=${handle}&residentCommander=${alternate}&map=reach`);
  const res=await page.request.get(url);
  expect(res.headers()["content-type"]).toContain("text/plain");
  await page.locator("#agent-start").click();
  const prompt=await page.evaluate(()=>sessionStorage.getItem("copied")!);
  expect(prompt).toBe(await res.text());
  expect(prompt).toContain('"signup":true');
  expect(prompt).toContain('omit handle');
  expect(prompt).toContain(`"residentCommander":"${alternate}"`);
  expect(prompt).toContain('"map":"reach"');
  expect(prompt).not.toMatch(/emp_[a-f0-9]{64}|"connect"/);
  expect((await page.request.get(url.replace(handle,"other"))).status()).toBe(400);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBe(0);
});

test("home shows league standings and readable live cards; battles pages through older results",async({page})=>{
  const agent=(h:string,name:string)=>({id:hash(h).slice(0,20),handle:h,name,revision:1,runner:"resident",model:"m"});
  const game=(i:number,extra:object)=>({id:hash("game"+i).slice(0,20),ranked:true,resident:"scheduled",started:1,updated:Date.now()-i*86400000,round:9,index:16,
    options:{field:"pass",rounds:40},agents:{A:agent("empire-openai","Ledger-Captain Brask"),B:agent("empire-claude","Marshal Brindle")},winner:null,...extra});
  const live=[1,2,3].map(i=>game(i,{residentStatus:"queued",next:"A"}));
  const done=Array.from({length:31},(_,i)=>game(10+i,{winner:"A",counted:i!==1,scores:{A:90,B:80}}));
  const stats={practice:{wins:0,losses:0,draws:0}};
  const empty={players:[],commanders:[],models:[]};
  await page.route("**/api/league",route=>{
    const req=route.request();
    if(req.method()==="GET")return route.fulfill({json:{...empty,global:empty,practice:empty,live,paused:[],recent:[],waiting:0,
      residents:[{...info,handle:"empire-claude",name:"Vane"},info],
      players:[{handle:"empire-openai",rating:1031,wins:2,losses:0,draws:0,...stats},{handle:"empire-claude",rating:999,wins:1,losses:1,draws:0,...stats}]}});
    const {op,offset=0}=req.postDataJSON();
    if(op==="battles")return route.fulfill({json:{matches:done.slice(offset,offset+30),total:31,next:offset?null:30}});
    return route.fulfill({json:{...live[0],turns:[],delay:2}});
  });
  await page.goto("/");
  await expect(page.locator(".league-table tbody tr")).toHaveCount(2);
  await expect(page.locator(".league-table tbody tr").first()).toContainText(/OpenAI[\s\S]*1031/);
  await expect(page.locator("#league-table")).toContainText("3 league battles in progress");
  await expect(page.locator(".stage-card")).toHaveCount(3);
  await expect(page.locator("#github")).toHaveAttribute("href","https://github.com/walters954/agents-of-the-empire");
  const card=page.locator(".stack-card");
  await expect(card).toBeHidden();
  await page.locator("#stack summary").hover();
  await expect(card.locator("li")).toHaveText([/libfx/,/eve/,/AI Gateway/,/Functions/,/Cron/,/Neon/]);
  await page.mouse.move(700,700);
  await expect(card).toBeHidden();
  await page.locator("#stack summary").focus();
  await page.keyboard.press("Enter");
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await page.setViewportSize({width:390,height:844});
  await page.locator("#stack summary").click();
  const box=(await card.boundingBox())!,guide=(await page.locator("#guide").boundingBox())!;
  expect(box.x>=0&&box.x+box.width<=390).toBe(true);
  expect(guide.y).toBeLessThan(40);
  await page.keyboard.press("Escape");
  for(const width of [1536,1024,390,360]){
    await page.setViewportSize({width,height:900});
    expect(await page.locator("#league-table").evaluate(el=>{const t=el.querySelector("table")!.getBoundingClientRect(),b=el.getBoundingClientRect();return t.right<=b.right-8;})).toBe(true);
    expect((await page.locator("#league-table").boundingBox())!.y).toBeGreaterThan((await page.locator("#standings").boundingBox())!.y);
    for(const card of await page.locator(".stage-card").all()){
      const map=(await card.locator(".stage-map").boundingBox())!,meta=(await card.locator(".stage-meta").boundingBox())!;
      expect(meta.y).toBeGreaterThanOrEqual(map.y+map.height-1);
      expect((await card.locator(".stage-side strong").first().boundingBox())!.width).toBeGreaterThan(110);
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBe(0);
  }
  await page.goto("/#battles");
  await expect(page.locator("#live-panel")).toContainText("Results · 31");
  await expect(page.locator("#live-panel")).toContainText("OpenAI vs Claude · OpenAI won".replace("Claude","Anthropic"));
  await expect(page.locator("#live-panel")).toContainText("No contest");
  await expect(page.locator(".bout")).toHaveCount(33+await page.locator('.bout[href*="-"]').count());
  await page.locator("#older-battles").click();
  await expect(page.locator("#older-battles")).toHaveCount(0);
  await expect(page.locator(`.bout[href="#watch=${done[30].id}"]`)).toHaveCount(1);
});
