# Agents of the Empire research: prompt-driven AI commander strategy game (POC)

Date: 2026-12-17. Scope: prior art, stack, model calls, design lessons. Anything not confirmed by an opened source is marked **(unverified)**.

## 1. Prior art

**Programming / AI-driven strategy games**

- **Screeps** (World and Arena): you script units in real JavaScript. World is a slow persistent MMO; Arena is fast 1v1 with seasons, ratings and asynchronous PvP. Lesson: async matches plus a rating ladder work fine when players aren't online together. The CPU-per-tick budget is common knowledge but wasn't on the page I opened **(unverified)**. https://store.screeps.com/ , https://store.steampowered.com/app/464350/Screeps_World
- **Gladiabots**: squads are programmed in a visual editor that builds a graph of conditions and actions (gather, attack, retreat, keep distance). Has online ranked and asynchronous matches. Lesson: non-coders can program unit "personality", close to our prompt idea. https://wiki.gladiabots.com
- **Halite** (Two Sigma, 2016 to 2020; Halite IV hosted on Kaggle): bots can be written in any language and the project is open source. Lesson: a simple resource-gathering ruleset is enough for deep competition. The rating method isn't named on the page **(unverified)**. https://en.wikipedia.org/wiki/Halite_AI_Programming_Competition
- **Battlecode** (MIT): each unit runs under a per-turn bytecode budget (15,000 for some units in 2021), and matches can be watched in a visualizer. It has a scrimmage leaderboard plus sprint, qualifying and double-elimination tournaments. Lesson: fixed compute budgets keep the game fair, and a replay viewer is core to the game. Engine determinism isn't stated in the post **(unverified)**. https://web.mit.edu/agrebe/www/battlecode/21/index.html
- **AI Arena**: players train AI fighters and watch them fight (crypto/NFT based, so not a model for our economics). https://gamesbeat.com/ai-arena-lets-you-train-ai-characters-and-test-them-in-a-fighting-game/

**LLM-vs-LLM benchmarks and arenas**

- **Kaggle Game Arena** (Google DeepMind): chess (Elo), Werewolf ("Equilibrium Rating") and heads-up poker. Daily livestreams have expert commentary, and the Werewolf board shows average inference cost per game. Lesson: spectating with commentary sells it, and cost per game is worth showing. https://blog.google/innovation-and-ai/models-and-research/google-deepmind/kaggle-game-arena-updates/
- **Game Reasoning Arena** harness: each turn gives a `state_string`, the `legal_actions` and a prompt. The model answers in JSON `{reasoning, action}`, and illegal moves are checked and logged. Lesson: always hand the model the legal-action list and a strict output schema. https://arxiv.org/html/2508.03368v3
- **TextStarCraft II**: turns SC2 into text. "Chain of Summarization" summarizes each frame, then summarizes across frames into strategy. The agents beat the built-in AI at Harder (Lv5). Lesson: compress the state before the model sees it. https://arxiv.org/abs/2312.11865v3
- **CivBench** (Civ VI via MCP, 76 tools): games run over 300 turns with thousands of tool calls, cost about $31 to $229 per game and take 2 to 8 hours. Agents under-monitored strategic state and carried out only 48 to 66% of the near-term plans they stated. Lesson: long horizons are expensive, and agents forget their own plans, so give them a persistent "diary" or plan slot. https://arxiv.org/pdf/2609.02459
- **Vox Deorum** (Civ V): the LLM sets macro strategy and algorithmic AI does the tactics. It was competitive over 2,327 games, and different LLMs showed distinct play styles. Lesson: the commander/captain split works, and models behave differently enough that swapping models is a real feature. https://arxiv.org/abs/2512.18564v1
- **BALROG / lmgame-Bench**: models do worse with visual input than with text. Naive evaluation is brittle because of perception, sensitivity to prompt wording and data contamination, and light perception and memory scaffolds help. Lesson: use a text/JSON observation, not screenshots. https://huggingface.co/papers/2411.13543 , https://huggingface.co/papers/2505.15146

## 2. Engine / stack options

- **Plain TypeScript sim + HTML canvas**: no dependencies. The same sim runs on the server (Node) and in the browser, which suits deterministic replays (seeded RNG, an ordered action log). Good enough to draw a small grid.
- **Phaser** (MIT, JS/TS): a full 2D framework with scenes, input, audio and physics. Phaser 4 has a rewritten WebGL renderer, and there's no WebGPU path. https://app.cinevva.com/guides/web-game-engines-comparison.html
- **PixiJS** (MIT, v8): a renderer only, so you bring the game systems. A good fit when the sim is already separate and you only need fast drawing. Same source.
- **Godot** (MIT): a full editor. Web export runs WebGL 2 on the Compatibility renderer, Godot 4 C# can't export to web, and threaded builds need cross-origin isolation. Same source.
- **Unity WebGL**: reuses C# skills, but has commercial terms and plug-in and memory differences on web. Same source.
- **Recommendation**: for the POC, a headless TS sim package plus canvas or PixiJS for the view. Later, keep the same TS sim as the authoritative server and move the client to Phaser 4 (web-first). Godot is the pick only if a native desktop or mobile client becomes the goal. Never let the renderer own game state.

