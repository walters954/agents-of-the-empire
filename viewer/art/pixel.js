// Detailed pixel art for Agents of the Empire. Every sprite is drawn here as a 14x14 grid of palette
// letters and scaled 4x onto the board's 56-pixel tiles, so it stays crisp. All original.
//
// Palette letters:  . clear   k outline   T team   t team dark   l team light
//   s skin  h hair  m metal  M metal dark  w wood  W wood dark  g gold  G gold dark
//   S stone  D stone dark  L stone light  y crystal  Y crystal light  c crystal dark  e eye

export const SIZE = 14;

const TEAMS = {
  A: { T: "#3b82f6", t: "#1e40af", l: "#93c5fd" },
  B: { T: "#ef4444", t: "#991b1b", l: "#fca5a5" },
  N: { T: "#9ca3af", t: "#4b5563", l: "#e5e7eb" },
};
const BASE = {
  k: "#12141b", s: "#e2b38c", h: "#5b3a1e", m: "#c7ced8", M: "#6b7380", w: "#9a6a36", W: "#5e3d1c",
  g: "#f2c230", G: "#a87f0a", S: "#8b919c", D: "#5c616b", L: "#b9bec7", y: "#f6c945", Y: "#fff1a8", c: "#b7860b", e: "#12141b",
};

// --- Sprites (14 rows of 14) ---------------------------------------------------

// Spear soldier with a round team shield. Two walk frames.
const SOLDIER = [
  [
    "..........m...",
    ".....kkk.kmk..",
    "....kMmMk.w...",
    "....kmmmk.w...",
    "....ksesk.w...",
    "...kkssskkw...",
    "..kTTlTTTkw...",
    ".kTlTTtTTsw...",
    ".kTTTTtTTkw...",
    ".kTTtTtTk.w...",
    "..kkkWWWk.w...",
    "....kWkWk.....",
    "....kMkMk.....",
    "...kkk.kkk....",
  ],
  [
    "..........m...",
    ".....kkk.kmk..",
    "....kMmMk.w...",
    "....kmmmk.w...",
    "....ksesk.w...",
    "...kkssskkw...",
    "..kTTlTTTkw...",
    ".kTlTTtTTsw...",
    ".kTTTTtTTkw...",
    ".kTTtTtTk.w...",
    "..kkkWWWk.w...",
    "...kWk.kWk....",
    "...kMk..kMk...",
    "..kkk....kkk..",
  ],
];

// Worker in a straw hat with a pick. Two walk frames.
const WORKER = [
  [
    "..............",
    ".....kkkk.....",
    "....kggggk....",
    "..kkgGGGGgkk..",
    "....kshhsk....",
    "....ksesek.kk.",
    "....kssssk.kMk",
    "...kTTTTTTkwk.",
    "..ksTTlTTTswk.",
    "..ksTTTTTTkw..",
    "...kWWWWWWk...",
    "....kWkkWk....",
    "....kWk.kWk...",
    "...kkk..kkk...",
  ],
  [
    "..............",
    ".....kkkk.....",
    "....kggggk....",
    "..kkgGGGGgkk..",
    "....kshhsk....",
    "....ksesek.kk.",
    "....kssssk.kMk",
    "...kTTTTTTkwk.",
    "..ksTTlTTTswk.",
    "..ksTTTTTTkw..",
    "...kWWWWWWk...",
    "...kWk..kWk...",
    "..kWk....kWk..",
    "..kkk....kkk..",
  ],
];

// Stone keep with a team banner over the gate.
const HQ = [
  ".kkk.kkkk.kkk.",
  ".kLk.kLLk.kLk.",
  ".kSkkkSSkkkSk.",
  ".kSSSSSSSSSSk.",
  ".kSDSSkkSSDSk.",
  ".kSSSkTlkSSSk.",
  ".kSSSkTTkSSSk.",
  ".kLDSkTTkSDLk.",
  ".kSSSktTkSSSk.",
  ".kSSSSkkSSSSk.",
  ".kSSkkkkkkSSk.",
  ".kSDkWWWWkDSk.",
  ".kDDkWwWWkDDk.",
  "kkkkkkkkkkkkkk",
];

// Timber hall with a team roof and a gold sign.
const BARRACKS = [
  "......kk......",
  ".....kTTk.....",
  "....kTlTTk....",
  "...kTlTTTTk...",
  "..kTTTTTTTTk..",
  ".kttttttttttk.",
  ".kWwwwkgkwwWk.",
  ".kWwwwkGkwwWk.",
  ".kWkkwwwwkkWk.",
  ".kWkmwwwwkmWk.",
  ".kWwwkkkkwwWk.",
  ".kWwwkWWkwwWk.",
  ".kWwwkWWkwwWk.",
  "kkkkkkkkkkkkkk",
];

