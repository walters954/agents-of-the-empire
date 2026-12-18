import { PRESETS, type PresetName } from "../../src/presets.ts";
import { CpuCommander, type CpuLevel } from "../../src/cpu.ts";
import { propose, type Proposal } from "../../src/arena/commander.ts";
import { post, type Control, type RoomView } from "../../src/arena/protocol.ts";
import { activeSide, type Battle, type Position } from "../../src/arena/match.ts";
import { $, caps, dialog, esc, modal, ready } from "./ui.ts";
import { icon } from "./icons.ts";

const PROVIDERS = {
  shared: { label: "Shared model", hint: "" },
  gateway: { label: "Vercel AI Gateway", hint: "openai/gpt-4.1-mini" },
  openai: { label: "OpenAI", hint: "gpt-4.1-mini" },
  anthropic: { label: "Anthropic", hint: "claude-haiku-4-5" },
};
type Provider = keyof typeof PROVIDERS;
const gatewaySuggestions = [
  "openai/gpt-4.1-mini", "google/gemini-2.5-flash-lite", "google/gemini-3.1-flash-lite", "anthropic/claude-haiku-4.5",
];

const strategies = {
  balanced: "Build a steady economy, protect workers and march on the HQ together.",
  reckless: "Launch early raids with the first soldiers you train.",
  cautious: "Keep a guard at home and build for a win on score.",
  economist: "Grow to five workers and save for a large army.",
  flanker: "Approach from the edge and raid enemy workers.",
};
export interface Driver {
  mode: Exclude<Control, "CLI">;
  level: CpuLevel;
  strategy: PresetName | "balanced";
  provider: Provider;
  model: string;
  mission: string;
  key: string;
}
export function manual(): Driver {
  return { mode: "Manual", level: "medium", strategy: "balanced", provider: caps.sharedModel ? "shared" : "gateway", model: "", mission: "", key: "" };
}
export const bot = (level: CpuLevel = "medium"): Driver => ({ ...manual(), mode: "Built-in", level });
export const upper = (x: string) => x.slice(0, 1).toUpperCase() + x.slice(1);
export const description = (d: Driver) => d.mode === "Manual" ? "Direct control" : d.mode === "Built-in" ?
  `${upper(d.strategy)} · ${upper(d.level)}` : (d.provider === "shared" ? caps.sharedModel || "Shared model" : d.model);

export function makeBot(d: Driver, seed: number) {
  return new CpuCommander({ backend: "cpu", name: "Commander", prompt: "", seed, level: d.level,
    preset: d.strategy === "balanced" ? undefined : d.strategy });
}

export function askModel(d: Driver, pos: Position, battle: Battle | null, token: string | undefined, order: string, plan: string, signal: AbortSignal) {
  const data = battle ? { options: battle.options, turns: battle.turns } :
    { code: (pos as RoomView).code, version: (pos as RoomView).version };
  const directive = d.strategy === "balanced" ? strategies.balanced : PRESETS[d.strategy].prompt;
  return post<Proposal>({
    op: "model", provider: d.provider,
    ...(d.provider !== "shared" && { key: d.key, model: d.model }),
    mission: `${directive}\n${d.mission}`, order, plan, ...data,
  }, token, "/api/arena", signal);
}

export async function suggest(d: Driver, pos: Position, cpu: CpuCommander, battle: Battle | null, token: string | undefined,
  order: string, plan: string, signal: AbortSignal) {
  if (d.mode === "AI model") return askModel(d, pos, battle, token, order, plan, signal);
  if (activeSide(pos.index) !== (pos as RoomView).seat && !battle) throw new Error("Waiting for the other commander.");
  return propose(cpu, pos, plan, order);
}

export function tabs(options: [string, string][], active: string, group: string) {
  return `<div class="segmented" role="group" aria-label="${esc(group)}">${options.map(([id, name]) =>
    `<button type="button" data-option="${esc(id)}" aria-pressed="${id === active}">${esc(name)}</button>`).join("")}</div>`;
}

export function choices<T extends string>(selector: string, choose: (value: T) => void) {
  const buttons = $(selector).querySelectorAll<HTMLButtonElement>("button[data-option]");
  for (const b of buttons) b.onclick = () => {
    for (const other of buttons) other.setAttribute("aria-pressed", String(other === b));
    choose(b.dataset.option! as T);
  };
}

