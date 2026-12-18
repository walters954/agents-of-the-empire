// Commander cards: one JSON file per commander, so people can share theirs and play them against each other.
// A card is a CommanderConfig plus a little about who made it. See docs/bring-your-own-commander.md.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { CommanderConfig } from "./commanders.ts";

export interface CommanderCard extends CommanderConfig {
  author?: string;
  description?: string;
}

const BACKENDS = ["cpu", "mock", "anthropic", "compatible", "gateway", "claude-cli", "codex-cli", "agent"];

/** Reads and checks a card. An agent's command runs in the card's own folder. */
export function loadCard(path: string): CommanderCard {
  let card: CommanderCard;
  try {
    card = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`Can't read commander card ${path}: ${(e as Error).message}`);
  }
  const problems: string[] = [];
  if (!card.name || typeof card.name !== "string") problems.push(`"name" is required`);
  if (!BACKENDS.includes(card.backend)) problems.push(`"backend" must be one of ${BACKENDS.join(", ")}`);
  if (card.backend === "agent" && (!Array.isArray(card.command) || !card.command.length)) problems.push(`an agent card needs "command", e.g. ["node", "agent.mjs"]`);
  if (["anthropic", "compatible", "gateway", "claude-cli", "codex-cli"].includes(card.backend) && !card.prompt && !card.preset) problems.push(`an AI card needs a "prompt" (or a "preset")`);
  if (problems.length) throw new Error(`Commander card ${path}: ${problems.join("; ")}`);
  card.prompt ??= "";
  if (card.backend === "agent") card.cwd = resolve(dirname(path), card.cwd ?? ".");
  return card;
}

/** Every card (*.json) in a folder and its subfolders. */
export function findCards(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...findCards(p));
    else if (name.endsWith(".json")) out.push(p);
  }
  return out;
}
