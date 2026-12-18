// Join a friend's web game with a trusted local bot or signed-in CLI.
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { makeCommander, type CommanderConfig } from "./commanders.ts";
import { loadCard } from "./cards.ts";
import { applyPreset } from "./presets.ts";
import { activeSide } from "./arena/match.ts";
import { ApiError, CODE, newToken, normalizeCode, post, prettyCode, type RoomView } from "./arena/protocol.ts";
import { propose } from "./arena/commander.ts";

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    create: { type: "boolean" }, join: { type: "string" },
    name: { type: "string" }, card: { type: "string" }, cpu: { type: "string" },
    backend: { type: "string" }, model: { type: "string" }, prompt: { type: "string" },
    rounds: { type: "string", default: "25" }, field: { type: "string", default: "valley" },
    delay: { type: "string", default: "800" }, help: { type: "boolean" },
  },
});

const usage = `npm run room -- --create [--cpu medium] [--field valley|pass|reach] [--rounds 15|25|40]
npm run room -- --join CODE [--card path.json | --backend claude-cli|codex-cli|compatible|gateway|anthropic | --cpu easy|medium|hard]
Use --backend compatible --model NAME with COMMANDER_BASE_URL for a personal model server.
Add --url https://your-host to play online or use --join with the full invitation link.
Only load commander cards you trust. CLI and API models use your own plan or credits.`;
if (values.help) { console.log(usage); process.exit(0); }

function commanderConfig(): CommanderConfig {
  if (values.card) return applyPreset(loadCard(values.card));
  const backend = values.backend ?? "cpu";
  const cpu = values.cpu ?? "medium";
  if (cpu !== "easy" && cpu !== "medium" && cpu !== "hard") throw new Error(usage);
  if (backend !== "cpu" && backend !== "codex-cli" && backend !== "claude-cli" && backend !== "gateway" && backend !== "anthropic" && backend !== "compatible")
    throw new Error(usage);
  return {
    name: values.name || (backend === "cpu" ? `CPU ${cpu}` : backend), backend,
    level: cpu, model: values.model,
    prompt: values.prompt || "Build a strong economy, then attack the enemy HQ with a group of soldiers.",
  };
}

async function play() {
  if (!!values.create === !!values.join) throw new Error(usage);
  const link = values.join && /^https?:\/\//.test(values.join) ? new URL(values.join) : undefined;
  const invite = normalizeCode(link ? new URLSearchParams(link.hash.slice(1)).get("room") ?? "" : values.join ?? "");
  if (values.join && !CODE.test(invite)) throw new Error("Use an eight-character code or the complete invitation link.");
  const url = new URL("/api/arena", values.url || link?.origin || "http://127.0.0.1:5173");
  if (link && link.origin !== url.origin) throw new Error("The invitation and --url must be on the same host.");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    throw new Error("Use an HTTPS room URL or localhost.");
  const config = commanderConfig();
  const token = newToken();
  const call = async (body: {op:string; [key:string]:unknown}) => {
    // Joining with the same token and committing the same room version
    // are safe to retry. Always reuse the original model decision.
    for (let n=0; ; n++) {
      try {
        return await post<RoomView | null>(body,token,url.href,AbortSignal.timeout(18_000));
      } catch (error) {
        if (n >= 3 || body.op === "create" || (error instanceof ApiError && error.status < 500)) throw error;
        console.error("Lost contact with the game. Reconnecting…");
        await delay(1200 * 2 ** n);
      }
    }
  };
  const commander = makeCommander(config);
  let reason = "CLI stopped", winner = "draw";
  try {
    const fallback = [...config.name.replace(/[^\p{L}\p{N} ._'-]/gu,"").trim()].slice(0,22).join("");
    const player = { name: values.name || fallback || "Commander", control: "CLI" };
    const room = await call(values.create
      ? { op: "create", player, options: { rounds: Number(values.rounds), field: values.field } }
      : { op: "join", code: invite, player });
    if (!room) throw new Error("Missing room response.");
    const { code, seat } = room;
    console.log(`Room ${prettyCode(code)} · ${url.origin}/#room=${code} · ${seat} as ${commander.label}`);
    let state = room;
    let plan = "";
    while (!state.game.winner) {
      if (!state.players.B || activeSide(state.index) !== seat) {
        await delay(1200);
        state = (await call({ op: "state", code, version: state.version })) ?? state;
        continue;
      }
      const proposal = await propose(commander, state, plan);
      plan = proposal.plan;
      console.log(`Round ${state.game.turn} · ${seat} · ${proposal.actions.length} moves · ${proposal.thoughts}`);
      await delay(Math.max(0, Number(values.delay)));
      try {
        state = (await call({ op: "turn", code, version: state.version, turn: { actions: proposal.actions } }))!;
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 409)) throw error;
        state = (await call({ op: "state", code }))!;
      }
    }
    winner = state.game.winner;
    reason = state.game.winReason!;
    console.log(`Result: ${winner === "draw" ? "draw" : winner + " wins"} (${reason})`);
  } finally {
    commander.close?.({ winner, reason });
  }
}

play().catch(error => { console.error(error.message); process.exitCode = 1; });
