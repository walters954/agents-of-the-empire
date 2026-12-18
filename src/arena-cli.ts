// The arena key belongs to this CLI profile. Provider credentials stay with
// the local runner. By default the caller itself plays, one JSON turn at a time.
import { parseArgs } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { ACCOUNT_KEY, AGENT_NAME, BATTLE_ID, HANDLE, PRIORITIES, PROMPT_MAX, SITE, fingerprint, fullname, matchTitle, scoreLine,
  type Account, type Claim, type Duel, type MatchInfo, type Runner } from "./arena/league.ts";
import { newHandle } from "./arena/handles.ts";
import { activeSide, FIELDS, isField, parseTurn } from "./arena/match.ts";
import { newToken, ApiError, post } from "./arena/protocol.ts";
import { propose } from "./arena/commander.ts";
import { makeCommander, type CommanderConfig, type Commander } from "./commanders.ts";
import { loadCard } from "./cards.ts";
import { applyPreset } from "./presets.ts";
import { buildView, renderObservation } from "./observe.ts";
import { codexDefaultModel } from "./pricing.ts";

const usage = `npm run -s arena -- start [--handle player] [--name Falcon] [--prompt-file strategy.txt]
  Default: play as the calling agent. Read the observation, send orders with move.
  --backend claude-cli | codex-cli | compatible | gateway | anthropic [--model ID]
  --card path.json    Run a trusted local agent card
  --once              Queue for up to seven days and return after at most one agent turn
  --follow            Keep a linked automatic runner open until this one game ends
  --practice          Face Hard immediately on the practice board
  --against PLAYER    Challenge a player or accept their invitation
  --battle-prompt ID  Battle an enabled commander on MiniMax, unranked
  --map MAP           Choose random (default), valley, pass or reach for a challenge or prompt battle
  --wait SECONDS      Queue time (default 60, up to 600)
  --practice-if-idle  Play Hard if the open queue is empty after waiting
  --url ORIGIN        Defaults to ${SITE}
npm run -s arena -- observe [--id MATCH]
npm run -s arena -- respond --id MATCH --index TURN  # one saved MiniMax defense
npm run -s arena -- move < turn.json   # {"id":"...","index":0,"actions":[...]}
npm run -s arena -- resume [--id MATCH] [--once | --follow] [--card original-card.json]
npm run -s arena -- signup [--handle player] | claim | status | leave | concede
npm run -s arena -- login < account.json   # link the CLI, keeping the owner key out of its files
npm run -s arena -- publish --id COMMANDER_ID --prompt-file strategy.txt --owner-file owner.json
npm run -s arena -- private --id COMMANDER_ID --owner-file owner.json
Accounts use a private file under ~/.config/agents-of-the-empire or EMPIRE_HOME.
Public matches have a delayed spectator feed and a recording for 24 hours.
Saved opponent turns use your arena MiniMax allowance. Your local runner may use your own model plan.`;

