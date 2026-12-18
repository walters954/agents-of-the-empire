import { test as base, expect, type Page } from "@playwright/test";


// Catch exceptions that don't surface as failed clicks or assertions.
const test = base.extend<{watchErrors:void}>({
  watchErrors:[async ({page},use) => {
    const errors:string[] = [];
    page.on("pageerror",e=>errors.push(e.message));
    await use();
    expect(errors).toEqual([]);
  },{auto:true}],
});
const click = (p:Page,selector:string)=>p.locator(selector).click();
const cell = (p:Page,id:string) => p.locator(`[data-cell="${id}"]`);
const assertFits = async (p:Page) => {
  await p.evaluate(async () => {
    await document.fonts.ready;
    // Let viewport units and initiated transitions settle after a resize.
    await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  });
  const result = await p.evaluate(()=>({
    size:[innerWidth,innerHeight],
    extra:document.documentElement.scrollWidth-innerWidth,
    clipped:Array.from(document.querySelectorAll("button,a.btn,select,.map-frame")).filter(el=>{
      const rect = el.getBoundingClientRect();
      return rect.left < -1 || rect.right > innerWidth+1;
    }).map(e=>e.id),
  }));
  expect(result.extra,JSON.stringify(result)).toBeLessThanOrEqual(0);
  expect(result.clipped,JSON.stringify(result)).toEqual([]);
};

test("title, help, audio, display settings and keyboard navigation",async ({page})=>{
  await page.goto("/");
  await expect(page.getByRole("heading",{name:"Agents of the Empire"})).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#enter")).toBeFocused();
  await click(page,"#guide");
  await click(page,".key-guide summary");
  await expect(page.locator(".key-guide")).toContainText("Review planned orders");
  await click(page,".key-guide summary");
  await click(page,"#guide-next");
  await expect(page.locator("#modal")).toContainText("Raise a barracks");
  await click(page,"#guide-next");
  await click(page,"#guide-next");
  await expect(page.locator("#modal")).not.toBeVisible();
  await click(page,"#sound");
  await expect(page.locator("#sound")).toHaveAccessibleName("Mute sounds");
  await click(page,"#settings");
  await page.locator("#opt-skin").selectOption("tabletop");
  await click(page,"#opt-grid");
  await click(page,"#done");
  await click(page,"#single");
  await click(page,"#next-map");
  await expect(page.locator("#field-name")).toHaveText("Iron Pass");
  await click(page,'#rounds [data-option="15"]');
  await click(page,"#begin");
  await expect(page.locator("#round")).toHaveText("Round 1 / 15");
  await expect(page.locator(".battle-title")).toContainText("Iron Pass");
  await click(page,"#settings");
  await expect(page.locator("#opt-skin")).toHaveValue("tabletop");
  await page.locator("#opt-skin").selectOption("vector");
  await click(page,"#done");
  await assertFits(page);
});

test("plan a move, undo, gather, train, undo a suggestion and resume after a reload",async ({page})=>{
  await page.goto("/#solo");
  await click(page,'#control-A [data-option="Manual"]');
  await click(page,"#begin");
  await expect(cell(page,"C2")).toHaveAttribute("aria-pressed","true");
  await cell(page,"D3").click();
  await expect(cell(page,"D3")).toHaveAccessibleName(/Worker.*Acted/);
  await page.keyboard.press("u");
  await expect(cell(page,"D3")).toHaveAccessibleName(/Empty ground/);
  await click(page,"#assist");
  await expect(page.locator("#undo")).toBeEnabled();
  await click(page,"#undo");
  await expect(page.locator("#undo")).toBeDisabled();
  await cell(page,"D2").click();
  await page.keyboard.press("g");
  await expect(page.locator(".ore-count b")).toHaveText("14");
  await expect(cell(page,"B2")).toHaveAttribute("aria-pressed","true");
  await click(page,"#train");
  await expect(page.locator(".ore-count b")).toHaveText("9");
  await click(page,"#end");
  await expect(page.locator("#round")).toContainText("Round 2");
  await expect(page.locator("#gather")).toBeEnabled();
  await click(page,"#match-menu");
  await click(page,"#menu-home");
  await click(page,"#return-game");
  await expect(page.locator("#round")).toContainText("Round 2");
  await page.reload();
  await expect(page.locator("#round")).toContainText("Round 2");
  await expect(page.locator(".ore-count b")).toHaveText("9");
  await click(page,"#end");
  await expect(page.locator("#modal")).toContainText("Skip your turn");
  await click(page,"#cancel");
  await expect(page.locator("#end")).toBeEnabled();
});

