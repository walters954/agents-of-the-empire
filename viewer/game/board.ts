import { REALM } from "../art/realm.js";
import { VECTOR } from "../art/vector.js";
import { TABLETOP } from "../art/tabletop.js";
import { sfx } from "../sound.js";
import { RULES, type PlayerId } from "../../src/rules.ts";
import { path, visibleSet, type Action, type GameState, type Pos } from "../../src/sim.ts";
import type { Field } from "../../src/arena/match.ts";
import { $, prefs } from "./ui.ts";
import { actionTitle, cellName, info, keyOf, maxHp, pieces, pointOf, type Piece } from "./tiles.ts";

const CELL = 60, W = CELL * RULES.width;
const skin = () => prefs.skin === "tabletop" ? TABLETOP : prefs.skin === "vector" ? VECTOR : REALM;
const sides = (p: PlayerId) => p === "A" ? "Blue" : "Red";
const xy = (p: Pos) => `${p.x},${p.y}`;
const remap = (s: GameState) => new Map(pieces(s).map(u => [u.id,u]));
const clamp = (t: number) => Math.max(0, Math.min(t, 1));
const ease = (t: number) => t*t*(3 - 2*t);

export interface Frame {
  game: GameState;
  side: PlayerId;
  selected?: string;
  canAct: boolean;
  targets: Map<number, Action>;
  reveal: boolean;
}

export function pieceArt(canvas: HTMLCanvasElement, u: Piece) {
  const g = canvas.getContext("2d")!;
  g.clearRect(0,0,canvas.width,canvas.height);
  g.save();
  g.scale(canvas.width/CELL,canvas.width/CELL);
  if (u.kind === "worker" || u.kind === "soldier") skin().unit(g, u.kind,u.owner,0,0,CELL);
  else skin().building(g,{...u,x:0,y:0},CELL);
  g.restore();
}

function bracket(g: CanvasRenderingContext2D, x: number, y: number, color: string, pad=2) {
  for (const dx of [-1,1]) for (const dy of [-1,1]) {
    const left = x + (dx === 1 ? pad : CELL-pad), top = y + (dy === 1 ? pad : CELL-pad);
    g.fillStyle = "#081327a6";
    g.fillRect(left+dx,top+dy,dx*15,dy*5);
    g.fillRect(left+dx,top+dy,dx*5,dy*15);
    g.fillStyle = color;
    g.fillRect(left,top,dx*15,dy*4);
    g.fillRect(left,top,dx*4,dy*15);
  }
}

function text(g: CanvasRenderingContext2D, value: string, x: number, y: number, color: string, size=23) {
  g.save();
  g.font = `${size}px Jersey, monospace`;
  g.textAlign = "center";
  g.lineWidth = 4; g.lineJoin = "round";
  g.strokeStyle = "#151323"; g.strokeText(value,x,y);
  g.fillStyle = color; g.fillText(value,x,y);
  g.restore();
}

interface Motion {
  from: Map<string,Piece>;
  routes: Map<string,Pos[]>;
  begin: number;
  duration: number;
  attacks: Map<string,string>;
  gathered: Map<string,number>;
  slain: Set<string>;
}

export class Board {
  private canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private cells: HTMLButtonElement[] = [];
  private field: Field;
  private silent: boolean;
  private cache = document.createElement("canvas");
  private cacheKey = "";
  private current?: Frame;
  private motion?: Motion;
  private raf = 0;
  private timer = 0;
  private focus = 0;
  private hovered = -1;
  private trail: Pos[] = [];
  private vision = new Set<string>();
  private labels: string[] = [];

