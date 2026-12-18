// Runs one match between two commanders and writes a replay file.
// Usage: npm run match -- [config.json] [--a-model X] [--b-model Y] [--a-preset P] [--b-preset P] [--turns N] [--delay MS] [--quiet]
// While a match runs, type "A hold the center" (or "B ...") and press Enter to send an order.
// It reaches that commander on its next turn and costs a command point.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { liveWriter } from "./live.ts";
import { createInterface } from "node:readline";
import { RULES, type PlayerId } from "./rules.ts";
import { newGame, startTurn, applyAction, decideOnTime, snapshot, score, type GameState } from "./sim.ts";
import { buildView, renderObservation, renderMap } from "./observe.ts";
import { makeCommander, type CommanderConfig, type TurnRecord } from "./commanders.ts";
import { loadCard } from "./cards.ts";
import { toAction } from "./tools.ts";
import { CostTally, formatUsd } from "./pricing.ts";
import { applyPreset, PRESETS, type PresetName } from "./presets.ts";
import { CPU_LEVELS, type CpuLevel } from "./cpu.ts";

export interface MatchConfig {
  title?: string;
  maxTurns?: number;
  commanders: Record<PlayerId, CommanderConfig>;
  /** Varies the computer players' small choices between games. Same seed, same match. */
  seed?: number;
  /** Mid-match orders from the human players. Each costs command points. */
  orders?: { turn: number; player: PlayerId; text: string }[];
}

export interface Frame {
  turn: number;
  player: PlayerId;
  observation: string;
  record: TurnRecord;
  state: ReturnType<typeof snapshot>;
}

export interface MatchOptions {
  quiet?: boolean;
  clientOptions?: Parameters<typeof makeCommander>[1];
  /** Called after every turn with the replay so far (the CLI writes it to replays/live/ for the viewer). */
  onFrame?: (replay: Replay) => void;
  /** Orders typed in while the match runs. Each is delivered on that player's next turn, if they have a command point. */
  pendingOrders?: { player: PlayerId; text: string }[];
  /** Pause after each turn, so a fast scripted match can be watched live. */
  delayMs?: number;
}

export type Replay = Awaited<ReturnType<typeof runMatch>>;

/** "AI", "Computer" or "Agent", for a seat type. */
export const kindLabel = (t: string) => (t === "ai" ? "AI" : t === "agent" ? "Agent" : "Computer");

/** Who is playing a seat, in plain words: an AI (which model, through what) or the computer (which level). */
export function describeSeat(cfg: CommanderConfig): { type: "ai" | "computer" | "agent"; text: string } {
  switch (cfg.backend) {
    case "cpu":
      return { type: "computer", text: `${CPU_LEVELS[cfg.level ?? "medium"].title} (rule-based)` };
    case "mock":
      return { type: "computer", text: `Test bot (${cfg.style ?? "economist"})` };
    case "claude-cli":
      return { type: "ai", text: `Claude Code${cfg.model ? ` (${cfg.model})` : ""}` };
    case "codex-cli":
      return { type: "ai", text: `Codex${cfg.model ? ` (${cfg.model})` : ""}` };
    case "compatible":
      return { type: "ai", text: `Compatible API (${cfg.model || process.env.COMMANDER_MODEL || "personal model"})` };
    case "anthropic":
      return { type: "ai", text: `Anthropic API (${cfg.model ?? "claude-sonnet-5-5"})` };
    case "gateway":
      return { type: "ai", text: `AI Gateway (${cfg.model ?? "anthropic/claude-sonnet-5.5"})` };
    case "agent":
      return { type: "agent", text: `Own agent (${(cfg.command ?? []).join(" ")})` };
  }
}

