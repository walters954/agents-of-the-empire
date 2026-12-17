// Smooth vector look: soft shapes, gradients and glows. The viewer's first style, kept as an option.
// Same drawing interface as pixel.js, so the viewer can switch between them.

const TEAM = { A: "#3b82f6", B: "#ef4444" }, DARK = { A: "#1d4ed8", B: "#b91c1c" }, LIGHT = { A: "#bfdbfe", B: "#fecaca" };

function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

export const VECTOR = {
  name: "vector",
  ground(g, n, cell) {
    for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) {
      const grd = g.createLinearGradient(x * cell, y * cell, (x + 1) * cell, (y + 1) * cell);
      grd.addColorStop(0, (x + y) % 2 ? "#1f2a3a" : "#223044"); grd.addColorStop(1, (x + y) % 2 ? "#1a2331" : "#1d283a");
      g.fillStyle = grd; g.fillRect(x * cell, y * cell, cell, cell);
    }
  },
  wall(g, w, cell) {
    const x = w.x * cell, y = w.y * cell;
    const grd = g.createLinearGradient(x, y, x, y + cell);
    grd.addColorStop(0, "#64748b"); grd.addColorStop(1, "#334155");
    g.fillStyle = grd; roundRect(g, x + 4, y + 6, cell - 8, cell - 10, 12); g.fill();
    g.fillStyle = "rgba(255,255,255,0.12)"; roundRect(g, x + 9, y + 9, cell - 22, 8, 4); g.fill();
  },
  ore(g, o, cell, time = 0) {
    const cx = o.x * cell + cell / 2, cy = o.y * cell + cell / 2;
    const r = cell * (o.amount > 0 ? 0.16 + 0.08 * Math.min(1, o.amount / 30) : 0.08);
    g.save(); g.translate(cx, cy); g.rotate(Math.PI / 4);
    g.shadowColor = "#facc15"; g.shadowBlur = o.amount > 0 ? 10 + 4 * Math.sin(time / 300) : 0;
    const grd = g.createLinearGradient(-r, -r, r, r);
    grd.addColorStop(0, o.amount > 0 ? "#fef08a" : "#78716c"); grd.addColorStop(1, o.amount > 0 ? "#ca8a04" : "#44403c");
    g.fillStyle = grd; g.fillRect(-r, -r, r * 2, r * 2); g.restore();
  },
  building(g, b, cell, { shake = 0, alpha = 1 } = {}) {
    const x = b.x * cell + shake, y = b.y * cell;
    g.save(); g.globalAlpha *= alpha;
    g.shadowColor = TEAM[b.owner]; g.shadowBlur = 14;
    const grd = g.createLinearGradient(x, y, x, y + cell);
    grd.addColorStop(0, TEAM[b.owner]); grd.addColorStop(1, DARK[b.owner]);
    g.fillStyle = grd;
    if (b.kind === "hq") {
      // A domed hall.
      g.beginPath(); g.moveTo(x + 7, y + cell - 9); g.lineTo(x + 7, y + cell * 0.45);
      g.quadraticCurveTo(x + cell / 2, y + 2, x + cell - 7, y + cell * 0.45); g.lineTo(x + cell - 7, y + cell - 9); g.closePath(); g.fill();
      g.shadowBlur = 0; g.fillStyle = LIGHT[b.owner]; g.beginPath(); g.arc(x + cell / 2, y + cell * 0.32, 4, 0, 7); g.fill();
      g.fillStyle = "rgba(0,0,0,0.35)"; roundRect(g, x + cell / 2 - 6, y + cell - 22, 12, 13, 6); g.fill();
    } else {
      // A long hall with a pitched roof.
      g.beginPath(); g.moveTo(x + 5, y + cell * 0.42); g.lineTo(x + cell / 2, y + 8); g.lineTo(x + cell - 5, y + cell * 0.42); g.closePath(); g.fill();
      g.shadowBlur = 0; g.fillStyle = DARK[b.owner]; roundRect(g, x + 9, y + cell * 0.42, cell - 18, cell * 0.42, 4); g.fill();
      g.fillStyle = LIGHT[b.owner]; g.fillRect(x + cell / 2 - 5, y + cell * 0.55, 10, 10);
    }
    g.restore();
  },
  unit(g, kind, owner, x, y, cell, { flash = false, alpha = 1 } = {}) {
    const cx = x + cell / 2, cy = y + cell / 2;
    g.save(); g.globalAlpha *= alpha;
    g.fillStyle = "rgba(0,0,0,0.35)"; g.beginPath(); g.ellipse(cx, y + cell - 9, cell * 0.24, cell * 0.07, 0, 0, 7); g.fill();
    const grd = g.createRadialGradient(cx - 4, cy - 6, 2, cx, cy, cell * 0.4);
    grd.addColorStop(0, flash ? "#fff" : LIGHT[owner]); grd.addColorStop(1, flash ? "#fff" : TEAM[owner]);
    g.fillStyle = grd; g.strokeStyle = DARK[owner]; g.lineWidth = 2; g.beginPath();
    if (kind === "worker") g.arc(cx, cy, cell * 0.22, 0, 7);
    else { g.moveTo(cx, y + 8); g.lineTo(x + cell - 9, y + cell - 12); g.lineTo(x + 9, y + cell - 12); g.closePath(); }
    g.fill(); g.stroke();
    if (kind === "worker") { g.fillStyle = "rgba(255,255,255,0.85)"; g.beginPath(); g.arc(cx, cy, 3, 0, 7); g.fill(); }
    g.restore();
  },
  slash() {},
  fog(g, vis, n, cell) {
    g.fillStyle = "rgba(5, 7, 12, 0.62)";
    for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) if (!vis.has(`${x},${y}`)) g.fillRect(x * cell, y * cell, cell, cell);
  },
  bar(g, x, y, cell, frac) {
    g.fillStyle = "#0b0d12"; roundRect(g, x + 6, y + cell - 7, cell - 12, 4, 2); g.fill();
    g.fillStyle = frac > 0.6 ? "#22c55e" : frac > 0.3 ? "#eab308" : "#ef4444";
    roundRect(g, x + 6, y + cell - 7, Math.max(2, (cell - 12) * Math.max(0, frac)), 4, 2); g.fill();
  },
  burst(g, cx, cy, cell, e) {
    const r = cell * (0.2 + 0.5 * e);
    g.strokeStyle = "#f97316"; g.lineWidth = 3; g.beginPath(); g.arc(cx, cy, r, 0, 7); g.stroke(); g.lineWidth = 1;
    g.fillStyle = "#fbbf24";
    for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI * 2; g.beginPath(); g.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 2.5, 0, 7); g.fill(); }
  },
};