test("review and rewind a turn, including only part of an auto-fill, with keys or touch", async ({page})=>{
  await page.goto("/#solo");
  await click(page,'#control-A [data-option="Manual"]');
  await click(page,"#begin");
  await page.keyboard.press("n");
  await expect(cell(page,"B3")).toBeFocused();
  await page.keyboard.press("g");
  await page.keyboard.press("g");
  await page.keyboard.press("t");
  await page.keyboard.press("p");
  await expect(page.locator(".plan-list li")).toHaveCount(3);
  await expect(page.locator(".plan-totals")).toContainText("10 → 9");
  await click(page,'[data-rewind="1"]');
  await expect(page.locator("#review")).toHaveAccessibleName("Review 1 planned order");
  await expect(page.locator(".ore-count b")).toHaveText("12");
  await expect(cell(page,"C2")).toHaveAttribute("aria-pressed","true");
  await page.keyboard.press("Control+z");
  await expect(page.locator("#review")).toHaveCount(0);
  await expect(page.locator(".ore-count b")).toHaveText("10");
  await page.setViewportSize({width:320,height:568});
  await click(page,"#assist");
  await click(page,"#review");
  await assertFits(page);
  await expect(page.locator(".plan-list li").nth(1)).toBeVisible();
  await click(page,'[data-rewind="1"]');
  await expect(page.locator("#review")).toContainText("1 planned");
  await click(page,"#undo");
  await expect(page.locator("#undo")).toBeDisabled();
  await expect(page.locator(".ore-count b")).toHaveText("10");
});

test("score preview values units, ore and the HQ, and never shows hidden resources", async ({page})=>{
  await page.setViewportSize({width:375,height:667});
  await page.goto("/#pass");
  await click(page,"#begin");
  await expect(page.locator(".army-score b")).toHaveText("80");
  await click(page,"#gather");
  await click(page,"#gather");
  await expect(page.locator(".army-score b")).toHaveText("84");
  await click(page,"#train");
  await expect(page.locator(".army-score b")).toHaveText("84");
  await page.keyboard.press("s");
  await expect(page.locator(".score-parts dd")).toHaveText(["60","15","0","9"]);
  await expect(page.locator("#modal")).toContainText("Includes planned orders");
  await expect(page.locator("#modal")).not.toContainText("Ember Legion");
  await assertFits(page);
  await click(page,"#close-score");
  await click(page,"#undo");
  await click(page,"#resources");
  await expect(page.locator(".score-parts dd")).toHaveText(["60","10","0","14"]);
  await page.keyboard.press("Escape");
  await click(page,"#end");
  await click(page,"#reveal");
  await expect(page.locator(".army-score b")).toHaveText("80");
  await click(page,"#resources");
  await expect(page.locator("#modal")).not.toContainText("Azure Guard");
});

test("an invitation link pastes into the code field without bringing along any other data",async ({page})=>{
  await page.goto("/#join");
  await page.locator("#code").focus();
  await page.keyboard.insertText(new URL(page.url()).origin + "/#room=ABCDEFGH&ignored=example");
  await expect(page.locator("#code")).toHaveValue("ABCD-EFGH");
  const other = "https://other.example/#room=ABCDEFGH";
  await page.locator("#code").fill(other);
  await click(page,"#begin");
  await expect(page.locator("#lobby-error")).toContainText("eight characters");
});