  constructor(field: Field, select?: (index: number) => void, canvas?: HTMLCanvasElement, silent = false) {
    this.field = field;
    this.silent = silent;
    this.canvas = canvas ?? $<HTMLCanvasElement>("#field");
    this.g = this.canvas.getContext("2d")!;
    this.canvas.width = this.canvas.height = this.cache.width = this.cache.height = W*2;
    this.g.scale(2,2);
    this.g.imageSmoothingEnabled = false;
    if (!canvas && select) {
      const host = $("#tiles");
      for (let i=0;i<100;i++) {
        const b = document.createElement("button");
        b.tabIndex = i === this.focus ? 0 : -1;
        b.dataset.cell = cellName(pointOf(i));
        b.onclick = () => { this.focusOn(i); select(i); };
        b.onpointermove = e => { if (e.pointerType === "mouse" && this.hovered !== i) this.hover(i); };
        b.onfocus = () => { if (b.matches(":focus-visible")) this.hover(i); };
        b.onblur = () => this.hover(-1);
        b.onkeydown = e => {
          const dir = {ArrowLeft:-1, ArrowRight:1, ArrowUp:-10, ArrowDown:10}[e.key];
          if (!dir) return;
          e.preventDefault();
          if ((dir === 1 && i % 10 === 9) || (dir === -1 && i % 10 === 0)) return;
          if (this.cells[i+dir]) {
            this.focusOn(i+dir);
            this.cells[i+dir].focus({preventScroll:true});
          }
        };
        host.append(b);
        this.cells.push(b);
      }
      host.onpointerleave = () => this.hover(-1);
    }
    this.timer = window.setInterval(() => {
      if (!this.motion && !document.hidden && prefs.motion) this.paint(performance.now());
    }, 240);
    document.addEventListener("empire-settings", this.repaint);
    document.fonts.ready.then(this.repaint);
  }

  private focusOn(index: number) {
    if (this.focus === index) return;
    this.cells[this.focus].tabIndex = -1;
    this.focus = index;
    this.cells[this.focus].tabIndex = 0;
  }
  focusSelected() {
    const f = this.current;
    const selected = f && pieces(f.game).find(u => u.id === f.selected);
    if (selected) this.focusOn(keyOf(selected));
    this.cells[this.focus].focus({preventScroll:true});
  }
  private hover(i: number) {
    this.hovered = i;
    if (!this.current) return;
    this.trail = [];
    const move = this.current.targets.get(i);
    if (move?.type === "move") {
      const from = this.current.game.units.find(u => u.id === move.unit_id);
      if (from) this.trail = [from, ...(path(this.current.game,from,move) ?? [])];
    }
    const tip = $("#tile-tip");
    if (!tip) return;
    tip.hidden = i < 0;
    if (i >= 0) {
      tip.textContent = this.labels[i];
      const {x,y} = pointOf(i);
      tip.style.setProperty("--column",`${x*10+5}%`);
      tip.style.top = `${y === 0 ? 12 : y*10-1}%`;
      tip.classList.toggle("below",y === 0);
    }
    if (!this.motion) this.paint(performance.now());
  }
  private repaint = () => {
    if (this.current) this.paint(performance.now());
  };
  close() {
    this.current = undefined;
    cancelAnimationFrame(this.raf);
    clearInterval(this.timer);
    document.removeEventListener("empire-settings", this.repaint);
  }

  show(frame: Frame, animate = false) {
    const previous = this.current;
    this.current = frame;
    const { game, selected, side, canAct, targets } = frame;
    this.vision = visibleSet(game,side);
    const occupants = new Map(pieces(game).map(p => [keyOf(p),p]));
    const attacker = game.units.find(u => u.id === selected);
    this.cells.forEach((b,i) => {
      const at = pointOf(i), unit = occupants.get(i), action = targets.get(i);
      const node = game.ore.find(o => keyOf(o) === i);
      const description = unit ? `${sides(unit.owner)} ${info(unit)}${unit.owner === side && unit.acted ? " · Acted" : ""}` :
        node ? `${node.amount} ore left` : game.walls.some(w => keyOf(w) === i) ? "Rock · impassable" :
          !frame.reveal && !this.vision.has(xy(at)) ? "Fog of war" : "Empty ground";
      let intent = action ? actionTitle(action) : "";
      if (action?.type === "attack" && unit && attacker) {
        const damage = RULES.units[attacker.kind].atk;
        intent = damage >= unit.hp ? "Lethal attack" : `Attack for ${damage}`;
      }
      const name = `${cellName(at)} · ${description}${intent ? " · " + intent : ""}`;
      if (this.labels[i] !== name) {
        b.setAttribute("aria-label", name);
        this.labels[i] = name;
      }
      b.classList.toggle("active-cell", !!action || !!unit || !!node);
      const pressed = String(!!unit && unit.id === selected);
      if (b.getAttribute("aria-pressed") !== pressed) b.setAttribute("aria-pressed", pressed);
      if (canAct && selected && selected === unit?.id && !this.cells.includes(document.activeElement as HTMLButtonElement)) this.focusOn(i);
    });
    if (animate && previous && previous.game !== game) this.transition(previous.game,game);
    else if (previous?.game !== game) {
      this.motion = undefined;
      cancelAnimationFrame(this.raf);
    }
    if (this.hovered >= 0) this.hover(this.hovered);
    this.paint(performance.now());
  }

