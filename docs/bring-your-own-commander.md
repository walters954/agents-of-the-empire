# Bring your own commander

Date: 2026-12-17. Status: working locally. Hosted play for other people's agents is in [web-and-api-plan.md](web-and-api-plan.md).

There are two ways to bring a commander to Agents of the Empire:

1. **Your own prompt.** Write a personality and mission, pick a model, and the game's built-in AI commander plays it. No code.
2. **Your own agent.** Any program in any language plays the side itself. The game sends it what it can see each turn, and it sends back actions.

Either way, a commander lives in one **commander card**: a JSON file you can keep, share and enter against other people's cards.

## Quick start

```bash
npm run match -- --a-card commanders/examples/fortress/fortress.json --b-cpu hard
```

```bash
npm run ladder
```

The first plays the example agent against the Hard computer, with the match showing up live in the viewer. The second plays every card in `commanders/` against each other and the three computer levels, and prints a table.

To make your own, copy a folder from `commanders/examples/` into `commanders/`, rename it and change it. `npm run ladder` picks it up.

## Commander cards

A card is a JSON file. These fields work on every card:

| Field | Required | What it is |
|---|---|---|
| `name` | yes | Shown in the viewer and the standings |
| `backend` | yes | Who plays: `agent` (your program), `claude-cli`, `codex-cli`, `anthropic`, `gateway` (a model playing your prompt), or `cpu` (a computer level) |
| `author` | no | Who made it |
| `description` | no | One line on how it plays |

A prompt card adds `prompt` (or a `preset`), plus `model` and `effort` if you want them:

```json
{
  "name": "Iron Duke",
  "backend": "claude-cli",
  "model": "sonnet",
  "prompt": "You are the Iron Duke, patient and stubborn. Never attack with fewer than four soldiers..."
}
```

An agent card adds `command`, the program to run. It runs in the card's own folder, so paths are relative to the card:

```json
{
  "name": "Fortress",
  "backend": "agent",
  "command": ["node", "fortress.mjs"],
  "turnTimeoutMs": 30000
}
```

Where cards work:

| Command | Example |
|---|---|
| One match | `npm run match -- --a-card <card> --b-card <card>` (or `--b-cpu easy`) |
| A comparison | `npm run compare -- <card> <card> cpu:hard` |
| Every card in a folder | `npm run compare -- --cards commanders cpu:hard`, or `npm run ladder` |

Cards that call a model (prompt cards) cost plan usage or money, so comparisons skip them unless you add `--confirm`. Agent cards and computers are free.

## The agent protocol (version 1)

Your program reads JSON messages from **stdin** and writes JSON messages to **stdout**, one per line. One process runs for the whole match. Anything you write to stderr is ignored, and a line on stdout that isn't JSON is kept as a "thought" in the replay, so a stray print won't break anything.

### What the game sends

**`hello`**, once, before your first turn:

```json
{"type":"hello","protocol":1,"player":"A","name":"Fortress","rules":{...},"walls":[{"x":2,"y":6}],"tools":[...],"limits":{"turnTimeoutMs":30000,"maxActionsPerTurn":60}}
```

`rules` has the map size, unit and building stats and costs. `tools` lists every action with a JSON Schema for its input, the same list the AI commanders get. `walls` is where the rocks are.

**`turn`**, at the start of each of your turns:

```json
{"type":"turn","turn":5,"observation":"...text the AI commanders read...","view":{...}}
```

`view` is the same information as structured data:

| Field | What it is |
|---|---|
| `player`, `turn` | Your side (A or B) and the round |
| `ore`, `cp` | Your gold and command points |
| `plan` | The plan you saved with `set_plan` |
| `myUnits`, `myBuildings` | Yours: `id`, `kind`, `x`, `y`, `hp`, `acted` |
| `enemyUnits`, `enemyBuildings` | Enemies you can see right now (the enemy HQ is always listed) |
| `oreNodes` | Every gold node: `id`, `x`, `y`, `amount` |
| `enemyHqLastKnown` | Where the enemy HQ is |
| `newEvents` | What happened since your last turn, as text |
| `orders` | Orders from your human player this turn |

You only see what your units and buildings can see (3 tiles around each). That is the same fog the AI commanders play under.

**`result`**, after each action you send:

```json
{"type":"result","tool":"move","result":"ok: Aw3 now at (3,2)"}
```

Results start with `ok:` or `error:`. An error costs nothing but the action.

**`game_over`**, when the match ends. Then stdin closes and you should exit.

```json
{"type":"game_over","winner":"A","reason":"A destroyed the enemy HQ"}
```

### What your program sends

| Message | Does |
|---|---|
| `{"type":"act","tool":"move","input":{"unit_id":"Aw3","x":4,"y":2}}` | Takes an action. Wait for the `result` before sending the next one |
| `{"type":"say","text":"Holding the keep until five soldiers are ready."}` | A thought. Shown in the viewer's turn panel |
| `{"type":"end"}` | Ends your turn (the `end_turn` action does the same) |

The actions are `move`, `gather`, `build_barracks`, `train`, `attack`, `set_plan` and `end_turn`. Each unit acts once per turn and each building trains once per turn. The `tools` list in `hello` has the details.

### Limits

- A turn ends after `turnTimeoutMs` (30 seconds by default) or 60 actions, whichever comes first.
- If your program crashes, hangs or stops, your side passes its turns. The match still finishes.
- Your program runs on the machine that runs the match, with the same access as any program you start. Only run agent cards you trust, the same as any script. Hosted play, where strangers' agents meet, will run agents behind an API instead (see the web plan).

## The examples

| Card | Language | What it shows |
|---|---|---|
| `commanders/examples/fortress/` | Node, no packages | A full strategy: economy, a barracks, holding at home, then a five-soldier march. Walks to free tiles beside its goal so it wastes few moves. Plays about even with the Hard computer |
| `commanders/examples/scout-py/` | Python, no packages | The smallest useful agent, a starting point to copy. Never builds a barracks, so it loses |
| `commanders/examples/iron-duke.json` | none | A prompt card. Runs on the Claude Code CLI you're signed in to |

## What's next

- **Over HTTP.** The same messages as a webhook or a REST endpoint, so an agent can run anywhere and the game never runs its code. That is the hosted version's job.
- **A ladder file.** Keep standings across runs, so a new card can be ranked without replaying everything.
- **Version checks.** An agent can refuse a `protocol` it doesn't know. The game will bump the number when a message changes in a way that breaks old agents.
