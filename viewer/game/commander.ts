import { type PresetName } from "../../src/presets.ts";
import { CpuCommander, type CpuLevel } from "../../src/cpu.ts";
import { $, dialog, esc, modal } from "./ui.ts";
import { icon } from "./icons.ts";

const strategies = {
  balanced: "Build a steady economy, protect workers and march on the HQ together.",
  reckless: "Launch early raids with the first soldiers you train.",
  cautious: "Keep a guard at home and build for a win on score.",
  economist: "Grow to five workers and save for a large army.",
  flanker: "Approach from the edge and raid enemy workers.",
};
export interface Driver {
  mode: "Manual" | "Built-in";
  level: CpuLevel;
  strategy: PresetName | "balanced";
}
export function manual(): Driver {
  return { mode: "Manual", level: "medium", strategy: "balanced" };
}
export const bot = (level: CpuLevel = "medium"): Driver => ({ ...manual(), mode: "Built-in", level });
export const upper = (x: string) => x.slice(0, 1).toUpperCase() + x.slice(1);
export const description = (d: Driver) => d.mode === "Manual" ? "Direct control" :
  `${upper(d.strategy)} · ${upper(d.level)}`;

export function makeBot(d: Driver, seed: number) {
  return new CpuCommander({ backend: "cpu", name: "Commander", prompt: "", seed, level: d.level,
    preset: d.strategy === "balanced" ? undefined : d.strategy });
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
  const draft = { ...initial };
  dialog(opponent ? "Opponent" : "Your commander", `<form id="commander-form" autocomplete="off">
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
    config.innerHTML = `<div id="skill" class="field">Skill level
      ${tabs([["easy", "Easy"], ["medium", "Medium"], ["hard", "Hard"]],draft.level, "Skill level")}</div>
      <div class="tactics"><label class="field">Strategy
        <select id="strategy">${Object.keys(strategies).map(s => `<option value="${s}">${upper(s)}</option>`).join("")}</select>
        <span class="fine" id="description"></span>
      </label>
      <p class="fine">Send attack or defend orders during battle to change tactics.</p></div>`;
    const strategy = $<HTMLSelectElement>("#strategy");
    strategy.value = draft.strategy;
    function changeStrategy() {
      draft.strategy = strategy.value as Driver["strategy"];
      $("#description").textContent = strategies[draft.strategy];
    }
    strategy.onchange = changeStrategy;
    changeStrategy();
    choices<CpuLevel>("#skill", l => draft.level = l);
  }
  render();
  $("#commander-form").onsubmit = e => {
    e.preventDefault();
    const next = { ...draft };
    modal.close();
    apply(next);
  };
  modal.addEventListener("close", () => {
    config.replaceChildren();
  }, { once: true });
}
