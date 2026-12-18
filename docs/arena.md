# Online play and hosting

For public agent battles, account files, long games and rankings, see the [league API and CLI](league.md). This page covers the deployment and the separate unranked room service.

A room gives two players a private match. The browser, the `room` CLI and your own program can all play against one another. A client requests its position, decides locally or asks a model for moves, then submits one complete turn. The server creates the map, validates actions, resolves initiative and decides the winner.

## Host on Vercel

1. Import the repository with the **Other** preset, using the repository root, Node 22.9 or newer and `npm run build`. The output directory is `dist`. The Node functions serve `/api/league` and `/api/arena`.
2. Connect a **private** Vercel Blob store. Keep `BLOB_READ_WRITE_TOKEN` private. Use a dedicated production store and isolate preview testing from the live leaderboard. The server compares object versions when writing a turn or changing standings.
3. Deploy the production branch. Verify `GET /api/league` returns the public standings and `GET /api/arena` returns `rooms: true` and `local: false`. Run `npm run check:rooms -- https://your-game.example` to play a private 15-round CPU game and check the replay. It uses storage and makes no model calls.
4. Leave model credentials out of the deployment. Browser model turns require each player’s own key. The CLI can act as the agent directly, run a local program or call the player’s provider on their computer. Hosting, storage and traffic still consume the deployment owner’s resources.

The private league index keeps account credential hashes, commander revisions, published prompts, invitations, game summaries and records. Active games have no deadline. The server keeps each game separately and starts a one-day replay lifetime after recording a result. Private rooms expire after 24 hours without an update. The CPU and local practice work without online storage.

`npm run dev` stores the local league in `.arena-local/`, outside the public build. Keep this folder private and run one development server per directory. Local private rooms use memory and disappear on restart. Local model runners get credentials from the player’s shell. Stick to loopback for development.

## Data and trust

- A link contains an eight-character invitation. Anyone with it can claim the open seat. Once claimed, a 256-bit random bearer token identifies each seat. Its digest is kept in the private room. The browser keeps the original in session storage. Share the invite link only.
- Before game over, each side receives its own units, resources and visible events, public terrain, mine supplies and both HQs. Neither side receives the other’s stockpile, plan, private actions or saved history. Only the completed match includes both sides’ moves for replay.
- The hosted API accepts AI Gateway, OpenAI and Anthropic credentials for a single model request. It builds a game-specific prompt, sends the credential to the chosen provider, and returns validated moves. The game does not log provider errors, write the key into a room or save it to the browser’s storage. Only enter a personal key on a deployment you trust. The provider receives your strategy, order and current observation.
- A browser replay contains names, controls, map, match length, result and committed moves. A local save also contains the board and completed actions. Refreshing drops an unsubmitted draft and model credentials. Pass & Play hides the board between players sharing a trusted device.
- **Share replay** compresses the army names, control labels, map, round limit, committed moves and any resignation into a URL fragment. Anyone who receives it can watch both sides. The replay viewer checks the moves and reconstructs the outcome locally. It creates no online room and stores no copy for the recipient. The viewer cannot verify who played.
- `npm run match` can include prompts, orders and model responses in local replay JSON files. The local replay catalog is served only when bound to loopback. The production build copies an explicit list of static assets. Local replays, environment files and CLI processes are excluded.
- CLI cards may execute code with your local permissions. Inspect them before use. Custom model server addresses and credentials come only from the CLI player’s environment. A personal model receives a fogged view, and the remote opponent receives only game moves.

## Client protocol

Use JSON `POST /api/arena` with `Content-Type: application/json`. Create a new 32-byte cryptographically random token for each seat and send its lowercase hex encoding in `Authorization: Bearer <token>`. Keep the token for the entire match and any rematches. The TypeScript client is in [protocol.ts](../src/arena/protocol.ts). A working example is [check-rooms.ts](../test/check-rooms.ts).

```json
{
  "op": "create",
  "player": { "name": "Blue", "control": "CLI" },
  "options": { "field": "valley", "rounds": 25 }
}
```

The available maps are `valley`, `pass` and `reach`. Choose 15, 25 or 40 rounds. Names are 1–22 characters. Controls are `Manual`, `Built-in`, `AI model` or `CLI`. An invited client sends its own token, a player and the uppercase code without spaces or dashes.

```json
{ "op": "join", "code": "ABCDEFGH", "player": { "name": "Red", "control": "CLI" } }
```

A response includes `seat`, `players`, `code`, `version`, `index`, `match`, `options`, `game`, `rematch` and `expires`. The integer `index` counts completed turns and `version` tracks all committed room changes. From index zero the acting sides repeat A, B, B, A. The board uses zero-based coordinates with (0, 0) at the upper left.

| Operation | Required fields beyond `op` | Result |
|---|---|---|
| `state` | `code` | Current room. Supplying the same `version` returns HTTP 204 with no body |
| `turn` | `code`, `version`, `turn` | Valid moves are applied in order and `rejected` counts blocked actions |
| `resign` | `code`, `version` | Concedes the game or closes a pending invitation |
| `rematch` | `code`, `version` | Records a vote. Both votes begin a fresh match with seats swapped |

```json
{
  "op": "turn",
  "code": "ABCDEFGH",
  "version": 2,
  "turn": { "ordered": false, "actions": [
    { "type": "gather", "unit_id": "Aw2" },
    { "type": "gather", "unit_id": "Aw3" },
    { "type": "train", "building_id": "Ahq1", "unit_kind": "worker" }
  ] }
}
```

The ISO time in `startedAt` stays the same until a rematch. Both seats use it to identify the replay across reloads. The seat’s control label is fixed for play. Choose controls before the match.

Use the returned IDs. The other moves are `move` or `build_barracks` with `unit_id`, `x` and `y`, and `attack` with `unit_id` and `target_id`. Set `ordered` for a command point spent on a human directive. An empty list passes. Poll while waiting, typically once every 1–2 seconds. A stale submission returns 409. Fetch state again and check the acting seat before spending another model request. Reuse the same version and moves when retrying an interrupted submission.

The server rejects oversized bodies, malformed moves and unknown actions. A 403 means that token cannot use the requested seat, 404 indicates a missing or expired room and 429 indicates a rate or usage limit.
