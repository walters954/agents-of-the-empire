// Ready-made commander profiles, so a player can pick a personality instead of writing one.
// Use one in a match file ("preset": "flanker") or from the command line (--a-preset flanker).
// A prompt written alongside a preset is added after it, so players can tweak a preset.

import type { CommanderConfig } from "./commanders.ts";

export const PRESETS = {
  reckless: {
    summary: "Attacks early and keeps attacking.",
    mockStyle: "rusher",
    prompt:
      "You are a reckless, impatient commander. Build a barracks as soon as you can afford one and send every soldier at the enemy the moment it is trained. Trade units freely. You would rather lose fast than win slow.",
  },
  cautious: {
    summary: "Guards the HQ and wins on score.",
    mockStyle: "economist",
    prompt:
      "You are a cautious commander. Keep at least two soldiers within 2 tiles of your HQ at all times. Never attack unless you outnumber the enemy units you can see. If the match reaches the turn limit, winning on score is fine.",
  },
  economist: {
    summary: "Builds a big economy, then one big push.",
    mockStyle: "economist",
    prompt:
      "You are an economist. Grow to five workers and take the center ore before anything else. Save ore, build two barracks, and attack only once you have five or more soldiers, all together.",
  },
  flanker: {
    summary: "Raids workers from the side instead of hitting the front.",
    mockStyle: "rusher",
    prompt:
      "You are a flanker. Avoid the center. Send small groups of soldiers along the edges of the map to kill enemy workers and their ore income. Only hit the HQ once their workers are gone.",
  },
} as const satisfies Record<string, { summary: string; mockStyle: NonNullable<CommanderConfig["style"]>; prompt: string }>;

export type PresetName = keyof typeof PRESETS;

/** Returns the config with the preset's prompt (and, for the scripted bot, its style) filled in. */
export function applyPreset(cfg: CommanderConfig): CommanderConfig {
  if (!cfg.preset) return { ...cfg, prompt: cfg.prompt ?? "" };
  const preset = PRESETS[cfg.preset];
  if (!preset) throw new Error(`Unknown preset "${cfg.preset}". Pick one of: ${Object.keys(PRESETS).join(", ")}`);
  const extra = cfg.prompt?.trim();
  return {
    ...cfg,
    prompt: extra ? `${preset.prompt}\n\nAlso from your player: ${extra}` : preset.prompt,
    // The scripted bot can't read prompts, so a preset picks its closest scripted style.
    style: cfg.style ?? preset.mockStyle,
  };
}
