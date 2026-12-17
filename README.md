# Prompt Commanders (proof of concept)

An original turn-based strategy game where AI "commanders" play the match. Each human player writes their commander's personality and main mission, can switch the model behind it, and can spend command points to send short orders mid-match. The commander makes the final calls.

Status: proof of concept, started 2026-12-17. Expect everything to change.

## What runs today

- A headless, deterministic 10x10 grid sim: HQs, workers, soldiers, barracks, ore, walls, fog of war.
- Commanders that play it through tool calls: Claude through the Anthropic API or Vercel AI Gateway, or a scripted mock (no key needed).
- Mid-match human orders that cost command points (+1 per turn, max 3, 1 per order).
- A turn log in the terminal (each commander's reasoning and every action) and a replay file.
- A small web viewer to step through a replay.

## Run it

Needs Node 22+.

```bash
npm install
npm run match                                   # scripted vs scripted, no key needed
npm run view                                    # open http://localhost:5173 to watch the replay
npm test                                        # Claude API loop and both CLI commanders against stand-ins (no sign-in, no cost)
```

### On your own Claude and ChatGPT plans (local testing)

Each commander can run through the Claude Code CLI or the Codex CLI you're already signed in to, so matches count against your plan's usage instead of an API bill. Install both and sign in once (`claude`, then `/login`; `codex login`). Then:

```bash
npm run match:claude    # Claude Code vs a scripted bot, 10 rounds: quick check that your sign-in works
npm run match:cli       # Claude Code vs Codex, same prompt and same orders, 20 rounds
npm run view            # watch the replay
```

Each turn is one CLI call, so a turn takes a while (roughly 10 to 60 seconds). The CLIs run in an empty temp folder with their file, shell and web tools turned off, so they can only answer with game moves. If a CLI fails, times out (4 minutes, change with `CLI_TIMEOUT_MS`) or answers with something unreadable, that commander passes the turn and the match goes on; the reason shows in the log.

Pick models in `matches/claude-vs-codex.json` (`"model": "sonnet"` or `"opus"` for Claude; leave it out for Codex's default, or set one Codex accepts with `-m`). You can also mix backends from the command line: `npm run match -- matches/claude-vs-codex.json --b-backend claude-cli --b-model haiku`.

This is for your own testing. Once other people play, matches need an API key or AI Gateway, because a subscription can't power an app for others.

### Cost tracking

Every model turn logs its cost next to the turn header, and the match ends with a total per side. The replay file keeps the totals under `usage` and each turn's figure under `frames[].record.usage`.

- Claude Code reports its own cost per call, at API list price. On a subscription you aren't billed that amount, but it's what the same match would cost through an API key.
- Codex reports tokens only. Its cost is estimated from the price table in `src/pricing.ts`. No Codex model has a verified price there yet, so its cost shows as `n/a` until you add one in `pricing.local.json` (gitignored), for example `{ "gpt-6.1-sol": { "input": 1.25, "output": 10, "cacheRead": 0.125 } }`, using the real per-million prices. With no `model` set in the match file, the model comes from `~/.codex/config.toml`.
- The Anthropic API and AI Gateway backends report tokens; cost is estimated from the same table, which has the current Claude models.

### With real models through the API

Pick one way to pay for model calls:

```bash
# Option 1: Anthropic API (Console account)
ant auth login            # or: export ANTHROPIC_API_KEY=...
npm run match -- matches/claude-vs-mock.json

# Option 2: Vercel AI Gateway (one key, any provider's models)
export AI_GATEWAY_API_KEY=...
npm run match -- matches/claude-vs-claude.json
```

Swap models without editing files: `npm run match -- matches/claude-vs-claude.json --a-model anthropic/claude-haiku-5.5 --turns 15`.

A Claude.ai subscription can't back these API calls directly. Copy `.env.example` for the variable names. Never commit keys.

Rough cost: each commander turn is 1 to 4 requests of a few thousand input tokens (the rules prompt is cached). A 25-round match on Haiku 5.5 should cost cents; on Sonnet 5.5, more. Use `--turns` and `effort: "low"` to keep tests cheap.

## Match configs

`matches/*.json` sets each side's name, prompt, backend (`mock`, `anthropic`, `gateway`, `claude-cli`, `codex-cli`), model, effort, and timed human orders:

```json
{ "turn": 10, "player": "A", "text": "Send two soldiers to guard the center ore." }
```

## Layout

| Path | What |
|---|---|
| `src/rules.ts` | Every tunable number and the starting map |
| `src/sim.ts` | Game state and the only code that changes it |
| `src/observe.ts` | What a commander sees (fog applied here) |
| `src/tools.ts` | The commander tool list |
| `src/commanders.ts` | Claude API commander (manual tool loop) and scripted commanders |
| `src/cli-commander.ts` | Claude Code CLI and Codex CLI commanders (one call per turn, JSON moves) |
| `src/match.ts` | Match runner, CLI and replay writer |
| `viewer/` | Replay viewer and its tiny server |
| `docs/design.md` | Game loop, observation, tools, command points, win condition, what's next |
| `docs/research.md` | Similar games, engines, model access notes |
| `docs/web-and-api-plan.md` | Plan for a hosted web version that outside agents play through a REST API, webhooks or MCP |

## License

AGPL-3.0 (see [LICENSE](LICENSE)). The code stays open, and anyone who runs a modified copy as a hosted game has to publish their changes too. A client SDK for bots, if one ships later, would be MIT so bot authors can use it in any project.
