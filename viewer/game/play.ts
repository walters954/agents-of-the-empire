import { RULES, type PlayerId } from "../../src/rules.ts";
import { applyAction, type Action, type GameState } from "../../src/sim.ts";
import { activeSide, advance, begin, position, resign, type Archive, type Position, type Turn } from "../../src/arena/match.ts";
import { ApiError, deadline, post, prettyCode, type RoomView } from "../../src/arena/protocol.ts";
import type { Proposal } from "../../src/arena/commander.ts";
import { sfx } from "../sound.js";
import { $, confirmAction, dialog, esc, guide, modal, prefs, toast } from "./ui.ts";
import { icon } from "./icons.ts";
import { Board } from "./board.ts";
import { keyOf, pieceAt, pieces, readyUnits, targets } from "./tiles.ts";
import { bot, editDriver, makeBot, suggest, type Driver } from "./commander.ts";
import { go, portrait } from "./lobby.ts";
import { remember } from "./archive.ts";
import { forgetRoom, saveSession, updateRoom, type Session } from "./session.ts";
import { showResults } from "./results.ts";
import * as panel from "./panels.ts";

const message = (error: unknown) => error instanceof Error ? error.message : "Connection interrupted. Try again.";

export function launch(s: Session) {
  const play = new Match(s);
  play.start();
  return () => play.close();
}

class Match {
  private pos!: Position;
  private game!: GameState;
  private legal = new Map<number,Action>();
  private selected?: string;
  private building = false;
  private hint = "";
  private board?: Board;
  private actions: Action[] = [];
  private undoPoints: { count: number; selected?: string }[] = [];
  private archive?: Archive;
  private saved = false;
  private busy = false;
  private shared?: { day: string; remaining: number };
  private auto = false;
  private stopped = false;
  private wideView = true;
  private blocked = "";
  private cpu: ReturnType<Match["makeCommanders"]>;
  private notes = { A:"", B:"" };
  private orders = { A:"", B:"" };
  private reports = { A:"", B:"" };
  private pending?: Turn;
  private stepTimer = 0;
  private pollTimer = 0;
  private newsTimer = 0;
  private resultTimer = 0;
  private missed = 0;
  private lifetime = new AbortController();
  private model?: AbortController;
  private revision = 0;

  constructor(private s: Session) { this.cpu = this.makeCommanders(); }
  private get me(): PlayerId {
    if (this.s.room) return this.s.room.seat;
    return this.s.mode === "pass" ? activeSide(this.s.battle!.turns.length) : "A";
  }
  private get actor() { return activeSide(this.pos.index); }
  private get mine() { return this.actor === this.me; }
  private get canWatch() { return this.s.mode === "solo" && this.s.drivers.A.mode !== "Manual"; }
  private get watching() { return this.canWatch && this.wideView; }
  private get manual() {
    return this.mine && this.s.drivers[this.me].mode === "Manual" && !this.pos.game.winner && !this.busy && !this.pending;
  }
  private get unit() { return pieces(this.game).find(u => u.id === this.selected); }
  private makeCommanders() {
    const {drivers,seed} = this.s;
    return { A: makeBot(drivers.A, seed), B: makeBot(drivers.B, seed+1) };
  }
  start() {
    this.stopped = false;
    const opts = { signal: this.lifetime.signal };
    document.addEventListener("keydown", this.keys, opts);
    document.addEventListener("visibilitychange", this.visibility, opts);
    document.addEventListener("empire-settings", this.settings, opts);
    window.addEventListener("online", this.reconnect, opts);
    if (this.s.room && !this.s.room.players.B) this.wait();
    else if (this.s.mode === "pass" && this.s.battle!.turns.length) this.curtain();
    else this.mount();
    if (this.s.reconnectModel) toast("Resumed in manual mode. Choose your commander to reconnect a model.", 6500);
    this.schedulePoll();
  }
  close() {
    this.stopped = true;
    this.revision++;
    this.lifetime.abort();
    this.model?.abort();
    clearTimeout(this.stepTimer);
    clearTimeout(this.pollTimer);
    clearTimeout(this.newsTimer);
    clearTimeout(this.resultTimer);
    this.board?.close();
    toast("");
  }
  private visibility = () => {
    if (document.hidden && (this.s.drivers[this.me].mode === "AI model" ||
        (this.s.mode === "solo" && this.s.drivers.B.mode === "AI model"))) {
      clearTimeout(this.stepTimer);
      this.auto = false;
      if (this.board) this.render();
    }
    if (!document.hidden) {
      this.reconnect();
      this.schedule();
    }
  };
  private settings = () => {
    if (this.board && this.pos) { this.render(); this.schedule(); }
  };
  private reconnect = () => {
    if (this.s.room) this.schedulePoll(20);
  };
  private mount() {
    this.board?.close();
    panel.frame(this.s);
    this.board = new Board(this.s.options.field, n => this.pick(n));
    $("#match-menu").onclick = () => this.menu();
    if ($("#room-code")) $("#room-code").onclick = () => {
      dialog("Private room", `<p>Room <b>${prettyCode(this.s.room!.code)}</b></p>
        <p class="fine">Both seats are taken. Reload in this tab to reconnect. Your room expires 24 hours after the last move.</p>`);
    };
    this.sync(false);
  }
  private wait() {
    const r = this.s.room!;
    panel.invitePanel(r.code,r.players.A.name);
    $("#leave").onclick = () => go("multi");
    $("#abandon").onclick = () => confirmAction("Close room?", "The invitation will stop working.", "Close room", async () => {
      try {
        const next = await this.send("resign");
        if (this.stopped) return;
        this.s.room = next;
        forgetRoom(next.code);
        go("multi");
      } catch (e) { toast(message(e)); this.reconnect(); }
    });
  }

