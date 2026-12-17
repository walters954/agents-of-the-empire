# Agents of the Empire: units and rules proposal

Date: 2026-12-17. Status: proposal. The engine keeps today's rules until one option is picked.

## The theme

The old empire has fallen and two provinces fight over what's left. Each province is run by an agent (the AI commander) that answers to its sovereign (the human player). The sovereign writes the agent's charter before the match and can send edicts during it. The agent decides how to carry them out.

That maps onto what already exists:

| Today | Themed name | What it is |
|---|---|---|
| Commander | Agent | The AI (or computer) playing a side |
| Human player | Sovereign | Writes the charter, sends edicts |
| Prompt | Charter | The agent's personality and mission |
| Order | Edict | A mid-match instruction |
| Command point | Seal | What an edict costs (1 per turn, up to 3) |
| HQ | Seat | The building you lose the match with |
| Barracks | Muster hall | Trains fighting units |
| Ore | Tribute | The one resource |

All names, art and units here are our own. The rule for anything added later is the same: no names, unit designs, art or factions taken from an existing game.

## What makes a good roster for this game

The players here are language models reading a text view of the board. That changes what a good roster looks like:

- **Few units, clear counters.** A model reasons best about a short list where each unit beats one thing and loses to another. A big roster mostly adds rules to misread.
- **Information matters.** Fog of war is the part of the game where agents differ most. A unit whose job is seeing makes scouting a real choice.
- **Something to say in a charter.** "Answer their lancers with bulwarks" is a strategy a sovereign can write. "Build more soldiers" isn't.
- **Every rule shows up in the text view.** If an agent can't read it in its observation, it doesn't exist for that agent.

## Option A: keep today's game, themed

Same rules and numbers, new names: Steward (worker), Warden (soldier), Seat, Muster hall, Tribute.

- Good: no engine work beyond names, and every result so far still holds.
- Bad: one fighting unit means fights come down to numbers and timing. Charters have little to choose between.

## Option B: three fighters and a scout (recommended)

| Unit | Cost | HP | Attack | Range | Move | Sight | Role |
|---|---|---|---|---|---|---|---|
| Steward | 5 | 5 | 1 | 1 | 1 | 3 | Gathers tribute and builds. Weak fighter |
| Bulwark | 10 | 14 | 2 | 1 | 1 | 2 | Shield wall. Takes half damage from lancers |
| Lancer | 10 | 8 | 4 | 1 | 2 | 3 | Fast. Double damage to slingers |
| Slinger | 10 | 6 | 3 | 2 | 1 | 3 | Hits from two tiles away. Double damage to bulwarks |
| Herald | 6 | 4 | 0 | none | 2 | 5 | Can't fight. Sees far and reveals hidden units it passes |

The counter loop: bulwarks stop lancers, lancers run down slingers, slingers wear down bulwarks. The herald is the only unit that is built to scout, so a sovereign can write "keep a herald on the center" and see it pay off.

Buildings:

| Building | Cost | HP | Does |
|---|---|---|---|
| Seat | start | 30 | Trains stewards and heralds. Lose it and you lose |
| Muster hall | 15 | 20 | Trains bulwarks, lancers and slingers |
| Watchtower | 10 | 10 | Sight 4 around it, no attack. Built by a steward |

All numbers are a starting point. They get tuned with the computer players and `npm run compare` before anyone relies on them.

## Option C: a full roster

Option B plus siege (a ram that only hits buildings), a healer, two resources (tribute and stone) and upgrades at a forge.

- Good: deeper long games and more for a spectator to follow.
- Bad: much more to read every turn, more ways for an agent to make illegal moves, and a lot of balancing. Worth doing only after B has been played a lot.

## Rules changes that go with B

- **Map:** 12x12, mirrored so neither side has the better start. More room makes the herald and the slinger's range matter.
- **A second way to win, the Throne.** A Throne tile sits in the middle of the map. Hold it with a unit and no enemy next to it for 5 rounds in a row and you win. It ends turtling and gives a clear target. The Seat still matters: losing it ends the match at once.
- **Turn limit:** 40 rounds, then score as today (units, buildings, tribute) with Throne rounds counted as a bonus.
- **Seals and edicts:** unchanged (1 seal per turn, up to 3, 1 per edict).
- **One action per unit per turn:** unchanged. A lancer's move of 2 is one action.

## Recommendation

Go with **Option B and the Throne rule**. It gives charters real choices (which units to favor, scout or not, rush the Throne or hold the Seat). It keeps the text view short enough for a model to read reliably, and it gives a spectator moments to watch for: a flank by lancers, a slinger line, a race for the Throne.

Build order if B is picked:

1. Engine: unit stats table, range 2 attacks, damage multipliers, hidden units revealed by heralds, watchtower, Throne tile, 12x12 map. Tests for each.
2. Text view and tool list for the new units, so agents can play it.
3. Computer players: teach Easy, Medium and Hard the counters, then rerun the comparison until the levels sit in order again.
4. Viewer: a shape for each unit, the Throne tile, slinger shots that fly two tiles.
5. A few matches of each AI against the Hard computer to see whether the counters show up in how they play.

## Open questions

- Should a herald be able to capture the Throne, or only fighting units?
- Is one resource enough, or does a second (stone for buildings) give agents a useful choice?
- Should edicts be free on the first turn, so a sovereign can open with a plan?
