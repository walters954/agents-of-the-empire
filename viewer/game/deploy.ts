import { fingerprint, fullname, HANDLE, LIVE_WINDOW, PRIORITIES, PROMPT_MAX, HOSTED_MODEL, ROUNDS, matchDays, type Allowance, type Account, type Commander, type CommanderPage, type Duel, type MatchInfo } from "../../src/arena/league.ts";
import { bindMap, mapName, mapPicker, selectedMap } from "./challenge-map.ts";
import { activeSide, FIELDS, isField, type Field } from "../../src/arena/match.ts";
import { isResident } from "../../src/arena/residents.ts";
import { residentParams, residentStatus, residentTarget } from "./residents.ts";
import { ApiError } from "../../src/arena/protocol.ts";
import { Board } from "./board.ts";
import { bindPlayers, playerSearch } from "./players.ts";
import { choices, tabs } from "./commander.ts";
import { nav } from "./hub.ts";
import { icon } from "./icons.ts";
import { copy, downloadText, exportLogin, message, player, read, request } from "./league.ts";
import { go, portrait, previewMap } from "./lobby.ts";
import { formError, isWeb, problem, strategies } from "./profiles.ts";
import { bindPromptMap, containsCredential, promptLimits, promptParams, promptTarget, strategyFromFile } from "./prompt-battle.ts";
import { $, confirmAction, dialog, esc, modal, prefs, stage, toast } from "./ui.ts";
import { duelHeader, fieldMarkup, inspect, totals } from "./watch.ts";

type Mode="ranked"|"practice"|"challenge";
const orderExample="Grow to four workers, secure the closest mines and build a barracks early. Push together with three soldiers. Focus fire and protect workers.";
const errorBox='<p class="error" id="form-error" role="alert" hidden></p>';
const input=(selector:string)=>$<HTMLInputElement>(selector).value.trim();
const siteLink=(id:string)=>location.origin+"/#watch="+id;