export async function editDriver(initial: Driver, apply: (d: Driver) => void, opponent = false) {
  const owner = $("#stage").firstElementChild;
  if (initial.mode === "AI model" && !initial.key) await ready;
  if (!owner?.isConnected) return;
  const draft = { ...initial };
  let saved = initial.mode === "AI model" && !!initial.key;
  if (!saved) draft.provider = caps.sharedModel ? "shared" : "gateway";
  const modes: [string, string][] = [["Built-in", "Built-in"], ["AI model", "AI model"]];
  if (!opponent) modes.unshift(["Manual", "Manual"]);
  dialog(opponent ? "Opponent" : "Your commander", `<form id="commander-form" autocomplete="off">
    <div id="commander-modes">${tabs(modes, draft.mode, "Control")}</div>
    <div id="configuration"></div>
    <p id="setup-error" class="error" role="alert" hidden></p>
    <button type="submit" class="btn gold full">${icon("check")} Confirm</button>
  </form>`, "commander-dialog");
  const config = $("#configuration");
  function render() {
    $("#setup-error").hidden = true;
    if (draft.mode === "Manual") {
      config.innerHTML = `<p>Choose where every unit moves, what to build and when to attack. Use Auto-fill for help with any remaining moves.</p>`;
      return;
    }
    const model = draft.mode === "AI model";
    config.innerHTML = `${model ? `<div class="model-access"><label class="field">Model access
      <select id="provider">${Object.entries(PROVIDERS).map(([p, spec]) =>
        `<option value="${p}" ${p === "shared" && !caps.sharedModel ? "disabled" : ""}>${spec.label}${p === "shared" && !caps.sharedModel ? " · Coming soon" : ""}</option>`).join("")}</select></label>
      <div id="credentials"></div></div>` : `<div id="skill" class="field">Skill level
      ${tabs([["easy", "Easy"], ["medium", "Medium"], ["hard", "Hard"]],draft.level, "Skill level")}</div>`}
      <div class="tactics"><label class="field">Strategy
        <select id="strategy">${Object.keys(strategies).map(s => `<option value="${s}">${upper(s)}</option>`).join("")}</select>
        <span class="fine" id="description"></span>
      </label>
      ${model ? `<label class="field">Custom mission <span class="optional">Optional</span>
        <textarea id="mission" rows="3" maxlength="400" placeholder="Secure the center mines. Protect my workers at all costs.">${esc(draft.mission)}</textarea></label>` :
        `<p class="fine">Free, with no model calls. Send attack or defend orders during battle to change tactics.</p>`}</div>`;
    const strategy = $<HTMLSelectElement>("#strategy");
    strategy.value = draft.strategy;
    function changeStrategy() {
      draft.strategy = strategy.value as Driver["strategy"];
      $("#description").textContent = strategies[draft.strategy];
    }
    strategy.onchange = changeStrategy;
    changeStrategy();
    if (!model) { choices<CpuLevel>("#skill", l => draft.level = l); return; }
    const provider = $<HTMLSelectElement>("#provider");
    provider.value = draft.provider;
    const mission = $<HTMLTextAreaElement>("#mission");
    mission.oninput = () => draft.mission = mission.value;
    function credentials() {
      const shared = draft.provider === "shared";
      const el = $("#credentials");
      if (shared) {
        el.innerHTML = `<p class="fine">${esc(caps.sharedModel)} · Shared daily limit. Each turn uses one model request.</p>`;
        return;
      }
      const hint = PROVIDERS[draft.provider].hint;
      const gateway = draft.provider === "gateway";
      el.innerHTML = `<label class="field">Model ID
        <input id="model" required maxlength="120" autocapitalize="off" spellcheck="false" value="${esc(draft.model || hint)}" placeholder="${esc(hint)}"
          ${gateway ? 'list="gateway-models"' : ""}></label>
        ${gateway ? `<datalist id="gateway-models">${gatewaySuggestions.map(m => `<option value="${m}"></option>`).join("")}</datalist>` : ""}
        ${gateway ? '<a class="catalog" target="_blank" rel="noopener" href="https://vercel.com/ai-gateway/models">Browse Gateway model IDs ↗</a>' : ""}
        <label class="field">API key<input id="key" maxlength="1024" type="password" autocomplete="off"
          spellcheck="false" placeholder="${saved ? "Key in memory · leave blank to keep" : "Paste your key"}" ${saved ? "" : "required"}></label>
        <p class="fine">Your key goes through this game server to ${esc(PROVIDERS[draft.provider].label)} on each turn. It stays in tab memory only. Your provider may charge per turn.</p>`;
      const input = $<HTMLInputElement>("#model");
      draft.model = input.value;
      input.oninput = () => draft.model = input.value.trim();
    }
    provider.onchange = () => {
      $("#setup-error").hidden = true;
      draft.provider = provider.value as Provider;
      draft.key = draft.model = "";
      saved = false;
      credentials();
    };
    credentials();
  }
  render();
  choices<Driver["mode"]>("#commander-modes", m => { draft.mode = m; render(); });
  $("#commander-form").onsubmit = e => {
    e.preventDefault();
    if (draft.mode === "AI model" && draft.provider !== "shared") {
      draft.key = $<HTMLInputElement>("#key").value.trim() || draft.key;
      const providerPrefix = draft.provider === "gateway";
      let error = "";
      if (!/^[!-~]{8,1024}$/.test(draft.key)) error = "Check your API key. It should have no spaces.";
      if (!/^[\w.-]+(?:\/[\w.:-]+)?$/.test(draft.model) || draft.model.includes("/") !== providerPrefix)
        error = providerPrefix ? "Use a provider/model ID, such as openai/gpt-4.1-mini." : "Enter a direct model ID without the provider prefix.";
      if (!isSecureContext) error = "Personal keys require HTTPS or a browser on localhost.";
      if (error) { $("#setup-error").textContent = error; $("#setup-error").hidden = false; return; }
    } else draft.key = "";
    const next = { ...draft };
    draft.key = "";
    modal.close();
    apply(next);
  };
  modal.addEventListener("close", () => {
    // Remove secret input fields even if the player pressed Escape.
    draft.key = "";
    config.replaceChildren();
  }, { once: true });
}