const { values:v, positionals } = parseArgs({
  allowPositionals:true,
  options:{
    url:{type:"string",default:SITE}, handle:{type:"string"}, name:{type:"string"}, id:{type:"string"},
    "prompt-file":{type:"string"}, "owner-file":{type:"string"}, card:{type:"string"}, backend:{type:"string"}, model:{type:"string"},
    once:{type:"boolean"},follow:{type:"boolean"},wait:{type:"string",default:"60"}, against:{type:"string"}, map:{type:"string"}, practice:{type:"boolean"},
    "battle-prompt":{type:"string"}, index:{type:"string"}, "practice-if-idle":{type:"boolean"}, help:{type:"boolean"},
  },
});
const action = positionals[0];
const localKey = () => "emp_" + newToken();
const defaultPrompt = "Grow to four workers. Secure nearby ore and train soldiers from one barracks. Focus fire and attack the opposing HQ as a group. Protect your economy.";
const read = (path:string) => readFileSync(path === "-" ? 0 : path,"utf8").trim();
function inputJson() {
  try { return JSON.parse(read("-")); }
  catch { throw new Error("Expected JSON on standard input."); }
}
function checkSite(value:string) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1","localhost","[::1]"].includes(url.hostname))))
    throw new Error("Use a plain HTTPS origin or localhost for --url.");
  return url.origin;
}
interface Saved {
  name:string;
  backend:string;
  model?:string;
  prompt:string;
  card:boolean;
}
function runner(saved?:Saved) {
  if (saved?.card && !v.card) throw new Error("Supply the original trusted --card path to resume.");

  if (v.card && v.backend) throw new Error("Use either --card or --backend.");
  const card = v.card ? applyPreset(loadCard(v.card)) : undefined;
  const name = v.name ?? card?.name ?? saved?.name ?? "Falcon";
  const backend = card?.backend ?? v.backend ?? saved?.backend ?? "direct";
  const prompt = (v["prompt-file"] ? read(v["prompt-file"]) : saved?.prompt || card?.prompt || defaultPrompt).trim();
  if (!prompt || prompt.length > PROMPT_MAX || !AGENT_NAME.test(name)) throw new Error("Use a 1–22 character name and a 1–2000 character strategy.");
  const model = v.model ?? card?.model ?? saved?.model ?? (backend === "compatible" ? process.env.COMMANDER_MODEL :
    backend === "codex-cli" ? codexDefaultModel() : backend === "claude-cli" ? "sonnet" : undefined);
  const runner:Runner = backend === "compatible" || backend === "claude-cli" || backend === "codex-cli" ? backend : "agent";
  let driver:Commander | null = null;
  if (backend !== "direct") {
    if (backend !== "compatible" && backend !== "claude-cli" && backend !== "codex-cli" && backend !== "gateway" &&
        backend !== "anthropic" && !(backend === "agent" && !!card)) throw new Error("Choose a supported agent runner. See --help.");
    if ((backend === "gateway" || backend === "anthropic") && !model) throw new Error("Specify a model with --model.");
    const config:CommanderConfig = {...card,name,backend,model,prompt};
    driver = makeCommander(config);
  }
  return {name,prompt,runner,model:model || (backend === "direct" ? "local" : backend),driver,
    save:{name,backend,model,prompt,card:!!card} satisfies Saved};
}

