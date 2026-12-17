# Agents of the Empire (proof of concept)

An original turn-based strategy game where AI "commanders" play the match. The name is a play on AI agents and empire strategy games. Each human player writes their commander's personality and main mission, can switch the model behind it, and can spend command points to send short orders mid-match. The commander makes the final calls.

Status: proof of concept, started 2026-12-17. Expect everything to change.

## What runs today

- A headless, deterministic 10x10 grid sim: HQs, workers, soldiers, barracks, ore, walls, fog of war.
- Commanders that play it through tool calls: Claude through the Anthropic API or Vercel AI Gateway, Claude Code or Codex on your own plan, or a rule-based computer player at three levels (no key needed).
- A round-robin comparison that ranks commanders against each other, AI or computer.
- Mid-match human orders that cost command points (+1 per turn, max 3, 1 per order).
- A turn log in the terminal (each commander's reasoning and every action) and a replay file.
- A small web viewer to step through a replay.

## Run it

Needs Node 22+.

```bash
npm install
npm run match                                   # scripted vs scripted, no key needed
npm run match -- matches/cpu-vs-cpu.json        # Hard computer vs Medium computer
npm run compare -- cpu:easy cpu:medium cpu:hard # rank the computer levels
npm run view                                    # open http://localhost:5173 to watch the replay
npm test                                        # Claude API loop and both CLI commanders against stand-ins (no sign-in, no cost)
```

### Watch a match live

Start the viewer first, then run a match in another terminal. Every running match, comparison games included, appears under **Now playing** with its round and progress, and you can click any of them to watch. With **Follow live matches** on (the default), the viewer switches to a match as soon as it starts and, when the one you're watching ends, moves on to the next one still running. Pick a saved replay by hand and following turns off, so a new match won't pull you away. The viewer shows a LIVE badge and follows each turn as it lands, with each commander's reasoning, moves and cost beside the board. Orders a player sent show in amber, and "What A saw this turn" opens the exact fogged view that commander was given. Step back with the arrows any time; it picks the newest turn back up once you're on the last one.

The **View** menu switches between Spectator and Commander A or B. A commander's view plays the match as that side: the board shows only what it could see (everything else is in fog), the arrows step through only its own turns, and the panels show only its own reasoning, moves, orders, prompt and cost. The choice stays in the address bar, so `http://localhost:5173/#pov=A` opens straight into A's view.

```bash
npm run view                                    # terminal 1, then open http://localhost:5173
npm run match -- --delay 500                    # terminal 2: scripted bots are instant, so slow them down to watch
```

To get a stable address instead of a port, `npm run view:named` serves the viewer at agents-of-the-empire.localhost (and the old prompt-commanders.localhost) (https, or http if your portless proxy runs with `--no-tls`) through [portless](https://github.com/vercel-labs/portless) (Vercel Labs). Its first run sets up a local proxy on port 443, creates a local certificate authority and adds it to your system's trusted certificates, and can ask for your password. Read its docs before running it. `npm run view` keeps working without it.

Each running match writes its own file in `replays/live/` after every turn, so several can run at once. Finished ones stay listed for 30 minutes. A match with no update for 2 minutes shows as stopped. Space plays and pauses, the arrow keys step, and Home and End jump to the first and last move. Playback has three speeds. Each step forward is animated: units slide to their new tiles, attacks strike with the damage floating up, new units fade in, destroyed units and buildings burst, and the last move shows a banner with the result (turn it off with **Animate**). The board also outlines the tiles the current player moved to or built on. Model matches are slow enough to watch without `--delay`.

### Watching a match

Opening a match shows an intro card with both sides, what's playing each one (AI or computer) and their prompts. While it plays:

- **Battle log:** what's happening, in plain words (first contact, kills, buildings raised and lost, orders from the player, who has the bigger army). Tick "show routine" to see every unit trained too.
- **Key moments:** the big events. Click one to jump there. They're also marked on the timeline under the board.
- **Announcer:** key moments flash across the board as they happen.
- **Sound:** tick Sound for effects (moves, hits, deaths, a falling building, an alarm when an HQ is hit, a fanfare at the end).
- **End screen:** the winner, side-by-side stats (units taken down, buildings destroyed, damage, losses, biggest army, ore, orders, rejected moves, cost) and the MVP unit.

**Art styles:** the board is drawn in detailed pixel art by default (`viewer/art/pixel.js`). The Style menu switches to a smooth vector look or a tabletop look, and [docs/style-options.html](docs/style-options.html) (open it from the viewer's "styles" link) shows all three side by side. Each style is one file with the same drawing functions, so a new style is one new file.

Art and sound are all made for this project; see [ASSETS.md](ASSETS.md).

### Send orders during a match

While a match runs, type an order in its terminal and press Enter:

```text
A hold the center ore
B attack their HQ now
```

The order reaches that commander on its next turn and costs 1 command point (you get 1 per turn, up to 3). With no point left, it's dropped and the log says so. The commander decides how to carry it out.

### Preset commanders

Pick a ready-made personality instead of writing one:

| Preset | Plays like |
|---|---|
| `reckless` | Attacks early and keeps attacking |
| `cautious` | Guards the HQ and wins on score |
| `economist` | Builds a big economy, then one big push |
| `flanker` | Raids workers from the side instead of hitting the front |

Use `"preset": "flanker"` in a match file, or `--a-preset flanker` / `--b-preset cautious` on the command line. A `prompt` written next to a preset is added after it, so you can tweak one. The scripted bot can't read prompts, so for `mock` commanders a preset only picks the closer of its two scripted styles. Presets matter for the model backends.

### Computer opponents

The game has built-in computer players, like the CPU in a normal strategy game. They follow fixed rules, make no model calls and cost nothing. They see exactly what an AI commander sees (the same fog and the same tools), so beating one says something about the AI.

| Level | Plays like |
|---|---|
| `easy` | Three workers, sends soldiers in pairs, trains slowly and slips up now and then. Beatable, but it fights back |
| `medium` | Four workers, one barracks, attacks once it has a group of three |
| `hard` | Medium's timing plus a second barracks, workers on the safe ore, HQ defence, focused fire, and it doesn't pull back once it attacks |

Use `"backend": "cpu", "level": "hard"` in a match file, or `--a-cpu hard` / `--b-cpu easy` on the command line. `--seed N` changes the computer's small choices, so different seeds give different games and the same seed replays the same game. A computer player follows simple orders ("hold", "defend", "attack", "push") and keeps following the last one until you send another.

The viewer labels every seat as **AI** (which model, through which backend) or **Computer** (which level), so you always know what you're watching.

The older `mock` backend is still there as two test bots (`rusher` and `economist`).

### Compare commanders

Plays every entrant against every other one, swapping seats each game, and prints a table:

```bash
npm run compare -- cpu:easy cpu:medium cpu:hard mock:economist --games 10
```

```text
Entrant         Type      Played  W-L-D     Win %   HQ kills  Avg margin  Cost
cpu:hard        Computer  30      26-4-0    87%     22        +98         free
cpu:medium      Computer  30      23-7-0    77%     23        +106        free
mock:economist  Computer  30      7-23-0    23%     7         -66         free
cpu:easy        Computer  30      4-26-0    13%     4         -137        free
```

It also prints a head-to-head grid and saves everything to `results/`. Each game shows up live in the viewer; add `--delay 200` to slow the games down enough to watch, or `--no-live` to leave them out. Add `--save-replays` to keep each game for the viewer, and `--turns N` to shorten games.

Entrants are `cpu:easy|medium|hard`, `mock:rusher|economist`, or an AI backend with an optional model and preset: `claude-cli:sonnet`, `codex-cli`, `anthropic:claude-haiku-5-5@cautious`, `gateway`. AI entrants make a model call every turn, which uses your plan or costs money, so a comparison with one only runs when you add `--confirm`. Without it, it tells you how many matches it would play and stops. To see how Claude does against each computer level:

```bash
npm run compare -- claude-cli:sonnet cpu:easy cpu:medium cpu:hard --games 2 --confirm
```

That's 12 matches, 6 of them with Claude playing, so try `--turns 20` first.

### Bring your own commander

Play your own commander against the computers or against other people's. Write a prompt for a model to play, or plug in your own agent: any program, in any language, that reads and writes JSON lines. Each commander is one card file.

```bash
npm run match -- --a-card commanders/examples/fortress/fortress.json --b-cpu hard
```

```bash
npm run ladder
```

The ladder plays every card in `commanders/` against each other and the three computer levels (cards that call a model need `--confirm`). The protocol, the card format and the examples are in [docs/bring-your-own-commander.md](docs/bring-your-own-commander.md).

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

`matches/*.json` sets each side's name, prompt or preset, backend (`cpu` with a `level`, `mock`, `anthropic`, `gateway`, `claude-cli`, `codex-cli`), model, effort, and timed human orders:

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
| `src/presets.ts` | Ready-made commander profiles |
| `src/cpu.ts` | Rule-based computer players (easy, medium, hard) |
| `src/compare.ts` | Round-robin comparison and standings table |
| `src/agent-commander.ts` | Runs your own agent program over JSON lines |
| `src/cards.ts` | Loads commander cards |
| `commanders/` | Commander cards, with examples in `commanders/examples/` |
| `viewer/art/` | The art styles (pixel, vector, tabletop) |
| `src/cli-commander.ts` | Claude Code CLI and Codex CLI commanders (one call per turn, JSON moves) |
| `src/match.ts` | Match runner, CLI and replay writer |
| `viewer/` | Replay viewer and its tiny server |
| `docs/design.md` | Game loop, observation, tools, command points, win condition, what's next |
| `docs/research.md` | Similar games, engines, model access notes |
| `docs/web-and-api-plan.md` | Plan for a hosted web version that outside agents play through a REST API, webhooks or MCP |
| `docs/units-and-rules.md` | Proposed empire-themed units and rules, with a recommendation (not built yet) |
| `docs/bring-your-own-commander.md` | Commander cards and the agent protocol |
| `docs/style-options.html` | The art styles side by side |
| `docs/ideas.md` | Later ideas: a real-time mode where speed counts, renaming the repo |

## License

AGPL-3.0 (see [LICENSE](LICENSE)). The code stays open, and anyone who runs a modified copy as a hosted game has to publish their changes too. A client SDK for bots, if one ships later, would be MIT so bot authors can use it in any project.
