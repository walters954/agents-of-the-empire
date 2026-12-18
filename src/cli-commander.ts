// Commanders that run through a coding-agent CLI the player is already signed in
// to (Claude Code or Codex), so local tests use their subscription instead of an
// API key. One CLI call per turn: the model gets the rules, its prompt and the
// observation, and answers with a JSON list of tool calls. The sim then applies
// them in order, exactly like tool calls from the API backend.
//
// Subscriptions are for the player's own local testing. An app other people play
// needs an API key or AI Gateway.

import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TURN_SCHEMA, extractJson, singleTurnSystem, recordAnswer, type TurnAnswer } from "./turn-format.ts";
export { TURN_SCHEMA, extractJson } from "./turn-format.ts";
import { withCost, codexDefaultModel, type Usage } from "./pricing.ts";
import { type Commander, type CommanderConfig, type TurnContext, type TurnRecord } from "./commanders.ts";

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

  close() {
    // Only remove our generated files, never a player-supplied working folder.
    rmSync(this.dir, { recursive: true, force: true });
  }

  private async ask(observation: string, rounds?: number): Promise<{ answer?: TurnAnswer; error?: string; usage?: Usage }> {
    const system = singleTurnSystem(this.cfg.prompt, rounds);
    let r: RunResult;
    let codexUsage: Usage | undefined;
    if (this.cfg.backend === "claude-cli") {
      const args = [
        "-p",
        "--output-format", "json",
        "--json-schema", JSON.stringify(TURN_SCHEMA),
        "--system-prompt", system,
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
        "--ignore-user-config",
        "--disable", "shell_tool",
        "-c", 'web_search="disabled"',
        "--json", // JSONL events on stdout, including token usage; the answer still goes to -o
        "--sandbox", "read-only",
        "--output-schema", join(this.dir, "schema.json"),
        "-o", out,
      ];
      if (this.model) args.push("-m", this.model);
      args.push("-");
      r = await run(this.bin, args, `${system}\n\n---\n\n${observation}`, this.dir, this.timeoutMs);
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
    const { answer, error, usage } = await this.ask(ctx.observation, ctx.maxTurns);
    if (usage) rec.usage = usage;
    if (error || !answer) {
      // Safe fallback: the commander passes this turn. The match carries on.
      rec.error = `${error ?? "empty answer"} (turn passed)`;
      return rec;
    }
    return { ...recordAnswer(ctx, answer), usage };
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