  private transition(before: GameState, game: GameState) {
    const from = remap(before);
    const attacks = new Map<string,string>(), gathered = new Map<string,number>(), slain = new Set<string>();
    // Fog and the event window can change length on the server. Find the
    // overlap by visible event, not by total hidden move count.
    let overlap = Math.min(game.events.length,before.events.length);
    while (overlap > 0 && !before.events.slice(-overlap).every((e,i) => e.turn === game.events[i].turn && e.text === game.events[i].text)) overlap--;
    const added = game.events.slice(overlap);
    for (const e of added) {
      const hit = e.text.match(/^(\w+) hit (\w+) for/);
      if (hit) {
        attacks.set(hit[1],hit[2]);
        if (e.text.includes("destroyed")) slain.add(hit[2]);
      }
      const ore = e.text.match(/^(\w+) gathered (\d+) ore/);
      if (ore) gathered.set(ore[1],Number(ore[2]));
    }
    if (!this.silent) {
      if (slain.size) sfx.death();
      else if (attacks.size) sfx.hit();
      else if (added.some(e => e.text.includes("built"))) sfx.build();
      else if (added.some(e => e.text.includes("trained"))) sfx.train();
      else if (gathered.size) sfx.gather();
      else if (added.some(e => e.text.includes("moved"))) sfx.move();
    }
    cancelAnimationFrame(this.raf);
    this.motion = undefined;
    if (!prefs.motion) return;
    // Trace two-step moves around terrain using the same routes as the
    // simulation. A poll may also reveal multiple turns at once.
    const routes = new Map<string, Pos[]>();
    for (const u of game.units) {
      const old = from.get(u.id);
      if (!old || keyOf(old) === keyOf(u)) continue;
      const steps = path(before,old,u);
      if (steps?.length === 2 && keyOf(steps[1]) === keyOf(u)) routes.set(u.id,[old,...steps]);
    }
    this.motion = { from, routes, attacks, gathered, slain, begin: performance.now(), duration: attacks.size || gathered.size ? 580 : 360 };
    const tick = (time: number) => {
      this.paint(time);
      if (this.motion) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private ground(g: CanvasRenderingContext2D) {
    const key = `${this.field}/${prefs.skin}/${prefs.grid}`;
    if (key !== this.cacheKey) {
      this.cacheKey = key;
      const b = this.cache.getContext("2d")!;
      b.setTransform(2,0,0,2,0,0);
      b.imageSmoothingEnabled = false;
      if (skin() === REALM) REALM.ground(b,10,CELL,this.field);
      else skin().ground(b,10,CELL);
      if (prefs.grid && skin() !== TABLETOP) {
        b.fillStyle = "rgba(6,21,34,.22)";
        for (let i=1;i<10;i++) {
          b.fillRect(0,i*CELL-.5,W,1);
          b.fillRect(i*CELL-.5,0,1,W);
        }
      }
    }
    g.drawImage(this.cache,0,0,W,W);
  }

  private paint(time: number) {
    if (!this.current || !this.canvas.isConnected) return;
    const { game, side, selected, canAct, targets, reveal } = this.current;
    const sk = skin(), g = this.g, c = CELL;
    const t = this.motion ? clamp((time - this.motion.begin) / this.motion.duration) : 1;
    const motion = this.motion, step = ease(clamp(t*1.4));
    if (t === 1) this.motion = undefined;
    const clock = prefs.motion ? time : 0;
    this.ground(g);
    for (const w of game.walls) sk.wall(g,w,c);

    if (!reveal) {
      if (sk !== REALM) sk.fog(g,this.vision,10,c);
      else {
        for (let y=0;y<10;y++) for (let x=0;x<10;x++) {
          if (this.vision.has(`${x},${y}`)) continue;
          g.fillStyle = "#11183bb5"; g.fillRect(x*c,y*c,c,c);
          g.fillStyle = "#8a92bd19";
          for (let k=0;k<4;k++) {
            const a = (x*71+y*73+k*29)%53;
            const b = (x*23+y*47+k*17)%52;
            g.fillRect(x*c+a,y*c+b,3,3);
          }
        }
      }
    }
    for (const o of game.ore) {
      const visible = reveal || this.vision.has(xy(o));
      g.globalAlpha = visible ? 1 : .55;
      sk.ore(g,o,c,clock);
      g.globalAlpha = 1;
      if (visible) text(g,String(o.amount),o.x*c+c/2,o.y*c+c-2,"#ffe896",19);
    }
    for (const [k,a] of targets) {
      const at = pointOf(k), x = at.x*c, y = at.y*c;
      const color = a.type === "attack" ? "#ff7066" : a.type === "move" ? "#caffff" : "#ffdc63";
      g.fillStyle = color+"2b";
      g.fillRect(x+1,y+1,c-2,c-2);
      if (a.type === "move") {
        g.fillStyle = "#123c4d6b"; g.fillRect(x+24,y+25,12,12);
        g.fillStyle = color; g.fillRect(x+26,y+26,8,8);
      } else if (a.type === "build_barracks") {
        g.fillStyle = color; g.fillRect(x+20,y+28,20,4); g.fillRect(x+28,y+20,4,20);
      }
    }

    if (this.trail.length > 1) {
      g.save();
      g.lineJoin = "round";
      g.beginPath();
      for (const [i,q] of this.trail.entries()) {
        const x = (q.x+.5)*c, y = (q.y+.5)*c;
        if (i === 0) g.moveTo(x,y);
        else g.lineTo(x,y);
      }
      g.strokeStyle = "#0f283c99"; g.lineWidth = 6; g.stroke();
      g.strokeStyle = "#fff8b0"; g.lineWidth = 3; g.setLineDash([6,5]);
      g.lineDashOffset = -(clock / 44) % 11;
      g.stroke();
      g.restore();
      const end = this.trail.at(-1)!;
      bracket(g,end.x*c,end.y*c,"#fff8b0",7);
    }
    const all = pieces(game);
    for (const u of [...game.buildings,...game.units]) {
      const own = u.owner === side, highlight = selected === u.id;
      const old = motion?.from.get(u.id);
      const hurt = old && u.hp < old.hp;
      const half = !own && !reveal && !this.vision.has(xy(u));
      const moving = old && keyOf(old) !== keyOf(u) && step < 1;
      const gone = motion?.attacks.get(u.id);
      const victim = gone && motion?.from.get(gone);
      const strike = victim && t < .55 ? Math.sin(t/.55*Math.PI)*c*.27 : 0;
      const route = motion?.routes.get(u.id);
      const segment = route && step >= .5 ? 1 : 0;
      const start = route?.[segment] ?? (moving ? old : u);
      const finish = route?.[segment+1] ?? u;
      const progress = route ? step*2 - segment : step;
      const x = (start.x+(finish.x-start.x)*progress)*c + (victim ? strike*Math.sign(victim.x-u.x) : 0);
      const y = (start.y+(finish.y-start.y)*progress)*c + (victim ? strike*Math.sign(victim.y-u.y) : 0);
      const life = u.hp/maxHp(u);
      const face = victim ? Math.sign(victim.x-u.x) : Math.sign(finish.x-start.x);
      const hop = moving ? Math.abs(Math.sin(step*Math.PI*2))*5 : 0;
      const alpha = (half ? .77 : 1) * (motion && !old ? step : 1);
      if (highlight) {
        g.fillStyle = "#ffec763f"; g.fillRect(u.x*c+1,u.y*c+1,c-2,c-2);
      }
      if (u.kind === "worker" || u.kind === "soldier") {
        const stride = moving ? Math.floor(step*5) : 0;
        const breath = !moving && prefs.motion && (Math.floor(clock/850)+Number(u.id.slice(2)))%3 === 0 ? 1.5 : 0;
        sk.unit(g,u.kind,u.owner,x,y-hop-breath,c,{ face,alpha,flash: !!hurt && t>.18 && t<.45,step:stride });
      } else {
        g.save();
        if (motion && !old) { g.beginPath(); g.rect(x,y+c*(1-step),c,c*step); g.clip(); }
        sk.building(g,u,c,{ alpha, hpFrac:life, time:clock, shake:hurt ? Math.sin(t*44)*3*(1-t) : 0 });
        g.restore();
      }
      if (!half && (life < 1 || u.kind === "hq" || u.kind === "barracks" || highlight)) {
        if (sk === REALM) REALM.bar(g,x,y,c,life,u.owner);
        else sk.bar(g,x,y,c,life);
      }
      if (own && canAct && !u.acted && !highlight) {
        const canTrain = u.kind === "hq" ? game.players[side].ore >= 5 : u.kind === "barracks" ? game.players[side].ore >= 10 : true;
        if (canTrain) {
          g.fillStyle = "#173439"; g.fillRect(x+3,y+3,12,12);
          g.fillStyle = "#8bffc8"; g.fillRect(x+5,y+5,8,8);
          g.fillStyle = "#ecfff1"; g.fillRect(x+5,y+5,4,3);
        }
      } else if (own && canAct && u.acted) {
        g.fillStyle="#13243880"; g.fillRect(x+2,y+2,c-4,c-4);
        g.fillStyle="#caeade";
        g.fillRect(x+6,y+10,3,4); g.fillRect(x+9,y+13,3,3); g.fillRect(x+12,y+9,3,5); g.fillRect(x+15,y+6,3,4);
      }
      if (highlight) bracket(g,u.x*c,u.y*c,"#ffe97a",2);
    }
    for (const [i,act] of targets) if (act.type !== "move") {
      const q = pointOf(i);
      bracket(g,q.x*c,q.y*c,act.type === "attack" ? "#ff7165" : "#ffdb4e",3);
    }
    if (this.hovered >= 0) {
      const q = pointOf(this.hovered);
      g.fillStyle="#fff8d61f"; g.fillRect(q.x*c,q.y*c,c,c);
      g.lineWidth=2; g.strokeStyle="#fffde1cd"; g.strokeRect(q.x*c+1,q.y*c+1,c-2,c-2);
    }
    if (motion) {
      for (const [id, was] of motion.from) {
        const now = all.find(v => v.id === id);
        const x = was.x*c, y = was.y*c;
        const got = motion.gathered.get(id);
        if (motion.slain.has(id)) {
          g.globalAlpha=1-t;
          if (t < .4 && (was.kind === "soldier" || was.kind === "worker"))
            sk.unit(g,was.kind,was.owner,x,y+t*10,c,{flash: true, alpha:1-t});
          sk.burst(g,x+c/2,y+c/2,c,t);
          g.globalAlpha=1;
        }
        const damage = now ? was.hp-now.hp : motion.slain.has(id) ? was.hp : 0;
        if (damage > 0 && t>.12 && t<.55) {
          if (sk===REALM) REALM.slash(g,x,y,c,1-(t-.12)*2);
          else { g.strokeStyle="#fff8c7"; g.lineWidth=4; g.beginPath(); g.moveTo(x+14,y+45); g.lineTo(x+45,y+14); g.stroke(); }
        }
        if (t>.12 && (got || damage>0)) {
          g.globalAlpha=clamp((1-t)*3);
          text(g,got ? `+${got}` : `−${damage}`, x+c/2, Math.max(18, y+15-26*t), got ? "#ffe16c" : "#ff9b8f",29);
          g.globalAlpha=1;
        }
      }
    }
  }
}
