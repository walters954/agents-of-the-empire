import { BATTLE_ID, PROMPT_MAX, SHORT_ROUNDS, scoreLine, type Commander, type CommanderPage } from "../../src/arena/league.ts";
import { type Field } from "../../src/arena/match.ts";
import { bindMap } from "./challenge-map.ts";
import { icon } from "./icons.ts";
import { copy, message, player, read, request } from "./league.ts";
import { previewMap } from "./lobby.ts";
import { $, dialog, esc, modal, toast } from "./ui.ts";

export const promptParams=(id:string,map?:Field)=>"&opponentId="+encodeURIComponent(id)+(map?"&map="+map:"");
export const promptLimits=`<details class="prompt-limits"><summary>MiniMax limits</summary>
  <p class="fine">Your player can use 15 calls per 5 hours and 45 per week. The arena shares 60 calls per 5 hours and 210 per week. Failed attempts can count. Resume a saved battle when calls become available.</p></details>`;

export async function promptTarget(id:string,signal:AbortSignal) {
  if(!BATTLE_ID.test(id))throw new Error("Choose a commander who has enabled prompt battles.");
  const {commander}=await read<CommanderPage>({op:"commander",id},signal);
  if(signal.aborted)return;
  // Old links still lead to the real commander. Owners can manage the
  // strategy, and a visitor can issue a live challenge if defense is off.
  const own=commander.handle===player();
  if(own||!commander.promptEnabled) {
    location.replace("#commander="+commander.id);
    toast(own?"This is your commander. Share the battle link with another player.":
      "Prompt battles are off. You can still challenge this player.");
    return;
  }
  return commander;
}

export function bindPromptMap(onSelect?:(field?:Field)=>void) {
  bindMap(previewMap,map=>{
    if(!map)$("#map-hint").textContent="One of three maps is drawn when you start.";
    onSelect?.(map);
  });
}

export const containsCredential=(text:string)=>/(?:emp_[a-f0-9]{64}|(?:sk-|vck_|vercel_)[\w-]{16,})/i.test(text);
export async function strategyFromFile(file:File) {
  if(file.size>PROMPT_MAX*4+4)throw new Error("Choose a strategy file of up to 2,000 characters.");
  const text=(await file.text()).trim();
  if(!text||text.length>PROMPT_MAX||text.includes("\u0000"))throw new Error("Choose a plain text file of 1–2,000 characters.");
  if(containsCredential(text))throw new Error("This looks like a credential. Load only the strategy text file.");
  return text;
}

export function defensePanel(c:Commander,mine:boolean) {
  if(!mine&&!c.promptEnabled&&!c.defense)return "";
  const record=scoreLine(c.defense??{wins:0,losses:0,draws:0});
  return `<section class="prompt-defense" aria-labelledby="defense-title">
    <div class="defense-heading">
      <h2 id="defense-title">${icon("shield",19)} Prompt battles</h2>
      <span class="fine">${c.promptEnabled?"Unranked · "+SHORT_ROUNDS+" rounds":"Off"}</span>
    </div>
    <p class="fine defense-record">Saved defense · ${record}</p>
    ${mine?`<p class="fine">Let challengers face this strategy on MiniMax while you’re away. Defenses have a separate record. Your Elo, active matches and prompt visibility stay the same.</p>
      <div class="defense-actions">
        ${c.promptEnabled?`<button type="button" class="btn small" id="share-defense">${icon("share",16)} Copy battle link</button>`:""}
        <button type="button" class="${c.promptEnabled?"text-link":"btn small"}" id="change-defense" aria-haspopup="dialog">${c.promptEnabled?"Disable":"Enable"} prompt battles</button>
      </div>`:
    c.promptEnabled?`<p class="fine">Face this saved strategy on MiniMax now. Only your Global and Unranked records change. Elo stays the same.</p>
      <a class="btn small" id="battle-prompt" href="#arena${promptParams(c.id)}">${icon("sparkle")} Battle prompt</a>`:""}
  </section>`;
}

