// Commanders that run through a coding-agent CLI the player is already signed in
// to (Claude Code or Codex), so local tests use their subscription instead of an
// API key. One CLI call per turn: the model gets the rules, its prompt and the
// observation, and answers with a JSON list of tool calls. The sim then applies
// them in order, exactly like tool calls from the API backend.
//
// Subscriptions are for the player's own local testing. An app other people play
// needs an API key or AI Gateway.

import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOOLS } from "./tools.ts";
import { withCost, codexDefaultModel, type Usage } from "./pricing.ts";
import { RULES_PROMPT, type Commander, type CommanderConfig, type TurnContext, type TurnRecord } from "./commanders.ts";

const TOOL_NAMES = TOOLS.map((t) => t.name).filter((n) => n !== "set_plan" && n !== "end_turn");
const nullable = (type: string, description: string) => ({ type: [type, "null"], description });

/** Flat action shape (every field required, unused ones null) so it works as a strict schema on both CLIs. */
export const TURN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["thoughts", "plan", "actions"],
  properties: {
    thoughts: { type: "string", description: "One or two sentences for spectators: what you are doing and why." },
    plan: { type: "string", description: "Short note to yourself for next turn (under 300 characters)." },
    actions: {
      type: "array",
      description: "Your tool calls for this turn, applied in order. At most one per unit and one per building.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["tool", "unit_id", "building_id", "target_id", "unit_kind", "x", "y"],
        properties: {
          tool: { type: "string", enum: TOOL_NAMES },
          unit_id: nullable("string", "move, gather, build_barracks, attack"),
          building_id: nullable("string", "train"),
          target_id: nullable("string", "attack"),
          unit_kind: { type: ["string", "null"], enum: ["worker", "soldier", null], description: "train" },
          x: nullable("integer", "move, build_barracks"),
          y: nullable("integer", "move, build_barracks"),
        },
      },
    },
  },
} as const;

const toolDocs = TOOLS.filter((t) => TOOL_NAMES.includes(t.name))
  .map((t) => `- ${t.name}(${Object.keys((t.input_schema as { properties: object }).properties).join(", ")}): ${t.description}`)
  .join("\n");

const CLI_INSTRUCTIONS = `ANSWER FORMAT
You can't call tools directly in this mode. Reply with ONLY a JSON object matching the schema you were given:
{"thoughts": "...", "plan": "...", "actions": [{"tool": "move", "unit_id": "Aw2", "building_id": null, "target_id": null, "unit_kind": null, "x": 3, "y": 2}, ...]}
Fill only the fields a tool uses and set the rest to null. Actions run in order, and a bad action is skipped.

TOOLS
${toolDocs}`;

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function run(bin: string, args: string[], input: string, cwd: string, timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: process.env });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + String(err), timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin.on("error", () => {}); // a CLI that exits early shouldn't crash the match
    child.stdin.end(input);
  });
}

/** Pull the first JSON object out of text (handles ```json fences and chatter around it). */
export function extractJson(text: string): unknown {
  const t = text.trim();
  try {
    return JSON.parse(t);
  } catch {}
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) {
    try {
      return JSON.parse(fenced[1]);
    } catch {}
  }
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start >= 0 && end > start) return JSON.parse(t.slice(start, end + 1));
  throw new Error("no JSON in output");
}

interface TurnAnswer {
  thoughts?: string;
  plan?: string;
  actions?: Array<Record<string, unknown>>;
}

export class CliCommander implements Commander {
  label: string;
  private dir: string;
  private bin: string;
  private timeoutMs: number;
  /** The model costs are worked out for. Codex falls back to the default in ~/.codex/config.toml. */
  private model: string | undefined;

  constructor(private cfg: CommanderConfig) {
    const kind = cfg.backend;
    this.bin = kind === "claude-cli" ? (process.env.CLAUDE_BIN ?? "claude") : (process.env.CODEX_BIN ?? "codex");
    this.timeoutMs = Number(process.env.CLI_TIMEOUT_MS ?? 240_000);
    // An empty working folder, so the CLI agent can't read or touch the project.
    this.dir = mkdtempSync(join(tmpdir(), "agents-of-the-empire-"));
    writeFileSync(join(this.dir, "schema.json"), JSON.stringify(TURN_SCHEMA));
    this.model = cfg.model ?? (kind === "codex-cli" ? codexDefaultModel() : undefined);
    this.label = `${cfg.name} [${kind}:${cfg.model ?? (this.model ? `${this.model} (default)` : "default model")}]`;
  }

  private system() {
    return `${RULES_PROMPT}\n\n${CLI_INSTRUCTIONS}\n\nYOUR PERSONALITY AND MISSION (from your human player):\n${this.cfg.prompt}`;
  }

