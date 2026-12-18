import { PIXEL, SPRITES, blit } from "/viewer/art/pixel.js";
import { VECTOR } from "/viewer/art/vector.js";
import { TABLETOP } from "/viewer/art/tabletop.js";

const OPTIONS = [
  { skin: PIXEL, title: "Detailed pixel art", pick: true, notes: ["Reads well small and at a glance", "Clear walk, attack and death frames", "Fits a game about agents and empires: retro strategy feel", "More work per new unit (each sprite is hand-placed)"] },
  { skin: VECTOR, title: "Smooth vector", notes: ["The viewer's first look, cleaned up", "Easiest to add new units (shapes and gradients)", "Scales to any size", "Plainer: units are icons, not characters"] },
  { skin: TABLETOP, title: "Tabletop", notes: ["An inked map with wooden pieces, like a war-room table", "Calm and readable for long matches", "Fits a board-game audience", "Less sense of motion in fights"] },
];

// One mid-battle moment on a 6x6 slice of the board.
const N = 6;
const scene = {
  walls: [{ x: 2, y: 2 }, { x: 3, y: 2 }],
  ore: [{ x: 0, y: 4, amount: 24 }, { x: 5, y: 1, amount: 8 }, { x: 4, y: 5, amount: 0 }],
  buildings: [{ id: "Ahq", kind: "hq", owner: "A", x: 0, y: 5, hp: 30 }, { id: "Abk", kind: "barracks", owner: "A", x: 1, y: 5, hp: 14 }, { id: "Bhq", kind: "hq", owner: "B", x: 5, y: 0, hp: 22 }],
  units: [
    { id: "Aw1", kind: "worker", owner: "A", x: 0, y: 3, hp: 5 }, { id: "As1", kind: "soldier", owner: "A", x: 2, y: 3, hp: 10 },
    { id: "As2", kind: "soldier", owner: "A", x: 3, y: 3, hp: 4 }, { id: "Bs1", kind: "soldier", owner: "B", x: 4, y: 3, hp: 7 },
    { id: "Bs2", kind: "soldier", owner: "B", x: 4, y: 2, hp: 10 }, { id: "Bw1", kind: "worker", owner: "B", x: 5, y: 2, hp: 5 },
  ],
};
const MAX = { hq: 30, barracks: 20, worker: 5, soldier: 10 };

function drawScene(c, sk, time) {
  const g = c.getContext("2d"), cell = c.width / N;
  g.imageSmoothingEnabled = false;
  g.clearRect(0, 0, c.width, c.height);
  sk.ground(g, N, cell);
  for (const w of scene.walls) sk.wall(g, w, cell);
  for (const o of scene.ore) sk.ore(g, o, cell, time);
  for (const b of scene.buildings) { sk.building(g, b, cell, { shake: b.id === "Bhq" && (time % 2400) < 300 ? Math.sin(time / 15) * 2 : 0 }); sk.bar(g, b.x * cell, b.y * cell, cell, b.hp / MAX[b.kind]); }
  // As2 attacks Bs1 every 2.4 s: a lunge, a hit flash and a slash.
  const cyc = (time % 2400) / 2400;
  for (const u of scene.units) {
    let dx = 0, flash = false;
    if (u.id === "As2" && cyc < 0.2) dx = Math.sin((cyc / 0.2) * Math.PI) * cell * 0.22;
    if (u.id === "Bs1" && cyc > 0.08 && cyc < 0.2) flash = true;
    sk.unit(g, u.kind, u.owner, u.x * cell + dx, u.y * cell, cell, { flash, step: Math.floor(time / 450) + u.x });
    sk.bar(g, u.x * cell + dx, u.y * cell, cell, u.hp / MAX[u.kind]);
  }
  if (cyc > 0.08 && cyc < 0.25) {
    if (sk.slash && sk.name === "pixel") sk.slash(g, 4 * cell, 3 * cell, cell, 1 - (cyc - 0.08) / 0.17);
    else { g.strokeStyle = "#93c5fd"; g.lineWidth = 3; g.beginPath(); g.moveTo(4 * cell + 15, 3 * cell + cell - 15); g.lineTo(4 * cell + cell - 15, 3 * cell + 15); g.stroke(); g.lineWidth = 1; }
  }
  // A death burst on the right edge every cycle.
  if (cyc > 0.5 && cyc < 0.8) { const e = (cyc - 0.5) / 0.3; g.globalAlpha = 1 - e; sk.burst(g, 5.5 * cell, 4.5 * cell, cell, e); g.globalAlpha = 1; }
}

const row = document.getElementById("row"), canvases = [];
for (const o of OPTIONS) {
  const div = document.createElement("div");
  div.className = "opt" + (o.pick ? " pick" : "");
  div.innerHTML = `<h2>${o.title}${o.pick ? '<span class="tag">CURRENT</span>' : ""}</h2><canvas width="336" height="336"></canvas><ul>${o.notes.map((n) => `<li>${n}</li>`).join("")}</ul>`;
  row.append(div);
  canvases.push([div.querySelector("canvas"), o.skin]);
}

// Sprite sheet.
const sheet = document.getElementById("sheet");
const entries = [["Soldier A, step 1", SPRITES.SOLDIER[0], "A"], ["Soldier A, step 2", SPRITES.SOLDIER[1], "A"], ["Soldier B", SPRITES.SOLDIER[0], "B"],
  ["Worker A", SPRITES.WORKER[0], "A"], ["Worker B, step 2", SPRITES.WORKER[1], "B"], ["Keep (HQ)", SPRITES.HQ, "A"], ["Barracks", SPRITES.BARRACKS, "B"],
  ["Gold crystals", SPRITES.ORE[0], "N"], ["Spent ore", SPRITES.ORE_EMPTY, "N"], ["Rock wall", SPRITES.ROCK, "N"]];
for (const [label, rows, team] of entries) {
  const d = document.createElement("div"), c = document.createElement("canvas");
  c.width = c.height = 112;
  blit(c.getContext("2d"), rows, team, 0, 0, 112);
  d.append(c, label);
  sheet.append(d);
}

const tick = (now) => { for (const [c, sk] of canvases) drawScene(c, sk, now); requestAnimationFrame(tick); };
requestAnimationFrame(tick);
