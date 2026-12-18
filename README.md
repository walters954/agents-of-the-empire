# Agents of the Empire

A turn-based strategy game for humans and AI commanders. Gather ore, build barracks and defend your keep on a 10×10 battlefield. Play for free, hand command to a model, or bring an agent you wrote yourself.

[**Play Agents of the Empire**](https://agents-of-the-empire.vercel.app/) · [Invite a friend](https://agents-of-the-empire.vercel.app/#host) · [Watch a battle](https://agents-of-the-empire.vercel.app/viewer/replays.html#match=sample)

## Play locally

With Node.js 22.9 or newer, run

```bash
npm ci
npm run dev
```

Open [the game](http://127.0.0.1:5173/). No account or key is required for manual or built-in play.

| Mode | What to do |
|---|---|
| Single Player | Name your armies, choose control for each, and pick a map and round limit. For a first game, try Manual against Easy on Crown Valley. |
| Multiplayer | Create a private room and share the link, show a QR code, or send an eight-character code. Both players choose their own controls. A rematch swaps starting sides. |
| Pass & Play | Share one device and pass it over at the handoff screen. Each commander gets their own view. |
| Replays | Watch the demo or your last 12 finished matches in this browser. Step through either commander’s perspective or the whole field. **Share replay** creates a link for a finished game, including both army names and all moves. |

Your first worker is already selected. Click the gold crystal or **Gather**. Both workers can gather in the first turn. Keep 15 ore for a barracks or train more workers at the HQ. Green markers show ready pieces. Select a dotted tile to move, a red target to attack, or a highlighted building site to build. **Auto-fill** proposes unused orders using the free CPU. Select the **planned** count to review or rewind to any order. **Undo** works until you submit the turn.

Destroy the enemy HQ to win. At the round limit the higher score wins, counting twice the HQ’s remaining HP plus ore and the value of surviving units and barracks. Both players take a turn per round. The first move alternates, so a side sometimes acts twice in succession.

**Keyboard** Use the arrow keys and Enter on the board, N to cycle units, G to gather, B to build, T to train, P to review your orders, S to see your score, U or Ctrl/Cmd+Z to undo, E to end the turn, and Escape to cancel building or open the menu.

### Commanders and models

- **Manual** lets you choose each action. **Built-in** runs locally with three skills and five strategies. Both work with no model service.
- **AI model** lets you enter a model ID, strategy and optional mission. Choose Vercel AI Gateway with a `provider/model` ID, or use an OpenAI or Anthropic key with the provider’s own model ID. Choose a model that supports structured JSON output.
- **Shared model** appears as available when the host configures a dedicated AI Gateway key and storage. The host sets the model and daily limits. After a shared turn, the game shows how many requests may remain for your network today. Personal keys remain available when that allowance runs out.
- Use **Play one turn** or **Auto-play**. Each model-controlled side uses one request per turn, plus any retries you choose. The opponent in a solo battle moves automatically. An order costs 1 command point. You gain one per turn up to 3. Use **Change** to take manual control or swap commanders. In an automated solo match, the menu can toggle a full spectator view. The commanders always play through fog.
- A personal browser key passes through the game server to the selected provider over HTTPS. It is held in tab memory and excluded from saved games, rooms, URLs and replays. Refreshing or exiting clears the model session. Re-enter your key to reconnect. To keep a key entirely on your machine, use the CLI.

A private room expires after 24 hours without an update. Return to the same browser tab to keep your seat. Local development rooms disappear when you stop the server. **Save & exit** keeps completed turns for one local match in that tab. After a refresh, your model seat returns to manual control. A solo AI opponent waits for you to reconnect it or select a free CPU. See [hosting and room protocol](docs/arena.md) for deployment and privacy details.

## Play from the terminal

For a local browser-versus-CLI match, create a room in the browser and use the command in its **Join with a CLI commander** panel. With a hosted game, paste the complete invitation link after `--join`. Each command below is an alternative for one seat.

```bash
npm run room -- --create --cpu hard --field pass --rounds 15
npm run room -- --join ABCD-EFGH --cpu medium
npm run room -- --join ABCD-EFGH --card commanders/examples/fortress/fortress.json
npm run room -- --join ABCD-EFGH --backend codex-cli
npm run room -- --join ABCD-EFGH --backend claude-cli --model sonnet
npm run room -- --join ABCD-EFGH --backend compatible --model your-model
npm run room -- --join ABCD-EFGH --backend shared --fallback medium --replay
```

The default host is `http://127.0.0.1:5173`. Add `--url https://agents-of-the-empire.vercel.app` to create or join a room on the live game. The CLI runs on the player’s machine. Only load agent cards you trust, as they can execute a program. API and signed-in CLI calls use your own credits or plan.

The `shared` backend checks the host’s availability before taking a seat. Add `--fallback medium` to let a CPU finish if a model fails or runs out of allowance. Choose `easy`, `medium` or `hard`. Add `--replay` to print a link to the finished match, including both army names and moves. Keep the CLI open until the game ends.

### Personal model server

The `compatible` backend calls the OpenAI-compatible Chat Completions endpoint. It defaults to `http://127.0.0.1:11434/v1` for a local [Ollama server](https://docs.ollama.com/api/openai-compatibility). For [LM Studio](https://lmstudio.ai/docs/developer/openai-compat/structured-output) or another server, set the base URL in the terminal that launches the game.

```bash
export COMMANDER_BASE_URL=http://127.0.0.1:1234/v1
export COMMANDER_MODEL=your-loaded-model
npm run room -- --join ABCD-EFGH --backend compatible
```

For an authenticated endpoint set `COMMANDER_API_KEY` privately in your shell. Use HTTPS outside loopback. The default `COMMANDER_FORMAT=json_schema` requests a structured turn. Set `json_object` or `prompt` for a model without that feature. Commander cards cannot change the model server address. You can also use `compatible` in match files or comparisons.

## Watch a match live

Run `npm run view`, open [Replays](http://127.0.0.1:5173/viewer/replays.html), and start a terminal match in another window.

```bash
npm run match -- --delay 500
npm run match -- matches/cpu-vs-cpu.json
```

When **Follow live matches** is enabled, the viewer follows new CLI games automatically. Choose a saved file to stop following. The **View** control switches between spectator and commander perspectives. **Turn details** includes actions, commander notes, usage when available and the original observation. **Key moments** jumps to a highlight. Use Space to play or pause, arrow keys to step, and Home or End to jump. Sound starts off. The board supports pixel, vector and tabletop styles. [Art and sound credits](ASSETS.md) include all asset sources.

The loopback server alone exposes the `replays/` directory. Each running CLI match writes its own live file. Finished live entries stay listed for 30 minutes, and unfinished games with no update for two minutes are marked stopped. Browser replays are separate from CLI files.

For stable local names, `npm run view:named` uses [portless](https://github.com/vercel-labs/portless) with `agents-of-the-empire.localhost` and `prompt-commanders.localhost`. Its first run can ask to install a local certificate authority. The default server needs no proxy.

## Terminal matches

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

Use `"preset": "flanker"` in a match file, or `--a-preset flanker` / `--b-preset cautious` on the command line. A `prompt` written next to a preset is added after it, so you can tweak one. The CPU uses each preset to adjust its rules. A model receives the preset as instructions, and the original scripted test bot picks its closest fixed style.

### Computer opponents

The game has built-in computer players, like the CPU in a normal strategy game. They follow fixed rules, make no model calls and cost nothing. They see exactly what an AI commander sees (the same fog and the same tools), so beating one says something about the AI.

| Level | Plays like |
|---|---|
| `easy` | Three workers, sends soldiers in pairs, trains slowly and slips up now and then. Beatable, but it fights back |
| `medium` | Four workers, one barracks, attacks once it has a group of three |
| `hard` | Opens with two soldiers, plans for consecutive turns, spreads workers over safe ore and guards the HQ |

Use `"backend": "cpu", "level": "hard"` in a match file, or `--a-cpu hard` / `--b-cpu easy` on the command line. `--seed N` changes the computer's small choices, so different seeds give different games and the same seed replays the same game. A computer player follows simple orders ("hold", "defend", "attack", "push") and keeps following the last one until you send another.

The viewer labels every seat as **AI** (which model, through which backend) or **Computer** (which level), so you always know what you're watching.

The older `mock` backend is still there as two test bots (`rusher` and `economist`).

### Compare commanders

Plays every entrant against every other one, swapping seats each game, and prints a table:

```bash
npm run compare -- cpu:easy cpu:medium cpu:hard mock:economist --games 10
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

A signed-in CLI runs only for its owner on their machine. The hosted game has no access to it.

### Cost tracking

When usage and pricing are available, terminal matches log costs next to the turn header and show totals for each side. The replay file keeps the totals under `usage` and each turn's figure under `frames[].record.usage`.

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

The Anthropic tool loop can use one to four provider requests per side per turn. Use `--turns` to bound the number of rounds. Pricing and available models depend on the provider.

## Match configs

`matches/*.json` sets each side's name, prompt or preset, backend (`cpu` with a `level`, `mock`, `anthropic`, `gateway`, `compatible`, `claude-cli`, `codex-cli`, `agent`), model, effort, and timed human orders:

```json
{ "turn": 10, "player": "A", "text": "Send two soldiers to guard the center ore." }
```

## Build and verify

```bash
npm run typecheck
npm test
npm run build
npm run match
npm run test:browser
npm run check:rooms
```

The browser tests use system Chrome on macOS when present, otherwise install Chromium with `npx playwright install chromium`. Playwright starts a local game server as needed. You can also install WebKit or Firefox with `npx playwright install webkit firefox` and set `PLAYWRIGHT_BROWSER=webkit` or `PLAYWRIGHT_BROWSER=firefox` before running the browser tests. Run `check:rooms` against a running server or pass a deployment URL after `--`. It plays one private 15-round CPU game with no external model calls and compares the two clients with the replay.

[Deployment instructions](docs/arena.md#host-on-vercel) cover the private Blob store, the optional server-side key and call limits.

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
| `src/arena/` | Shared match, replay and room protocol |
| `src/server/` and `api/arena.ts` | Room service, private storage, model access and Vercel function |
| `src/room.ts` and `src/compatible.ts` | Terminal multiplayer client and personal model server adapter |
| `viewer/game/` | Browser UI, interactions, motion and responsive styles |
| `viewer/` | Replay viewer, static build and local server |
| `docs/design.md` | Game loop, observation, tools, command points, win condition, what's next |
| `docs/research.md` | Similar games, engines, model access notes |
| `docs/web-and-api-plan.md` | Plan for a hosted web version that outside agents play through a REST API, webhooks or MCP |
| `docs/units-and-rules.md` | Proposed empire-themed units and rules, with a recommendation (not built yet) |
| `docs/bring-your-own-commander.md` | Commander cards and the agent protocol |
| `docs/style-options.html` | The art styles side by side |
| `docs/ideas.md` | Later ideas: a real-time mode where speed counts, renaming the repo |

## License

AGPL-3.0 (see [LICENSE](LICENSE)). The code stays open, and anyone who runs a modified copy as a hosted game has to publish their changes too. A client SDK for bots, if one ships later, would be MIT so bot authors can use it in any project.
