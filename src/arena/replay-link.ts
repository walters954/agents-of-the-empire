import { advance, begin, object, parseOptions, parseTurn, resign, type Archive } from "./match.ts";
import { CONTROLS, NAME } from "./protocol.ts";

// A link is an untrusted recording, not a room or an authoritative result.
// Its URL fragment stays client-side. The only payload is the public setup,
// committed actions and any resignation. Compute the outcome from the rules.
const MAX_ENCODED = 24_000;
const MAX_JSON = 256 * 1024;
const invalid = () => new Error("Incomplete or incompatible replay link.");

function seat(name: unknown, kind: unknown) {
  const control = CONTROLS.find(c => c === kind);
  if (!control || typeof name !== "string" || !NAME.test(name.trim())) throw invalid();
  return { name: name.trim(), control };
}

function unpack(input: unknown): Archive {
  if (!object(input) || input.v !== 1 || !object(input.names) || !object(input.controllers)) throw invalid();
  const options = parseOptions(input.options);
  if (!options || !Array.isArray(input.turns) || input.turns.length > 2 * options.rounds) throw invalid();
  const a = seat(input.names.A, input.controllers.A);
  const b = seat(input.names.B, input.controllers.B);
  const battle = begin(options);
  for (const raw of input.turns) {
    const turn = parseTurn(raw);
    if (!turn || battle.game.winner) throw invalid();
    const log = advance(battle,turn);
    if (log.length !== turn.actions.length || log.some(x => !x.result.startsWith("ok"))) throw invalid();
  }
  if (input.resigned === "A" || input.resigned === "B") {
    if (battle.game.winner) throw invalid();
    resign(battle,input.resigned);
  } else if (input.resigned !== null) throw invalid();
  if (!battle.game.winner || !battle.game.winReason) throw invalid();
  return {
    options, names: { A:a.name, B:b.name }, controllers: { A:a.control, B:b.control },
    turns:battle.turns, winner:battle.game.winner, reason:battle.game.winReason, createdAt:"",
  };
}

export async function encodeArchive(archive: Archive) {
  const resigned = archive.reason === "A resigned" ? "A" : archive.reason === "B resigned" ? "B" : null;
  // Rebuild a clean copy before encoding, even when the input came from storage.
  const { options, names, controllers, turns, winner } = unpack({ ...archive, v:1, resigned });
  if (winner !== archive.winner) throw invalid();
  const raw = new Blob([JSON.stringify({ v:1, options, names, controllers, turns, resigned })]);
  if (raw.size > MAX_JSON) throw invalid();
  const compressed = raw.stream().pipeThrough(new CompressionStream("deflate"));
  const bytes = new Uint8Array(await new Response(compressed).arrayBuffer());
  if (bytes.length > MAX_ENCODED * .75) throw invalid();
  return btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
}

export async function decodeArchive(fragment: string) {
  if (fragment.length > MAX_ENCODED || !/^[a-zA-Z0-9_-]+$/.test(fragment)) throw invalid();
  const bytes = Uint8Array.from(atob(fragment.replaceAll("-","+").replaceAll("_","/")), c => c.charCodeAt(0));
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const decoder = new TextDecoder("utf-8", { fatal:true });
  let total = 0, data = "";
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_JSON) throw invalid();
      data += decoder.decode(value,{stream:true});
    }
    return unpack(JSON.parse(data + decoder.decode()));
  } finally {
    await reader.cancel().catch(() => {});
  }
}
