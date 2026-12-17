// Smoke test: plays a short match with a Claude-backed commander, using a fake
// fetch that returns canned Messages API responses. No key, no network, no cost.
import assert from "node:assert/strict";
import { runMatch } from "./match.ts";

let calls = 0;
const seenBodies: any[] = [];
const fakeFetch = async (_url: unknown, init?: { body?: unknown }) => {
  const body = JSON.parse(String(init?.body));
  seenBodies.push(body);
  calls++;
  const last = body.messages[body.messages.length - 1];
  const firstRound = typeof last.content === "string";
  const content = firstRound
    ? [
        { type: "thinking", thinking: "Workers should gather, then I save for barracks.", signature: "x" },
        { type: "text", text: "Gathering with both workers and saving up." },
        { type: "tool_use", id: `tu_${calls}_a`, name: "gather", input: { unit_id: "Aw2" } },
        { type: "tool_use", id: `tu_${calls}_b`, name: "set_plan", input: { plan: "save for barracks" } },
      ]
    : [{ type: "tool_use", id: `tu_${calls}_c`, name: "end_turn", input: {} }];
  const msg = {
    id: `msg_${calls}`, type: "message", role: "assistant", model: body.model, content,
    stop_reason: "tool_use", stop_sequence: null,
    usage: { input_tokens: 1200, output_tokens: 80, cache_read_input_tokens: calls > 1 ? 1000 : 0, cache_creation_input_tokens: 0 },
  };
  return new Response(JSON.stringify(msg), { status: 200, headers: { "content-type": "application/json" } });
};

process.env.ANTHROPIC_API_KEY ??= "test-key-not-real";
const replay = await runMatch(
  {
    title: "smoke",
    maxTurns: 3,
    commanders: {
      A: { name: "Test", backend: "anthropic", prompt: "Be careful.", effort: "low" },
      B: { name: "Bot", backend: "mock", style: "economist", prompt: "" },
    },
    orders: [{ turn: 2, player: "A", text: "Hold position." }],
  },
  { quiet: true, clientOptions: { fetch: fakeFetch as unknown as typeof fetch, maxRetries: 0 } },
);

const aFrames = replay.frames.filter((f) => f.player === "A");
assert.equal(aFrames.length, 3, "A played three turns");
assert.equal(calls, 6, "two requests per turn (act, then end_turn)");
assert.ok(aFrames[0].record.actions.some((a) => a.tool === "gather" && a.result.startsWith("ok")), "gather applied to the sim");
assert.ok(aFrames[0].record.thoughts.length >= 2, "reasoning captured");
assert.equal(seenBodies[0].model, "claude-sonnet-5-5", "default model");
assert.ok(seenBodies[0].tools.length === 7 && seenBodies[0].tools.every((t: any) => t.strict), "strict tools sent");
assert.ok(seenBodies[0].system[0].text.includes("Be careful."), "player prompt in system");
assert.ok(seenBodies[0].system[0].cache_control, "system prompt cached");
assert.equal(seenBodies[0].output_config.effort, "low");
assert.ok(seenBodies.some((b) => String(b.messages[0].content).includes("Hold position.")), "human order delivered");
assert.equal(seenBodies[1].messages[1].role, "assistant", "assistant turn (with thinking) replayed");
console.log(`smoke test passed: ${calls} model requests, ${replay.frames.length} frames`);
