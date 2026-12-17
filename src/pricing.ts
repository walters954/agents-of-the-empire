// Cost tracking. Each turn's usage gets a dollar figure when we can get one:
// - "reported": the backend told us (Claude Code's --output-format json gives total_cost_usd).
// - "estimated": tokens x the price table below.
// - no cost: the model has no price here. We show tokens and "n/a" instead of guessing.
//
// CLI turns run on your subscription, so their figure is what the same tokens would
// cost at API list price, not what you were billed. It's still the number to watch:
// it's what a match will cost once other people play through an API key or AI Gateway.
//
// Prices are USD per 1M tokens, Anthropic first-party list prices as of 2026-11.
// cacheWrite is the 5-minute cache write (1.25x input). Add or override models
// without editing code: put the same shape in pricing.local.json (gitignored) or
// point PRICING_FILE at a file, e.g. { "gpt-6.1-sol": { "input": 1, "output": 8, "cacheRead": 0.1 } }.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Price {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface Usage {
  /** Uncached input tokens. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite?: number;
  /** Reasoning tokens, where the backend reports them separately (already counted in output). */
  reasoning?: number;
  costUsd?: number;
  costSource?: "reported" | "estimated";
  /** The model the cost was worked out for. */
  model?: string;
}

const BUILT_IN: Record<string, Price> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  // OpenAI / Codex models: no verified prices yet. Add them in pricing.local.json.
};

/** Short names the CLIs and AI Gateway use, mapped to the table's ids. */
const ALIASES: Record<string, string> = {
  fable: "claude-fable-5-2",
  opus: "claude-opus-5-5",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
};

let table: Record<string, Price> | undefined;
function prices(): Record<string, Price> {
  if (table) return table;
  table = { ...BUILT_IN };
  for (const file of [process.env.PRICING_FILE, "pricing.local.json"]) {
    if (!file || !existsSync(file)) continue;
    try {
      Object.assign(table, JSON.parse(readFileSync(file, "utf8")));
    } catch (err) {
      console.warn(`pricing: couldn't read ${file} (${err instanceof Error ? err.message : err}), using built-in prices`);
    }
  }
  return table;
}

/** "anthropic/claude-sonnet-5.5" -> "claude-sonnet-5-5", "sonnet" -> "claude-sonnet-5-5". */
export function normalizeModel(model: string): string {
  let m = model.trim().toLowerCase();
  if (m.includes("/")) m = m.slice(m.lastIndexOf("/") + 1);
  m = m.replace(/\[.*\]$/, ""); // e.g. "[1m]" context suffixes
  if (m.startsWith("claude-")) m = m.replace(/(\d)\.(\d)/g, "$1-$2");
  return ALIASES[m] ?? m;
}

export function priceFor(model: string | undefined): Price | undefined {
  if (!model) return undefined;
  const t = prices();
  return t[model] ?? t[normalizeModel(model)];
}

/** Dollar estimate from tokens, or undefined when the model has no price. */
export function estimateCost(model: string | undefined, u: Usage): number | undefined {
  const p = priceFor(model);
  if (!p) return undefined;
  const perTok = (rate: number | undefined, n: number | undefined) => ((rate ?? 0) * (n ?? 0)) / 1_000_000;
  return perTok(p.input, u.input) + perTok(p.output, u.output) + perTok(p.cacheRead ?? p.input, u.cacheRead) + perTok(p.cacheWrite ?? p.input, u.cacheWrite);
}

/** Fill costUsd/costSource on a usage record from the price table, unless the backend already reported a cost. */
export function withCost(model: string | undefined, u: Usage): Usage {
  if (u.costUsd !== undefined) return u;
  const cost = estimateCost(model, u);
  return cost === undefined ? { ...u, model } : { ...u, model, costUsd: cost, costSource: "estimated" };
}

/** Codex's model when the match config leaves it out: the `model = "..."` line in ~/.codex/config.toml. */
export function codexDefaultModel(): string | undefined {
  const file = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "config.toml");
  if (!existsSync(file)) return undefined;
  // Top-level keys only: stop at the first [section].
  const top = readFileSync(file, "utf8").split(/^\[/m)[0];
  return top.match(/^\s*model\s*=\s*"([^"]+)"/m)?.[1];
}

export function formatUsd(n: number | undefined): string {
  if (n === undefined) return "n/a";
  if (n === 0) return "$0";
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

/** Running total for one side of a match. */
export class CostTally {
  input = 0;
  output = 0;
  cacheRead = 0;
  cacheWrite = 0;
  reasoning = 0;
  costUsd = 0;
  turns = 0;
  pricedTurns = 0;
  reported = 0;
  estimated = 0;

  add(u: Usage) {
    this.turns++;
    this.input += u.input;
    this.output += u.output;
    this.cacheRead += u.cacheRead;
    this.cacheWrite += u.cacheWrite ?? 0;
    this.reasoning += u.reasoning ?? 0;
    if (u.costUsd !== undefined) {
      this.pricedTurns++;
      this.costUsd += u.costUsd;
      if (u.costSource === "reported") this.reported++;
      else this.estimated++;
    }
  }

  /** "$0.42 (reported)", "$0.42 (estimated, 3 of 20 turns unpriced)", or "n/a (no price for gpt-x)". */
  summary(model?: string): string {
    if (this.turns === 0) return "no model calls";
    if (this.pricedTurns === 0) return `n/a (no price for ${model ?? "this model"}; add it to pricing.local.json)`;
    const source = this.reported && this.estimated ? "reported + estimated" : this.reported ? "reported" : "estimated";
    const missing = this.turns - this.pricedTurns;
    return `${formatUsd(this.costUsd)} (${source}${missing ? `, ${missing} of ${this.turns} turns unpriced` : ""})`;
  }

  tokens(): string {
    const parts = [`in ${this.input}`, `out ${this.output}`, `cache read ${this.cacheRead}`];
    if (this.cacheWrite) parts.push(`cache write ${this.cacheWrite}`);
    if (this.reasoning) parts.push(`reasoning ${this.reasoning}`);
    return parts.join(", ");
  }

  toJSON() {
    const { input, output, cacheRead, cacheWrite, reasoning, turns, pricedTurns } = this;
    return { input, output, cacheRead, cacheWrite, reasoning, turns, pricedTurns, costUsd: this.pricedTurns ? this.costUsd : null };
  }
}