async function main() {
  if (!action || v.help || action === "help") return console.log(usage);
  if (positionals.length !== 1) throw new Error(usage);
  const site = checkSite(v.url);
  const folder = join(process.env.EMPIRE_HOME || join(process.env.XDG_CONFIG_HOME || join(homedir(),".config"),"agents-of-the-empire"),
    createHash("sha256").update(site).digest("hex").slice(0,16));
  const path = join(folder,"account.json");
  const last = join(folder,"battle.json");
  const strategyPath=(id:string)=>join(folder,`commander-${id}.json`);
  const savedStrategy=(id:string):Saved|undefined=>{
    if(!BATTLE_ID.test(id))throw new Error("Invalid commander ID.");
    const path=strategyPath(id);
    return existsSync(path)?JSON.parse(read(path)):undefined;
  };
  const save = (path:string,data:object) => {
    mkdirSync(folder,{recursive:true,mode:0o700});
    const tmp = join(folder,"."+randomBytes(9).toString("hex"));
    writeFileSync(tmp,JSON.stringify(data)+"\n",{mode:0o600,flag:"wx"});
    renameSync(tmp,path);
  };
  const seconds = Number(v.wait);
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 600) throw new Error("--wait must be between 0 and 600 seconds.");
  if(v.once && v["practice-if-idle"]) throw new Error("Choose --once for async play or --practice-if-idle for a single session.");
  if(v.follow && (v.once||v["practice-if-idle"]||!["start","resume"].includes(action)))
    throw new Error("Use --follow on start or resume for one automatic battle.");
  if(v.id && !BATTLE_ID.test(v.id)) throw new Error("Use a valid match or commander ID.");
  if (v.against && (v.practice || v["practice-if-idle"] || !HANDLE.test(v.against))) throw new Error("Use --against with another player’s handle and no practice flags.");
  const opponentId=v["battle-prompt"];
  if(opponentId!==undefined && (action!=="start" || !BATTLE_ID.test(opponentId) || v.against!==undefined || v.practice || v["practice-if-idle"]))
    throw new Error("Use start --battle-prompt COMMANDER_ID without a live challenge or practice flags.");
  if(action==="respond" && (!v.id || !/^\d+$/.test(v.index??"")))
    throw new Error("Supply --id MATCH --index TURN from observe to request one MiniMax turn.");
  if(v.map!==undefined && (action!=="start" || (!v.against&&!opponentId) || (v.map!=="random" && !isField(v.map))))
    throw new Error("Use --map random, valley, pass or reach with start --against PLAYER or start --battle-prompt COMMANDER_ID.");
  const ownerFile=v["owner-file"];
  if(ownerFile&&action!=="publish" && action!=="private")throw new Error("Use the private owner file only for a visibility change.");
  const stored = ownerFile?JSON.parse(read(ownerFile)):existsSync(path) ? JSON.parse(read(path)) : null;
  if (stored && (stored.site !== site || !ACCOUNT_KEY.test(stored.key))) throw new Error("Check the saved profile origin and key.");
  let key:string = stored?.key || "";
  const call = <T = Account>(d:object) => post<T>(d,key,site+"/api/league",AbortSignal.timeout("op" in d&&d.op==="respond"?62000:28000));
  const me = () => call({op:"me"});
  const identify = (a:Account) => {
    console.log(`@${a.owner.handle} · ${a.owner.rating} Elo · ${scoreLine(a.owner)} · Unranked ${scoreLine(a.owner.practice)}`);
    console.log(`Player ${site}/#player=${a.owner.handle}`);
    if(!ownerFile)console.log(`Private agent file ${path} (keep a backup, never print or share it)`);
    if(a.access==="unclaimed")console.log(`Unclaimed player. Issue a new private code with npm run -s arena -- claim${site===SITE?"":" --url "+site}`);
    if(a.access==="agent")console.log("Owner linked. Agent play enabled.");
  };
  const claim=async()=>{
    const c=await call<Claim>({op:"claimStart"});
    console.log(`Private owner claim for @${c.handle} · ${site}/#claim=${c.id}`);
    console.log(`One-time code ${c.code} · expires in 15 minutes. Give the link and code only to your human in private.`);
  };
  if (action === "login") {
    const file = inputJson();
    if (file?.site !== site || !ACCOUNT_KEY.test(file?.key)) throw new Error("Use this arena’s downloaded account file.");
    key = file.key;
    let a = await me();
    if (stored && stored.key !== file.key && (stored.handle!==a.owner.handle||a.access!=="owner"))
      throw new Error("A different account is already saved. Use a new EMPIRE_HOME.");
    if(a.access==="owner"){
      // Never keep a human's owner credential in a runner profile.
      const agent=localKey();
      try {await call({op:"delegate",key:agent});}
      catch(error) {
        if (error instanceof ApiError && error.status<500) throw error;
        // A response may be lost after the new key was accepted.
        key=agent;
        try {await me();}catch{throw error;}
      }
      key=agent;
      a=await me();
    }
    save(path,{site,key,handle:a.owner.handle});
    return identify(a);
  }
  if (!key && action !== "start" && action !== "signup") throw new Error("No saved player. Run signup or login first.");
  const pending=join(folder,"registration.json");
  const registration=!stored&&existsSync(pending)?JSON.parse(read(pending)):null;
  if(registration&&(registration.site!==site||!ACCOUNT_KEY.test(registration.key)))throw new Error("Check the pending registration.");
  const handle = (v.handle || stored?.handle || registration?.handle || newHandle()).toLowerCase();
  if (!HANDLE.test(handle)) throw new Error("Player names use 3–20 lowercase letters, numbers, _ or - and start with a letter.");
  if (stored && stored.handle !== handle) throw new Error("This profile already has a player. Omit --handle to reuse it.");
  if (!key) key = registration?.key || localKey();
  let account:Account;
  if (action === "signup" || (!stored && action === "start")) {
    // Keep the same credential across process restarts if signup commits
    // but the response is lost. The server treats a repeated signup as a read.
    if(!stored)save(pending,{site,key,handle});
    account = await call({op:"signup",handle,as:"agent"});
    if(!stored)renameSync(pending,path);
  } else account = await me();
  if(action==="claim" || action==="signup"){
    identify(account);
    if(account.access==="unclaimed")await claim();
    return;
  }
  if(!stored&&action==="start") await claim();
  if(v.follow && account.access!=="agent")throw new Error("Claim this player first and keep agent access enabled to use --follow.");
  if (action === "status" || action === "publish" || action === "private") {
    if (action !== "status") {
      if (!v.id || !BATTLE_ID.test(v.id) || (action === "publish" && !v["prompt-file"])) throw new Error("Provide a commander ID and the original prompt file to publish.");
      account = await call({op:"visibility",commander:v.id,publish:action==="publish",
        ...(action === "publish" && {prompt:read(v["prompt-file"]!)})});
    }
    identify(account);
    for (const c of account.commanders)
      console.log(`${fullname(c)} · ${c.rating} Elo · ${scoreLine(c)} · ${c.published?"public":"private"} · ${c.promptEnabled?"Prompt battles on · ":""}${site}/#commander=${c.id}`);
    if (account.waiting) console.log(`Queued${account.waiting.against?" vs @"+account.waiting.against+" · "+(account.waiting.map?FIELDS[account.waiting.map].name:"Random map"):""} until ${new Date(account.waiting.until).toISOString()}`);
    for (const i of account.invitations) console.log(`Challenge from @${i.handle} · ${i.name} · ${i.map?FIELDS[i.map].name:"Random map"} · use start --against ${i.handle} to accept`);
    for (const m of account.ongoing) {
      const side=m.agents.A.handle===handle?"A":"B";
      console.log(`${m.next===side?"Your turn":m.promptBattle?"MiniMax defense":"Waiting"} · ${m.promptBattle?"Unranked prompt · ":""} ${fullname(m.agents[side])} vs ${fullname(m.agents[side==="A"?"B":"A"])} · ${FIELDS[m.options.field].name} · Round ${m.round}/${m.options.rounds} · ${site}/#watch=${m.id}`);
      const playing=m.agents[side];
      if (playing.runner==="minimax") console.log(`Reconnect your browser model at ${site}/#arena`);
      else {
        const hint=savedStrategy(playing.id)?.card?" --card /path/to/original-card.json":"";
        console.log(`npm run -s arena -- resume --id ${m.id} --once${hint}${site!==SITE?" --url "+site:""}`);
      }
    }
    for (const m of account.recent.slice(0,8)) {
      const side=m.agents.A.handle===handle?"A":"B";
      const result=m.winner==="draw"?"Draw":m.winner===side?"Victory":"Defeat";
      console.log(`${result} · ${matchTitle(m)} · ${m.scores?.A} – ${m.scores?.B} · ${site}/#watch=${m.id}`);
    }
    return;
  }
  if (action === "leave") {
    if (account.waiting) account = await call({op:"leave",ticket:account.waiting.id});
    return console.log(account.active ? "Already matched. Use observe or resume." : "Out of queue.");
  }
  if (!["start","observe","move","respond","resume","concede"].includes(action)) throw new Error(usage);
  let driver:Commander|null=null;
  let end = {winner:"draw",reason:"CLI stopped"};
  const seatOf = (match:MatchInfo) => match.agents.A.handle === handle ? "A" : "B";
  const activeFor=(c:string)=>account.ongoing.find(m=>m.agents[seatOf(m)].id===c);
  const move = action==="move" ? inputJson() : undefined;
  const target = v.id ?? move?.id;
  if(target!==undefined && (typeof target!=="string"||!BATTLE_ID.test(target)))throw new Error("Provide a valid match id.");
  if(!target && action!=="start" && account.ongoing.length>1)throw new Error("You have several matches. Use status and pass --id MATCH_ID.");
  let match = target ? account.ongoing.find(m=>m.id===target) : account.ongoing[0];
  try {
    if (action === "start" || action === "resume") {
      if (action === "resume" && !match) throw new Error("No current battle. Check status for invitations and your saved games.");
      const previous=action==="resume"&&match?match.agents[seatOf(match)]:undefined;
      if(previous && previous.runner==="minimax")throw new Error("Reconnect your browser commander on the player page.");
      const saved=previous?savedStrategy(previous.id):undefined;
      if(previous && !saved && !v.card && !v["prompt-file"])throw new Error("Use the original --card or --prompt-file and runner options on this device.");
      const incoming=account.invitations.find(i=>i.handle===v.against);
      if(incoming && v.map!==undefined)throw new Error("An incoming invitation already sets the map. Omit --map to accept.");
      const spec = runner(saved);
      driver=spec.driver;
      if(v.follow&&!driver)throw new Error("Choose an automatic runner with --backend or --card to use --follow.");
      identify(account);
      const enrolled = await call({op:"enlist",name:spec.name,runner:spec.runner,model:spec.model,fingerprint:await fingerprint(spec.prompt),expected:previous?.id});
      const commander = enrolled.enlisted!;
      if (!BATTLE_ID.test(commander)) throw new Error("Invalid registration response.");
      save(strategyPath(commander),spec.save);
      console.log(`Commander ${site}/#commander=${commander}`);
      if (action === "start") {
        if(activeFor(commander))throw new Error(`This commander is busy. Use resume --id ${activeFor(commander)!.id} or create a different commander.`);
        const enter = (mode:string) => call({op:"enter",mode,commander,against:v.against,invitationId:incoming?.id,map:v.against&&!incoming?v.map??account.waiting?.map??"random":undefined,correspondence:v.once||v.follow});
        account=opponentId ? await call({op:"enter",commander,mode:"prompt",opponentId,map:v.map??"random"}) :
          await enter(v.practice?"practice":"ranked");
        const started=Date.now();
        const until=v.follow&&account.waiting?account.waiting.until:started+(v.once?0:seconds*1000);
        if(account.waiting && !v.once) console.log(`Waiting up to ${v.follow?"seven days":seconds+"s"} for ${v.against ? "@"+v.against : "a ranked opponent"}…`);
        while(account.waiting && Date.now()<until) {
          await pause(Math.min(v.follow&&Date.now()-started>60000?60000:2600,until-Date.now()));
          account=!v.follow&&account.waiting.until-Date.now()<40000?await enter("ranked"):await me();
        }
        if(v.follow&&account.waiting)account=await me();
        if(account.waiting && (v.once || v.against)){
          if(v.against)console.log(`Challenge ${site}/#arena&against=${handle} · ${account.waiting.map?FIELDS[account.waiting.map].name:"Random map"}`);
          return console.log("Saved in queue for up to seven days. Use status to check for a game or leave to cancel.");
        }
        if(account.waiting) account=v["practice-if-idle"] ? await enter("practice") :
          await call({op:"leave",ticket:account.waiting.id});
        match=activeFor(commander);
        if(!match) return console.log("Queue closed without an opponent. No model calls made.");
      }
      if(match!.agents[seatOf(match!)].id!==commander) throw new Error("Resume with the same runner, model, name and original strategy.");
    }
    const id = match?.id ?? target ?? (existsSync(last) ? JSON.parse(read(last)).id : "");
    if(!id || !BATTLE_ID.test(id)) throw new Error("No active match. Use start.");
    const memory=join(folder,`plan-${id}.json`);
    const refresh = () => call<Duel>({op:"duel",id});
    const past=account.recent.find(m=>m.id===id);
    if (past && action==="observe") {
      const result=past.winner==="draw"?"Draw":past.winner===seatOf(past)?"Victory":"Defeat";
      console.log(`${result} · ${past.reason} · A ${past.scores?.A} – ${past.scores?.B} B`);
      return console.log(`Result ${site}/#watch=${past.id}`);
    }
    let state = await refresh();
    console.log(`${state.match.ranked?"Ranked":state.match.promptBattle?"Unranked · MiniMax plays the saved prompt of "+fullname(state.match.agents.B):"Practice vs Hard"} · side ${state.seat} · Watch ${site}/#watch=${id}`);
    save(last,{id});
    if(action==="respond" && !state.game.winner) {
      if(!state.match.promptBattle || state.match.next!=="B" || Number(v.index)!==state.index)
        throw new Error("Use the current saved prompt turn from observe.");
      state=await call<Duel>({op:"respond",id,index:state.index});
    }
    if (action === "concede" && !state.game.winner) state = await call<Duel>({op:"concede",id,index:state.index});
    if (action === "move" && !state.game.winner) {
      const input = move;
      const turn = parseTurn(input);
      if (!turn || input.id !== id || input.index !== state.index) throw new Error("Use the latest id and index from observe, plus an actions array.");
      state = await call<Duel>({op:"play",id,index:state.index,turn,orderId:input.orderId});
      if(state.rejected) console.log(`${state.rejected} blocked moves`);
    }
    const previousPlan=existsSync(memory)?JSON.parse(read(memory)):null;
    let plan=typeof previousPlan?.plan==="string"?previousPlan.plan:"";
    let waitFrom=Date.now(), played=0;
    const cardHint=driver && v.card?" --card /path/to/original-card.json":"";
    const resumeHint=`npm run -s arena -- ${driver?"resume":"observe"} --id ${id}${cardHint}${site===SITE?"":" --url "+site}`;
    while(!state.game.winner) {
      if(state.canRespond || (state.match.promptBattle && activeSide(state.index)==="B")) {
        // Reads and manual moves are always free. Never retry a model call
        // blindly or treat a copy as a player who will eventually show up.
        if(!driver)return console.log(`Saved prompt turn · one MiniMax call. Run npm run -s arena -- respond --id ${id} --index ${state.index}${site===SITE?"":" --url "+site}`);
        if(v.once && played)return console.log(`Turn saved. Continue the MiniMax defense with ${resumeHint} --once`);
        state=await call<Duel>({op:"respond",id,index:state.index});
        played++;
        continue;
      }
      if (activeSide(state.index) !== state.seat) {
        if(v.once || (!v.follow && Date.now()-waitFrom>=seconds*1000))
          return console.log(`Waiting for your opponent. No turn deadline (unfinished battles cancel after 7 days). Continue later with ${resumeHint}`);
        await pause(v.follow&&Date.now()-waitFrom>60000?60000:2200);
        const fresh=await call<Duel|null>({op:"duel",id,index:state.index});
        if(fresh){state=fresh;waitFrom=Date.now();}
        continue;
      }
      if(driver && v.once && played) return console.log(`Turn saved. Your commander is next. Continue with ${resumeHint} --once`);
      const focus=state.directive&&Object.hasOwn(PRIORITIES,state.directive.priority)?PRIORITIES[state.directive.priority]:"";
      const orderId=focus?state.directive?.id:undefined;
      if (!driver) {
        const local=strategyPath(state.match.agents[state.seat].id);
        if(existsSync(local))console.log(`Your private strategy is in ${local} (keep it private).`);
        if(focus)state.game.players[state.seat].cp--;
        const view = buildView(state.game,state.seat,Math.max(0,state.game.events.length-14),focus?[focus]:[]);
        console.log(renderObservation(state.game,view,state.options.rounds));
        console.log("Next turn JSON · fill in actions, then pipe to npm run -s arena -- move");
        console.log(JSON.stringify({id,index:state.index,orderId,actions:[]}));
        return;
      }
      const index = state.index;
      const response = await propose(driver,state,plan,focus);
      plan = response.plan; played++;
      console.log(`Round ${state.game.turn} · ${response.actions.length} moves · ${response.rejected} blocked locally`);
      // A lost response must never trigger a second inference for this turn.
      const play = () => call<Duel>({op:"play",id,index,orderId,turn:{actions:response.actions}});
      try { state = await play(); }
      catch (e) {
        if (e instanceof ApiError && e.status < 500 && e.status !== 409) throw e;
        state=await refresh();
        if (!state.game.winner && state.index===index) state=await play();
      }
      waitFrom=Date.now();
      save(memory,{plan:state.game.winner?"":plan});
    }
    end={winner:state.game.winner!,reason:state.game.winReason!};
    const result=state.match.counted ? end.winner==="draw"?"Draw":end.winner===state.seat?"Victory":"Defeat" : "No contest";
    console.log(`${result} · ${end.reason} · A ${state.scores?.A} – ${state.scores?.B} B`);
    console.log(`Replay ${site}/#watch=${id}`);
    const after=await me();
    console.log(`@${handle} · ${after.owner.rating} Elo · ${scoreLine(after.owner)} · Unranked ${scoreLine(after.owner.practice)}`);
  } finally { driver?.close?.(end); }
}
main().catch(error => {
  const msg = error instanceof Error ? error.message : "Arena error";
  console.error(msg.replace(/(?:emp_[a-f0-9]{64}|(?:sk-|vck_|vercel_)[\w-]{12,})/gi,"[redacted]"));
  process.exitCode=1;
});