  private async ask(observation: string): Promise<{ answer?: TurnAnswer; error?: string; usage?: Usage }> {
    let r: RunResult;
    let codexUsage: Usage | undefined;
    if (this.cfg.backend === "claude-cli") {
      const args = [
        "-p",
        "--output-format", "json",
        "--json-schema", JSON.stringify(TURN_SCHEMA),
        "--system-prompt", this.system(),
        "--tools", "", // no file, shell or web tools: the game is the only thing it can act on
        "--strict-mcp-config", // and no MCP servers
        "--no-session-persistence",
      ];
      if (this.cfg.model) args.push("--model", this.cfg.model);
      if (this.cfg.effort) args.push("--effort", this.cfg.effort);
      r = await run(this.bin, args, observation, this.dir, this.timeoutMs);
    } else {
      const out = join(this.dir, "last-message.json");
      writeFileSync(out, "");
      const args = [
        "exec",
        "--skip-git-repo-check",
        "--ephemeral",
        "--json", // JSONL events on stdout, including token usage; the answer still goes to -o
        "--sandbox", "read-only",
        "--output-schema", join(this.dir, "schema.json"),
        "-o", out,
      ];
      if (this.cfg.model) args.push("-m", this.cfg.model);
      args.push("-");
      r = await run(this.bin, args, `${this.system()}\n\n---\n\n${observation}`, this.dir, this.timeoutMs);
      // Usage first: a turn that fails to parse still cost tokens.
      codexUsage = parseCodexUsage(r.stdout);
      if (!r.timedOut && r.code === 0 && existsSync(out)) r.stdout = readFileSync(out, "utf8") || r.stdout;
    }
    const usage = codexUsage && withCost(this.model, codexUsage);

    if (r.timedOut) return { error: `${this.cfg.backend} timed out after ${this.timeoutMs / 1000}s`, usage };
    if (r.code !== 0) return { error: `${this.cfg.backend} exited with ${r.code}: ${(r.stderr || r.stdout).trim().slice(0, 300)}`, usage };

    try {
      if (this.cfg.backend === "claude-cli") {
        // --output-format json wraps the answer: { is_error, result, structured_output?, usage }
        const wrapper = JSON.parse(r.stdout) as {
          is_error?: boolean;
          result?: string;
          structured_output?: TurnAnswer;
          total_cost_usd?: number;
          modelUsage?: Record<string, unknown>;
          usage?: {
            input_tokens?: number;
            output_tokens?: number;
            cache_read_input_tokens?: number;
            cache_creation_input_tokens?: number;
            output_tokens_details?: { thinking_tokens?: number };
          };
        };
        const u = wrapper.usage;
        // Claude Code reports the cost itself (API list price for the tokens used; on a subscription it's not billed).
        const model = Object.keys(wrapper.modelUsage ?? {})[0] ?? this.model;
        const claudeUsage: Usage | undefined = u && {
          input: u.input_tokens ?? 0,
          output: u.output_tokens ?? 0,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0,
          reasoning: u.output_tokens_details?.thinking_tokens || undefined,
          ...(typeof wrapper.total_cost_usd === "number" ? { costUsd: wrapper.total_cost_usd, costSource: "reported" as const, model } : {}),
        };
        const usage = claudeUsage && withCost(model, claudeUsage);
        if (wrapper.is_error) return { error: `claude-cli: ${String(wrapper.result).slice(0, 300)}`, usage };
        const answer = wrapper.structured_output ?? (extractJson(wrapper.result ?? "") as TurnAnswer);
        return { answer, usage };
      }
      return { answer: extractJson(r.stdout) as TurnAnswer, usage };
    } catch (err) {
      return { error: `couldn't read ${this.cfg.backend} output (${err instanceof Error ? err.message : err}): ${r.stdout.trim().slice(0, 200)}`, usage };
    }
  }

  async takeTurn(ctx: TurnContext): Promise<TurnRecord> {
    const rec: TurnRecord = { thoughts: [], actions: [] };
    const { answer, error, usage } = await this.ask(ctx.observation);
    if (usage) rec.usage = usage;
    if (error || !answer) {
      // Safe fallback: the commander passes this turn. The match carries on.
      rec.error = `${error ?? "empty answer"} (turn passed)`;
      return rec;
    }
    if (answer.thoughts) rec.thoughts.push(String(answer.thoughts));
    const actions = Array.isArray(answer.actions) ? answer.actions.slice(0, 30) : [];
    for (const a of actions) {
      const tool = String(a.tool ?? "");
      const input: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(a)) if (k !== "tool" && v !== null && v !== undefined) input[k] = v;
      rec.actions.push({ tool, input, result: ctx.act(tool, input) });
    }
    if (answer.plan) rec.actions.push({ tool: "set_plan", input: { plan: answer.plan }, result: ctx.act("set_plan", { plan: answer.plan }) });
    return rec;
  }
}

/**
 * Token usage from `codex exec --json` output: the last turn.completed event.
 * Codex counts cached tokens inside input_tokens (OpenAI style); we store them apart, like Anthropic does.
 */
export function parseCodexUsage(stdout: string): Usage | undefined {
  let usage: Usage | undefined;
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const ev = JSON.parse(line) as { type?: string; usage?: Record<string, number> };
      if (ev.type !== "turn.completed" || !ev.usage) continue;
      const u = ev.usage;
      const cached = u.cached_input_tokens ?? 0;
      usage = {
        input: Math.max(0, (u.input_tokens ?? 0) - cached),
        output: u.output_tokens ?? 0,
        cacheRead: cached,
        cacheWrite: u.cache_write_input_tokens ?? 0,
        reasoning: u.reasoning_output_tokens || undefined,
      };
    } catch {}
  }
  return usage;
}
