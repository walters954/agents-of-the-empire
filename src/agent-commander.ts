// Bring your own agent: any program, in any language, plays a side by talking JSON lines over stdin/stdout.
// The protocol is documented in docs/bring-your-own-commander.md. One process runs for the whole match.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type { Commander, CommanderConfig, TurnContext, TurnRecord } from "./commanders.ts";
import { RULES, MAP } from "./rules.ts";
import { TOOLS } from "./tools.ts";

export const PROTOCOL_VERSION = 1;
/** Most actions an agent can take in one turn, so a stuck loop can't stall the match. */
export const MAX_ACTIONS_PER_TURN = 60;

type FromAgent =
  | { type: "act"; tool: string; input?: Record<string, unknown> }
  | { type: "say"; text: string }
  | { type: "end" };

export class AgentCommander implements Commander {
  label: string;
  private child: ChildProcessWithoutNullStreams | null = null;
  private lines: string[] = [];
  private waiter: ((line: string | null) => void) | null = null;
  private exited = false;
  private stderr = "";
  private helloSent = false;

  constructor(private cfg: CommanderConfig) {
    if (!cfg.command?.length) throw new Error(`${cfg.name}: an agent commander needs "command", e.g. ["node", "my-agent.mjs"]`);
    this.label = `${cfg.name} [agent]`;
  }

  private start(player: string) {
    const [cmd, ...args] = this.cfg.command!;
    const child = spawn(cmd, args, { cwd: this.cfg.cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, AOTE_PLAYER: player } });
    this.child = child;
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (this.waiter) { const w = this.waiter; this.waiter = null; w(line); } else this.lines.push(line);
    });
    child.stderr.on("data", (d) => { this.stderr = (this.stderr + d).slice(-2000); });
    const gone = () => { this.exited = true; if (this.waiter) { const w = this.waiter; this.waiter = null; w(null); } };
    child.on("exit", gone);
    child.on("error", (e) => { this.stderr += `\n${e.message}`; gone(); });
    child.stdin.on("error", () => {}); // writing to a dead agent is handled as "agent stopped"
  }

  private send(msg: unknown) {
    if (this.child && !this.exited) this.child.stdin.write(JSON.stringify(msg) + "\n");
  }

  /** The next line from the agent, or null if it stopped or the deadline passed. */
  private next(deadline: number): Promise<string | null> {
    if (this.lines.length) return Promise.resolve(this.lines.shift()!);
    if (this.exited) return Promise.resolve(null);
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.waiter = null; resolve(null); }, Math.max(0, deadline - Date.now()));
      this.waiter = (line) => { clearTimeout(t); resolve(line); };
    });
  }

  async takeTurn(ctx: TurnContext): Promise<TurnRecord> {
    const record: TurnRecord = { thoughts: [], actions: [] };
    if (!this.child) this.start(ctx.view.player);
    if (!this.helloSent) {
      this.helloSent = true;
      this.send({
        type: "hello", protocol: PROTOCOL_VERSION, player: ctx.view.player, name: this.cfg.name,
        rules: { ...RULES, maxTurns: ctx.maxTurns ?? RULES.maxTurns }, walls: ctx.walls ?? MAP.walls,
        tools: TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema })),
        limits: { turnTimeoutMs: this.timeout(), maxActionsPerTurn: MAX_ACTIONS_PER_TURN },
      });
    }
    this.send({ type: "turn", turn: ctx.view.turn, observation: ctx.observation, view: ctx.view });

    const deadline = Date.now() + this.timeout();
    while (true) {
      const line = await this.next(deadline);
      if (line === null) {
        record.error = this.exited
          ? `agent stopped${this.stderr.trim() ? `: ${this.stderr.trim().split("\n").at(-1)}` : ""}`
          : `agent took longer than ${this.timeout() / 1000}s; turn ended`;
        break;
      }
      if (!line.trim()) continue;
      let msg: FromAgent;
      try { msg = JSON.parse(line); } catch { record.thoughts.push(line.slice(0, 500)); continue; } // plain prints count as thoughts
      if (msg.type === "say") { record.thoughts.push(String(msg.text).slice(0, 1000)); continue; }
      if (msg.type === "end") break;
      if (msg.type === "act") {
        const input = msg.input ?? {};
        const result = record.actions.length >= MAX_ACTIONS_PER_TURN ? `error: more than ${MAX_ACTIONS_PER_TURN} actions this turn` : ctx.act(msg.tool, input);
        record.actions.push({ tool: msg.tool, input, result });
        this.send({ type: "result", tool: msg.tool, result });
        if (msg.tool === "end_turn") break;
        continue;
      }
      this.send({ type: "error", error: `unknown message type ${(msg as { type?: string }).type}` });
    }
    return record;
  }

  close(result: { winner: string; reason: string }) {
    this.send({ type: "game_over", ...result });
    this.child?.stdin.end();
    // Give it a moment to exit on its own, then make sure it's gone.
    setTimeout(() => this.child && !this.exited && this.child.kill(), 1000).unref();
  }

  private timeout() { return this.cfg.turnTimeoutMs ?? 30_000; }
}
