import { matchEvents, matchStats, sideName } from "/viewer/events.js";
import { sfx, setSound } from "/viewer/sound.js";
import { PIXEL } from "/viewer/art/pixel.js";
import { VECTOR } from "/viewer/art/vector.js";
import { TABLETOP } from "/viewer/art/tabletop.js";
import { REALM } from "/viewer/art/realm.js";
import { browserList, browserReplay, sampleId, sharedReplay, sharePanel } from "/archive.js";

const read = k => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k,v) => { try { localStorage.setItem(k,v); } catch { /* Private browsing */ } };
const SKINS = { pixel: REALM, classic: PIXEL, vector: VECTOR, tabletop: TABLETOP };
let style = Object.hasOwn(SKINS, read("style")) ? read("style") : "pixel";
const skin = () => SKINS[style];
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.hash.slice(1));
const watch = params.get("watch");
let shared = null;
let local = false, requested = watch ? "shared" : params.get("match"), loadCount = 0;
let endTimer = 0, introTimer = 0;
let story = [], stats = null, introShown = null, endClosed = false, announceTimer = 0;
const refreshStory = () => { story = matchEvents(replay); stats = matchStats(replay); };
const kindLabel = (t) => ({ human: "Human", ai: "AI", agent: "Agent", computer: "Computer" }[t] || "Player");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
let animate = read("animate") !== "0" && !matchMedia("(prefers-reduced-motion: reduce)").matches;
let prevShown = -1, raf = 0;
let replay, current = null, i = 0, timer = null, poll = null, obsOpen = false, finishedAt = 0, list = { live: [], saved: [] };
let follow = read("follow") !== "0" && !requested;
let pov = ["A","B"].includes(params.get("pov")) ? params.get("pov") : "";
function updateAddress() {
  const qs = new URLSearchParams();
  if (current === "shared" && shared) qs.set("watch",watch);
  else if (current && (requested || current.startsWith("browser/"))) qs.set("match",current);
  if (pov) qs.set("pov",pov);
  history.replaceState(null, "", location.pathname + (qs.size ? "#" + qs : ""));
}
/** Frames this view can step through: every move for the spectator, only its own turns for a commander. */
const visibleFrames = () => replay.frames.map((f, k) => k).filter((k) => !pov || replay.frames[k].player === pov);
/** Tiles a player sees, the same rule the game uses: everything within visionRadius of its units and buildings. */
function sight(st, p) {
  const r = replay.rules.visionRadius ?? 3, vis = new Set();
  for (const e of [...st.units, ...st.buildings].filter((x) => x.owner === p))
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) vis.add(`${e.x + dx},${e.y + dy}`);
  return vis;
}
// Orders appear in the observation as quoted lines under the ORDERS heading.
const orders = (obs) => {
  const at = obs.indexOf("ORDERS FROM YOUR HUMAN PLAYER");
  if (at < 0) return [];
  return obs.slice(at).split("\n").slice(1).map((l) => l.match(/^- "(.*)"$/)?.[1]).filter(Boolean);
};
const usd = (n) => (n == null ? "" : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);