export async function runMatch(cfg: MatchConfig, opts: MatchOptions = {}) {
  const say = (s: string) => !opts.quiet && console.log(s);
  const maxTurns = cfg.maxTurns ?? RULES.maxTurns;
  const s: GameState = newGame();
  const seat = (p: PlayerId) => ({ ...applyPreset(cfg.commanders[p]), seed: (cfg.seed ?? 0) * 2 + (p === "A" ? 0 : 1) });
  const players = { A: seat("A"), B: seat("B") };
  const seats = { A: describeSeat(players.A), B: describeSeat(players.B) };
  const commanders = { A: makeCommander(players.A, opts.clientOptions), B: makeCommander(players.B, opts.clientOptions) };
  const lastSeen: Record<PlayerId, number> = { A: 0, B: 0 };
  const frames: Frame[] = [];
  const usage = { A: new CostTally(), B: new CostTally() };
  const replay = {
    title: cfg.title ?? "Match",
    createdAt: new Date().toISOString(),
    rules: RULES,
    commanders: { A: commanders.A.label, B: commanders.B.label },
    prompts: { A: players.A.prompt, B: players.B.prompt },
    presets: { A: players.A.preset ?? null, B: players.B.preset ?? null },
    seats,
    seed: cfg.seed ?? 0,
    maxTurns,
    scores: null as { A: number; B: number } | null,
    rounds: 0,
    finished: false,
    winner: s.winner as GameState["winner"],
    winReason: s.winReason as GameState["winReason"],
    usage: { A: usage.A.toJSON(), B: usage.B.toJSON() },
    frames,
  };

  say(`\n=== ${cfg.title ?? "Match"} ===`);
  const who = (p: PlayerId) => `${kindLabel(seats[p].type)}, ${seats[p].text}`;
  say(`A: ${commanders.A.label} (${who("A")})\nB: ${commanders.B.label} (${who("B")})\n`);

  for (; s.turn <= maxTurns && !s.winner; s.turn++) {
    // Alternate who goes first each round so neither side always moves first.
    const order: PlayerId[] = s.turn % 2 === 1 ? ["A", "B"] : ["B", "A"];
    for (const p of order) {
      if (s.winner) break;
      startTurn(s, p);

      // Deliver human orders that are due, paying command points.
      const orders: string[] = [];
      for (const o of (cfg.orders ?? []).filter((o) => o.player === p && o.turn === s.turn)) {
        if (s.players[p].cp >= RULES.cpPerOrder) {
          s.players[p].cp -= RULES.cpPerOrder;
          orders.push(o.text);
        } else say(`  (order for ${p} dropped: not enough command points) "${o.text}"`);
      }
      const typed = opts.pendingOrders ?? [];
      for (let k = 0; k < typed.length; ) {
        if (typed[k].player !== p) {
          k++;
          continue;
        }
        const [o] = typed.splice(k, 1);
        if (s.players[p].cp >= RULES.cpPerOrder) {
          s.players[p].cp -= RULES.cpPerOrder;
          orders.push(o.text);
        } else say(`  (order for ${p} dropped: not enough command points) "${o.text}"`);
      }

      if (players[p].backend.endsWith("-cli")) say(`... round ${s.turn}, ${p} (${commanders[p].label}) is thinking`);
      const view = buildView(s, p, lastSeen[p], orders);
      lastSeen[p] = s.events.length;
      const observation = renderObservation(s, view, maxTurns);
      const record = await commanders[p].takeTurn({
        observation,
        view,
        maxTurns,
        walls: s.walls,
        act: (tool, input) => {
          const a = toAction(tool, input);
          if (!a) return `error: unknown tool ${tool}`;
          if (a.type === "end_turn") return "ok: turn ended";
          if (a.type === "set_plan") {
            s.players[p].plan = a.plan;
            return "ok: plan saved";
          }
          return applyAction(s, p, a);
        },
      });
      if (record.usage) usage[p].add(record.usage);
      frames.push({ turn: s.turn, player: p, observation, record, state: snapshot(s) });

      const cost = record.usage ? ` · ${formatUsd(record.usage.costUsd)}${record.usage.costSource === "estimated" ? " est" : ""} (total ${formatUsd(usage[p].pricedTurns ? usage[p].costUsd : undefined)})` : "";
      say(`--- Turn ${s.turn} · ${p} (${commanders[p].label}) · ore ${s.players[p].ore} · cp ${s.players[p].cp}${cost}`);
      if (orders.length) say(`  ORDERS: ${orders.map((o) => `"${o}"`).join(", ")}`);
      for (const t of record.thoughts) say(`  💭 ${t.replace(/\n+/g, " ").slice(0, 400)}`);
      for (const a of record.actions) if (a.tool !== "end_turn") say(`  > ${a.tool}(${JSON.stringify(a.input)}) -> ${a.result}`);
      if (record.error) say(`  !! ${record.error}`);

      replay.usage = { A: usage.A.toJSON(), B: usage.B.toJSON() };
      opts.onFrame?.(replay);
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    }
  }
  s.turn = Math.min(s.turn, maxTurns);
  decideOnTime(s);

  say(`\nFinal board (no fog, uppercase = A, lowercase = B):\n${renderMap(s, "A", true)}`);
  say(`\nResult: ${s.winner === "draw" ? "draw" : `${s.winner} wins`} (${s.winReason}). Score A ${score(s, "A")} / B ${score(s, "B")}`);
  if (usage.A.turns + usage.B.turns > 0) {
    say(`\nCost (API list price; CLI turns on a subscription aren't billed this):`);
    for (const p of ["A", "B"] as const) {
      if (!usage[p].turns) continue;
      say(`  ${p} ${commanders[p].label}: ${usage[p].summary(commanders[p].label)} · ${usage[p].tokens()}`);
    }
    if (usage.A.pricedTurns && usage.B.pricedTurns) say(`  Match total: ${formatUsd(usage.A.costUsd + usage.B.costUsd)}`);
  }

  for (const p of ["A", "B"] as const) commanders[p].close?.({ winner: s.winner ?? "draw", reason: s.winReason ?? "" });
  replay.finished = true;
  replay.winner = s.winner;
  replay.winReason = s.winReason;
  replay.scores = { A: score(s, "A"), B: score(s, "B") };
  replay.rounds = s.turn;
  replay.usage = { A: usage.A.toJSON(), B: usage.B.toJSON() };
  opts.onFrame?.(replay);
  return replay;
}