// Gold crystal cluster. Two frames for a shimmer.
const ORE = [
  [
    "..............",
    "......k.......",
    ".....kYk......",
    "....kYyck.k...",
    "....kyycckYk..",
    "..k.kyyckyyck.",
    ".kYkkyycckyck.",
    ".kycckyckyyck.",
    ".kyyckyckycck.",
    "..kkkkkkkkkk..",
    "..............",
    "..............",
    "..............",
    "..............",
  ],
  [
    "..............",
    "......k.......",
    ".....kyk......",
    "....kyYck.k...",
    "....kyycckyk..",
    "..k.kYyckyYck.",
    ".kykkyycckyck.",
    ".kYcckyckyyck.",
    ".kyyckyckycck.",
    "..kkkkkkkkkk..",
    "..............",
    "..............",
    "..............",
    "..............",
  ],
];
const ORE_EMPTY = [
  "..............", "..............", "..............", "..............", "..............",
  "..............", "......kk......", "....kkDDkk....", "...kDDSSDDk...", "..kkkkkkkkkk..",
  "..............", "..............", "..............", "..............",
];

// Boulder outcrop for wall tiles.
const ROCK = [
  "..............",
  "....kkkkk.....",
  "...kLLSSSk....",
  "..kLSSSSDDk...",
  "..kSSSSDDDkkk.",
  ".kLSSSDDDkLSk.",
  ".kSSSDDDkLSSDk",
  ".kSSDDDDkSSSDk",
  "kLSSDDDkSSSDDk",
  "kSSSDDkSSSDDDk",
  "kSDDDDkSDDDDDk",
  "kDDDDDkDDDDDk.",
  ".kkkkkkkkkkkk.",
  "..............",
];

// Small effects: a slash and a spark.
const SLASH = [
  "..............", "..........Y...", ".........YY...", "........YY....", ".......YY.....", "......YY......",
  ".....YY.......", "....YY........", "...YY.........", "..Y...........", "..............",
  "..............", "..............", "..............",
];

// --- Sprite rendering ------------------------------------------------------------

const cache = new Map();
/** A sprite as an offscreen canvas at 1 pixel per cell, colored for a team (A, B or N for neutral). */
export function sprite(rows, team = "N", flash = false) {
  const key = `${rows.join("")}|${team}|${flash}`;
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement("canvas");
  c.width = c.height = SIZE;
  const g = c.getContext("2d");
  const pal = { ...BASE, ...TEAMS[team] };
  rows.forEach((row, y) => [...row].forEach((ch, x) => {
    if (ch === ".") return;
    g.fillStyle = flash && ch !== "k" ? "#ffffff" : pal[ch] ?? "#ff00ff";
    g.fillRect(x, y, 1, 1);
  }));
  cache.set(key, c);
  return c;
}

/** Draws a sprite scaled up with crisp pixels. */
export function blit(g, rows, team, x, y, cell, { flash = false, flip = false, alpha = 1 } = {}) {
  const img = sprite(rows, team, flash);
  g.save();
  g.imageSmoothingEnabled = false;
  g.globalAlpha *= alpha;
  if (flip) { g.translate(x + cell, y); g.scale(-1, 1); g.drawImage(img, 0, 0, cell, cell); }
  else g.drawImage(img, Math.round(x), Math.round(y), cell, cell);
  g.restore();
}