  private curtain() {
    this.board?.close();
    this.board = undefined;
    toast("");
    this.auto = false;
    panel.handover(this.me,this.s.names[this.me],() => this.mount());
  }

  private sync(animate: boolean) {
    const last = this.pos;
    this.pos = this.s.room ?? position(this.s.battle!,this.me);
    // A solo spectator may see both armies. Commanders are always given
    // independent, fogged positions, including during an automated duel.
    this.game = this.watching ? structuredClone(this.s.battle!.game) : this.pos.game;
    this.actions = [];
    this.undoPoints = [];
    this.building = false;
    this.hint = "";
    this.busy = false;
    this.blocked = "";
    this.pending = undefined;
    this.selected = this.manual ? readyUnits(this.game,this.me)[0]?.id : undefined;
    saveSession(this.s);
    this.render(animate);
    if (this.game.winner) { this.finish(); return; }
    if (last && last.index < this.pos.index && this.mine) {
      if (this.actor === activeSide(last.index)) this.announce("You move first this round");
      else if (!this.auto) sfx.turn();
    }
    this.schedule();
  }

  private announce(text: string) {
    const node = $("#announcement");
    if (!node || !prefs.motion) return;
    node.textContent = text;
    node.classList.add("on");
    clearTimeout(this.newsTimer);
    this.newsTimer = window.setTimeout(() => node.classList.remove("on"),1300);
  }

