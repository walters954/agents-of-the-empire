# Online play and hosting

A room gives two players a private match. The browser, the `room` CLI and your own program can all play against one another. A client requests its position, decides locally or asks a model for moves, then submits one complete turn. The server creates the map, validates actions, resolves initiative and decides the winner.

## Host on Vercel

1. Import the Git repository using the **Other** preset, with the repository root as the project root. The build runs `npm run build` and outputs `dist`. The Node function lives at `/api/arena`. Use Node 22.9 or newer.
2. Connect a **private** Vercel Blob store to the project in the environments where online play is needed. The integration sets `BLOB_READ_WRITE_TOKEN`. Keep the store and its token private. Each room has one object and uses conditional writes with its current ETag. The in-memory development store is for a single process.
3. Deploy the production branch. Verify `GET /api/arena` returns `rooms: true` and `local: false`. Then run `npm run check:rooms -- https://your-game.example`. This uses the actual storage service for one 15-round CPU match. Rooms expire 24 hours after the last update.
4. To cover model requests for visitors, add a dedicated **AI Gateway API key** as `AI_GATEWAY_API_KEY` in the Vercel project’s production environment and redeploy. This is an inference key. A Vercel account or deployment token does not belong here. Confirm `sharedModel` shows the chosen model ID in `GET /api/arena`. Configure a provider budget appropriate for your project.

| Server variable | Default | Purpose |
|---|---|---|
| `AI_GATEWAY_API_KEY` | Unset | Enables shared model turns only when room storage is also available |
| `AI_GATEWAY_MODEL` | `google/gemini-2.5-flash-lite` | One server-selected Gateway model for sponsored requests |
| `ARENA_DAILY_CALLS` | `300` | Shared requests allowed across the deployment each UTC day |
| `ARENA_IP_CALLS` | `50` | Shared requests per address each UTC day |

A zero, negative or invalid limit disables sponsorship. The allowance counts attempted requests, including provider errors. Each sponsored request first reserves a slot using a conditional write. A daily counter and day-specific hashes of client addresses expire with the storage TTL. The limits count calls. Actual charges depend on input, output and model pricing. Short per-instance burst limits also apply. A free commander remains available after a quota or provider failure.

The built-in CPU, manual mode and replay demo require no provider. Personal API keys can be used for solo games even without room storage. On the local development server, `npm run dev` loads `.env` and `.env.local`. Setting a Gateway key there enables sponsorship on that server, with counters reset on restart. Use loopback for personal testing.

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

The ISO time in `startedAt` stays the same until a rematch. Both seats use it to identify the replay across reloads. A `turn` request can also update the seat’s public `control` label.

Use the returned IDs. The other moves are `move` or `build_barracks` with `unit_id`, `x` and `y`, and `attack` with `unit_id` and `target_id`. Set `ordered` for a command point spent on a human directive. An empty list passes. Poll while waiting, typically once every 1–2 seconds. A stale submission returns 409. Fetch state again and check the acting seat before spending another model request. Reuse the same version and moves when retrying an interrupted submission.

The server rejects oversized bodies, malformed moves and unknown actions. A 403 means that token cannot use the requested seat, 404 indicates a missing or expired room and 429 indicates a rate or usage limit.