const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "");
const day = (iso) => (iso ? new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" }) : "");
const names = (m) => `${(m.commanders?.A || "A").replace(/ \[.*\]$/, "")} vs ${(m.commanders?.B || "B").replace(/ \[.*\]$/, "")}`;
const outcome = (m) => (m.winner === "draw" ? "draw" : m.winner ? `${m.winner} won` : "");
const running = () => list.live.filter((m) => !m.finished && !m.stale);

/** Only a local, loopback server offers the CLI match directory. */
async function refreshList() {
  if (local) {
    const r = await fetch("/api/matches", {cache:"no-store"}).catch(() => null);
    if (r?.ok) list = await r.json();
  }
  const browser = browserList();
  // Picker: running matches first, then ones that just ended, then saved replays.
  const opt = (m, text) => `<option value="${esc(m.file)}">${esc(text)}</option>`;
  const live = list.live.filter((m) => !m.finished), ended = list.live.filter((m) => m.finished);
  $("file").innerHTML =
    (shared ? opt({file:"shared"}, "Shared battle · " + names(shared)) : "") +
    (live.length ? `<optgroup label="Running now">${live.map((m) => opt(m, `${m.stale ? "(stopped) " : "● "}${names(m)} · round ${m.round}${m.maxTurns ? "/" + m.maxTurns : ""}`)).join("")}</optgroup>` : "") +
    (ended.length ? `<optgroup label="Just finished">${ended.map((m) => opt(m, `${names(m)} · ${outcome(m)} · ${clock(m.updatedAt)}`)).join("")}</optgroup>` : "") +
    `<optgroup label="This browser">${browser.map(m => opt(m,m.file === sampleId ? "Demo battle · " + names(m) : `${names(m)} · ${m.title} · ${day(m.createdAt)} ${clock(m.createdAt)}`)).join("")}</optgroup>` +
    (list.saved.length ? `<optgroup label="CLI replays">${list.saved.map((m) => opt(m, `${names(m)} · ${outcome(m)} · ${day(m.createdAt)} ${clock(m.createdAt)}`)).join("")}</optgroup>` : "");
  if (current && ![...$("file").options].some((o) => o.value === current)) $("file").insertAdjacentHTML("afterbegin", `<option value="${esc(current)}">${esc(replay?.title ?? current)}</option>`);
  if (current) $("file").value = current;
  renderNowPlaying();
  // Follow: when not already watching a running match, jump to the newest one that's running.
  const watchingLive = replay && replay.finished === false;
  const r = running();
  if (follow && r.length && !watchingLive && Date.now() - finishedAt > 4000 && r[0].file !== current) await load(r[0].file);
}
function renderNowPlaying() {
  // Everything still running, then the last few that finished.
  const items = [...list.live.filter((m) => !m.finished), ...list.live.filter((m) => m.finished).slice(0, 3)];
  $("live-list").hidden = !items.length;
  if (!items.length) return;
  $("nowplaying").innerHTML = items.map((m) => {
    const pct = m.maxTurns ? Math.min(100, Math.round((m.round / m.maxTurns) * 100)) : 0;
    const state = m.finished ? `${outcome(m)} · ${m.winReason ?? ""}` : m.stale ? "stopped (no update for 2 minutes)" : `round ${m.round}${m.maxTurns ? " of " + m.maxTurns : ""}`;
    const seats = m.seats ? ` <span class="muted">(${kindLabel(m.seats.A.type)} vs ${kindLabel(m.seats.B.type)})</span>` : "";
    return `<button class="np ${m.file === current ? "on" : ""}" data-file="${esc(m.file)}">
      <span class="dot ${m.finished ? "done" : m.stale ? "stale" : ""}"></span>
      <div class="t"><div style="color:var(--text)">${esc(names(m))}${seats}</div><div>${esc(m.title)}</div><div>${esc(state)}</div>
      ${m.finished ? "" : `<div class="prog"><i style="width:${pct}%"></i></div>`}</div></button>`;
  }).join("") + (list.live.length > items.length ? `<div>Older finished games are in the picker above.</div>` : "");
  for (const el of document.querySelectorAll(".np")) el.onclick = () => load(el.dataset.file, { manual: true });
}
async function fetchReplay(name) {
  if (name === "shared") return shared;
  if (name === sampleId || name.startsWith("browser/")) return browserReplay(name);
  if (!local || !/^(?:live\/)?[\w.-]+\.json$/.test(name)) return null;
  const result = await fetch(`/replays/${name}`, { cache: "no-store" });
  return result.ok ? result.json() : null;
}
async function load(name, { manual = false } = {}) {
  const gen = ++loadCount;
  const next = await fetchReplay(name).catch(() => null);
  if (gen !== loadCount) return;
  if (!next) {
    $("save-note").textContent = "That match is no longer available in this browser.";
    if (current) $("file").value = current;
    return;
  }
  clearInterval(poll);
  clearTimeout(endTimer);
  clearTimeout(introTimer);
  clearTimeout(announceTimer);
  $("announce").classList.remove("on");
  $("intro").classList.remove("on");
  stopPlay();
  if (manual && next.finished !== false && follow) setFollow(false);
  if (manual) requested = name;
  current = name;
  prevShown = -2;
  updateAddress();
  replay = next;
  sharePanel($("replay-share"), name);
  $("save-note").textContent = name === "shared" ? "This replay comes from your link. It isn’t saved to this browser." :
    "Your last 12 matches are saved in this browser.";
  $("file").value = name;
  $("title").textContent = replay.title ?? "";
  endClosed = false;
  $("endscreen").classList.remove("on");
  render(replay.finished === false ? replay.frames.length - 1 : 0);
  if (introShown !== name) showIntro();
  renderNowPlaying();
  // While the match runs, check for new turns every second and follow the newest one.
  if (replay.finished === false) {
    $("live").classList.add("on");
    poll = setInterval(async () => {
      const upd = await fetchReplay(name).catch(() => null);
      if (!upd || current !== name || (upd.frames.length === replay.frames.length && upd.finished === replay.finished)) return;
      const following = atEnd();
      replay = upd;
      render(following ? replay.frames.length - 1 : i);
      if (replay.finished !== false) {
        clearInterval(poll);
        finishedAt = Date.now();
        $("live").classList.remove("on");
      }
    }, 1000);
  } else $("live").classList.remove("on");
}
function setFollow(on) {
  follow = on;
  $("follow").checked = on;
  if (on) { requested = null; updateAddress(); }
  write("follow", on ? "1" : "0");
}
async function start() {
  $("follow").checked = follow;
  if (watch) shared = await sharedReplay(watch).catch(() => null);
  try {
    const r = await fetch("/api/arena", {cache:"no-store",signal:AbortSignal.timeout(4000)});
    local = r.ok && (await r.json()).local === true;
  } catch { /* Browser replays work independently of the arena service. */ }
  $("follow-label").hidden = !local;
  await refreshList();
  if (requested) await load(requested);
  if (!current) {
    const missing = requested;
    requested = null;
    const saved = browserList().find(b => b.file !== sampleId);
    const pick = running()[0] ?? saved ?? list.live[0] ?? list.saved[0];
    await load(missing ? sampleId : pick?.file ?? sampleId);
    if (!current) await load(sampleId);
    if (missing) {
      const note = missing === "shared" ? "That replay link was incomplete or invalid." : "That game isn’t saved in this browser.";
      $("save-note").textContent = note + " Showing the demo.";
      const warning = document.createElement("p");
      warning.className = "replay-warning";
      warning.setAttribute("role","alert");
      warning.textContent = note + " Showing the demo.";
      document.querySelector("header").after(warning);
    }
  }
  if (local) setInterval(() => { if (!document.hidden) refreshList().catch(() => {}); }, 2000);
  window.addEventListener("storage", () => refreshList().catch(() => {}));
}
/** Is this seat an AI model or the computer? Older replays have no seats field, so read the label. */
function seatOf(p) {
  const s = replay.seats?.[p];
  if (s) return s;
  const label = replay.commanders[p] || "";
  return /\[(mock|cpu)/.test(label) ? { type: "computer", text: "scripted" } : { type: "ai", text: label.match(/\[(.*)\]/)?.[1] || "model" };
}
function seatLabel(p) {
  const seat = seatOf(p);
  return replay.field ? (seat.text === "Manual" ? "Manual" : seat.text === "Built-in" ? "Built-in CPU" : seat.text)
    : `${kindLabel(seat.type)} · ${seat.text}`;
}
const sides = () => (pov ? [pov] : ["A", "B"]);
function render(n) {
  refreshStory();
  renderTimeline();
  const frames = visibleFrames();
  $("slider").max = Math.max(0,frames.length - 1);
  for (const id of ["prev","play","next","slider"]) $(id).disabled = !frames.length;
  $("who").innerHTML = ["A","B"].map(p => `<div class="rival ${p}"><span class="portrait ${p}"></span>
    <div><h3>${esc(sideName(replay,p))}</h3><span class="seat">${esc(seatLabel(p))}</span></div></div>`).join("") +
    sides().map(p => replay.usage?.[p]?.costUsd != null ? `<div class="cost"><span class="${p}">${p}</span> cost so far ${usd(replay.usage[p].costUsd)}</div>` : "").join("") +
    (pov ? `<div class="povnote muted">Showing only ${esc(sideName(replay,pov))}’s turns through the fog of war.</div>` : "");
  $("prompt-box").hidden = !sides().some(p => replay.prompts?.[p] || replay.presets?.[p]);
  $("prompts").innerHTML = sides().map((p) => `<p class="${p}">${p}${replay.presets?.[p] ? ` (${esc(replay.presets[p])})` : ""} · <span class="muted">${esc(replay.prompts?.[p] || "No prompt")}</span></p>`).join("");
  if (frames.length) show(n);
  else {
    i = 0;
    $("turn").textContent = $("current").textContent = replay.finished === false ? "Waiting for orders…" : "No turns from this side.";
    $("score").innerHTML = $("pos").textContent = "";
    draw(null);
    renderFeed();
  }
}
/** Shows frame n, or for a commander the nearest of its own turns at or before n (else the first after). */
function show(n) {
  const list = visibleFrames();
  if (!list.length) return;
  clearTimeout(endTimer);
  n = Math.max(0, Math.min(n, replay.frames.length - 1));
  const at = [...list].reverse().find((k) => k <= n) ?? list[0];
  i = at;
  const pos = list.indexOf(i);
  const f = replay.frames[i];
  $("slider").value = pos;
  $("pos").textContent = `Turn ${pos+1} / ${list.length}`;
  $("current").textContent = `Round ${f.turn} · ${sideName(replay,f.player)}`;
  $("current").className = f.player;
  $("prev").disabled = pos === 0;
  $("next").disabled = pos === list.length - 1;
  $("board").setAttribute("aria-label",`Battlefield after round ${f.turn}, ${sideName(replay,f.player)}’s move`);
  // One step forward animates from the previous frame; anything else (jumps, steps back) draws at once.
  const prevFrame = replay.frames[i - 1];
  if (animate && prevShown === i - 1 && prevFrame) play(prevFrame.state, f);
  else { cancelAnimationFrame(raf); idleBusy = false; draw(f.state, f); }
  const stepped = prevShown === i - 1;
  prevShown = i;
  if (stepped) cue(i);
  renderFeed();
  if (atEnd() && replay.finished !== false && !endClosed) {
    endTimer = setTimeout(() => { if (atEnd()) showEnd(); }, stepped && animate ? 685 : 0);
  } else $("endscreen").classList.remove("on");
  const r = f.record;
  $("turn").innerHTML = `<b>Round ${f.turn}, <span class="${f.player}">${f.player}</span></b>
    <span class="muted"> ore ${f.state.players[f.player].ore}, command points ${f.state.players[f.player].cp}</span>
    ${r.usage?.costUsd != null ? `<span class="cost"> · ${usd(r.usage.costUsd)}${r.usage.costSource === "estimated" ? " est" : ""}</span>` : ""}
    ${r.thoughts.map((t) => `<div class="thought">${esc(t)}</div>`).join("")}
    ${r.actions.filter((a) => a.tool !== "end_turn").map((a) => `<div class="act ${a.result.startsWith("error") ? "err" : ""}">${esc(a.tool)} ${esc(JSON.stringify(a.input))} → ${esc(a.result)}</div>`).join("")}
    ${orders(f.observation).map((o) => `<div class="order">Order from player: ${esc(o)}</div>`).join("")}
    ${r.error ? `<div class="err">${esc(r.error)}</div>` : ""}
    <details id="obs" ${obsOpen ? "open" : ""}><summary>What ${esc(f.player)} saw this turn (fog applied)</summary><pre class="obs">${esc(f.observation)}</pre></details>
    ${f.state.players[f.player].plan ? `<div class="muted">Plan: ${esc(f.state.players[f.player].plan)}</div>` : ""}`;
  $("score").innerHTML = ["A","B"].map((p) => {
    const enemy = pov && p !== pov;
    const vis = enemy && sight(f.state,pov);
    const units = f.state.units.filter(u => u.owner === p && (!vis || vis.has(`${u.x},${u.y}`)));
    const workers = units.filter(u => u.kind === "worker").length;
    return `<div><b class="${p}">${p}</b> · ${workers} workers · ${units.length-workers} soldiers${enemy ? " in sight" : ` · ${f.state.players[p].ore} ore`}</div>`;
  }).join("");
}
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
/** Animates from the state before a turn to the state after it. */
function play(before, frame) {
  cancelAnimationFrame(raf);
  const ms = Math.min(700, Number($("speed").value) * 0.8), t0 = performance.now();
  const tick = (now) => {
    const t = Math.min(1, (now - t0) / ms);
    idleBusy = t < 1;
    draw(frame.state, frame, { before, t });
    if (t < 1) raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}
/** Draws a state. With anim = { before, t }, units slide from where they were, hits flash, and the dead fade out. */
function draw(st, frame, anim) {
  const c = $("board"), g = c.getContext("2d"), n = replay.rules.width, cell = c.width / n;
  g.clearRect(0, 0, c.width, c.height);
  if (!st) return;
  const vis = pov ? sight(st, pov) : null;
  const seen = (x) => !vis || x.owner === pov || vis.has(`${x.x},${x.y}`);
  const t = anim ? anim.t : 1, e = ease(t);
  const before = anim?.before;
  const old = new Map([...(before?.units ?? []), ...(before?.buildings ?? [])].map((x) => [x.id, x]));
  const now = new Map([...st.units, ...st.buildings].map((x) => [x.id, x]));
  const px = (x) => x * cell + cell / 2;

  const time = performance.now(), sk = skin();
  g.imageSmoothingEnabled = false;
  sk.ground(g, n, cell, replay.field);
  for (const w of st.walls) sk.wall(g, w, cell);
  for (const o of st.ore) {
    sk.ore(g, o, cell, time);
    if (!vis || vis.has(`${o.x},${o.y}`)) { g.fillStyle = sk.name === "tabletop" ? "#3b2a1a" : "#e5e7eb"; g.font = "bold 10px ui-monospace, monospace"; g.fillText(o.amount, o.x * cell + 3, o.y * cell + 11); }
  }

  // Buildings.
  for (const b of st.buildings.filter(seen)) {
    const fresh = before && !old.has(b.id);
    const hit = before && old.get(b.id) && old.get(b.id).hp > b.hp;
    const shake = hit && t < 0.6 ? Math.sin(t * 60) * 2 * (1 - t) : 0;
    // A new building rises out of the ground.
    if (fresh) { g.save(); g.beginPath(); g.rect(b.x * cell, b.y * cell + cell * (1 - e), cell, cell * e); g.clip(); }
    sk.building(g, b, cell, { shake, alpha: 1, hpFrac: b.hp / replay.rules.buildings[b.kind].hp, time });
    if (fresh) g.restore();
    if (hit && t < 0.4) { g.fillStyle = `rgba(255,255,255,${0.5 * (1 - t / 0.4)})`; g.fillRect(b.x * cell + 4, b.y * cell + 4, cell - 8, cell - 8); }
    sk.bar(g, b.x * cell, b.y * cell, cell, b.hp / replay.rules.buildings[b.kind].hp, b.owner);
  }

  // Units: slide from the old tile to the new one, stepping as they walk; idle units shuffle in place.
  const idle = Math.floor(time / 450);
  for (const u of st.units.filter(seen)) {
    const was = old.get(u.id);
    const moving = was && (was.x !== u.x || was.y !== u.y) && t < 1;
    const x = was ? was.x + (u.x - was.x) * e : u.x, y = was ? was.y + (u.y - was.y) * e : u.y;
    const hop = moving ? Math.abs(Math.sin(e * Math.PI * 2)) * cell * 0.08 : 0;
    const stepN = moving ? Math.floor(e * 6) : idle + Number(u.id.replace(/\D/g, "") || 0);
    // A lunge toward the target when this unit attacks.
    const atk = before && frame.record.actions.find((a) => a.tool === "attack" && a.input.unit_id === u.id && a.result.startsWith("ok"));
    const tgt = atk && (old.get(atk.input.target_id) ?? now.get(atk.input.target_id));
    const lunge = tgt && t < 0.5 ? Math.sin((t / 0.5) * Math.PI) * cell * 0.22 : 0;
    const dx = tgt ? Math.sign(tgt.x - u.x) * lunge : 0, dy = tgt ? Math.sign(tgt.y - u.y) * lunge : 0;
    const flash = before && was && was.hp > u.hp && t > 0.25 && t < 0.6;
    // Face the way it's walking or striking; otherwise face the enemy side.
    const face = tgt ? Math.sign(tgt.x - u.x) : moving ? Math.sign(u.x - was.x) : 0;
    sk.unit(g, u.kind, u.owner, x * cell + dx, y * cell - hop + dy, cell, { flash, step: stepN, alpha: before && !was ? e : 1, face });
    sk.bar(g, x * cell + dx, y * cell - hop + dy, cell, u.hp / replay.rules.units[u.kind].hp, u.owner);
  }

  if (before) {
    // Attacks: a slash on the target, then the damage number floats up.
    for (const a of frame.record.actions) {
      if (a.tool !== "attack" || !a.result.startsWith("ok")) continue;
      const from = now.get(a.input.unit_id) ?? old.get(a.input.unit_id), to = old.get(a.input.target_id) ?? now.get(a.input.target_id);
      if (!from || !to || !seen(from) || !(seen(to) || !vis)) continue;
      if (t > 0.2 && t < 0.6) {
        if (sk.slash) sk.slash(g, to.x * cell, to.y * cell, cell, 1 - (t - 0.2) / 0.4);
        else {
          g.strokeStyle = from.owner === "A" ? "#93c5fd" : "#fca5a5"; g.lineWidth = 3; g.globalAlpha = 1 - (t - 0.2) / 0.4;
          g.beginPath(); g.moveTo(to.x * cell + cell * 0.25, to.y * cell + cell * 0.75); g.lineTo(to.x * cell + cell * 0.75, to.y * cell + cell * 0.25); g.stroke();
          g.globalAlpha = 1; g.lineWidth = 1;
        }
      }
      const dmg = (old.get(to.id)?.hp ?? 0) - (now.get(to.id)?.hp ?? 0);
      if (dmg > 0 && t > 0.35) {
        g.globalAlpha = 1 - (t - 0.35) / 0.65; g.font = "bold 16px ui-monospace, monospace"; g.textAlign = "center";
        g.fillStyle = "#12141b"; g.fillText(`-${dmg}`, px(to.x) + 1, px(to.y) - cell * 0.3 - (t - 0.35) * cell * 0.6 + 1);
        g.fillStyle = "#fde047"; g.fillText(`-${dmg}`, px(to.x), px(to.y) - cell * 0.3 - (t - 0.35) * cell * 0.6); g.textAlign = "start"; g.globalAlpha = 1;
      }
    }
    // Deaths: the unit flashes and falls, then debris flies out. A destroyed building collapses.
    for (const [id, x] of old) {
      if (now.has(id) || !seen(x)) continue;
      const isUnit = x.kind in replay.rules.units;
      if (isUnit && t < 0.5) sk.unit(g, x.kind, x.owner, x.x * cell, x.y * cell + t * cell * 0.3, cell, { flash: true, alpha: 1 - t * 2 });
      if (!isUnit && t < 0.8) { g.save(); g.beginPath(); g.rect(x.x * cell, x.y * cell + cell * e, cell, cell * (1 - e)); g.clip(); sk.building(g, x, cell, { shake: Math.sin(t * 70) * 3 }); g.restore(); }
      g.globalAlpha = 1 - e; sk.burst(g, px(x.x), px(x.y), cell * (isUnit ? 1 : 1.6), e); g.globalAlpha = 1;
    }
  }

  if (vis) sk.fog(g, vis, n, cell);
  // Outline the tiles this turn's player moved to or built on.
  for (const a of frame?.record.actions ?? []) {
    if (a.input?.x == null || !a.result.startsWith("ok")) continue;
    const to = a.tool === "move" ? a.result.match(/now at \((\d+),\s*(\d+)\)/) : null;
    const x = to ? Number(to[1]) : a.input.x, y = to ? Number(to[2]) : a.input.y;
    g.globalAlpha = e; g.strokeStyle = "#fbbf24"; g.lineWidth = 2; g.strokeRect(x * cell + 2, y * cell + 2, cell - 4, cell - 4); g.lineWidth = 1; g.globalAlpha = 1;
  }
}
/** Sounds and the announcer for what happened on frame k. Only the events this view's player could know about. */
function cue(k) {
  const f = replay.frames[k];
  const evs = story.filter((e) => e.frame === k && (!pov || e.player === pov || e.level === 3));
  const acts = f.record.actions.filter((a) => a.result.startsWith("ok"));
  if (evs.some((e) => e.kind === "end")) sfx.victory();
  else if (evs.some((e) => e.kind === "destroyed")) sfx.crumble();
  else if (evs.some((e) => e.kind === "hqattack")) sfx.alarm();
  else if (evs.some((e) => e.kind === "kill" || e.kind === "firstblood")) sfx.death();
  else if (acts.some((a) => a.tool === "attack")) sfx.hit();
  else if (acts.some((a) => a.tool === "build_barracks")) sfx.build();
  else if (acts.some((a) => a.tool === "train")) sfx.train();
  else if (acts.some((a) => a.tool === "move")) sfx.move();
  const big = evs.filter((e) => e.level === 3 && e.kind !== "end").at(-1);
  if (big) announce(big.text, big.player);
}
function announce(text, player) {
  const el = $("announce");
  el.textContent = text;
  el.style.color = player === "B" ? "#fca5a5" : "#93c5fd";
  el.classList.add("on");
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => el.classList.remove("on"), 1800);
}
/** The battle log: events up to the current move, newest first. A commander's view only shows its own side's events and the big ones. */
function renderFeed() {
  const routine = $("routine").checked;
  const mine = (e) => !pov || e.player === pov || e.kind === "end";
  const up = story.filter((e) => e.frame <= i && mine(e) && (routine || e.level >= 2)).slice(-40).reverse();
  $("feed").innerHTML = up.length ? up.map((e) => `<div class="l${e.level} ${e.player}"><span class="rd">R${e.round}</span>${esc(e.text)}</div>`).join("") : `<div class="muted">Nothing yet.</div>`;
  const key = story.filter((e) => e.level === 3 && mine(e));
  const moment = e => e.frame <= i && !$("intro").classList.contains("on") ? esc(e.text) :
    ({ contact: "First contact", firstblood: "First casualty", hqattack: "HQ under attack", destroyed: "Building destroyed", end: "Final result" })[e.kind] || "Highlight";
  $("moments").innerHTML = key.length
    ? key.map((e) => `<button class="moment ${e.frame <= i ? e.player : "muted"}" data-frame="${e.frame}"><span class="rd">R${e.round}</span>${moment(e)}</button>`).join("")
    : `<div class="muted">None yet.</div>`;
  for (const el of document.querySelectorAll(".moment")) el.onclick = () => seek(Number(el.dataset.frame));
}
/** Keep the diamonds aligned with the current point of view as the player resizes. */
function renderTimeline() {
  const frames = visibleFrames();
  const n = Math.max(1,frames.length-1);
  $("timeline").innerHTML = story.filter(e => e.level === 3 && (!pov || e.player === pov || e.kind === "end")).map((e) => {
    const index = e.kind === "end" ? n : frames.indexOf(e.frame);
    if (index < 0) return "";
    const color = e.kind === "end" ? "#fbbf24" : e.player === "A" ? "#87c1ff" : "#ff8070";
    return `<div class="mark" style="left:calc(${index / n * 100}% - 3px);background:${color}"></div>`;
  }).join("");
}
function showIntro() {
  introShown = current;
  const card = p => `<div class="side-card ${p}"><span class="portrait ${p}"></span>
    <h3>${esc(sideName(replay,p))}</h3><div class="seat">${esc(seatLabel(p))}</div></div>`;
  const max = replay.maxTurns ?? replay.rules?.maxTurns ?? 40;
  const live = replay.finished === false;
  $("intro").innerHTML = `<div class="eyebrow">${current === sampleId ? "Demo battle" : current === "shared" ? "Shared battle" : live ? "Live match" : "Match replay"} · ${max} round${max === 1 ? "" : "s"}</div>
    <h2>${esc(replay.title || "Agents of the Empire")}</h2>
    <div class="vs">${card("A")}<div class="vsword">VS</div>${card("B")}</div>
    <button class="btn gold" id="introgo">${live ? "Watch live" : "Play match"}</button>
    ${live ? "" : '<button class="text-link" id="introskip">Skip to the end</button>'}`;
  $("intro").classList.add("on");
  renderFeed();
  sfx.horn();
  $("introgo").onclick = () => {
    $("intro").classList.remove("on");
    if (replay.finished !== false) { show(0); startPlay(); }
  };
  if ($("introskip")) $("introskip").onclick = () => seek(replay.frames.length-1);
  if (live) introTimer = setTimeout(() => $("intro").classList.remove("on"), 3500);
}
/** The end screen: result, side-by-side stats, the MVP unit and the key moments. */
function showEnd() {
  if (!stats || $("intro").classList.contains("on")) return;
  stopPlay();
  const w = replay.winner, A = stats.sides.A, B = stats.sides.B;
  const row = (label, a, b, higherWins = true) => {
    const better = (x, y) => (higherWins ? x > y : x < y);
    return `<tr><td>${label}</td><td class="${better(a, b) ? "win" : ""}">${a}</td><td class="${better(b, a) ? "win" : ""}">${b}</td></tr>`;
  };
  const cost = (c) => (c == null ? "—" : usd(c));
  const head = w === "draw" ? "Draw" : `${esc(sideName(replay, w))} wins`;
  $("endscreen").innerHTML = `<div class="muted" style="font-size:12px">ROUND ${stats.rounds} · ${esc(replay.winReason ?? "")}</div>
    <h2>${head}</h2>
    <table class="stats"><tr><th></th><th class="A">${esc(sideName(replay, "A"))}</th><th class="B">${esc(sideName(replay, "B"))}</th></tr>
      ${row("Enemy units taken down", A.kills, B.kills)}
      ${row("Buildings destroyed", A.buildingsDestroyed, B.buildingsDestroyed)}
      ${row("Damage dealt", A.damage, B.damage)}
      ${row("Units lost", A.losses, B.losses, false)}
      ${row("Biggest army", A.peakArmy, B.peakArmy)}
      ${row("Soldiers trained", A.trained.soldier ?? 0, B.trained.soldier ?? 0)}
      ${row("Ore gathered", A.gathered, B.gathered)}
      ${row("Orders from the player", A.orders, B.orders)}
      ${row("Moves the game rejected", A.rejected, B.rejected, false)}
      ${A.cost != null || B.cost != null ? `<tr><td>Cost (API price)</td><td>${cost(A.cost)}</td><td>${cost(B.cost)}</td></tr>` : ""}
      ${replay.scores ? row("Score", replay.scores.A, replay.scores.B) : ""}</table>
    ${stats.mvp ? `<div>MVP: <span class="${stats.mvp.owner}">${esc(sideName(replay, stats.mvp.owner))}'s ${stats.mvp.kind} ${esc(stats.mvp.id)}</span>, ${stats.mvp.kills} kills</div>` : ""}
    <button class="btn gold" id="again">Watch again</button><button class="text-link" id="closeend">View board</button>`;
  $("endscreen").classList.add("on");
  $("again").onclick = () => { $("endscreen").classList.remove("on"); endClosed = false; show(0); startPlay(); };
  $("closeend").onclick = () => { endClosed = true; $("endscreen").classList.remove("on"); };
}
document.addEventListener("toggle", (e) => { if (e.target.id === "obs") obsOpen = e.target.open; }, true);
function seek(n) {
  if (!replay) return;
  stopPlay();
  $("intro").classList.remove("on");
  $("endscreen").classList.remove("on");
  $("announce").classList.remove("on");
  endClosed = false;
  show(n);
}
function step(d, manual = true) {
  if (!replay) return;
  const frames = visibleFrames();
  const next = frames[Math.max(0,Math.min(frames.length-1,frames.indexOf(i)+d))] ?? 0;
  if (manual) seek(next); else show(next);
}
const atEnd = () => { const frames = visibleFrames(); return !frames.length || i >= frames.at(-1); };
$("prev").onclick = () => step(-1);
$("next").onclick = () => step(1);
$("slider").oninput = e => seek(visibleFrames()[Number(e.target.value)] ?? 0);
$("pov").value = pov;
$("pov").onchange = e => {
  stopPlay();
  pov = e.target.value;
  prevShown = -2;
  $("endscreen").classList.remove("on");
  updateAddress();
  if (replay) render(i);
};
$("file").onchange = e => load(e.target.value, {manual:true});
$("sound").checked = read("empire:sound") === "1";
document.addEventListener("pointerdown", () => { if ($("sound").checked) setSound(true); },{once:true});
$("sound").onchange = e => { setSound(e.target.checked); write("empire:sound",e.target.checked ? "1" : "0"); };
$("style").value = style;
$("style").onchange = e => { style = e.target.value; write("style", style === "classic" ? "pixel" : style); redraw(); legend(); };
/** The legend, drawn with the current art style. */
function legend() {
  const items = [["worker", "A", "Worker"], ["soldier", "A", "Soldier"], ["hq", "A", "HQ"], ["barracks", "A", "Barracks"], ["ore", null, "Ore"], ["wall", null, "Wall"]];
  $("legend").innerHTML = `<span class="sw" style="--c:#3b82f6">Player A</span><span class="sw" style="--c:#ef4444">Player B</span>` +
    items.map(([k, , label]) => `<span><canvas data-k="${k}" width="56" height="56"></canvas>${label}</span>`).join("") +
    `<span class="sw" style="--c:#fbbf24">moved / built this turn</span>`;
  for (const c of document.querySelectorAll("#legend canvas")) {
    const g = c.getContext("2d"), k = c.dataset.k, sk = skin();
    g.imageSmoothingEnabled = false;
    if (k === "worker" || k === "soldier") sk.unit(g, k, "A", 0, 0, 56, { step: 0 });
    else if (k === "hq" || k === "barracks") sk.building(g, { kind: k, owner: "A", x: 0, y: 0 }, 56);
    else if (k === "ore") sk.ore(g, { x: 0, y: 0, amount: 20 }, 56, 0);
    else sk.wall(g, { x: 0, y: 0 }, 56);
  }
}
legend();
// Idle animation: when nothing is animating, redraw a few times a second so units shuffle and ore shimmers.
let idleBusy = false;
function redraw() { if (replay?.frames[i]) draw(replay.frames[i].state, replay.frames[i]); }
setInterval(() => { if (!idleBusy && animate && !document.hidden) redraw(); }, 450);
$("routine").onchange = () => renderFeed();
$("anim").checked = animate;
$("anim").onchange = (e) => { animate = e.target.checked; write("animate", animate ? "1" : "0"); };
$("follow").onchange = (e) => { setFollow(e.target.checked); if (follow) refreshList(); };
function stopPlay() { if (timer) { clearInterval(timer); timer = null; } $("play").textContent = "Play"; }
function startPlay() {
  if (!replay || !visibleFrames().length) return;
  stopPlay();
  endClosed = false;
  $("intro").classList.remove("on");
  $("endscreen").classList.remove("on");
  if (atEnd()) show(visibleFrames()[0] ?? 0);
  $("play").textContent = "Pause";
  timer = setInterval(() => (atEnd() ? stopPlay() : step(1,false)), Number($("speed").value));
}
$("play").onclick = () => (timer ? stopPlay() : startPlay());
$("speed").onchange = () => { if (timer) startPlay(); };
document.onkeydown = e => {
  if (!replay || e.ctrlKey || e.metaKey || e.altKey || ["SELECT","INPUT"].includes(e.target.tagName)) return;
  if (e.key === "ArrowLeft") step(-1);
  else if (e.key === "ArrowRight") step(1);
  else if (e.key === "Home") seek(visibleFrames()[0] ?? 0);
  else if (e.key === "End") seek(replay.frames.length - 1);
  else if (e.key === " " && !["BUTTON","A","SUMMARY"].includes(e.target.tagName)) $("play").click();
  else if (e.key === "Escape") {
    $("intro").classList.remove("on");
    if ($("endscreen").classList.contains("on")) { endClosed = true; $("endscreen").classList.remove("on"); }
  } else return;
  e.preventDefault();
};
// Replacing state for the playback controls is silent. A real link navigation
// in this same tab should load the newly selected recording.
window.addEventListener("hashchange", () => location.reload());
start();
