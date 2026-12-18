import { begin, advance, activeSide, position, replayOf, FIELDS, type Archive } from "../../src/arena/match.ts";
import { decodeArchive, encodeArchive } from "../../src/arena/replay-link.ts";
import { CpuCommander } from "../../src/cpu.ts";
import { propose } from "../../src/arena/commander.ts";

const ARCHIVES = "empire:replays:v1";
export const sampleId = "sample";
export function recent(): Archive[] {
  try {
    const data = JSON.parse(localStorage.getItem(ARCHIVES) || "[]");
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}

export function remember(a: Archive): boolean {
  try {
    const older = recent().filter(b => b.createdAt !== a.createdAt).slice(0, 11);
    localStorage.setItem(ARCHIVES, JSON.stringify([a, ...older]));
    return true;
  } catch { return false; }
}

export const archiveLink = (id: string) => `/viewer/replays.html#match=${encodeURIComponent(id)}`;

async function sample() {
  const battle = begin({ field: "valley", rounds: 25 });
  const bots = {
    A: new CpuCommander({ name: "Azure Guard", prompt: "", backend: "cpu", level: "hard", seed: 42 }),
    B: new CpuCommander({ name: "Ember Legion", prompt: "", backend: "cpu", level: "medium", seed: 73 }),
  };
  const decisions: string[] = [];
  while (!battle.game.winner) {
    const p = activeSide(battle.turns.length);
    const next = await propose(bots[p], position(battle, p));
    decisions.push(next.thoughts);
    advance(battle, { actions: next.actions, ordered: false });
  }
  const replay = replayOf({
    options: battle.options, names: { A: "Azure Guard", B: "Ember Legion" }, controllers: { A: "Hard", B: "Medium" },
    winner: battle.game.winner, reason: battle.game.winReason!, createdAt: "", turns: battle.turns,
  });
  replay.frames.forEach((f, i) => f.record.thoughts.push(decisions[i]));
  replay.seats.A.type = replay.seats.B.type = "computer";
  return replay;
}

export function browserList() {
  const saved = recent().filter(a => a?.options && Object.hasOwn(FIELDS,a.options.field)).map(a => ({
    file: `browser/${a.createdAt}`, title: FIELDS[a.options.field].name, commanders: a.names, finished: true,
    createdAt: a.createdAt, winner: a.winner,
  }));
  return [...saved, { file: sampleId, title: "Demo battle", commanders: { A: "Azure Guard", B: "Ember Legion" }, finished: true, createdAt: "" }];
}

export async function browserReplay(id: string) {
  if (id === sampleId) return sample();
  const a = recent().find(x => `browser/${x.createdAt}` === id);
  return a ? replayOf(a) : null;
}

export async function sharedReplay(payload: string) {
  return replayOf(await decodeArchive(payload));
}

export function sharePanel(host: HTMLElement, match: string | Archive) {
  host.replaceChildren();
  const archive = typeof match === "string" ? recent().find(a => "browser/" + a.createdAt === match) : match;
  if (!archive || typeof CompressionStream === "undefined") return;
  host.innerHTML = `<button type="button" class="text-link" id="share-replay" aria-expanded="false">Share replay</button>
    <div class="replay-link" hidden><p class="fine" role="status">Preparing link…</p></div>`;
  const trigger = host.querySelector<HTMLButtonElement>("#share-replay")!;
  const box = host.querySelector<HTMLDivElement>(".replay-link")!;
  const note = box.querySelector("p")!;
  let prepared = false;
  trigger.onclick = async () => {
    box.hidden = !box.hidden;
    trigger.setAttribute("aria-expanded", String(!box.hidden));
    trigger.textContent = box.hidden ? "Share replay" : "Hide replay link";
    if (box.hidden || prepared) return;
    prepared = true;
    try {
      const url = `${location.origin}/viewer/replays.html#watch=${await encodeArchive(archive)}`;
      if (!box.isConnected) return;
      note.textContent = "Anyone with the link can see both army names and all moves. It gives no access to the room.";
      const input = document.createElement("input");
      input.value = url;
      input.readOnly = true;
      input.setAttribute("aria-label","Replay link");
      input.onfocus = input.onclick = () => input.select();
      const buttons = document.createElement("div");
      const action = (label:string, click: (button:HTMLButtonElement) => Promise<void>) => {
        const button = document.createElement("button");
        button.className = "btn small";
        button.type = "button";
        button.textContent = label;
        button.onclick = () => void click(button);
        buttons.append(button);
      };
      const manual = () => {
        input.focus();
        input.select();
        note.textContent = "Select and copy the link to share both armies’ moves.";
      };
      action("Copy link",async btn => {
        try {
          await navigator.clipboard.writeText(url);
          btn.textContent = "Copied!";
          setTimeout(() => btn.textContent = "Copy link", 1800);
        } catch { manual(); }
      });
      if (typeof navigator.share === "function") action("Share…",async () => {
        try { await navigator.share({title:"Agents of the Empire · Battle replay", url}); }
        catch (error) { if (!(error instanceof DOMException && error.name === "AbortError")) manual(); }
      });
      box.append(input,buttons);
      if (!box.hidden) box.scrollIntoView({block:"nearest"});
    } catch {
      note.textContent = "This battle can’t be shared as a link. You can still watch it here.";
    }
  };
}
