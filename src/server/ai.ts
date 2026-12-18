import { activeSide, advance, begin, fogged, object, parseAction, parseOptions, parseTurn, resolvedAction, type Position } from "../arena/match.ts";
import { ApiError } from "../arena/protocol.ts";
import { buildView, renderObservation } from "../observe.ts";
import { applyAction, type Action } from "../sim.ts";
import { extractJson, singleTurnSystem, TURN_SCHEMA } from "../turn-format.ts";
import { roomRequest } from "./rooms.ts";
import type { Store } from "./store.ts";

// Personal keys are sent only to the selected provider. No user-controlled
// endpoints, no redirects, no saving keys alongside a room or an observation.
const providers = {
  gateway: "https://ai-gateway.vercel.sh/v1/chat/completions",
  openai: "https://api.openai.com/v1/chat/completions",
  anthropic: "https://api.anthropic.com/v1/messages",
} as const;
async function currentPosition(d: Record<string, unknown>, auth: string | null, store: Store | null): Promise<Position> {
  if (d.code) {
    if (!store) throw new ApiError(503, "Room storage isn’t available.");
    const r = await roomRequest(store, { op: "state", code: d.code }, auth);
    if (!r || !r.players.B || r.game.winner || r.version !== d.version || activeSide(r.index) !== r.seat)
      throw new ApiError(409, "Wait for your turn before asking your commander.");
    return r;
  }
  // Reconstruct a real game instead of exposing a generic completion proxy.
  const options = parseOptions(d.options);
  if (!options || !Array.isArray(d.turns) || d.turns.length >= options.rounds * 2)
    throw new ApiError(400, "Missing game history.");
  const b = begin(options);
  for (const input of d.turns) {
    const turn = parseTurn(input);
    if (!turn || b.game.winner || advance(b, turn).some(a => !a.result.startsWith("ok")))
      throw new ApiError(400, "Game history doesn’t match the rules.");
  }
  if (b.game.winner) throw new ApiError(409, "Match already complete.");
  return { game: fogged(b.game, activeSide(b.turns.length)), index: b.turns.length, options };
}

function short(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function providerError(status: number) {
  if (status === 401 || status === 403) return "The provider rejected the key. Check the provider and key.";
  if (status === 402) return "The provider reports insufficient credits.";
  if (status === 429) return "The model is rate limited. Try again later.";
  if (status === 400 || status === 404 || status === 422) return "Check the model ID and choose a model that supports structured JSON output.";
  return "The model is unavailable. Try again later.";
}

export async function modelTurn(d: Record<string, unknown>, auth: string | null, store: Store | null, request: typeof fetch) {
  return personalTurn(d, await currentPosition(d, auth, store), request);
}

export async function personalTurn(d: Record<string, unknown>, pos: Position, request: typeof fetch) {
  const provider = d.provider;
  if (provider !== "openai" && provider !== "anthropic" && provider !== "gateway")
    throw new ApiError(400, "Choose a supported model provider.");
  const key = short(d.key, 1025);
  const model = short(d.model, 121);
  if (!/^[!-~]{8,1024}$/.test(key)) throw new ApiError(400, "Enter a valid API key.");
  if (!/^[\w.-]+(?:\/[\w.:-]+)?$/.test(model) || model.length > 120 || (provider === "gateway") !== model.includes("/"))
    throw new ApiError(400, provider === "gateway" ? "Use a provider/model ID for AI Gateway." : "Enter the model ID without a provider prefix.");

  const { game, index, options } = pos;
  const p = activeSide(index);
  const order = short(d.order, 160);
  if (order) game.players[p].cp--;
  game.players[p].plan = short(d.plan, 300);
  const v = buildView(game, p, Math.max(0, game.events.length - 18), order ? [order] : []);
  const observation = renderObservation(game, v, options.rounds);
  const system = singleTurnSystem(short(d.mission, 2000),options.rounds);
  const anthropic = provider === "anthropic";
  const prompt = anthropic ? {
    model, system, max_tokens: 1800, messages: [{ role: "user", content: observation }],
    output_config: { format: { type: "json_schema", schema: TURN_SCHEMA } },
  } : {
    model, ...(provider === "openai" ? { max_completion_tokens: 1800, store: false } : { max_tokens: 1800 }),
    messages: [{ role: "system", content: system }, { role: "user", content: observation }],
    response_format: { type: "json_schema", json_schema: { name: "battle_turn", strict: true, schema: TURN_SCHEMA } },
  };

  const headers: Record<string, string> = { "content-type": "application/json" };
  if (anthropic) { headers["x-api-key"] = key; headers["anthropic-version"] = "2023-06-01"; }
  else headers.authorization = `Bearer ${key}`;
  let answer: unknown;
  try {
    const res = await request(providers[provider], {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(27_000),
      headers, body: JSON.stringify(prompt),
    });
    if (!res.ok) throw new ApiError(502, providerError(res.status));
    const json = await res.json();
    const content = anthropic ? json.content?.find((c: { type: string }) => c.type === "text")?.text : json.choices?.[0]?.message?.content;
    if (typeof content === "string") answer = extractJson(content);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, "The model didn’t return a readable turn. Check your model and retry.");
  }
  if (!object(answer) || !Array.isArray(answer.actions)) throw new ApiError(502, "The model didn’t return a move list.");
  const actions: Action[] = [];
  for (const raw of answer.actions.slice(0, 48)) {
    const a = object(raw) ? parseAction({ ...raw, type: raw.tool }) : null;
    if (a && applyAction(game, p, a).startsWith("ok")) actions.push(resolvedAction(game,a));
  }
  if (!actions.length && answer.actions.length) throw new ApiError(502, "The model proposed no legal moves. Check your strategy and retry.");
  const clean = (s: unknown) => typeof s === "string" ? short(s.replaceAll(key, "[hidden]"), 300) : "";
  return { actions, plan: clean(answer.plan), thoughts: clean(answer.thoughts), rejected: answer.actions.length - actions.length };
}
