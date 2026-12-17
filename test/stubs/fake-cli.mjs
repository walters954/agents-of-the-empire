#!/usr/bin/env node
// Stand-in for the `claude` and `codex` CLIs in tests. Reads the turn from stdin,
// answers like the real CLI would. STUB_MODE: ok | garbage | fail | slow | prose.
import { writeFileSync, appendFileSync } from "node:fs";

const args = process.argv.slice(2);
const isCodex = args[0] === "exec";
const mode = process.env.STUB_MODE ?? "ok";
if (process.env.STUB_LOG) appendFileSync(process.env.STUB_LOG, JSON.stringify({ cli: isCodex ? "codex" : "claude", args, cwd: process.cwd() }) + "\n");

let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", async () => {
  if (mode === "slow") await new Promise((r) => setTimeout(r, 5000));
  if (mode === "fail") {
    process.stderr.write("Not logged in. Run /login.\n");
    process.exit(1);
  }
  const worker = input.match(/^- (\w+) worker at/m)?.[1];
  const hq = input.match(/YOUR BUILDINGS:\n- (\w+) hq/)?.[1];
  const ordered = /ORDERS FROM YOUR HUMAN PLAYER/i.test(input);
  const answer = {
    thoughts: `${isCodex ? "Codex" : "Claude"} stub: gather and grow${ordered ? " (got an order)" : ""}.`,
    plan: "keep gathering",
    actions: [
      { tool: "gather", unit_id: worker ?? null, building_id: null, target_id: null, unit_kind: null, x: null, y: null },
      { tool: "train", unit_id: null, building_id: hq ?? null, target_id: null, unit_kind: "worker", x: null, y: null },
      { tool: "launch_nukes", unit_id: null, building_id: null, target_id: null, unit_kind: null, x: null, y: null },
    ],
  };
  const text = mode === "garbage" ? "I am not sure what to do." : mode === "prose" ? "Here you go:\n```json\n" + JSON.stringify(answer) + "\n```" : JSON.stringify(answer);
  if (isCodex) {
    const out = args[args.indexOf("-o") + 1];
    writeFileSync(out, text);
    // Like `codex exec --json`: JSONL events, with usage on turn.completed (input includes cached).
    const events = [
      { type: "thread.started", thread_id: "stub" },
      { type: "item.completed", item: { type: "agent_message", text } },
      { type: "turn.completed", usage: { input_tokens: 3000, cached_input_tokens: 1000, cache_write_input_tokens: 0, output_tokens: 200, reasoning_output_tokens: 50 } },
    ];
    process.stdout.write("codex log noise\n" + events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  } else {
    const wrapper = { type: "result", is_error: false, result: text, usage: { input_tokens: 2100, output_tokens: 90, cache_read_input_tokens: 0, cache_creation_input_tokens: 400 }, total_cost_usd: 0.0123, modelUsage: { "claude-sonnet-5-5": { costUSD: 0.0123 } } };
    if (mode === "ok") wrapper.structured_output = answer;
    process.stdout.write(JSON.stringify(wrapper));
  }
});