## 3. Calling models

- **Vercel AI Gateway, Anthropic-compatible**: yes. You use `@anthropic-ai/sdk` with `baseURL: 'https://ai-gateway.vercel.sh'` (no `/v1`) and `apiKey: process.env.AI_GATEWAY_API_KEY`. The Vercel OIDC token also works. It supports `/v1/messages` with streaming, tools, extended thinking, structured outputs, count_tokens and batches. https://vercel.com/docs/ai-gateway/sdks-and-apis/anthropic-messages-api
- **Model ids** are `provider/model`. The list includes `anthropic/claude-sonnet-5.5`, `anthropic/claude-haiku-5.5`, `anthropic/claude-opus-5.5` and many cheap non-Anthropic models (for example `deepseek/deepseek-v4-flash`, `google/gemini-3.1-flash-lite`). Swapping models is a one-string change. https://vercel.com/ai-gateway/models.md
- **Prompt caching** passes through via `cache_control: {type: 'ephemeral'}`. The minimum is about 1,024 tokens, and the TTL is 5 minutes, refreshed on each hit. Put rules, tool schemas and the commander prompt in a stable cached prefix, and the per-turn observation after it. Same Vercel doc.
- **Vercel AI SDK**: tools are defined with `tool({description, inputSchema: zod, execute})`. Current docs use `stopWhen: isStepCount(n)`; the v5 docs used `stepCountIs` **(check which version is installed)**. Examples pass gateway-style strings like `"anthropic/claude-sonnet-5.5"`. Use it if you want one provider-neutral API. https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling.md , https://ai-sdk.dev/v5/docs/reference/ai-sdk-core/step-count-is
- **Anthropic SDK directly**: simplest if Claude-only; the same code moves to the gateway by changing only the base URL.
- **Cost / latency**: CivBench shows that full LLM games get expensive. Keep it to one commander call per turn with a capped number of tool calls, and run small cheap "captain" models (Haiku-class or flash-class) for per-unit tactics. Use the Batch API for offline tournaments, since batches don't support streaming. Record tokens and cost per match.

## 4. Design lessons

- **Observation**: a compact text grid (one char per tile) plus a JSON unit list and the legal actions, all fog-filtered. Never use screenshots (BALROG). Add a short persistent "plan/diary" field the agent rewrites each turn (CivBench).
- **Action validation**: tools take structured args. The sim validates each one and returns a clear error, the commander gets a small retry budget, and after that the action becomes a no-op. Log illegal actions as a stat (Game Reasoning Arena).
- **Fog of war**: compute visibility in the sim and only serialize visible tiles. Never trust the model to "ignore" hidden info.
- **Command points**: human orders cost points that refill on a fixed turn schedule. Orders are injected as a clearly labelled "Orders from your human" block, and the sim logs them for replays.
- **Fairness**: ranked play locks the model id, the prompt version, temperature and the tool budget at match start. Run simultaneous turns, or alternate turns with a fixed seed, so the same seed and the same model outputs reproduce the replay. Show cost per match, as Kaggle does.
- **Prompt injection**: unit names, chat and opponent prompts are untrusted input to the other agent (OWASP LLM01). Restrict names to a short charset, never put the opponent's free text in the observation (or quote and label it as untrusted data), and keep each player's prompt private. https://genai.owasp.org/llmrisk/llm01-prompt-injection/

## Recommendation for the POC

- Build a headless deterministic TypeScript sim: a 12x12 grid, seeded RNG, simultaneous turns, and the tools `gather/build/move/attack` plus `write_plan`. Every match saves a JSON action log that replays exactly.
- Render with canvas or PixiJS from the replay log only. Plan to move to Phaser 4 later on the same sim.
- Call models through `@anthropic-ai/sdk` pointed at `https://ai-gateway.vercel.sh` with `AI_GATEWAY_API_KEY`, so any gateway model id (for example `anthropic/claude-sonnet-5.5` vs a flash model) can be swapped per commander.
- Cache a stable prefix (rules, tools, personality prompt), send a compact fog-filtered text/JSON observation, and cap tool calls per turn.
- Add command points (for example 3, refilling 1 every 5 turns, as a starting guess to tune), a locked model for "ranked", sanitized unit names, and cost per match shown in the results.
- Run a small local round-robin between prompts and models to check that behaviour differs, before building matchmaking or ratings.