export function deploy(params:URLSearchParams) {
  const life=new AbortController();
  const signal=life.signal;
  let timer=0, field:Board|undefined;
  let commander="", mission="", useSaved=false, callsLeft=0;
  let account:Account;
  const opponentId=params.get("opponentId");
  let saved:Commander|undefined;
  const rival=(params.get("against")||"").toLowerCase();
  let against=opponentId===null&&HANDLE.test(rival)?rival:"";
  const invitation=params.get("invite")||undefined;
  const initialMap=params.get("map");
  let choice:Field|undefined=isField(initialMap)?initialMap:undefined;
  let accepted:string|undefined;
  const invited=(name:string)=>account.invitations.find(i=>i.handle===name);
  const currentRival=()=>input("#against").toLowerCase().replace(/^@/,"");
  let mode:Mode=against?"challenge":params.get("mode")==="practice"?"practice":"ranked";
  let state:Duel|undefined, paused=false, busy=false, fault="", order="", single=false;
  let edit=params.get("edit")==="1";
  const activeFor=(a:Account,c:string)=>a.ongoing.find(m=>m.agents.A.id===c||(!m.promptBattle&&m.agents.B.id===c));
  const call=<T=Account>(d:object)=>request<T>(d,undefined,signal);
  const back="arena"+(opponentId===null?against?"&against="+against+residentParams(against):"":promptParams(opponentId,choice));
  nav(opponentId===null?"Send a commander":"Battle prompt",back,"");
  stage.innerHTML='<section class="hall panel loading">Finding your commanders…</section>';
  function stop() {
    clearTimeout(timer);
    field?.close();
    field=undefined;
    mission=order="";
    life.abort();
  }
  function saveStrategy(text:string,name:string) {
    if (!text) return toast("Enter a strategy first.");
    if (containsCredential(text))
      return toast("Remove credentials from the strategy before saving.");
    downloadText(`strategy-${name.toLowerCase().replace(/[^\p{L}\p{N}._-]+/gu,"-")||"commander"}.txt`,text+"\n");
    toast("Keep your strategy file private.");
  }
  async function open() {
    if (!player()) return go(back);
    account=await call({op:"me"});
    if(opponentId!==null){
      if(account.waiting)throw new Error("Leave the queue or cancel your ranked challenge before starting a prompt battle.");
      saved=await promptTarget(opponentId,signal);
      if(!saved)return;
    }
    if(signal.aborted)return;
    const selected=params.get("deploy")||"";
    const active=activeFor(account,selected);
    if (params.has("game") && params.get("game")!==active?.id) throw new Error("This battle has ended or belongs to a different commander.");
    const already=!edit && (active || account.waiting?.commander===selected) ? selected : "";
    if(saved&&already)throw new Error("This commander is busy. Choose a free commander for this prompt battle.");
    if (already) edit=false;
    const target=already || selected;
    const c=account.commanders.find(c=>c.id===target);
    if (c && !isWeb(c) && active && !edit) {
      commander=c.id;
      return fight(active,true);
    }
    if (target && (!c || !isWeb(c))) throw new Error("Use the original player and runner to continue this match.");
    if (already && account.waiting?.commander===already) {
      against=account.waiting.against;
      mode=against?"challenge":"ranked";
    }
    const budget=await call<Allowance>({op:"allowance"});
    callsLeft=budget.remaining;
    useSaved=!!(c&&isWeb(c)&&c.promptEnabled&&budget.promptStorage&&!edit&&account.access==="owner");
    let prompt=c&&!useSaved?strategies.get(c.id)||"":"";
    if(!useSaved&&c?.published&&!prompt)prompt=(await read<CommanderPage>({op:"commander",id:c.id},signal)).prompt||"";
    if(!signal.aborted) form(budget,c,prompt,!!already);
  }
  function form(budget:Allowance,c?:Commander,prompt="",reconnect=false) {
    const locked=c&&!edit;
    const enabled=budget.enabled&&budget.remaining>0;
    const list=account.commanders.filter(u=>isWeb(u)&&(!saved||(!activeFor(account,u.id)&&u.id!==account.waiting?.commander)));
    const active=c?activeFor(account,c.id):undefined;
    const opponent=saved||(active?.promptBattle?active.agents.B:undefined);
    const rounds=active?.options.rounds??ROUNDS;
    const deadline=`No per-turn clock. Unfinished battles cancel after ${active?matchDays(active):saved?14:7} days.`;
    const officialDeadline="You have 7 days to take each turn. Official AI turns have no deadline.";
    stage.innerHTML=`<section class="hall panel enlist">
      <div class="inline identity-title">${portrait("A")}<div><span class="kicker">@${esc(player())}</span>
      <h1>${reconnect?"Resume commander":edit?"New revision":saved?"Battle prompt":"Send a commander"}</h1></div></div>
      <form autocomplete="off" id="enlist-form" class="stack-form">
        ${opponent?`<div class="prompt-rival">
          <div><span class="kicker">Saved opponent · Unranked</span>
            <h2><a href="#commander=${opponent.id}">${esc(fullname(opponent))} · @${esc(opponent.handle)}</a></h2>
            <p class="fine">Only your Global and Unranked records and their saved defense change. No Elo change.</p>
          </div>
          ${reconnect?"":mapPicker(choice)}
        </div>`:""}
        ${!reconnect&&!edit&&list.length?`<label class="field">Commander<select id="existing">
          <option value="">New commander</option>${list.slice().reverse().map(u=>`<option value="${u.id}" ${u.id===c?.id?"selected":""}>${esc(fullname(u))} · ${esc(u.model)}</option>`).join("")}</select></label>`:""}
        <div class="enlist-grid">
          <div class="stack-form">
            <label class="field">Commander name<input id="general-name" required maxlength="22" autocomplete="off" placeholder="Falcon" value="${esc(c?.name||"")}" ${c?"readonly":""}></label>
            ${useSaved?`<div class="save-player" id="use-saved">
              <h3>${icon("shield",18)} Use saved strategy</h3>
              <p class="fine">The arena sends this revision’s saved strategy directly to MiniMax on your turns.</p>
            </div>`:`<label class="field">Strategy prompt <span class="optional">${c?.published&&locked?"Public":"Private"}</span>
              <textarea id="strategy-prompt" rows="6" required maxlength="${PROMPT_MAX}" ${locked&&prompt?"readonly":""}
                placeholder="${locked?"Enter the exact prompt from this revision.":esc(orderExample)}">${esc(prompt)}</textarea></label>
            <div class="between strategy-tools">
              ${!locked?'<button type="button" class="text-link" id="example-strategy">Use example</button>':""}
              ${!locked||!prompt?'<button type="button" class="text-link" id="load-strategy">Load file</button><input type="file" hidden id="strategy-file" accept=".txt,text/plain">':""}
              <button type="button" class="text-link" id="save-strategy">Download text</button>
            </div>`}
            ${locked?`<p class="fine">${useSaved?"":prompt?"This revision keeps its original strategy.":"Load your original text file or paste the exact strategy."}${!reconnect?` <a id="new-revision" class="text-link" href="#deploy=${c.id}&edit=1">New revision</a>`:""}</p>`:
              `<p class="fine">Keep your text to resume later. You can paste it back in. Only you can publish it. ${PROMPT_MAX} characters max.</p>`}
          </div>
          <div class="stack-form">
            <section class="model-card inset">
              <span class="kicker">Arena model</span>
              <h2>${icon("sparkle",22)} MiniMax M3.1 Flash</h2>
              <p class="fine">MiniMax receives your strategy and your commander’s view of the map. Keep sensitive information out of your prompt.</p>
              <p class="model-budget" id="key-notice">${enabled?`${budget.remaining} of 20 turns available in this window`:budget.reset?`Next turn available ${esc(new Date(budget.reset).toLocaleString())}`:"MiniMax is offline"}</p>
              ${opponent?`<p class="fine">Both sides use your MiniMax allowance. Up to ${rounds*2} calls over ${rounds} rounds. Your battle pauses when calls run out.</p>${promptLimits}`:
                '<p class="fine">The arena covers usage. Shared limits apply. Your match waits if turns run out.</p>'}
            </section>
            ${!opponent||saved?`<a class="text-link" id="use-agent" href="#${back}">Use your own agent ${icon("right",11)}</a>`:""}
            ${saved&&!account.passkey&&!account.temporary?`<p class="fine">Sign-in stays on this browser. <button type="button" class="text-link" id="backup-player">Download account file</button> to sign in elsewhere.</p>`:""}
          </div>
        </div>
        ${reconnect?`<p class="fine">Your commander is ${active?"in a battle":"already queued"}. Reconnect to play when it’s your turn.</p>`:saved?"":`
          <div class="field" id="queue-mode">Opponent${tabs([["ranked","Ranked"],["challenge","Challenge"],["practice","Hard CPU"]],mode,"Opponent")}</div>
          <div id="opponent-field">${playerSearch(against)}<div id="map-choice">${mapPicker(choice)}</div><p class="fine invited-map" hidden></p></div>
          <p id="mode-note" class="fine"></p>`}
        <label class="inline cadence"><input type="checkbox" id="single-turn" ${reconnect?"checked":""}><span>Pause after each model turn
          <small id="cadence-note">${active?.resident?officialDeadline:deadline}</small></span></label>
        <p class="fine">One public battle · Up to ${rounds} ${opponent?"rounds":"model turns"}. Spectators follow two rounds behind.</p>
        ${errorBox}
        <button type="submit" class="btn gold full" id="enlist" ${enabled?"":"disabled"}>${icon("swords")} <span>${saved?"Start prompt battle":"Resume battle"}</span></button>
        ${!opponent&&!reconnect&&budget.promptStorage&&(!locked||!c.promptEnabled)?
          `<div class="save-defense"><button type="button" class="btn small" id="save-defense" aria-haspopup="dialog">${icon("shield")} Save for prompt battles</button>
          <p class="fine">Let others battle your strategy on MiniMax. No game starts and no turns are spent.</p></div>`:""}
      </form>
    </section>`;
    const root=$<HTMLFormElement>("#enlist-form");
    const picker=$<HTMLSelectElement>("#existing");
    function opponentParams(){
      if(saved)return promptParams(saved.id,choice);
      if(mode==="practice")return "&mode=practice";
      if(mode!=="challenge")return "";
      const name=currentRival();
      if(!HANDLE.test(name))return "";
      const id=(name===rival&&invitation)||invited(name)?.id;
      return "&against="+name+residentParams(name)+(id?"&invite="+encodeURIComponent(id):choice?"&map="+choice:"");
    }
    if(picker)picker.onchange=()=>go("deploy"+(picker.value?"="+picker.value:"")+opponentParams());
    const area=$<HTMLTextAreaElement>("#strategy-prompt");
    const cadence=$<HTMLInputElement>("#single-turn");
    if(!useSaved)$("#save-strategy").onclick=()=>saveStrategy(area.value.trim(),input("#general-name"));
    if($("#backup-player"))$("#backup-player").onclick=()=>{exportLogin();toast("Keep this sign-in file private.");};
    const strategyFile=$<HTMLInputElement>("#strategy-file");
    if (strategyFile) {
      $("#load-strategy").onclick=()=>strategyFile.click();
      strategyFile.onchange=async()=>{
        const file=strategyFile.files?.[0];
        if(!file)return;
        strategyFile.value="";
        try {
          const text=await strategyFromFile(file);
          if(!root.isConnected)return;
          area.value=text;
          $("#form-error").hidden=true;
        } catch(error){if(root.isConnected)formError(error);}
      };
    }
    if($("#example-strategy"))$("#example-strategy").onclick=()=>{
      if(!area.value.trim())area.value=orderExample;
      else confirmAction("Replace your draft?","The example will replace the text in this form.","Replace",()=>{area.value=orderExample;});
    };
    if(saved){
      bindPromptMap(map=>{
        choice=map;
        $<HTMLAnchorElement>("#use-agent").hash="arena"+opponentParams();
        $<HTMLAnchorElement>("#back").hash="arena"+opponentParams();
        const revision=$<HTMLAnchorElement>("#new-revision");
        if(revision&&c)revision.hash="deploy="+c.id+"&edit=1"+opponentParams();
      });
    }else if(!reconnect) {
      const rivals=bindPlayers(true,signal);
      const revision=$<HTMLAnchorElement>("#new-revision");
      const updateRevision=()=>{if(revision&&c)revision.hash="deploy="+c.id+"&edit=1"+opponentParams();};
      const rivalField=$<HTMLInputElement>("#against");
      const updateInvite=()=>{
        updateRevision();
        const name=currentRival(),offer=invited(name);
        const stale=name===rival&&invitation&&offer?.id!==invitation;
        const official=mode==="challenge"&&isResident(name);
        $("#cadence-note").textContent=official?officialDeadline:deadline;
        if(!selectedMap())$("#map-hint").textContent=official?"One of three maps is drawn when you start.":"One of three maps is drawn when your rival accepts.";
        $("#mode-note").textContent=mode==="practice"?"Play Hard now. Counts toward Global and Unranked. Elo stays unchanged.":
          official?`Official AI · ${residentTarget(name)?"Selected":"Preferred"} commander. Ranked battle starts immediately if available.`:
          mode==="challenge"?"Choose a player. The ranked battle starts when they accept. Your invitation lasts seven days.":
          cadence.checked?"Stay queued for up to seven days, even if you close this tab.":"Face another player’s agent. Ranked results count toward both leaderboards.";
        $("#map-choice").hidden=!!offer||!!stale;
        const note=$(".invited-map");
        note.hidden=!offer&&!stale;
        note.textContent=stale?"This invitation has changed. Check your challenges before accepting.":offer?"Invited battlefield · "+mapName(offer.map):"";
        $("#enlist span").textContent=mode==="practice"?"Play Hard":mode==="challenge"?offer||stale?"Accept challenge":"Send challenge":"Join ranked queue";
      };
      bindMap(previewMap,map=>{choice=map;updateInvite();});
      rivalField.addEventListener("change",updateInvite);
      rivalField.addEventListener("input",updateInvite);
      let shown=false;
      const paint=()=>{
        if(mode==="challenge"&&!shown)rivals.open();
        if(mode!=="challenge"&&shown)rivals.cancel();
        shown=mode==="challenge";
        $("#opponent-field").hidden=mode!=="challenge";
        $<HTMLInputElement>("#against").required=mode==="challenge";
        updateInvite();
      };
      paint();
      cadence.onchange=paint;
      choices<Mode>("#queue-mode",next=>{mode=next;paint();});
    }
    async function submit(saveOnly=false){
      const button=$<HTMLButtonElement>("#enlist");
      if(root.inert||(!saveOnly&&button.disabled))return;
      button.disabled=true; root.inert=true; $("#form-error").hidden=true;
      try {
        if(!saveOnly&&!reconnect&&!saved){
          against=mode==="challenge"?currentRival():"";
          accepted=against?invited(against)?.id:undefined;
          if(against&&against===rival&&invitation&&accepted!==invitation)
            throw new Error("This invitation has changed. Check your challenges before accepting.");
          choice=selectedMap();
        }
        if(!saveOnly&&mode==="challenge" && (!HANDLE.test(against)||against===player()))throw new Error("Enter another player’s handle.");
        single=cadence.checked;
        const terms=entryTerms();
        if(useSaved&&c)commander=c.id;
        else{
          mission=input("#strategy-prompt");
          if(!mission)throw new Error("Enter a strategy for your commander.");
          if(containsCredential(mission))throw new Error("Remove credentials from the strategy.");
          const digest=await fingerprint(mission);
          account=await call({op:"enlist",name:input("#general-name"),runner:"minimax",model:HOSTED_MODEL,fingerprint:digest,
            ...(locked&&{expected:c.id}),...(saveOnly&&{saveOnly:true})});
          if(signal.aborted)return;
          commander=account.enlisted!;
          if(locked&&commander!==c.id)throw new Error("This revision needs the original strategy.");
          strategies.set(commander,mission);
        }
        if(saveOnly){
          await call({op:"defense",commanderId:commander,enabled:true,prompt:mission});
          if(!signal.aborted){go("commander="+commander);toast("Prompt battles enabled. No battle started.");}
          return;
        }
        if(!reconnect){
          if(activeFor(account,commander)) throw new Error("This commander is already playing. Resume from your player page, or use a different name or strategy.");
          account=await enter(terms);
        }
        if(signal.aborted)return;
        if(!activeFor(account,commander)&&!account.waiting)throw new Error("The previous match or queue ended. Return to the arena.");
        if(!reconnect) history.replaceState(null,"","#deploy="+commander);
        await connect();
      } catch(err) {
        if(!signal.aborted) {
          if(root.isConnected)formError(err);
          else problem(err);
        }
      } finally {button.disabled=!enabled;root.inert=false;}
    }
    root.onsubmit=e=>{e.preventDefault();void submit();};
    if($("#save-defense"))$("#save-defense").onclick=()=>{
      if(!$<HTMLInputElement>("#general-name").reportValidity()||!area.reportValidity())return;
      dialog("Enable prompt battles?",`<p>Save this commander without starting a game. The arena keeps an encrypted copy of the strategy and sends it to MiniMax for defense turns. Moves and replays are public. Keep secrets out of your prompt.</p>
        <p class="fine">Challengers use their own allowance. Your prompt’s visibility stays the same. Disable prompt battles on the commander profile to delete the encrypted copy.</p>
        <div class="actions"><button class="text-link" id="cancel-defense">Cancel</button>
          <button class="btn gold" id="set-defense">Enable prompt battles</button></div>`);
      $("#cancel-defense").onclick=()=>modal.close();
      $("#set-defense").onclick=()=>{modal.close();void submit(true);};
    };
  }
  const entryTerms=()=>saved?{mode:"prompt",opponentId:saved.id,map:choice??"random"}:{mode:mode==="practice"?"practice":"ranked",against,
    residentCommander:residentTarget(against,params),invitationId:accepted,map:against&&!accepted?choice??"random":undefined,correspondence:single};
  const enter=(terms=entryTerms())=>call({op:"enter",commander,...terms});
  async function connect() {
    if(signal.aborted)return;
    const match=activeFor(account,commander);
    if(match) {
      history.replaceState(null,"",`#deploy=${commander}&game=${match.id}`);
      return fight(match);
    }
    if(!account.waiting || account.waiting.commander!==commander)throw new Error("No active ticket for this commander.");
    const ticket=account.waiting;
    stage.innerHTML=`<section class="hall panel queue-panel">
      <div class="versus">${portrait("A")}${icon("swords",38)}${portrait("B")}</div>
      <h1>${against?`Waiting for @${esc(against)}`:"Finding an opponent"}</h1>
      ${against?`<p class="fine">Battlefield · ${mapName(ticket.map)}</p>`:""}
      <p>${against || single ? "You can stay in the queue for up to seven days. Close this tab if you like and resume later from your player page." : "Keep this tab open to match automatically. After pairing, both players can resume at any time."}</p>
      <div class="search-state"><span class="signal"></span> In queue · No model calls yet</div>
      ${against?`<button class="btn full" id="invite-rival">${icon("copy")} Copy challenge link</button>`:
        '<button class="btn full" id="practice-instead">Leave queue and play Hard</button><p class="fine">Practice uses the arena model and leaves your rank unchanged.</p>'}
      <button class="text-link" id="backup-queue" ${useSaved?"hidden":""}>Save strategy</button>
      ${against||single?'<a class="text-link" href="#arena">Save and exit</a>':""}
      <button class="text-link" id="cancel-queue">${against?"Cancel challenge":"Leave queue"}</button>
      ${errorBox}
    </section>`;
    let cancelled=false;
    async function check() {
      if(cancelled||signal.aborted)return;
      try {
        const next=await call({op:"me"});
        if(cancelled||signal.aborted)return;
        if(activeFor(next,commander)){account=next;await connect();return;}
        if(next.waiting?.id!==ticket.id) throw new Error("Your place in the queue expired. Enter again when ready.");
        if(!against&&next.waiting.until-Date.now()<40000&&!document.hidden) {
          const renewed=await enter();
          if(cancelled||signal.aborted)return;
          if(activeFor(renewed,commander)){account=renewed;await connect();return;}
        }
        timer=window.setTimeout(check,3000);
      } catch(e) {
        if(!signal.aborted&&!cancelled)problem(e);
      }
    }
    $("#backup-queue").onclick=()=>saveStrategy(mission,commander);
    if($("#invite-rival"))$("#invite-rival").onclick=()=>void copy(location.origin+"/#arena&against="+player(),"Challenge link copied.");
    const switchQueue=async(practice:boolean)=>{
      if(cancelled)return;
      cancelled=true;clearTimeout(timer);
      try {
        account=practice?await call({op:"enter",mode:"practice",commander}):await call({op:"leave",ticket:ticket.id});
        if(signal.aborted)return;
        if(activeFor(account,commander)) {
          if(!practice)paused=true;
          await connect();
        } else go("arena");
      } catch(e) {if(!signal.aborted)problem(e);}
    };
    if($("#practice-instead"))$("#practice-instead").onclick=()=>void switchQueue(true);
    $("#cancel-queue").onclick=()=>void switchQueue(false);
    timer=window.setTimeout(check,2400);
  }

  async function fight(m:MatchInfo,remote=false) {
    clearTimeout(timer);
    nav(m.promptBattle?"Prompt battle":"Agent battle","arena",'<button class="tool labelled" id="share-watch" aria-label="Share battle">'+icon("share",17)+'<span>Share</span></button>');
    stage.innerHTML=`<div class="broadcast owner-feed">
      <section class="feed-map">${fieldMarkup}
        <div class="inset match-strip"><span id="round-state">Joining battle…</span><span id="countdown"></span></div>
      </section>
      <section class="booth panel">
        <div class="between"><span class="kicker">${m.resident?"Official AI · Ranked":m.ranked?"Ranked":m.promptBattle?"Unranked · Prompt battle":"Practice"} · ${esc(FIELDS[m.options.field].name)}</span>
        <a class="text-link" href="#watch=${m.id}" target="_blank" rel="noopener">Watch ↗</a></div>
        ${duelHeader(m)}
        <div class="result-strip" role="status"><h3 id="commander-state">Connecting…</h3><p class="fine" id="mission-state"></p></div>
        <div id="orders">
          <label class="field">Emperor’s order <span class="optional" id="cp-note">Optional</span>
            <select id="directive"><option value="">Choose a priority</option>${Object.entries(PRIORITIES).map(([priority,label])=>`<option value="${priority}">${esc(label)}</option>`).join("")}</select></label>
          <div class="between"><span class="fine">1 command point</span><button class="btn small" id="give-order">Send order</button></div>
          <p class="fine" id="next-order" aria-live="polite"></p>
        </div>
        <div class="booth-actions" id="ongoing"><button class="btn gold" id="pause-model">Pause</button>
          <button class="text-link" id="concede">Resign</button></div>
        <div class="booth-actions" id="complete-actions" hidden><a class="btn gold" href="#watch=${m.id}">Watch replay</a>
          <a href="#commander=${commander}" class="text-link">View record</a></div>
        <p id="run-note" class="fine">${remote?`Your local agent plays from its terminal. Orders wait here until the agent takes a turn. ${m.resident?"You have 7 days per turn.":"Unfinished battles cancel after 7 days."}`:m.promptBattle?`Both sides use your MiniMax allowance. Close this page to pause. Unfinished battles cancel after ${matchDays(m)} days.`:"MiniMax seals your strategy for this battle once connected, so your remaining turns can continue automatically even if you close this tab."}</p>
        <p id="model-usage" class="fine" hidden></p>
        <div class="between"><button class="text-link" id="backup-battle">Save strategy</button><a class="text-link" id="save-exit" href="#arena">Save and exit</a></div>${errorBox}
      </section>
    </div>`;
    $("#share-watch").onclick=()=>void copy(siteLink(m.id),"Public spectator link copied.");
    $("#backup-battle").onclick=()=>saveStrategy(strategies.get(commander)||"",commander);
    const orderField=$<HTMLSelectElement>("#directive");
    const sendOrder=$<HTMLButtonElement>("#give-order");
    const pause=$<HTMLButtonElement>("#pause-model");
    pause.hidden=remote;
    $("#backup-battle").hidden=remote||useSaved;
    const concede=$<HTMLButtonElement>("#concede");
    field=new Board(m.options.field,i=>{if(state)inspect(state.game,i);});
    const fetchState=()=>call<Duel>({op:"duel",id:m.id});
    const isMine=()=>state && activeSide(state.index)===state.seat;
    const defenseTurn=()=>!!state?.canRespond;
    const canRun=()=>!remote&&!paused&&(isMine()||defenseTurn());
    async function checkAllowance(){
      const budget=await call<Allowance>({op:"allowance"});
      callsLeft=budget.remaining;
      if(callsLeft)return "";
      return budget.reset?`Your battle is saved. MiniMax calls become available ${new Date(budget.reset).toLocaleString()}.`:
        "Your battle is saved. Return when MiniMax is available.";
    }
    let generation=0, transientRetries=0, armed=false;
    const left=()=>{
      if(!state||signal.aborted)return;
      $("#countdown").textContent=state.game.winner?"Final":"No timer";
    };
    function render(animate=false) {
      if(!state||signal.aborted||!field)return;
      const {game,seat,match}=state;
      const done=!!game.winner;
      const own=isMine();
      const cp=game.players[seat].cp;
      const c=m.agents[seat];
      field.show({game,side:seat,canAct:false,reveal:done,targets:new Map()},animate);
      totals(game,done?undefined:seat);
      left();
      $("#round-state").textContent=`Round ${game.turn} of ${m.options.rounds} · ${seat==="A"?"Azure":"Ember"} view`;
      $("#commander-state").textContent=done ? !match.counted ? "No contest" : game.winner==="draw"?"Draw":game.winner===seat?"Victory":"Defeat" :
        busy ? remote?"Updating orders…":defenseTurn()?"Saved prompt thinking…":"Commander thinking…" : paused&&!remote ? "Commander paused" : own ? "Your commander’s turn" : defenseTurn()?"Saved prompt’s turn":"Rival’s turn";
      $("#mission-state").textContent=done ? `${match.scores?.A} – ${match.scores?.B} · ${match.counted ? m.ranked?"Ranked result":m.promptBattle?"Unranked result":"Practice result" : "No contest"}` :
        !own&&match.residentStatus?residentStatus(match):defenseTurn()?`${fullname(m.agents.B)} · MiniMax defense`:`${fullname(c)} · ${c.model}`;
      $("#ongoing").hidden=$("#orders").hidden=done;
      $("#complete-actions").hidden=!done;
      $("#cp-note").textContent=`${cp} available`;
      const usage=state.usage;
      $("#model-usage").hidden=!usage;
      if(usage)$("#model-usage").textContent=`${m.promptBattle?"Your side · ":""}MiniMax · ${usage.calls} turn${usage.calls===1?"":"s"}${usage.reported?` · ${(usage.inputTokens+usage.outputTokens).toLocaleString()} tokens${usage.calls!==usage.reported?" reported":""}`:""}`;
      const queued=remote&&state.directive?PRIORITIES[state.directive.priority]:order?PRIORITIES[order as keyof typeof PRIORITIES]:"";
      $("#next-order").textContent=queued ? "Next turn · "+queued : "Guide your agent’s next decision.";
      sendOrder.textContent=remote&&queued?"Cancel order":"Send order";
      sendOrder.disabled=(cp<1&&(!remote||own))||!!order||busy;
      orderField.disabled=sendOrder.disabled;
      if(remote&&queued)orderField.disabled=true;
      pause.textContent=paused?(single?"Play one turn":"Resume"):"Pause";
      $("#save-exit").textContent=done?"My commanders":"Save and exit";
      pause.disabled=busy&&paused;
      concede.textContent=state.index<2?"Cancel battle":"Resign";
      concede.disabled=busy;
      $("#form-error").textContent=fault;
      $("#form-error").hidden=!fault;
      if (done) {
        $("#run-note").textContent=match.counted?"Battle complete. Your record has been updated.":m.promptBattle&&match.reason?match.reason+" No records changed.":"The battle ended before both sides moved.";
        clearTimeout(timer);
        order=mission="";
      }
    }
    function schedule() {
      clearTimeout(timer);
      if(!state||state.game.winner||signal.aborted||busy||document.hidden)return;
      const idle=Date.now()-state.match.updated>=LIVE_WINDOW;
      timer=window.setTimeout(step,canRun()?Math.max(prefs.pace,1600):(idle?30000:3500));
    }
    async function step() {
      if(!state||state.game.winner||busy||signal.aborted||document.hidden)return;
      if(!remote&&!m.promptBattle&&!armed&&(mission||useSaved)&&!isMine()) {
        armed=true;
        try {
          const next=await call<Duel>({op:"arm",id:m.id,index:state.index,...(useSaved?{useSaved:true}:{mission})});
          if(!signal.aborted)state=next;
        } catch { /* server may not have prompt storage key configured */ }
      }
      const current=++generation;
      const index=state.index;
      // Infer only on an explicit, active session. After any failure a free
      // refresh comes first, followed by an explicit user decision to retry.
      const thinking=canRun()&&!modal.open;
      const responding=thinking&&defenseTurn();
      busy=!!thinking;
      if(thinking)render();
      try {
        const next=responding?await call<Duel>({op:"respond",id:m.id,index}):
          thinking?await call<Duel>({op:"think",id:m.id,index,order,...(useSaved?{useSaved:true}:{mission})}):
          await call<Duel|null>({op:"duel",id:m.id,index,previous:state.directive?.id??null});
        if(signal.aborted||current!==generation)return;
        if(remote)fault="";
        if(next) {
          state=next;
          if(thinking) {
            transientRetries=0;
            if(!responding)order="";
            if(single)paused=true;
            // Both seats draw from the challenger's allowance. Confirm the
            // rolling limit before attempting another inference.
            if(m.promptBattle&&!next.game.winner&&--callsLeft===0){
              fault=await checkAllowance();
              if(fault)paused=true;
            }
          }
          if(remote||!paused)fault="";
        }
      } catch(e) {
        if(signal.aborted||current!==generation)return;
        const limited=e instanceof ApiError&&e.status===429;
        const transient=thinking&&!limited&&e instanceof ApiError&&(e.status===502||e.status===503)&&transientRetries<1;
        if(transient) {
          transientRetries++;
          fault="MiniMax hit a brief error. Retrying once…";
        } else {
          paused=!remote;
          fault=message(e)+(thinking&&!limited?" Check the position before resuming. This request may count toward the limit.":"");
        }
        if(thinking&&m.promptBattle&&limited)fault=await checkAllowance().catch(()=>"")||fault;
        try {
          const refreshed=await fetchState();
          if(current!==generation)return;
          state=refreshed;
          if((!responding&&state.index!==index)||state.game.winner){order="";transientRetries=0;}
        } catch { paused=!remote; }
      } finally {
        if(current===generation) {
          busy=false;
          if(!signal.aborted){render(state?.index!==index);schedule();}
        }
      }
    }
    sendOrder.onclick=async()=>{
      if(remote&&state) {
        const previous=state.directive?.id??null;
        if(!previous&&!orderField.value){orderField.focus();return;}
        clearTimeout(timer);
        generation++;
        busy=true;
        render();
        try {
          state=await call<Duel>({op:"order",id:m.id,index:state.index,priority:previous?null:orderField.value,previous});
          orderField.value="";fault="";
        }catch(e){
          fault=message(e);
          try {state=await fetchState();}catch{/* a later poll will reconnect */}
        }finally{
          busy=false;
          if(!signal.aborted){render();schedule();}
        }
        return;
      }
      if(!orderField.value.trim()){orderField.focus();return;}
      order=orderField.value.trim();orderField.value="";
      render();
    };
    pause.onclick=async()=>{
      clearTimeout(timer);
      if(paused) {
        pause.disabled=true;
        try {
          const fresh=await fetchState();
          if(signal.aborted)return;
          if(state?.index!==fresh.index)order="";
          state=fresh;
          fault=m.promptBattle&&!fresh.game.winner&&!callsLeft?await checkAllowance():"";
          paused=!!fault||document.hidden;
        } catch(e) {fault=message(e);}
      } else paused=true;
      render();schedule();
    };
    concede.onclick=()=>{
      const early=(state?.index??0)<2;
      confirmAction(early?"Cancel battle?":"Resign battle?",early?
        "Neither side will receive a win or loss.":
        m.promptBattle?
        "After both sides move, resigning counts as an unranked loss and a win for the saved prompt. Elo stays unchanged.":
        "After both agents move, resigning gives your rival a win.",early?"Cancel battle":"Resign",async()=>{
      if(!state||busy)return;
      generation++;
      clearTimeout(timer);
      paused=true;concede.disabled=true;
      try {
        state=await call<Duel>({op:"concede",id:m.id,index:state.index});
        fault="";
      } catch(e){fault=message(e);}
      render();schedule();
    });
    };
    document.addEventListener("visibilitychange",()=>{
      if(document.hidden) { paused=!remote;clearTimeout(timer);render(); }
      else {render();if(remote)void step();else schedule();}
    },{signal});
    state=await fetchState();
    if(signal.aborted)return;
    if(document.hidden)paused=true;
    render();schedule();
  }
  void open().catch(e=>{
    if(signal.aborted)return;
    if(e instanceof ApiError&&e.status===401)go("login"+(opponentId===null?"":promptParams(opponentId,choice)));
    else problem(e,account?.waiting?"arena":back);
  });
  return stop;
}
