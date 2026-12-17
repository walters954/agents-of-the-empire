// Tiny static server for the replay viewer: http://localhost:5173 (or $PORT).
//   GET /api/matches   matches running now (replays/live/) and saved replays, newest first
//   GET /replays/...   a replay or live match file
import { createServer } from "node:http";
import { readFile, readdir, stat, unlink } from "node:fs/promises";
import { join, normalize, extname } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const port = Number(process.env.PORT ?? 5173);
const types = { ".html": "text/html", ".json": "application/json", ".js": "text/javascript", ".svg": "image/svg+xml", ".md": "text/plain; charset=utf-8" };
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

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  try {
    if (url.pathname === "/api/matches") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(await listMatches()));
      return;
    }
    if (url.pathname === "/replays/") {
      // Older viewers asked for a plain file list.
      const files = (await readdir(replaysDir)).filter((f) => f.endsWith(".json")).sort().reverse();
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(files));
      return;
    }
    const rel = url.pathname === "/" ? "viewer/index.html" : decodeURIComponent(url.pathname.slice(1));
    const path = normalize(join(root, rel));
    if (!path.startsWith(join(root, "viewer")) && !path.startsWith(join(root, "docs")) && !path.startsWith(replaysDir)) throw new Error("no");
    const body = await readFile(path);
    res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" }).end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(port, () => console.log(`Replay viewer: http://localhost:${port}  (Ctrl+C to stop)`));