test("pass and play conceals the first army and handles alternating initiative", async ({page})=>{
  await page.goto("/#multi");
  await click(page,"#pass");
  await page.locator("#name-B").fill("Briar");
  await click(page,"#begin");
  await click(page,"#gather");
  await click(page,"#gather");
  await click(page,"#end");
  await expect(page.locator("#stage")).toContainText("Pass to Briar");
  await expect(page.locator("#tiles")).toHaveCount(0);
  await page.reload();
  await click(page,"#reveal");
  await expect(cell(page,"C2")).toHaveAccessibleName(/Fog of war/);
  await click(page,"#gather");
  await click(page,"#gather");
  await click(page,"#end");
  await expect(page.locator("#round")).toContainText("Round 2");
  await expect(page.locator("#dispatch")).toContainText("Player 2");
  await click(page,"#gather");
  await click(page,"#build");
  const site = page.getByRole("button",{name:/Empty ground.*Build barracks/}).first();
  await site.click();
  await expect(page.locator("#tiles [aria-label*='Barracks']")).toHaveCount(1);
  await click(page,"#end");
  await expect(page.locator("#stage")).toContainText("Pass to Azure Guard");
  await click(page,"#reveal");
  await expect(page.locator("#dispatch")).toContainText("Player 1");
  await expect(page.locator("#tiles [aria-label*='Barracks']")).toHaveCount(0);
});

test("autoplay finishes a short duel, saves the replay and allows a rematch",async ({page})=>{
  await page.goto("/#solo");
  await click(page,"#settings");
  await page.locator("#opt-pace").selectOption("520");
  await click(page,"#done");
  await click(page,'#control-A [data-option="Built-in"]');
  await click(page,'#control-B [data-option="hard"]');
  await click(page,'#rounds [data-option="15"]');
  await click(page,"#begin");
  await expect(cell(page,"H9")).toHaveAccessibleName(/Red Worker/);
  await click(page,"#match-menu");
  await click(page,"#watch");
  await expect(cell(page,"H9")).toHaveAccessibleName(/Fog of war/);
  await click(page,"#match-menu");
  await click(page,"#watch");
  await click(page,'[data-order="attack"]');
  await click(page,"#auto");
  await expect(page.locator("#rematch")).toBeVisible({timeout:32_000});
  await expect(page.locator("#modal")).toContainText("Ore gathered");
  const saved = await page.locator('#modal a[href*="replays"]').getAttribute("href");
  expect(saved).toContain("browser%2F");
  await click(page,"#rematch");
  await expect(page.locator("#round")).toContainText("Round 1 / 15");
  await page.goto(saved!);
  await expect(page.locator("#intro")).toContainText("Match replay");
  await expect(page.locator("#pos")).toHaveText(/Turn 1 \/ \d+/);
  await click(page,"#introskip");
  await expect(page.locator("#endscreen")).toContainText("Ore gathered");
  await click(page,"#closeend");
  await click(page,"#prev");
  await expect(page.locator("#next")).toBeEnabled();
});

