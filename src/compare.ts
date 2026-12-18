// Compare commanders: a round robin where every entrant plays every other one, seats swapped each game.
// Use it to rank the computer levels against each other, or to see how an AI commander does against them.
//
//   npm run compare -- cpu:easy cpu:medium cpu:hard --games 6
//   npm run compare -- cpu:hard claude-cli:sonnet --games 2 --confirm
//
// Entrants:
//   cpu:easy | cpu:medium | cpu:hard       rule-based computer players (free)
//   mock:rusher | mock:economist           the original test bots (free)
//   claude-cli[:model][@preset]            Claude Code on your plan
//   codex-cli[:model][@preset]             Codex on your plan
//   anthropic[:model][@preset]             Anthropic API (billed)
//   gateway[:model][@preset]               Vercel AI Gateway (billed)
//
// Matches with an AI entrant use model calls (your plan's usage or real money), so they only run with --confirm.
// Other options: --turns N (rounds per match, default 40), --save-replays (writes each match to replays/),
// --delay MS (pause after each turn, to watch games in the viewer), --no-live (don't list games in the viewer).

import { mkdirSync, writeFileSync } from "node:fs";
import { runMatch, describeSeat, type MatchConfig, kindLabel } from "./match.ts";
import { CPU_LEVELS, type CpuLevel } from "./cpu.ts";
import { PRESETS, type PresetName } from "./presets.ts";
import { loadCard, findCards } from "./cards.ts";
import { formatUsd } from "./pricing.ts";
import { liveWriter } from "./live.ts";
import type { CommanderConfig } from "./commanders.ts";
import type { PlayerId } from "./rules.ts";

const DEFAULT_AI_PROMPT =
  "Balanced and adaptable. Grow to four workers, build a barracks, then push the enemy HQ with soldiers once you have three. Protect your workers.";

/** "claude-cli:sonnet@flanker" -> a commander config. */
export function parseEntrant(spec: string): CommanderConfig {
  // A commander card file: commanders/my-commander.json
  if (spec.endsWith(".json")) return loadCard(spec);
  const [main, preset] = spec.split("@");
  const [backend, ...rest] = main.split(":");
  const model = rest.join(":") || undefined;
  if (preset && !(preset in PRESETS)) throw new Error(`Unknown preset "${preset}" in ${spec}. Pick one of: ${Object.keys(PRESETS).join(", ")}`);
  switch (backend) {
    case "cpu": {
      const level = (model ?? "medium") as CpuLevel;
      if (!(level in CPU_LEVELS)) throw new Error(`Unknown computer level in ${spec}. Pick cpu:easy, cpu:medium or cpu:hard.`);
      return { name: spec, backend: "cpu", level, prompt: "" };
    }
    case "mock":
      return { name: spec, backend: "mock", style: model === "rusher" ? "rusher" : "economist", prompt: "" };
    case "claude-cli":
    case "codex-cli":
    case "anthropic":
    case "compatible":
    case "gateway":
      return { name: spec, backend, model, preset: preset as PresetName | undefined, prompt: preset ? "" : DEFAULT_AI_PROMPT };
    default:
      throw new Error(`Unknown entrant "${spec}". Start it with cpu, mock, claude-cli, codex-cli, compatible, anthropic or gateway, or give a commander card (.json).`);
  }
}

export interface Standing {
  entrant: string;
  kind: "ai" | "computer" | "agent";
  played: number;
  wins: number;
  losses: number;
  draws: number;
  hqKills: number;
  scoreDiff: number;
  costUsd: number | null;
}

export interface GameResult {
  a: string;
  b: string;
  seed: number;
  winner: string | "draw";
  reason: string;
  scores: { A: number; B: number };
  rounds: number;
}

