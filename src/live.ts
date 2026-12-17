// Live match files for the viewer. Every running match, a comparison game included, writes its own
// replays/live/<id>.json after each turn, so several matches can run at once and the viewer can list them.
// Writes are atomic (tmp file + rename) so the viewer never reads half a file.
// When the match ends the file stays with finished: true; the viewer server clears old ones.

import { mkdirSync, renameSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";

export const LIVE_DIR = join("replays", "live");

export function liveWriter(label: string, dir = LIVE_DIR) {
  mkdirSync(dir, { recursive: true });
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "match";
  const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-${Math.random().toString(36).slice(2, 6)}-${slug}`;
  const file = join(dir, `${id}.json`);
  return {
    file,
    write(replay: unknown) {
      writeFileSync(`${file}.tmp`, JSON.stringify(replay));
      renameSync(`${file}.tmp`, file);
    },
    /** Removes the file, for a match that was abandoned. A finished match keeps its file. */
    discard() {
      if (existsSync(file)) unlinkSync(file);
    },
  };
}
