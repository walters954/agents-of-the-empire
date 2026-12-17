// Tabletop look: an inked parchment map with wooden game pieces, like a war-room table.
// Same drawing interface as pixel.js and vector.js.

const WOOD = { A: "#2f5fa8", B: "#a83232" }, EDGE = { A: "#1b3a6b", B: "#6b1b1b" };
const INK = "#3b2a1a";

function noiseRand(seed) { let a = seed >>> 0; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; }

export const TABLETOP = {
  name: "tabletop",
  ground(g, n, cell) {
    const W = n * cell;
    const grd = g.createRadialGradient(W / 2, W / 2, W * 0.1, W / 2, W / 2, W * 0.75);
    grd.addColorStop(0, "#efe2c2"); grd.addColorStop(1, "#c9b083");
    g.fillStyle = grd; g.fillRect(0, 0, W, W);
    const r = noiseRand(7);
    for (let k = 0; k < 900; k++) { g.fillStyle = `rgba(110,80,40,${r() * 0.08})`; g.fillRect(r() * W, r() * W, 2, 2); }
    g.strokeStyle = "rgba(59,42,26,0.25)"; g.setLineDash([3, 4]);
    for (let k = 1; k < n; k++) { g.beginPath(); g.moveTo(k * cell, 0); g.lineTo(k * cell, W); g.moveTo(0, k * cell); g.lineTo(W, k * cell); g.stroke(); }
    g.setLineDash([]);
  },
  wall(g, w, cell) {
    // Inked mountain peaks.
    const x = w.x * cell, y = w.y * cell;
    g.strokeStyle = INK; g.lineWidth = 2; g.fillStyle = "rgba(120,100,70,0.35)";
    for (const [ox, h] of [[0.12, 0.55], [0.42, 0.75], [0.7, 0.5]]) {
      g.beginPath(); g.moveTo(x + cell * ox, y + cell * 0.82); g.lineTo(x + cell * (ox + 0.15), y + cell * (0.82 - h)); g.lineTo(x + cell * (ox + 0.3), y + cell * 0.82);
      g.fill(); g.stroke();
    }
    g.lineWidth = 1;
  },
  ore(g, o, cell) {
    // A gold coin stack.
    const cx = o.x * cell + cell / 2, cy = o.y * cell + cell * 0.6, stack = o.amount > 0 ? 1 + Math.ceil(Math.min(1, o.amount / 30) * 3) : 0;
    for (let k = 0; k < stack; k++) {
      g.fillStyle = "#d4a017"; g.strokeStyle = "#7a5a07"; g.lineWidth = 1.5;
      g.beginPath(); g.ellipse(cx, cy - k * 5, cell * 0.2, cell * 0.08, 0, 0, 7); g.fill(); g.stroke();
    }
    if (!stack) { g.strokeStyle = INK; g.beginPath(); g.ellipse(cx, cy, cell * 0.18, cell * 0.07, 0, 0, 7); g.stroke(); }
    g.lineWidth = 1;
  },
  building(g, b, cell, { shake = 0, alpha = 1 } = {}) {
    const x = b.x * cell + shake, y = b.y * cell;
    g.save(); g.globalAlpha *= alpha;
    g.fillStyle = "rgba(0,0,0,0.25)"; g.fillRect(x + 9, y + cell - 10, cell - 14, 5);
    g.fillStyle = WOOD[b.owner]; g.strokeStyle = EDGE[b.owner]; g.lineWidth = 2;
    if (b.kind === "hq") {
      // Castle piece with crenellations.
      g.beginPath(); g.moveTo(x + 9, y + cell - 10);
      g.lineTo(x + 9, y + 12); g.lineTo(x + 17, y + 12); g.lineTo(x + 17, y + 18); g.lineTo(x + 24, y + 18); g.lineTo(x + 24, y + 12);
      g.lineTo(x + 32, y + 12); g.lineTo(x + 32, y + 18); g.lineTo(x + 39, y + 18); g.lineTo(x + 39, y + 12); g.lineTo(x + cell - 9, y + 12);
      g.lineTo(x + cell - 9, y + cell - 10); g.closePath(); g.fill(); g.stroke();
    } else {
      // House piece.
      g.beginPath(); g.moveTo(x + 9, y + cell - 10); g.lineTo(x + 9, y + 24); g.lineTo(x + cell / 2, y + 9); g.lineTo(x + cell - 9, y + 24); g.lineTo(x + cell - 9, y + cell - 10); g.closePath(); g.fill(); g.stroke();
    }
    g.fillStyle = "rgba(255,255,255,0.18)"; g.fillRect(x + 11, y + 26, 5, cell - 40);
    g.restore(); g.lineWidth = 1;
  },
  unit(g, kind, owner, x, y, cell, { flash = false, alpha = 1 } = {}) {
    const cx = x + cell / 2;
    g.save(); g.globalAlpha *= alpha;
    g.fillStyle = "rgba(0,0,0,0.25)"; g.beginPath(); g.ellipse(cx + 2, y + cell - 9, cell * 0.22, cell * 0.07, 0, 0, 7); g.fill();
    g.fillStyle = flash ? "#fff" : WOOD[owner]; g.strokeStyle = EDGE[owner]; g.lineWidth = 2;
    // Base disc, then a pawn (worker) or a pawn with a pointed helm (soldier).
    g.beginPath(); g.ellipse(cx, y + cell - 12, cell * 0.22, cell * 0.08, 0, 0, 7); g.fill(); g.stroke();
    g.beginPath(); g.moveTo(cx - 8, y + cell - 13); g.quadraticCurveTo(cx - 4, y + cell * 0.5, cx - 3, y + cell * 0.42);
    g.lineTo(cx + 3, y + cell * 0.42); g.quadraticCurveTo(cx + 4, y + cell * 0.5, cx + 8, y + cell - 13); g.closePath(); g.fill(); g.stroke();
    g.beginPath(); g.arc(cx, y + cell * 0.33, 7, 0, 7); g.fill(); g.stroke();
    if (kind === "soldier") { g.beginPath(); g.moveTo(cx - 7, y + cell * 0.3); g.lineTo(cx, y + 6); g.lineTo(cx + 7, y + cell * 0.3); g.closePath(); g.fill(); g.stroke(); }
    g.restore(); g.lineWidth = 1;
  },
  slash() {},
  fog(g, vis, n, cell) {
    g.fillStyle = "rgba(60, 45, 25, 0.55)";
    for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) if (!vis.has(`${x},${y}`)) g.fillRect(x * cell, y * cell, cell, cell);
  },
  bar(g, x, y, cell, frac) {
    g.fillStyle = "rgba(59,42,26,0.6)"; g.fillRect(x + 8, y + cell - 6, cell - 16, 3);
    g.fillStyle = frac > 0.6 ? "#3f7d3a" : frac > 0.3 ? "#b8860b" : "#9b2c2c"; g.fillRect(x + 8, y + cell - 6, (cell - 16) * Math.max(0, frac), 3);
  },
  burst(g, cx, cy, cell, e) {
    g.strokeStyle = INK; g.lineWidth = 2;
    for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI * 2, r1 = cell * 0.15 * (1 + e), r2 = cell * 0.45 * e + r1;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); g.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2); g.stroke(); }
    g.lineWidth = 1;
  },
};
