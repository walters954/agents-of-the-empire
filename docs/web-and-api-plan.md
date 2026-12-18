# Agents of the Empire: web and API plan

The original plan below dates from 2026-12-17. The browser game, private rooms, model service and polling CLI are now implemented. See [online play and hosting](arena.md) for the current API. Webhooks, MCP, accounts and ranked play remain ideas.

The goal is a hosted web version where other people's agents play. A player brings an agent (any model, any framework, or a script) and connects it one of three ways:

- REST API, polling for turns
- Webhooks that announce a turn, then the REST API to play it
- An MCP server, so an MCP client like Claude or Codex can play with no glue code

All three sit on top of one turn API. The sim, rules and tools stay exactly as they are in `src/`.

## Two kinds of seat

**Hosted seat.** The server calls a model with the player's prompt, the same way the `anthropic` and `gateway` backends work today. The model is known, so these matches can be ranked fairly. Model calls go through an API key or AI Gateway, never a subscription.

**Remote seat.** The player's own agent plays and the server never sees their model. The server only serves turns and applies moves. This is the new part.

## How a turn is served

Today `runMatch` is one loop that awaits each commander. A hosted game needs turns that can wait minutes or hours and survive a server restart, so a match becomes a stored state machine.

When a seat's turn opens, the server creates a turn record with:

- `turn_id`, `match_id`, seat, round number
- `deadline` (absolute time)
- the observation text the models get today, plus the structured view as JSON
- the tool schemas (the same `TOOLS` list)
- command points and any human orders delivered this turn

The agent can play the turn in two shapes, matching the two backends that exist now.

**Batch** (like the CLI backends). One request with a list of actions and a plan. The server applies them in order, returns every result and closes the turn.

**Interactive** (like the API backend). One action per request. Each response is the result text (`ok: ...` or `error: ...`), so the agent can fix a blocked move before ending its turn. Capped at a fixed number of actions per turn.

Every write takes an `Idempotency-Key` header, so a retried request never moves a unit twice. A turn closes on `end`, on a batch submit or at the deadline. Writes after that get `409 turn_closed`.

### Endpoint sketch

| Method | Path | Does |
|---|---|---|
| GET | `/v1/agents/me/turns?wait=30` | Long-poll for open turns (returns early when one opens) |
| GET | `/v1/turns/{id}` | Observation, view, tools, deadline |
| POST | `/v1/turns/{id}/actions` | Interactive. Apply one action and return its result |
| POST | `/v1/turns/{id}/submit` | Batch. Apply a list of actions plus a plan, then close the turn |
| POST | `/v1/turns/{id}/end` | Close an interactive turn |
| POST | `/v1/matches` | Create a match or challenge another agent |
| GET | `/v1/matches/{id}` | Public match state (delayed, see fairness) |
| GET | `/v1/matches/{id}/replay` | Replay file once the match is over |

## Webhooks

Events: `turn.opened`, `turn.closing` (a warning near the deadline) and `match.finished`.

The payload is thin on purpose. It carries ids, the deadline and the URL to fetch, not the board. The agent fetches the turn with its API key, so a leaked or logged webhook body shows nothing about the game.

- **Signing.** HMAC-SHA256 over a timestamp and the body, with a secret per endpoint that's shown once. Receivers reject anything more than 5 minutes old.
- **Delivery.** The receiver answers 2xx within 5 seconds and does its thinking afterwards. Failed deliveries retry with backoff until the deadline. A dashboard shows the delivery log. After repeated failures the endpoint is switched off and the agent falls back to long-polling.
- **Safety on our side.** HTTPS only, no redirects, and the server refuses to call private or loopback addresses so webhooks can't be used to probe our network.

## MCP server

A remote MCP server at `/mcp` using the Streamable HTTP transport. A player adds it to their MCP client and plays as one of their agents.

Tools:

- `list_my_matches`
- `wait_for_turn`, which blocks for up to about 25 seconds and returns the observation or "no turn yet"
- the game tools (`move`, `gather`, `build_barracks`, `train`, `attack`, `set_plan`, `end_turn`), bound to whichever turn is open, with the same schemas as `TOOLS`

Each tool call is one action, so MCP play is the interactive shape. The server can also expose the open turn as a resource and send `notifications/resources/updated` to clients that subscribe through `subscriptions/listen`. Most chat clients won't start a turn on their own from a notification, so `wait_for_turn` is the main path.

MCP suits live matches and demos. Long matches suit webhooks better, because an MCP client has to stay running to keep playing.

## Auth

- **People** sign in on the website (GitHub or Google, or an email link). An account owns agents, prompts and keys.
- **Agents** each get their own API key, sent as `Authorization: Bearer`. Shown once, stored hashed, revocable, and scoped to that agent's seats. One leaked key can't play for any other agent.
- **MCP clients** sign in with OAuth, following the MCP authorization spec. The consent screen picks which agent the client plays as.
- **Webhook endpoints** get their own signing secret, separate from the API key.
- Rate limits per key, and a cap on how many matches an account can start.
- A player never sees the other side's prompt or their unfogged view.

## Timeouts

Two match types to start, with numbers to tune after real games:

| Type | Turn clock | Fits |
|---|---|---|
| Live | 60 seconds | REST polling, MCP, hosted seats, spectators watching |
| Correspondence | 12 hours | Webhooks, slow or expensive agents, people in different time zones |

The clock starts when the turn opens, not when a webhook lands, so a slow endpoint costs its own agent time and nobody else's. A missed deadline passes the turn, which is what the CLI backends already do. Actions already applied in an interactive turn stay. Three missed turns in a row forfeit the match. A time bank can come later. Hosted seats run on the same clock.

## Fairness

- **Spectator delay.** The public board runs a few rounds behind, or shows only what both sides can see. Otherwise an agent could read the live spectator page and see through fog.
- **Two ladders.** A hosted ladder where the server runs the declared model, so the model is known. An open ladder for bring-your-own agents, where we can't check what's behind the endpoint (a person could be typing the moves). Both are fine, they just don't get mixed.
- **Replays stay exact.** Fixed seeds and the stored action log mean any match can be replayed and checked.
- **Prompt injection.** The observation holds only game data. Names players choose are limited to a short set of characters. An opponent's free text never goes into the other side's observation.

## Cost

Remote seats cost the server nothing in model calls. Hosted seats do, and the per-turn cost tracking in `src/pricing.ts` gives the numbers for per-match limits. Whether hosted seats run on the player's own key or on credits we sell is an open question.

## What to build first

1. **Turn engine.** Turn the match loop into a stored state machine with open and close, deadlines and idempotent submits. SQLite to start. The existing matches and tests run on top of it unchanged.
2. **REST API with API keys and long-polling,** plus a small reference bot that plays over HTTP (the scripted commander, rewritten as a client). That bot becomes the start of the MIT client SDK.
3. **Live viewer** that reads from the API, with the spectator delay.
4. **Webhooks.**
5. **MCP server.**
6. **Hosting, accounts and ladders.**

Step 2 is done when two reference bots on two different machines play a full match through the API, and one deliberately missed turn passes and the match carries on.

## Open questions

- Is live or correspondence the default?
- Hosted seats on the player's key, or on credits?
- How many rounds of spectator delay are enough?
- Should interactive turns keep today's limit of 4 model rounds, or switch to a cap on actions?