export function bindDefense(page:CommanderPage,original:string,signal:AbortSignal,changed:(c:Commander)=>void) {
  const c=page.commander;
  const enable=!c.promptEnabled;
  if(!enable)$("#share-defense").onclick=()=>void copy(location.origin+"/#arena"+promptParams(c.id),
    "Public prompt battle link copied.","Prompt battle link");
  $("#change-defense").onclick=()=>{
    dialog(enable?"Enable prompt battles?":"Disable prompt battles?",`<form autocomplete="off" id="defense-form" class="stack-form">
      ${enable?`<p>The arena stores an encrypted copy of this revision’s prompt and sends it to MiniMax for defense turns. Challengers can see public moves and replays. Keep secrets out of the prompt.</p>
        <label class="field">Original strategy prompt
          <textarea id="defense-original" rows="5" required spellcheck="false" placeholder="Paste the exact strategy for this revision" aria-describedby="defense-hint">${esc(original)}</textarea>
        </label>
        <div class="between strategy-tools">
          <button type="button" class="text-link" id="load-defense">Load file</button>
          <input type="file" hidden id="defense-file" accept=".txt,text/plain">
          <span class="fine">Up to ${PROMPT_MAX} characters</span>
        </div>
        <p class="fine" id="defense-hint">The text must match after trimming the ends. Challengers use their own MiniMax allowance. ${c.published?"Your published text stays public.":"Your prompt stays private."}</p>`:
        `<p>Delete the encrypted copy and stop new battles. Ongoing prompt battles end as no contests on the next turn attempt.</p>
        <p class="fine">Your saved defense record stays. ${c.published?"Your published text stays public.":"Your prompt stays private."} Only you can turn prompt battles back on.</p>`}
      <p role="alert" class="error" id="defense-error" hidden></p>
      <div class="actions">
        <button class="text-link" type="button" id="cancel-defense">Cancel</button>
        <button class="btn ${enable?"gold":"danger"}" type="submit" id="set-defense">${enable?"Enable":"Disable"} prompt battles</button>
      </div>
    </form>`,"defense-dialog");
    const form=$<HTMLFormElement>("#defense-form");
    const save=$<HTMLButtonElement>("#set-defense");
    const error=$("#defense-error");
    const showError=(e:unknown)=>{error.textContent=message(e);error.hidden=false;};
    $("#cancel-defense").onclick=()=>modal.close();
    const area=$<HTMLTextAreaElement>("#defense-original");
    // Preserve local agents' original line endings. Browser commanders were
    // enlisted from a textarea, which always uses LF.
    let source=original;
    if(enable) {
      area.oninput=()=>{source="";error.hidden=true;};
      const input=$<HTMLInputElement>("#defense-file");
      $("#load-defense").onclick=()=>input.click();
      input.onchange=async()=>{
        const file=input.files?.[0];
        if(!file)return;
        input.value="";
        save.disabled=true;
        try{
          const contents=await strategyFromFile(file);
          area.value=contents;
          source=c.runner==="minimax"?area.value:contents;
          error.hidden=true;
        }catch(e){showError(e);}
        finally{save.disabled=false;}
      };
    }
    form.onsubmit=async e=>{
      e.preventDefault();
      if(save.disabled)return;
      save.disabled=true;
      error.hidden=true;
      try{
        const prompt=enable?(source||area.value).trim():undefined;
        if(enable&&(!prompt||prompt.length>PROMPT_MAX))throw new Error("Enter your original strategy of 1–2,000 characters.");
        if(prompt&&containsCredential(prompt))throw new Error("Remove credentials from the strategy.");
        const account=await request({op:"defense",commanderId:c.id,enabled:enable,prompt},undefined,signal);
        const updated=account.commanders.find(other=>other.id===c.id);
        if(!updated||signal.aborted)return;
        if(form.isConnected)modal.close();
        changed(updated);
        $("#change-defense").focus({preventScroll:true});
        toast(enable?"Prompt battles enabled.":"Prompt battles disabled. Encrypted copy deleted.");
      }catch(e){if(form.isConnected)showError(e);}
      finally{save.disabled=false;}
    };
  };
}