test("demo replays play, seek, change POV and remember the selected match",async ({page})=>{
  await page.goto("/viewer/replays.html#match=sample");
  await expect(page.locator("#intro")).toContainText("Demo battle");
  await expect(page.locator("#moments")).not.toContainText("wins");
  await click(page,"#introgo");
  await expect(page.locator("#pos")).toHaveText(/Turn [2-9] \//);
  await click(page,"#play");
  await expect(page.locator("#play")).toHaveText("Play");
  await page.locator("#pov").selectOption("B");
  await page.locator("#style").selectOption("vector");
  await click(page,"#next");
  await expect(page.locator("#current")).toContainText("Ember Legion");
  await page.reload();
  await expect(page.locator("#pov")).toHaveValue("B");
  await expect(page.locator("#file")).toHaveValue("sample");
  await click(page,"#introskip");
  await expect(page.locator("#endscreen")).toBeVisible();
  await click(page,"#again");
  await expect(page.locator("#play")).toHaveText("Pause");
  await click(page,"#play");
  await assertFits(page);
});

test("an invite joins two isolated browsers, survives refresh, rejects a third seat and swaps sides on rematch", async ({page:host,browser,baseURL})=>{
  const guest = await browser.newPage({baseURL,viewport:{width:390,height:844},reducedMotion:"reduce"});
  const third = await browser.newPage({baseURL});
  const errors:string[] = [];
  guest.on("pageerror",e=>errors.push(e.message));
  try {
    await host.goto("/#host");
    await click(host,'#control-A [data-option="Manual"]');
    await host.locator("#name-A").fill("Silver");
    await click(host,"#begin");
    await expect(host.locator("#copy-code")).toBeVisible();
    const invite = host.url();
    expect(invite).toMatch(/#room=[A-Z2-9]{8}$/);
    if (new URL(invite).protocol === "https:") {
      await click(host,"#qr");
      await expect(host.locator("#qr-image svg")).toBeVisible();
    }
    await guest.goto(invite);
    await click(guest,'#control-B [data-option="Manual"]');
    await guest.locator("#name-B").fill("Ash");
    await click(guest,"#begin");
    await expect(guest.locator("#dispatch")).toContainText("Enemy turn");
    await expect(host.locator("#teams")).toContainText("Ash");
    await expect(host.locator("#modal")).not.toBeVisible();
    await expect(cell(host,"H9")).toHaveAccessibleName(/Fog of war/);
    await assertFits(guest);
    await third.goto(invite);
    await click(third,"#begin");
    await expect(third.locator("#lobby-error")).toContainText("full");
    await click(host,"#gather");
    await click(host,"#end");
    await expect(guest.locator("#gather")).toBeEnabled();
    await expect(cell(guest,"C2")).toHaveAccessibleName(/Fog of war/);
    await guest.reload();
    await expect(guest.locator("#gather")).toBeEnabled();
    await click(guest,"#gather");
    await click(guest,"#end");
    await expect(guest.locator("#round")).toContainText("Round 2");
    await click(guest,"#gather");
    await click(guest,"#end");
    await expect(host.locator("#dispatch")).toContainText("Your turn",{timeout:15000});
    await click(host,"#match-menu");
    await click(host,"#resign");
    await click(host,"#confirm");
    await expect(host.locator("#modal-title")).toHaveText("Defeat");
    await expect(guest.locator("#modal-title")).toHaveText("Victory");
    const archive = () => host.evaluate(() => JSON.parse(localStorage.getItem("empire:replays:v1") || "[]"));
    const saved = await archive();
    expect(saved).toHaveLength(1);
    await host.reload();
    await expect(host.locator("#modal-title")).toHaveText("Defeat");
    expect(await archive()).toEqual(saved);
    await click(host,"#rematch");
    await expect(guest.locator("#rematch")).toContainText("Accept");
    await click(guest,"#rematch");
    await expect(guest.locator("#gather")).toBeEnabled();
    await expect(host.locator("#teams .team.A")).toContainText("Ash");
    await expect(host.locator("#dispatch")).toContainText("Enemy turn");
    expect(errors).toEqual([]);
  } finally {
    await guest.close();
    await third.close();
  }
});

test("lost HTTP replies can be recovered without losing the guest, changing a commander or double playing",async ({page:host,browser,baseURL})=>{
  const guest = await browser.newPage({baseURL, reducedMotion:"reduce"});
  try {
    await host.goto("/#host");
    await click(host,'#control-A [data-option="Built-in"]');
    await click(host,"#control-A .edit-driver");
    await click(host,'#skill [data-option="hard"]');
    await host.locator("#strategy").selectOption("flanker");
    await click(host,'#commander-form [type="submit"]');
    await click(host,"#begin");
    await expect(host.locator("#copy-link")).toBeVisible();
    await guest.goto(host.url());
    await click(guest,'#control-B [data-option="Manual"]');
    let drop = true;
    await guest.route("**/api/arena",async route=>{
      if (drop && route.request().method() === "POST" && route.request().postDataJSON().op === "join") {
        drop = false;
        expect((await route.fetch()).ok()).toBe(true);
        return route.abort("failed");
      }
      return route.continue();
    });
    await click(guest,"#begin");
    await expect(guest.locator("#lobby-error")).toBeVisible();
    await click(guest,"#begin");
    await expect(guest.locator("#dispatch")).toContainText("Enemy turn");
    await expect(host.locator("#controller")).toContainText("Flanker · Hard");
    await host.reload();
    await expect(host.locator("#controller")).toContainText("Flanker · Hard");
    let submissions = 0;
    await host.route("**/api/arena",async route=>{
      if (route.request().method() === "POST" && route.request().postDataJSON().op === "turn") {
        submissions++;
        expect((await route.fetch()).ok()).toBe(true);
        return route.abort("failed");
      }
      return route.continue();
    });
    await click(host,"#run");
    await expect(host.locator("#dispatch")).toContainText("Enemy turn");
    await expect(guest.locator("#gather")).toBeEnabled();
    await expect(host.locator("#retry")).toHaveCount(0);
    expect(submissions).toBe(1);
    await click(guest,"#match-menu");
    await click(guest,"#resign");
    await click(guest,"#confirm");
    await expect(host.locator("#modal-title")).toHaveText("Victory");
  } finally { await guest.close(); }
});

test("a saved AI opponent requires reconnection and cannot become a CPU or manual player",async ({page})=>{
  const queries: string[] = [];
  await page.route("**/api/arena",async route=>{
    if (route.request().method() === "GET") return route.fulfill({json:{rooms:true,sharedModel:null,local:false}});
    queries.push(route.request().postDataJSON().op);
    return route.fulfill({status:502,json:{error:"Unexpected model call"}});
  });
  await page.goto("/#solo");
  await click(page,'#control-A [data-option="Manual"]');
  await click(page,'#control-B [data-option="AI model"]');
  await page.locator("#key").fill("temporary-test-key");
  await page.locator("#mission").fill("Secure the crystal");
  await click(page,'#commander-form [type="submit"]');
  await click(page,"#begin");
  await page.reload();
  await click(page,"#gather");
  await click(page,"#end");
  await expect(page.locator("#reconnect-ai")).toBeVisible();
  await page.reload();
  await click(page,"#reconnect-ai");
  await expect(page.locator("#key")).toHaveValue("");
  await expect(page.locator("#mission")).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(page.locator("#free-opponent,#switch,#fallback")).toHaveCount(0);
  await expect(page.locator("#reconnect-ai")).toBeEnabled();
  expect(queries).toEqual([]);
});

test("API keys stay out of storage and replay data, and a rejected model call can be retried",async ({page})=>{
  const sent:Record<string,unknown>[] = [];
  const key = "placeholder-personal-key";
  const mission = "Hunt the farthest ore";
  await page.route("**/api/arena",async route=>{
    if (route.request().method()==="GET")
      return route.fulfill({json:{rooms:true,local:false,sharedModel:null}});
    const data = route.request().postDataJSON();
    expect(data.op).toEqual("model");
    sent.push(data);
    if (sent.length===1) return route.fulfill({status:502,json:{error:"Provider unavailable"}});
    return route.fulfill({json:{actions:[{type:"gather",unit_id:"Aw2"}],plan:"private plan",thoughts:"Mine."}});
  });
  await page.goto("/#solo");
  await click(page,'#control-A [data-option="AI model"]');
  await expect(page.locator('#provider option[value="shared"]')).toHaveCount(0);
  await expect(page.locator('#gateway-models option[value="google/gemini-2.5-flash-lite"]')).toHaveCount(1);
  await page.locator("#provider").selectOption("openai");
  await page.locator("#key").fill(key);
  await page.locator("#mission").fill(mission);
  await click(page,'#commander-form button[type="submit"]');
  await expect(page.locator("#key")).toHaveCount(0);
  await expect(page.locator("#modal")).not.toBeVisible();
  await click(page,"#begin");
  await expect(page.locator(".cost-note")).toContainText("25 paid requests");
  await page.locator("#custom-order").fill("Defend");
  await click(page,"#run");
  await expect(page.locator("#command")).toContainText("Provider unavailable");
  await click(page,"#retry");
  await expect(page.locator("#round")).toContainText("Round 2");
  expect(sent).toHaveLength(2);
  expect(sent[1]).toMatchObject({key,provider:"openai",order:"Defend",turns:[]});
  expect(sent[1].mission).toContain(mission);
  await expect(page.locator(".ore-count b")).toHaveText("12");
  await page.reload();
  await expect(page.locator("#controller")).toContainText("AI model");
  await expect(page.locator("#reconnect-ai")).toBeVisible();
  await expect(page.locator("#switch,#gather,#free-opponent")).toHaveCount(0);
  await click(page,"#match-menu");
  await click(page,"#resign");
  await click(page,"#confirm");
  await expect(page.locator("#rematch")).toBeVisible();
  const saved = await page.evaluate(()=>JSON.stringify({localStorage,sessionStorage,hash:location.hash,dom:document.body.innerHTML}));
  for (const secret of [key,mission,"private plan"]) expect(saved).not.toContain(secret);
});

test("a legacy capability cannot expose sponsored access or switch a commander",async ({page})=>{
  await page.route("**/api/arena",route=>route.fulfill({json:{rooms:true,local:false,sharedModel:"google/test-shared"}}));
  await page.goto("/#solo");
  await click(page,'#control-A [data-option="AI model"]');
  await expect(page.locator("#provider")).toHaveValue("gateway");
  await expect(page.locator("#key")).toBeVisible();
  await expect(page.locator("#commander-modes")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await click(page,"#begin");
  await expect(page.locator("#controller")).toContainText("Locked");
  await expect(page.locator("#switch,#gather")).toHaveCount(0);
  await click(page,"#match-menu");
  await expect(page.locator("#opponent")).toHaveCount(0);
});

test("phone, tablet, laptop and large desktop all keep the battlefield and orders in view", async ({page})=>{
  for (const [width,height] of [[320,568],[375,667],[390,844],[844,390],[768,1024],[1024,768],[1280,720],[1440,900],[1920,1080]]) {
    await page.setViewportSize({width,height});
    await page.goto("/");
    await expect(page.locator("#enter")).toBeInViewport({ratio:1});
    await assertFits(page);
    await click(page,"#single");
    await expect(page.locator("#begin")).toBeVisible();
    await click(page,'#control-A [data-option="Manual"]');
    await assertFits(page);
    await click(page,"#begin");
    await page.evaluate(()=>document.fonts.ready);
    await assertFits(page);
    await expect(page.locator("#field")).toBeInViewport({ratio:.94});
    if (height>=667) await expect(page.locator("#end")).toBeInViewport({ratio:.98,timeout:1500});
  }
});

test("a shared replay opens in a fresh browser, preserves point of view and never joins the room",async ({page,browser})=>{
  await page.goto("/#pass");
  await page.locator("#name-A").fill("Snow Guard");
  await page.locator("#name-B").fill("Copper Army");
  await click(page,"#begin");
  await click(page,"#gather");
  await click(page,"#end");
  await click(page,"#reveal");
  await click(page,"#gather");
  await click(page,"#end");
  await click(page,"#match-menu");
  await click(page,"#resign");
  await click(page,"#confirm");
  await click(page,"#share-replay");
  const link = await page.getByLabel("Replay link",{exact:true}).inputValue();
  expect(link).toMatch(/\/viewer\/replays.html#watch=[\w-]+$/);
  expect(link).not.toContain("#room");
  const viewer = await browser.newPage({viewport:{width:390,height:844},reducedMotion:"reduce"});
  const posts:string[] = [];
  viewer.on("request",request=>{if(request.method()==="POST") posts.push(request.url());});
  try {
    await viewer.goto(link);
    await expect(viewer.locator("#intro")).toContainText("Shared battle");
    await expect(viewer.locator("#who")).toContainText("Snow Guard");
    await expect(viewer.locator("#who")).toContainText("Copper Army");
    await viewer.locator("#pov").selectOption("B");
    expect(viewer.url()).toContain("#watch=");
    await viewer.reload();
    await expect(viewer.locator("#pov")).toHaveValue("B");
    await click(viewer,"#introskip");
    await expect(viewer.locator("#endscreen")).toContainText("Snow Guard wins");
    await assertFits(viewer);
    expect(await viewer.evaluate(()=>localStorage.getItem("empire:replays:v1"))).toBeNull();
    expect(posts).toHaveLength(0);
    await viewer.goto(link.slice(0,-8));
    await expect(viewer.getByRole("alert")).toContainText("invalid");
    await expect(viewer.locator("#intro")).toContainText("Demo battle");
  } finally { await viewer.close(); }
});