export async function compare(specs: string[], opts: { games: number; turns?: number; onGame?: (g: GameResult, n: number, total: number) => void; saveReplay?: (r: Awaited<ReturnType<typeof runMatch>>) => void; live?: boolean; delayMs?: number }) {
  const entrants = specs.map(parseEntrant);
  const table = new Map<string, Standing>(
    entrants.map((e) => [e.name, { entrant: e.name, kind: describeSeat(e).type, played: 0, wins: 0, losses: 0, draws: 0, hqKills: 0, scoreDiff: 0, costUsd: null }]),
  );
  const headToHead: Record<string, Record<string, { w: number; l: number; d: number }>> = {};
  const games: GameResult[] = [];
  const total = (entrants.length * (entrants.length - 1)) / 2 * opts.games;

  for (let i = 0; i < entrants.length; i++) {
    for (let j = i + 1; j < entrants.length; j++) {
      for (let g = 0; g < opts.games; g++) {
        // Swap seats every game, since A and B start from mirrored corners but move first on alternate rounds.
        const [A, B] = g % 2 === 0 ? [entrants[i], entrants[j]] : [entrants[j], entrants[i]];
        const seed = i * 1000 + j * 100 + g;
        const cfg: MatchConfig = { title: `${A.name} vs ${B.name} (seed ${seed})`, maxTurns: opts.turns, seed, commanders: { A, B } };
        // Each game shows up in the viewer's "Now playing" list while it runs.
        const n = games.length + 1;
        cfg.title = `Compare game ${n} of ${total}: ${A.name} vs ${B.name}`;
        const live = opts.live ? liveWriter(cfg.title) : null;
        const r = await runMatch(cfg, { quiet: true, onFrame: live ? (rep) => live.write(rep) : undefined, delayMs: opts.delayMs });
        opts.saveReplay?.(r);
        const names: Record<PlayerId, string> = { A: A.name, B: B.name };
        const result: GameResult = {
          a: A.name,
          b: B.name,
          seed,
          winner: r.winner === "draw" || !r.winner ? "draw" : names[r.winner],
          reason: r.winReason ?? "",
          scores: r.scores!,
          rounds: r.rounds,
        };
        games.push(result);
        for (const p of ["A", "B"] as const) {
          const me = table.get(names[p])!;
          const other = p === "A" ? "B" : "A";
          me.played++;
          me.scoreDiff += r.scores![p] - r.scores![other];
          const cost = r.usage[p].costUsd;
          if (cost !== null) me.costUsd = (me.costUsd ?? 0) + cost;
          const h = ((headToHead[names[p]] ??= {})[names[other]] ??= { w: 0, l: 0, d: 0 });
          if (r.winner === "draw") {
            me.draws++;
            h.d++;
          } else if (r.winner === p) {
            me.wins++;
            h.w++;
            if (r.winReason?.includes("destroyed")) me.hqKills++;
          } else {
            me.losses++;
            h.l++;
          }
        }
        opts.onGame?.(result, games.length, total);
      }
    }
  }

  const standings = [...table.values()].sort((a, b) => b.wins + b.draws / 2 - (a.wins + a.draws / 2) || b.scoreDiff - a.scoreDiff);
  return { standings, headToHead, games };
}

export function renderStandings(standings: Standing[], headToHead: Record<string, Record<string, { w: number; l: number; d: number }>>) {
  const pad = (s: string, n: number) => s.padEnd(n);
  const w = Math.max(10, ...standings.map((s) => s.entrant.length)) + 2;
  const lines = [
    `${pad("Entrant", w)}${pad("Type", 10)}${pad("Played", 8)}${pad("W-L-D", 10)}${pad("Win %", 8)}${pad("HQ kills", 10)}${pad("Avg margin", 12)}Cost`,
  ];
  for (const s of standings) {
    const pct = s.played ? Math.round(((s.wins + s.draws / 2) / s.played) * 100) : 0;
    const margin = s.played ? (s.scoreDiff / s.played).toFixed(0) : "0";
    lines.push(
      `${pad(s.entrant, w)}${pad(kindLabel(s.kind), 10)}${pad(String(s.played), 8)}${pad(`${s.wins}-${s.losses}-${s.draws}`, 10)}${pad(`${pct}%`, 8)}${pad(String(s.hqKills), 10)}${pad((Number(margin) > 0 ? "+" : "") + margin, 12)}${s.kind === "ai" ? formatUsd(s.costUsd ?? undefined) : "free"}`,
    );
  }
  lines.push("", "Head to head (row's wins-losses-draws against the column):");
  const names = standings.map((s) => s.entrant);
  lines.push(pad("", w) + names.map((n) => pad(n, w)).join(""));
  for (const r of names) {
    lines.push(pad(r, w) + names.map((c) => pad(r === c ? "-" : (() => { const h = headToHead[r]?.[c]; return h ? `${h.w}-${h.l}-${h.d}` : ""; })(), w)).join(""));
  }
  return lines.join("\n");
}