// --- CLI ---------------------------------------------------------------------

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv.slice(2).find((a, i, all) => a.endsWith(".json") && !all[i - 1]?.startsWith("--")) ?? "matches/mock-vs-mock.json";
  const cfg: MatchConfig = JSON.parse(readFileSync(file, "utf8"));
  if (arg("--a-model")) cfg.commanders.A.model = arg("--a-model");
  if (arg("--b-model")) cfg.commanders.B.model = arg("--b-model");
  if (arg("--a-backend")) cfg.commanders.A.backend = arg("--a-backend") as CommanderConfig["backend"];
  if (arg("--b-backend")) cfg.commanders.B.backend = arg("--b-backend") as CommanderConfig["backend"];
  if (arg("--turns")) cfg.maxTurns = Number(arg("--turns"));
  if (arg("--seed")) cfg.seed = Number(arg("--seed"));
  for (const p of ["A", "B"] as const) {
    const level = arg(`--${p.toLowerCase()}-cpu`);
    if (!level) continue;
    if (!(level in CPU_LEVELS)) {
      console.error(`Unknown computer level "${level}". Pick one of: ${Object.keys(CPU_LEVELS).join(", ")}`);
      process.exit(1);
    }
    cfg.commanders[p] = { ...cfg.commanders[p], backend: "cpu", level: level as CpuLevel, name: `${CPU_LEVELS[level as CpuLevel].title} computer` };
    cfg.title = `${cfg.commanders.A.name} vs ${cfg.commanders.B.name}`; // the file's title may name the old opponent
  }
  for (const p of ["A", "B"] as const) {
    const card = arg(`--${p.toLowerCase()}-card`);
    if (!card) continue;
    try {
      cfg.commanders[p] = loadCard(card);
    } catch (e) {
      console.error((e as Error).message);
      process.exit(1);
    }
    cfg.title = `${cfg.commanders.A.name} vs ${cfg.commanders.B.name}`;
  }
  for (const p of ["A", "B"] as const) {
    const preset = arg(`--${p.toLowerCase()}-preset`);
    if (!preset) continue;
    if (!(preset in PRESETS)) {
      console.error(`Unknown preset "${preset}". Pick one of: ${Object.keys(PRESETS).join(", ")}`);
      process.exit(1);
    }
    cfg.commanders[p].preset = preset as PresetName;
  }

  // The viewer lists and follows replays/live/*.json while matches run.
  mkdirSync("replays", { recursive: true });
  const live = liveWriter(cfg.title ?? "match");
  const writeLive = (r: Replay) => live.write(r);
  process.on("SIGINT", () => {
    live.discard();
    process.exit(130);
  });

  // Orders from the terminal: "A hold the center" or "B: attack now".
  const pendingOrders: { player: PlayerId; text: string }[] = [];
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const m = line.trim().match(/^([abAB])\s*[:>-]?\s+(.+)$/);
    if (!m) return console.log('  (order not understood: start with A or B, e.g. "A hold the center")');
    const player = m[1].toUpperCase() as PlayerId;
    pendingOrders.push({ player, text: m[2].slice(0, 200) });
    console.log(`  (order queued for ${player}: "${m[2]}". It costs 1 command point on ${player}'s next turn.)`);
  });
  if (process.stdin.isTTY) console.log('Send an order any time: type "A <order>" or "B <order>" and press Enter.');

  const replay = await runMatch(cfg, {
    quiet: process.argv.includes("--quiet"),
    onFrame: writeLive,
    pendingOrders,
    delayMs: Number(arg("--delay") ?? 0),
  });
  rl.close();
  const stamp = replay.createdAt.replace(/[:.]/g, "-");
  writeFileSync(`replays/${stamp}.json`, JSON.stringify(replay, null, 1));
  writeFileSync("replays/latest.json", JSON.stringify(replay, null, 1));
  console.log(`\nReplay saved: replays/${stamp}.json (and replays/latest.json). Watch it with: npm run view`);
}
