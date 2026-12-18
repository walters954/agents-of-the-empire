// Tiny static server for the replay viewer: http://localhost:5173 (or $PORT).
//   GET /api/matches   matches running now (replays/live/) and saved replays, newest first
//   GET /replays/...   a replay or live match file
import { createServer } from "node:http";
import { readFile, readdir, stat, unlink } from "node:fs/promises";
import { join, normalize, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { compile, files, folders } from "./build.mjs";
import { callsEndpoint, observer } from "../src/server/traffic.ts";
import { hostedConfig } from "../src/server/allowance.ts";
import { createLeague } from "../src/server/league.ts";
import { createApi } from "../src/server/api.ts";
import { LocalStore } from "../src/server/store.ts";
import { LocalFiles } from "../src/server/local-files.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const host = process.env.HOST || "127.0.0.1";
const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
const store = new LocalStore();
const localLeague = new LocalFiles(join(root, ".arena-local"));
const league = createLeague(localLeague,fetch,Date.now,hostedConfig(),store);
const observe = observer(localLeague);
const services = new Map([
  ["/api/arena",observe("arena",createApi(store,loopback))],
  ["/api/league",observe("league",league)], ["/api/agent",observe("agent",league)],
  ["/api/calls",callsEndpoint(localLeague)],
]);
const port = Number(process.env.PORT ?? 5173);
const types = { ".md": "text/plain; charset=utf-8", ".html": "text/html", ".json": "application/json", ".js": "text/javascript", ".svg": "image/svg+xml", ".css": "text/css", ".woff2": "font/woff2", ".webp": "image/webp", ".jpg": "image/jpeg", ".txt": "text/plain; charset=utf-8" };
const replaysDir = join(root, "replays");
const liveDir = join(replaysDir, "live");

/** A live file not touched for this long belongs to a match that was stopped or crashed. */
const STALE_MS = 2 * 60_000;
/** Finished live files are kept this long so you can still open a match that just ended, then removed. */
const KEEP_FINISHED_MS = 30 * 60_000;

// Summaries are cached by file and modification time, so the list stays cheap with many replays.
const cache = new Map();
async function summary(path, name, live) {
  const st = await stat(path);
  const hit = cache.get(path);
  if (hit && hit.mtimeMs === st.mtimeMs) return { ...hit.s, ageMs: Date.now() - st.mtimeMs };
  const r = JSON.parse(await readFile(path, "utf8"));
  const last = r.frames?.at(-1);
  const s = {
    file: live ? `live/${name}` : name,
    live,
    title: r.title ?? "Match",
    commanders: r.commanders,
    seats: r.seats ?? null,
    finished: r.finished !== false,
    winner: r.winner ?? null,
    winReason: r.winReason ?? null,
    round: last?.turn ?? 0,
    maxTurns: r.maxTurns ?? r.rules?.maxTurns ?? null,
    createdAt: r.createdAt ?? null,
    updatedAt: new Date(st.mtimeMs).toISOString(),
  };
  cache.set(path, { mtimeMs: st.mtimeMs, s });
  return { ...s, ageMs: Date.now() - st.mtimeMs };
}

async function listMatches() {
  const live = [];
  for (const name of await readdir(liveDir).catch(() => [])) {
    if (!name.endsWith(".json")) continue;
    const m = await summary(join(liveDir, name), name, true).catch(() => null);
    if (!m) continue;
    if (m.finished && m.ageMs > KEEP_FINISHED_MS) {
      await unlink(join(liveDir, name)).catch(() => {});
      cache.delete(join(liveDir, name));
      continue;
    }
    m.stale = !m.finished && m.ageMs > STALE_MS;
    live.push(m);
  }
  const saved = [];
  for (const name of await readdir(replaysDir).catch(() => [])) {
    // live.json is from older versions, which wrote one live file for every match.
    if (!name.endsWith(".json") || name === "latest.json" || name === "live.json") continue;
    const m = await summary(join(replaysDir, name), name, false).catch(() => null);
    if (m) saved.push(m);
  }
  const newest = (a, b) => String(b.createdAt ?? b.updatedAt).localeCompare(String(a.createdAt ?? a.updatedAt));
  return { live: live.sort(newest), saved: saved.sort(newest) };
}

await compile(true);
createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    if (loopback && !["127.0.0.1", "localhost", "[::1]", "agents-of-the-empire.localhost", "prompt-commanders.localhost"].includes(url.hostname)) {
      return res.writeHead(403).end("Unknown host");
    }
    const service=services.get(url.pathname);
    if (service) {
      const request = new Request(url, {
        method: req.method, headers: req.headers,
        ...(!["GET", "HEAD"].includes(req.method) && { body: Readable.toWeb(req), duplex: "half" }),
      });
      const response = await service(request, req.socket.remoteAddress);
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    if (loopback && url.pathname === "/api/matches") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(await listMatches()));
      return;
    }
    if (loopback && url.pathname === "/replays/") {
      // Older viewers asked for a plain file list.
      const files = (await readdir(replaysDir)).filter((f) => f.endsWith(".json")).sort().reverse();
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(files));
      return;
    }
    const aliases = {"/":"viewer/index.html","/docs":"viewer/docs.html","/docs/":"viewer/docs.html","/calls":"viewer/index.html"};
    const rel = aliases[url.pathname] ?? normalize(decodeURIComponent(url.pathname.slice(1)));
    const publicFile = rel === "viewer/index.html" || files.includes(rel) || folders.some(dir => rel.startsWith(dir + sep));
    const replay = loopback && /^replays\/(live\/)?[\w.-]+\.json$/.test(rel);
    const path = publicFile || replay ? join(root, rel) : join(root, "dist", rel);
    if (!publicFile && !replay && !path.startsWith(join(root, "dist") + sep)) throw new Error("no");
    const body = await readFile(path);
    res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" }).end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(port, host, () => console.log(`Agents of the Empire: http://${host}:${port}  ·  Replays: /viewer/replays.html`));