// --- CLI ---------------------------------------------------------------------

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const flagsWithValue = new Set(["--games", "--turns", "--delay", "--cards"]);
  const specs = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !flagsWithValue.has(all[i - 1]));
  // --cards <folder>: enter every commander card in it. Cards that call a model join only with --confirm.
  if (arg("--cards")) {
    for (const file of findCards(arg("--cards")!)) {
      let card;
      try { card = loadCard(file); } catch (err) { console.error(`Skipping ${file}: ${(err as Error).message}`); continue; }
      if (describeSeat(card).type === "ai" && !process.argv.includes("--confirm")) { console.log(`Skipping ${card.name} (${file}): it calls a model. Add --confirm to include it.`); continue; }
      specs.push(file);
    }
  }
  const games = Number(arg("--games") ?? 4);
  const turns = arg("--turns") ? Number(arg("--turns")) : undefined;
  if (specs.length < 2) {
    console.error("Give at least two entrants, e.g.: npm run compare -- cpu:easy cpu:medium cpu:hard");
    process.exit(1);
  }
  let entrants: CommanderConfig[];
  try {
    entrants = specs.map(parseEntrant);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }

  // Model matches cost plan usage or money: say what would run and stop, unless --confirm.
  const ai = entrants.filter((e) => describeSeat(e).type === "ai");
  if (ai.length && !process.argv.includes("--confirm")) {
    const pairs = (entrants.length * (entrants.length - 1)) / 2;
    const computers = entrants.length - ai.length;
    const aiMatches = (pairs - (computers * (computers - 1)) / 2) * games;
    console.log(`This comparison includes AI entrants (${ai.map((e) => e.name).join(", ")}).`);
    console.log(`It would play ${pairs * games} matches, ${aiMatches} of them with an AI seat, each up to ${turns ?? 40} rounds and one model call per AI turn.`);
    console.log("That uses your plan's usage (CLI backends) or real money (API backends). Add --confirm to run it.");
    process.exit(2);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  if (process.argv.includes("--save-replays")) mkdirSync("replays", { recursive: true });
  let n = 0;
  const out = await compare(specs, {
    games,
    turns,
    live: !process.argv.includes("--no-live"),
    delayMs: Number(arg("--delay") ?? 0),
    onGame: (g, k, total) =>
      console.log(`[${k}/${total}] ${g.a} vs ${g.b}: ${g.winner === "draw" ? "draw" : `${g.winner} wins`} (${g.reason}), score ${g.scores.A}-${g.scores.B}`),
    saveReplay: process.argv.includes("--save-replays")
      ? (r) => writeFileSync(`replays/compare-${stamp}-${String(++n).padStart(2, "0")}.json`, JSON.stringify(r, null, 1))
      : undefined,
  });

  console.log(`\n${renderStandings(out.standings, out.headToHead)}`);
  mkdirSync("results", { recursive: true });
  writeFileSync(`results/compare-${stamp}.json`, JSON.stringify({ createdAt: new Date().toISOString(), entrants: specs, gamesPerPair: games, turns: turns ?? 40, standings: out.standings, headToHead: out.headToHead, matches: out.games }, null, 1));
  console.log(`\nSaved: results/compare-${stamp}.json${n ? `, and ${n} replays in replays/` : ""}`);
}