// Grass: each tile gets its own texture from a small seeded noise, so the field isn't a flat color.
function rand(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const GRASS = ["#2f4a2c", "#35532f", "#3b5c34", "#426639", "#2a4227"];
function grassTile(x, y) {
  const key = `grass${x},${y}`;
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement("canvas");
  c.width = c.height = SIZE;
  const g = c.getContext("2d"), r = rand(x * 7919 + y * 104729 + 13);
  g.fillStyle = GRASS[2]; g.fillRect(0, 0, SIZE, SIZE);
  for (let i = 0; i < 40; i++) { g.fillStyle = GRASS[Math.floor(r() * GRASS.length)]; g.fillRect(Math.floor(r() * SIZE), Math.floor(r() * SIZE), 1, 1); }
  // A few blades and the odd flower.
  for (let i = 0; i < 4; i++) { const bx = Math.floor(r() * 13), by = Math.floor(r() * 12) + 1; g.fillStyle = "#4f7a43"; g.fillRect(bx, by, 1, 2); }
  if (r() < 0.25) { g.fillStyle = r() < 0.5 ? "#e8d36a" : "#d8d8f0"; g.fillRect(Math.floor(r() * 12) + 1, Math.floor(r() * 12) + 1, 1, 1); }
  cache.set(key, c);
  return c;
}

export const PIXEL = {
  name: "pixel",
  ground(g, n, cell) {
    g.imageSmoothingEnabled = false;
    for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) g.drawImage(grassTile(x, y), x * cell, y * cell, cell, cell);
  },
  wall(g, w, cell) {
    blit(g, ROCK, "N", w.x * cell, w.y * cell, cell);
  },
  ore(g, o, cell, time = 0) {
    blit(g, o.amount > 0 ? ORE[Math.floor(time / 600 + o.x + o.y) % 2] : ORE_EMPTY, "N", o.x * cell, o.y * cell + cell * 0.2, cell);
  },
  building(g, b, cell, { shake = 0, alpha = 1, hpFrac = 1, time = 0 } = {}) {
    const x = b.x * cell + shake, y = b.y * cell, p = cell / SIZE;
    blit(g, b.kind === "hq" ? HQ : BARRACKS, b.owner, x, y, cell, { alpha });
    if (hpFrac >= 0.6) return;
    // Damage: cracks below 60%, then smoke and fire below 30%.
    g.fillStyle = "#12141b";
    for (const [cx, cy] of [[4, 6], [5, 7], [5, 8], [6, 9], [9, 4], [10, 5]]) g.fillRect(x + cx * p, y + cy * p, p, p);
    if (hpFrac >= 0.3) return;
    const f = Math.floor(time / 180) % 3;
    g.fillStyle = ["#f97316", "#fbbf24", "#ef4444"][f];
    g.fillRect(x + 9 * p, y + (3 - (f % 2)) * p, p * 2, p * 2);
    g.fillStyle = "rgba(120,120,130,0.7)";
    for (let k = 0; k < 3; k++) g.fillRect(x + (9 + k - f) * p, y + (1 - k) * p - (time / 60) % (p * 3), p * 2, p * 2);
  },
  unit(g, kind, owner, x, y, cell, { flash = false, step = 0, alpha = 1, face = 0 } = {}) {
    const frames = kind === "worker" ? WORKER : SOLDIER;
    // Shadow, then the sprite. B faces left so the two sides face each other.
    g.fillStyle = "rgba(0,0,0,0.3)"; g.fillRect(x + cell * 0.25, y + cell - 6, cell * 0.5, 4);
    blit(g, frames[step % 2], owner, x, y, cell, { flash, flip: face ? face < 0 : owner === "B", alpha });
  },
  slash(g, x, y, cell, alpha) { blit(g, SLASH, "N", x, y, cell, { alpha }); },
  /** Fog as a pixel dither: a dark wash plus a checker of darker pixels. */
  fog(g, vis, n, cell) {
    const p = cell / SIZE;
    for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) {
      if (vis.has(`${x},${y}`)) continue;
      g.fillStyle = "rgba(6, 8, 14, 0.55)"; g.fillRect(x * cell, y * cell, cell, cell);
      g.fillStyle = "rgba(6, 8, 14, 0.35)";
      for (let i = 0; i < SIZE; i += 2) for (let j = (i / 2) % 2; j < SIZE; j += 2) g.fillRect(x * cell + i * p, y * cell + j * p, p, p);
    }
  },
  bar(g, x, y, cell, frac) {
    const p = cell / SIZE;
    g.fillStyle = "#12141b"; g.fillRect(x + p * 2, y + cell - p * 2, cell - p * 4, p * 1.5);
    g.fillStyle = frac > 0.6 ? "#4ade80" : frac > 0.3 ? "#facc15" : "#f87171";
    g.fillRect(x + p * 2, y + cell - p * 2, Math.max(0, (cell - p * 4) * frac), p * 1.5);
  },
  burst(g, cx, cy, cell, e) {
    // Square pixel debris flying out and fading.
    const p = cell / SIZE, r = rand(Math.round(cx * 31 + cy));
    for (let k = 0; k < 14; k++) {
      const ang = r() * Math.PI * 2, d = e * cell * (0.3 + r() * 0.5);
      g.fillStyle = ["#fbbf24", "#f97316", "#fde68a", "#6b7280"][k % 4];
      g.fillRect(Math.round((cx + Math.cos(ang) * d) / p) * p, Math.round((cy + Math.sin(ang) * d - e * cell * 0.2) / p) * p, p * 1.5, p * 1.5);
    }
  },
};

export const SPRITES = { SOLDIER, WORKER, HQ, BARRACKS, ORE, ORE_EMPTY, ROCK, SLASH };
