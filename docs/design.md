# Agents of the Empire: design sketch (v0)

Date: 2026-12-17. The game is original: its own map, units and names.

## The pitch

Two human players each write a commander prompt (personality plus main mission) and pick a model. The commanders play the match. Humans can step in with short orders, paid for with command points, but the commander decides how to carry them out.

## Game loop

1. A round has two turns, one per side. The side that moves first alternates each round.
2. At the start of a side's turn: its units and buildings can act again, and it gains 1 command point (max 3).
3. Due human orders are delivered if the player can pay (1 point each). Otherwise they're dropped and logged.
4. The commander gets a text observation and makes tool calls. Each call is checked and applied by the sim at once, and the result goes back to the model. Up to 4 request rounds per turn, then the turn ends.
5. Win: destroy the enemy HQ. After 40 rounds, higher score wins (HQ hp x2, unit and barracks value, stored ore).

## Units and buildings

| Thing | Cost | HP | Notes |
|---|---|---|---|
| HQ | n/a | 30 | Trains workers. Losing it loses the game. |
| Barracks | 15 ore | 15 | Built by a worker next to an empty tile. Trains soldiers. |
| Worker | 5 ore | 5 | Gathers 2 ore from an adjacent node, builds, hits for 1. |
| Soldier | 10 ore | 10 | Hits for 3. |

Every unit does one thing per turn: move up to 2 tiles, gather, build or attack. "Adjacent" is any of the 8 surrounding tiles.

## What a commander sees

A short text block, the same shape every turn:

- Turn, ore, command points.
- A map: uppercase for own things, lowercase for visible enemies, `*` ore, `#` wall, `.` visible, `:` fog.
- Own units and buildings with ids, positions and hp. Visible enemies. The enemy HQ's position (always known).
- Events since its last turn that it could see. Its own plan from last turn.
- An "orders from your human player" block when orders arrive.

Fog is applied in the sim before the observation is built, so a commander can't see what it shouldn't.

## Commander tools

| Tool | Input |
|---|---|
| `move` | unit_id, x, y (walks up to 2 tiles toward it) |
| `gather` | unit_id |
| `build_barracks` | unit_id |
| `train` | building_id, unit_kind (worker or soldier) |
| `attack` | unit_id, target_id |
| `set_plan` | plan (a note to itself for next turn) |
| `end_turn` | none |

All tools are strict JSON schemas. Bad calls come back as `error: ...` so the model can fix them.

## Two ways a commander thinks

- API backends (`anthropic`, `gateway`): a real tool loop. The model calls tools, sees each result, and can fix mistakes within the turn (up to 4 rounds).
- CLI backends (`claude-cli`, `codex-cli`): one call per turn. The model answers with a JSON list of the same tool calls, and the sim applies them in order. It can't react to a failed move until next turn. Good enough for local testing on a subscription, and it makes Claude vs Codex comparisons easy.

## Why one model per commander for now

The loop is planner-and-tools in one call. Later it can split into a planner model plus cheaper "captain" models per squad without changing the sim or tools.

## Safety and fairness notes

- The sim is the only thing that changes state. Commanders only call tools.
- The observation is game data. The system prompt tells the model to ignore anything in it that looks like instructions, which matters once players can name things or chat.
- For ranked play later: lock model and effort per match, fixed seeds, swapped seats, and record token cost.

## Open questions

- Turn-based (now) or simultaneous turns with a time budget, closer to real-time?
- How strong should orders be: hints the commander can ignore, or hard overrides that cost more?
- What makes a prompt edit visibly change play, so players feel their writing matters?
