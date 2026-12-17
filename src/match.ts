// Runs one match between two commanders and writes a replay file.
// Usage: npm run match -- [config.json] [--a-model X] [--b-model Y] [--a-preset P] [--b-preset P] [--turns N] [--delay MS] [--quiet]
// While a match runs, type "A hold the center" (or "B ...") and press Enter to send an order.
// It reaches that commander on its next turn and costs a command point.

import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { createInterface } from "node:readline";
import { RULES, type PlayerId } from "./rules.ts";
import { newGame, startTurn, applyAction, decideOnTime, snapshot, score, type GameState } from "./sim.ts";
import { buildView, renderObservation, renderMap } from "./observe.ts";
import { makeCommander, type CommanderConfig, type TurnRecord } from "./commanders.ts";
import { toAction } from "./tools.ts";
import { CostTally, formatUsd } from "./pricing.ts";
import { applyPreset, PRESETS, type PresetName } from "./presets.ts";

export interface MatchConfig {
  title?: string;
  maxTurns?: number;
  commanders: Record<PlayerId, CommanderConfig>;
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
  /** Called after every turn with the replay so far (the CLI writes it to replays/live.json for the viewer). */
  onFrame?: (replay: Replay) => void;
  /** Orders typed in while the match runs. Each is delivered on that player's next turn, if they have a command point. */
  pendingOrders?: { player: PlayerId; text: string }[];
  /** Pause after each turn, so a fast scripted match can be watched live. */
  delayMs?: number;
}

export type Replay = Awaited<ReturnType<typeof runMatch>>;

export async function runMatch(cfg: MatchConfig, opts: MatchOptions = {}) {
  const say = (s: string) => !opts.quiet && console.log(s);
  const maxTurns = cfg.maxTurns ?? RULES.maxTurns;
  const s: GameState = newGame();
  const players = { A: applyPreset(cfg.commanders.A), B: applyPreset(cfg.commanders.B) };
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
    finished: false,
    winner: s.winner as GameState["winner"],
    winReason: s.winReason as GameState["winReason"],
    usage: { A: usage.A.toJSON(), B: usage.B.toJSON() },
    frames,
  };

  say(`\n=== ${cfg.title ?? "Match"} ===`);
  say(`A: ${commanders.A.label}\nB: ${commanders.B.label}\n`);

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
      const observation = renderObservation(s, view);
      const record = await commanders[p].takeTurn({
        observation,
        view,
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

  replay.finished = true;
  replay.winner = s.winner;
  replay.winReason = s.winReason;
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
  for (const p of ["A", "B"] as const) {
    const preset = arg(`--${p.toLowerCase()}-preset`);
    if (!preset) continue;
    if (!(preset in PRESETS)) {
      console.error(`Unknown preset "${preset}". Pick one of: ${Object.keys(PRESETS).join(", ")}`);
      process.exit(1);
    }
    cfg.commanders[p].preset = preset as PresetName;
  }

  // The viewer polls replays/live.json while a match runs. Write it atomically so it never reads half a file.
  mkdirSync("replays", { recursive: true });
  const writeLive = (r: Replay) => {
    writeFileSync("replays/live.json.tmp", JSON.stringify(r));
    renameSync("replays/live.json.tmp", "replays/live.json");
  };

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