  private render(animate = false) {
    if (!this.board || this.stopped) return;
    const focus = document.activeElement;
    const refocus = focus instanceof HTMLElement && focus.matches(":focus-visible") && focus.closest("#command");
    const me = this.me, game = this.game;
    const end = !!this.pos.game.winner;
    const name = this.s.names[this.actor];
    const headline = end ? "Match over" : this.busy ? this.model ? "Thinking…" : "Sending…" :
      this.mine ? this.s.mode === "pass" ? `Player ${me === "A" ? 1 : 2}’s turn` : "Your turn" : "Enemy turn";
    document.title = `${headline} · Round ${game.turn} · Agents of the Empire`;
    panel.teams(this.s, game, me, this.actor,end,this.watching);
    panel.status(this.s,game,me,headline,this.busy || !this.mine,this.actions.length > 0);
    panel.battleLog(game.events,this.reports[me]);
    this.legal = this.manual && !game.winner ? targets(game,me,this.unit,this.building) : new Map();
    this.board.show({ game, side:me, selected:this.selected, canAct:!!this.manual && !game.winner, targets:this.legal, reveal:end || this.watching },animate);
    const el = $("#command");
    const driver = this.s.drivers[me];
    if (end) {
      el.innerHTML = `<div class="complete"><h3>${this.game.winner === "draw" ? "Draw" : esc(this.s.names[this.game.winner as PlayerId])+" wins"}</h3>
        <p class="fine">The full field is now visible.</p></div><button id="results" class="btn gold full">Match results</button>`;
      $("#results").onclick = () => this.results();
      return;
    }
    const bar = panel.driveBar(driver, !this.busy && !this.pending);
    if (this.blocked) {
      el.innerHTML = bar + `<p class="error" role="alert">${esc(this.blocked)}</p><div class="commit">
        <button class="btn gold" id="retry">Retry</button>
        <button class="btn" id="fallback">${this.pending ? "Edit orders" : this.mine ? "Take control" : "Use CPU opponent"}</button></div>`;
      $("#retry").onclick = () => {
        this.blocked = "";
        if (this.pending) void this.submit(this.pending);
        else void this.runDriver();
      };
      $("#fallback").onclick = () => {
        this.blocked = "";
        this.pending = undefined;
        if (this.mine) this.change({ ...driver, mode:"Manual", key:"" },me);
        else this.change(bot(),this.actor);
      };
    } else if (!this.mine && this.s.needsOpponent) {
      el.innerHTML = bar + `<div class="complete">
          <h3>Reconnect opponent</h3>
          <p class="fine">The AI key and mission were cleared when you left. Choose who plays this turn.</p>
        </div><div class="commit">
          <button class="btn" id="free-opponent">Use free CPU</button>
          <button class="btn gold" id="reconnect-opponent">Set up AI</button>
        </div>`;
      $("#free-opponent").onclick = () => this.change(bot(),"B");
      $("#reconnect-opponent").onclick = () => this.edit("B",true);
    } else if (this.busy || !this.mine) {
      const info = this.busy ? this.model ? "Commander is deciding…" : "Resolving orders…" :
        this.s.room ? "Waiting for orders…" : "Preparing a move…";
      el.innerHTML = bar + `<div class="thinking">${portrait(this.actor)}
        <div><h3>${esc(name)}</h3><p class="fine">${info}</p></div></div>
        <div class="commit">
         ${this.model ? '<button class="btn" id="stop-model">Cancel request</button>' : ""}
         ${this.auto ? `<button class="btn" id="pause">${icon("pause")} Pause</button>` : ""}
        </div>`;
      if ($("#stop-model")) $("#stop-model").onclick = () => this.model?.abort();
      if ($("#pause")) $("#pause").onclick = () => { this.auto = false; this.render(); this.schedule(); };
    } else if (this.manual) {
      el.innerHTML = panel.directPanel(bar, this.actions.length, !!game.winner);
      panel.selection(game,me,this.unit,this.legal,this.building,this.hint);
      this.bindActions();
    } else {
      el.innerHTML = bar + panel.automated(driver,game.players[me].cp,this.auto,this.orders[me],this.reports[me],this.watching,this.modelUsage());
      this.bindOrders();
    }
    $("#switch").onclick = () => this.edit(me);
    // The command panel is replaced as the selection changes. Leave a
    // keyboard player on the same control or focus the next ready piece.
    if (refocus && !modal.open) {
      const next = focus.id ? document.getElementById(focus.id) :
        [...el.querySelectorAll<HTMLElement>("[data-order]")].find(b => b.dataset.order === focus.dataset.order);
      if (next && !next.matches(":disabled")) next.focus({ preventScroll:true });
      else if (this.manual) this.board.focusSelected();
    }
  }

  private modelUsage() {
    let personal = 0, shared = 0;
    for (let i=this.pos.index; i<this.s.options.rounds*2; i++) {
      const p = activeSide(i);
      if (this.s.mode !== "solo" && p !== this.me) continue;
      const d = this.s.drivers[p];
      if (d.mode !== "AI model") continue;
      if (d.provider === "shared") shared++;
      else personal++;
    }
    const parts: string[] = [];
    if (personal) parts.push(`Auto-play can use up to ${personal} paid request${personal === 1 ? "" : "s"}.`);
    if (shared) {
      const n = this.shared?.day === new Date().toISOString().slice(0,10) ? this.shared.remaining : undefined;
      parts.push(n === undefined ? "One shared request per AI turn." : n === 0 ? "No shared requests left today." :
        `Up to ${n} shared request${n === 1 ? "" : "s"} left today.`);
    }
    return parts.join(" ");
  }

