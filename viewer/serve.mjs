// Tiny static server for the replay viewer: http://localhost:5173
import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { join, normalize, extname } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const port = Number(process.env.PORT ?? 5173);
const types = { ".html": "text/html", ".json": "application/json", ".js": "text/javascript" };

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  try {
    if (url.pathname === "/replays/") {
      const files = (await readdir(join(root, "replays"))).filter((f) => f.endsWith(".json")).sort().reverse();
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(files));
      return;
    }
    const rel = url.pathname === "/" ? "viewer/index.html" : url.pathname.slice(1);
    const path = normalize(join(root, rel));
    if (!path.startsWith(join(root, "viewer")) && !path.startsWith(join(root, "replays"))) throw new Error("no");
    const body = await readFile(path);
    res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" }).end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(port, () => console.log(`Replay viewer: http://localhost:${port}  (Ctrl+C to stop)`));