  private bindActions() {
    const u = this.unit;
    if ($("#cycle")) $("#cycle").onclick = () => this.cycle();
    if (u && $("#gather")) $("#gather").onclick = () => this.queue([{ type:"gather", unit_id:u.id }]);
    if (u && $("#train")) $("#train").onclick = () => this.queue([{type:"train",building_id:u.id,unit_kind:u.kind === "hq" ? "worker" : "soldier"}]);
    if ($("#build")) $("#build").onclick = () => { this.building = true; this.render(); };
    if ($("#cancel-build")) $("#cancel-build").onclick = () => { this.building = false; this.render(); };
    $("#assist").onclick = () => void this.assist();
    if ($("#review")) $("#review").onclick = () => {
      panel.reviewPlan(this.actions, this.pos.game, this.game, this.me, n => this.rewind(n));
    };
    $("#end").onclick = () => this.commit();
    $("#undo").onclick = () => this.undo();
  }
  private bindOrders() {
    const me = this.me;
    $("#run").onclick = () => void this.runDriver();
    $("#auto").onclick = () => {
      this.auto = !this.auto;
      this.render();
      this.schedule();
    };
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-order]")) {
      button.onclick = () => {
        const choice = button.dataset.order!;
        this.orders[me] = choice === this.orders[me] ? "" : choice;
        this.render();
        this.schedule();
      };
    }
    const input = $<HTMLInputElement>("#custom-order");
    if (input) input.oninput = () => {
      this.orders[me] = input.value.trim();
      if (this.auto) {
        this.auto = false;
        clearTimeout(this.stepTimer);
        $("#auto").innerHTML = icon("play") + " Auto-play";
        $<HTMLButtonElement>("#run").disabled = false;
      }
      for (const btn of document.querySelectorAll("[data-order]")) btn.setAttribute("aria-pressed","false");
      $(".commander-orders .fine").textContent = this.orders[me] ? "Queued · costs 1 CP" : "Optional · 1 CP per order";
    };
  }

  private pick(k: number) {
    if (!this.manual || this.game.winner || modal.open) return;
    const action = this.legal.get(k);
    if (action) return this.queue([action]);
    const u = pieceAt(this.game,k);
    if (u) {
      this.selected = u.id === this.selected && !this.building ? undefined : u.id;
      this.building = false;
      this.hint = "";
    } else if (this.building) {
      toast("Choose a free tile next to the builder.");
      return;
    } else {
      const node = this.game.ore.find(o => keyOf(o) === k);
      const wall = this.game.walls.some(w => keyOf(w) === k);
      const hint = node ? `${node.amount} ore left. Select an adjacent worker to gather.` : wall ? "Rock blocks movement." : "";
      if (hint || this.unit) {
        toast(hint || "Select a marked tile or another unit.",2000);
        return;
      }
      this.hint = "Select a ready piece to choose its move.";
    }
    this.render();
  }

  private cycle() {
    const available = readyUnits(this.game,this.me);
    this.selected = available[(available.findIndex(u => u.id === this.selected)+1)%available.length]?.id;
    this.building = false;
    this.hint = "";
    this.render();
  }

  private queue(moves: Action[]) {
    if (!this.manual || this.game.winner) return;
    const next = structuredClone(this.game);
    const count = this.actions.length;
    let lastError = "";
    for (const a of moves) {
      const result = applyAction(next,this.me,a);
      if (result.startsWith("ok")) this.actions.push(a);
      else lastError = result.replace(/^error: /,"");
      if (next.winner) break;
    }
    if (this.actions.length === count) { toast(lastError || "No other actions are available."); return; }
    this.undoPoints.push({count,selected:this.selected});
    this.game = next;
    this.building = false;
    this.hint = "";
    const ready = readyUnits(next,this.me);
    const canTrain = next.buildings.find(b => b.owner === this.me && !b.acted && next.players[this.me].ore >=
      (b.kind === "hq" ? RULES.units.worker.cost : RULES.units.soldier.cost));
    this.selected = ready[0]?.id ?? canTrain?.id;
    this.render(true);
  }
  private undo() {
    const point = this.undoPoints.pop();
    if (!point) return;
    this.rewind(point.count, point.selected);
  }
  private rewind(count: number, selection?: string) {
    const first = this.actions[count];
    if (!first || !this.manual) return;
    this.undoPoints = this.undoPoints.filter(point => point.count < count);
    this.game = structuredClone(this.pos.game);
    this.actions.length = count;
    for (const a of this.actions) applyAction(this.game,this.me,a);
    this.building = false;
    this.hint = "";
    this.selected = selection ?? (first.type === "train" ? first.building_id : first.unit_id);
    this.render();
  }

  private async assist() {
    if (!this.manual || this.game.winner) return;
    const cpu = makeBot(bot(),this.s.seed);
    const draft = this.game;
    const answer = await suggest(bot(), { ...this.pos,game:draft },cpu,this.s.battle ?? null,
      this.s.token,"","",this.lifetime.signal);
    if (this.stopped || draft !== this.game) return;
    if (!answer.actions.length) { toast("No remaining moves to suggest."); return; }
    this.queue(answer.actions);
  }
  private commit() {
    if (!this.manual) return;
    const send = () => void this.submit({ actions:this.actions, ordered:false });
    if (!this.actions.length && readyUnits(this.game,this.me).length > 0)
      confirmAction("Skip your turn?", "Your units still have actions available. End this turn without moving?", "Skip turn", send);
    else send();
  }

  private edit(p: PlayerId, model = false) {
    if (this.busy || this.pending) return;
    this.auto = false;
    clearTimeout(this.stepTimer);
    const initial = this.s.drivers[p];
    void editDriver(model ? { ...initial, mode:"AI model" } : initial, next => {
      if (this.stopped || this.pos.game.winner) return;
      if (p === this.me && this.actions.length && next.mode !== "Manual") {
        confirmAction("Discard planned moves?", "Your new commander will choose all moves for this turn.", "Switch", () => this.change(next,p));
      } else this.change(next,p);
    },p !== this.me);
    modal.addEventListener("close", () => {
      if (this.stopped) return;
      this.render();
      this.schedule();
    },{once:true});
  }

  private change(next: Driver,p: PlayerId) {
    this.auto = false;
    this.s.drivers[p] = next;
    if (p === "B") this.s.needsOpponent = false;
    saveSession(this.s);
    this.cpu[p] = makeBot(next,this.s.seed);
    this.orders[p] = this.notes[p] = this.reports[p] = "";
    this.blocked = "";
    this.pending = undefined;
    if (p === this.me && (next.mode !== "Manual" || !this.actions.length)) this.sync(false);
    else { this.render(); this.schedule(); }
  }

  private schedule() {
    clearTimeout(this.stepTimer);
    if (this.stopped || !this.board || this.pos.game.winner || this.blocked || this.busy || this.pending) return;
    const foe = !this.mine && this.s.mode === "solo";
    if (foe && this.s.needsOpponent) return;
    if (!foe && !(this.mine && this.auto && !this.manual)) return;
    if (this.s.drivers[this.actor].mode === "AI model" && document.hidden) return;
    const ms = foe && !this.auto ? Math.min(875,prefs.pace) : prefs.pace;
    this.stepTimer = window.setTimeout(() => {
      if (modal.open) { this.schedule(); return; }
      void this.runDriver();
    },ms);
  }

  private async runDriver() {
    if (this.busy || this.pos.game.winner || this.stopped || (!this.mine && this.s.mode !== "solo")) return;
    const p = this.actor, driver = this.s.drivers[p];
    if (driver.mode === "Manual" || (driver.mode === "AI model" && document.hidden)) return;
    clearTimeout(this.stepTimer);
    const order = this.orders[p];
    this.busy = true;
    const model = this.model = driver.mode === "AI model" ? new AbortController() : undefined;
    const generation = this.revision;
    if (model) this.render();
    const input = this.s.battle ? position(this.s.battle,p) : this.pos;
    let proposed: Proposal;
    try {
      proposed = await suggest(driver,input,this.cpu[p],this.s.battle ?? null,this.s.token,order,this.notes[p],
        model ? deadline(44_000,model.signal) : this.lifetime.signal);
    } catch (error) {
      if (generation !== this.revision || this.stopped) return;
      this.busy = this.auto = false;
      this.model = undefined;
      this.blocked = model?.signal.aborted ? "Request canceled. The provider may already have counted this turn." : message(error);
      this.render();
      this.reconnect();
      return;
    }
    if (generation !== this.revision || this.stopped) return;
    this.model = undefined;
    this.busy = false;
    if (typeof proposed.sharedRemaining === "number") {
      this.shared = { day:new Date().toISOString().slice(0,10), remaining:proposed.sharedRemaining };
    }
    this.notes[p] = proposed.plan;
    this.reports[p] = proposed.thoughts + (proposed.rejected ? ` · ${proposed.rejected} blocked` : "");
    await this.submit({ actions:proposed.actions, ordered:!!order });
  }

  private async submit(turn: Turn) {
    if (this.busy || this.pos.game.winner || this.stopped || (this.s.room && !this.mine)) return;
    const p = this.actor;
    this.busy = true;
    this.pending = turn;
    if (this.s.room) {
      this.render();
      try {
        const r = await this.send("turn",turn);
        if (this.stopped) return;
        if (r.rejected) toast(`${r.rejected} blocked move${r.rejected===1?"":"s"} skipped.`);
        this.orders[p] = "";
        this.accept(r);
      } catch (error) {
        if (this.stopped) return;
        this.busy = this.auto = false;
        this.blocked = error instanceof ApiError ? error.message : "Turn not confirmed. Retry to send the same orders.";
        this.render();
        this.reconnect();
      }
    } else {
      const before = this.me;
      const logs = advance(this.s.battle!,turn);
      const failed = logs.filter(a => !a.result.startsWith("ok"));
      if (this.mine && failed.length) toast("A blocked move was skipped.");
      this.orders[p] = "";
      if (before !== this.me && !this.s.battle!.game.winner) {
        saveSession(this.s);
        this.curtain();
      } else this.sync(!this.actions.length);
    }
  }

  private send(op: string, turn?: Turn) {
    const { code,version } = this.s.room!;
    return post<RoomView>({op,code,version,turn,control:this.s.drivers[this.me].mode}, this.s.token,undefined,
      deadline(19_000,this.lifetime.signal));
  }

  private schedulePoll(after?: number) {
    if (this.stopped || !this.s.room) return;
    clearTimeout(this.pollTimer);
    const r = this.s.room;
    const delay = after ?? (document.hidden ? 14_000 : this.missed ? Math.min(20000,1100*2**this.missed) :
      !r.players.B ? 1900 : r.game.winner ? 4200 : activeSide(r.index) === r.seat ? 7000 : 1450);
    this.pollTimer = window.setTimeout(() => void this.poll(),delay);
  }
  private async poll() {
    if (this.stopped || !this.s.room) return;
    if (this.busy) return this.schedulePoll();
    const r = this.s.room;
    const status = $("#connection") || $("#room-connection");
    try {
      const updated = await updateRoom(r.code, this.s.token!,r.version,
        deadline(14_000,this.lifetime.signal));
      if (this.stopped || this.s.room !== r) return;
      this.missed = 0;
      if (status) status.hidden = true;
      if (updated && !this.busy) this.accept(updated);
    } catch (e) {
      if (this.stopped || this.s.room !== r) return;
      this.missed++;
      const expired = e instanceof ApiError && (e.status === 404 || e.status === 403);
      if (status) {
        status.hidden = false;
        status.textContent = expired ? message(e) : "Connection lost. Reconnecting…";
      }
      if (expired) { forgetRoom(r.code); this.auto = false; clearTimeout(this.stepTimer); return; }
    }
    this.schedulePoll();
  }

  private accept(r: RoomView) {
    const previous = this.s.room!;
    if (r.version <= previous.version) return;
    this.s.room = r;
    if (!r.players.B && r.game.winner) {
      forgetRoom(r.code);
      go("multi");
      return;
    }
    this.s.names = { A:r.players.A.name,B:r.players.B?.name ?? "Waiting…" };
    if (!previous.players.B && r.players.B) {
      if (modal.open) modal.close();
      this.mount();
      sfx.horn();
    } else if (r.match !== previous.match) {
      this.s.drivers = { A:this.s.drivers.B, B:this.s.drivers.A };
      this.restart();
    } else if (this.archive && r.game.winner) {
      this.results();
    } else {
      if (this.pending && r.index !== previous.index) this.orders[previous.seat] = "";
      this.sync(this.actions.length === 0);
    }
    this.schedulePoll();
  }

  private finish() {
    this.auto = false;
    clearTimeout(this.stepTimer);
    this.archive = {
      options:this.pos.options, names:{...this.s.names}, winner:this.pos.game.winner!,
      controllers: { A:this.s.room?.players.A.control ?? this.s.drivers.A.mode,
        B:this.s.room?.players.B?.control ?? this.s.drivers.B.mode },
      reason:this.pos.game.winReason!, createdAt:this.s.createdAt, turns:this.pos.history ?? [],
    };
    this.saved = remember(this.archive);
    this.resultTimer = window.setTimeout(() => {
      if (this.stopped || !this.archive) return;
      if (this.archive.winner === this.me || this.s.mode === "pass") sfx.victory();
      else if (this.archive.winner !== "draw") sfx.defeat();
      this.results();
    },prefs.motion ? 675 : 0);
  }

  private results() {
    if (this.archive) showResults(this.s,this.archive,this.me,this.saved,() => void this.rematch());
  }

  private async rematch() {
    if (this.s.room) {
      const button = $<HTMLButtonElement>("#rematch");
      button.disabled = true;
      try {
        const r = await this.send("rematch");
        if (!this.stopped) this.accept(r);
      } catch {
        button.disabled = false;
        button.textContent = "Try rematch again";
        this.reconnect();
      }
    } else {
      this.s.battle = begin(this.s.options);
      this.restart();
    }
  }
  private restart() {
    if (modal.open) modal.close();
    this.s.createdAt = this.s.room?.startedAt || new Date().toISOString();
    this.s.seed++;
    this.auto = false;
    this.archive = undefined;
    this.cpu = this.makeCommanders();
    this.reports = {A:"",B:""};
    this.orders = {A:"",B:""};
    this.notes = {A:"",B:""};
    this.mount();
    sfx.horn();
  }

  private menu() {
    if (this.pos.game.winner) { this.results(); return; }
    panel.matchMenu(this.s,this.me,() => confirmAction("Resign match?", "Your opponent will win this game.", "Resign", () => void this.forfeit()),
      () => this.edit("B"),this.canWatch ? this.watching : undefined);
    $("#open-guide").onclick = () => guide();
    if ($("#watch")) $("#watch").onclick = () => {
      this.wideView = !this.wideView;
      this.game = this.watching ? structuredClone(this.s.battle!.game) : this.pos.game;
      modal.close();
      this.render();
      this.schedule();
    };
    if (this.busy || this.pending) {
      const btn = $<HTMLButtonElement>("#opponent");
      if (btn) btn.disabled = true;
    }
  }
  private async forfeit() {
    if (this.busy && !this.model) { toast("Finish sending your turn first."); return; }
    clearTimeout(this.stepTimer);
    this.auto = false;
    this.revision++;
    this.model?.abort();
    this.model = undefined;
    this.busy = true;
    if (this.s.room) {
      try {
        const r = await this.send("resign");
        if (!this.stopped) this.accept(r);
      } catch (e) {
        this.busy = false;
        toast(message(e));
        this.reconnect();
        this.render();
      }
    } else {
      resign(this.s.battle!,this.me);
      this.sync(false);
    }
  }

  private keys = (e: KeyboardEvent) => {
    if (modal.open || e.repeat || e.altKey || /INPUT|TEXTAREA|SELECT/.test((e.target as Element).tagName)) return;
    if (!this.board) return;
    if (e.metaKey || e.ctrlKey) {
      if (this.manual && !e.shiftKey && e.key.toLowerCase() === "z" && this.undoPoints.length) {
        e.preventDefault();
        this.undo();
      }
      return;
    }
    if (e.key === "Escape") {
      if (this.building) { this.building = false; this.render(); }
      else this.menu();
    } else if (e.key.toLowerCase() === "s") {
      $("#resources").click();
    } else if (this.manual) {
      switch (e.key.toLowerCase()) {
        case "u": this.undo(); break;
        case "p": $("#review")?.click(); break;
        case "n": this.cycle(); this.board.focusSelected(); break;
        case "g": $("#gather")?.click(); break;
        case "b": $("#build")?.click(); break;
        case "t": $("#train")?.click(); break;
        case "e": this.commit(); break;
      }
    }
  };
}
