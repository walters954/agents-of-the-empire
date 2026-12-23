import { createFxEngine } from "libfx";
import { object, type Position } from "../arena/match.ts";
import { PROMPT_MAX } from "../arena/league.ts";
import type { Action } from "../sim.ts";
import { cost } from "./resident-budget.ts";
import { legalMoves, turnMessages } from "./ai.ts";
import { ResidentError, type Usage } from "./resident-model.ts";

const endpoint="https://ai-gateway.vercel.sh/v4/ai/language-model";
const OUTPUT=2304, INPUT=32_768, REPLIES=3, RESPONSE_MAX=1024*1024;

// libfx reads the model's effort levels from a catalog. Supplying the entry
// here saves a request per turn and keeps the player on its one priced model.
const catalog=(id:string)=>[{id,object:"model",type:"language",context_window:1_000_000,max_tokens:128_000,
  tags:["reasoning","tool-use"],supported_parameters:["max_tokens","tools","tool_choice","reasoning"],
  reasoning_options:[{type:"effort",values:["low","medium","high"]}]}];

const actionSchema={
  type:"object",required:["type"],properties:{
    type:{type:"string",enum:["move","gather","build_barracks","train","attack"]},
    unit_id:{type:"string",description:"move, gather, build_barracks, attack"},
    building_id:{type:"string",description:"train"},
    target_id:{type:"string",description:"attack"},
    unit_kind:{type:"string",enum:["worker","soldier"],description:"train"},
    x:{type:"integer",description:"move, build_barracks"},
    y:{type:"integer",description:"move, build_barracks"},
  },
};

export interface TurnOptions {
  strategy:string; pos:Position; model:string; key:string; request:typeof fetch;
  /** Set aside money before each model request. null means today's budget is used up. */
  reserve:(limit:{inputTokens:number;outputTokens:number})=>Promise<string|null>;
  settle:(hold:string,usage:Usage)=>Promise<void>;
  /** Called for each reply the game refused, with the reason the model was given. */
  rejected?:(reason:string,usage?:Usage)=>void;
  timeout?:number;
}
export type TurnResult={actions:Action[]; usage:Usage} | {budget:true};

/** The finish part of an AI SDK stream carries the tokens and the Gateway's charge. */
export function readUsage(stream:string):{usage?:Usage; finish?:string; error?:boolean} {
  let result:ReturnType<typeof readUsage>={};
  for (const line of stream.split("\n")) {
    if (!line.startsWith("data:")) continue;
    let part:unknown;
    try { part=JSON.parse(line.slice(5)); } catch { continue; }
    if (!object(part)) continue;
    if (part.type==="error") result={...result,error:true};
    if (part.type!=="finish" || !object(part.usage)) continue;
    const total=(v:unknown)=>object(v)?v.total:v;
    const inputTokens=total(part.usage.inputTokens), outputTokens=total(part.usage.outputTokens);
    const cached=object(part.usage.inputTokens)?part.usage.inputTokens.cacheRead:undefined;
    const gateway=object(part.providerMetadata)?part.providerMetadata.gateway:undefined;
    const charge=object(gateway) && gateway.cost!==undefined?Number(gateway.cost):undefined;
    const finish=object(part.finishReason)?part.finishReason.unified:part.finishReason;
    const valid=(n:unknown):n is number=>Number.isSafeInteger(n) && (n as number)>0 && (n as number)<=1_000_000;
    result={...result,finish:String(finish)};
    if (valid(inputTokens) && valid(outputTokens) && (charge===undefined || (Number.isFinite(charge) && charge>=0)))
      result.usage={inputTokens,outputTokens,...(valid(cached) && {cached}),...(charge!==undefined && {cost:charge})};
  }
  return result;
}

async function readAll(response:Response) {
  const reader=response.body!.getReader(), decoder=new TextDecoder();
  let bytes=0, text="";
  while (true) {
    const {value,done}=await reader.read();
    if (done) return text+decoder.decode();
    bytes+=value.byteLength;
    if (bytes>RESPONSE_MAX) { await reader.cancel(); throw new Error("Response too large"); }
    text+=decoder.decode(value,{stream:true});
  }
}

/**
 * One battle turn, played by a libfx agent whose only tool is play_turn. An
 * illegal turn returns the reasons as a tool error, so the player can fix it in
 * the same conversation. Three refused replies end the turn without a move.
 */
export async function playTurn(o:TurnOptions):Promise<TurnResult> {
  const {pos,strategy,model,key}=o;
  if (!strategy.trim() || strategy.length>PROMPT_MAX || pos.game.winner || !key.trim() || !(cost(model,1,1)>0))
    throw new Error("Invalid resident turn.");
  const [system,user]=turnMessages(strategy,"",structuredClone(pos),{tool:true});
  const total:Usage={inputTokens:0,outputTokens:0};
  let accepted:Action[]|undefined, budget=false, outage:string|undefined, refusal="";
  let requests=0, last:Usage|undefined, cut=false, told=false;
  const signal=AbortSignal.timeout(o.timeout??55_000);
  let stop=()=>{};
  const refuse=(reason:string)=>{ refusal=reason; told=true; o.rejected?.(reason,last); return new Error(reason); };

  const missed=()=>refuse(cut?"You ran out of output tokens before finishing the answer.":"You answered without calling play_turn.");

  // Every model request goes through here: one fixed endpoint, one capped
  // reservation, one settled bill. Nothing is sent once the turn is decided.
  const send=async(url:string,init:RequestInit):Promise<Response>=>{
    const halt=()=>{ stop(); return new Error("Turn over"); };
    if (accepted || budget || outage || requests>=REPLIES || signal.aborted) throw halt();
    if (String(url)!==endpoint) { outage="Unexpected request"; throw halt(); }
    const raw=typeof init.body==="string"?init.body:new TextDecoder().decode(init.body as Uint8Array);
    // libfx marks the instructions for caching. Turn off the Gateway's extra
    // mark at the end: the board changes each turn, so that write is never read.
    const sent=JSON.parse(raw);
    delete sent.providerOptions?.gateway?.caching;
    const body=JSON.stringify({...sent,maxOutputTokens:OUTPUT});
    const inputTokens=Buffer.byteLength(body)+512;
    if (inputTokens>INPUT) { outage="Request too large"; throw halt(); }
    const hold=await o.reserve({inputTokens,outputTokens:OUTPUT});
    if (!hold) { budget=true; throw halt(); }
    // libfx continues a cut-off reply by itself. Record it like any other.
    if (requests && !told) missed();
    requests++;
    last=undefined;
    told=false;
    try {
      const headers=new Headers(init.headers);
      headers.delete("content-length");
      const response=await o.request(url,{...init,headers,body,redirect:"error",signal:init.signal?AbortSignal.any([signal,init.signal]):signal});
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        outage="HTTP "+response.status;
        throw halt();
      }
      const text=await readAll(response);
      const {usage,finish,error}=readUsage(text);
      // Unknown usage keeps its full reservation for the day.
      if (usage) {
        last=usage;
        total.inputTokens+=usage.inputTokens;
        total.outputTokens+=usage.outputTokens;
        if (usage.cached) total.cached=(total.cached??0)+usage.cached;
        if (usage.cost!==undefined) total.cost=(total.cost??0)+usage.cost;
        await o.settle(hold,usage);
      }
      if (error || !finish) { outage="Incomplete response"; throw halt(); }
      cut=finish==="length";
      return new Response(text,{status:response.status,headers:{"content-type":"text/event-stream"}});
    } catch (error) {
      if (!signal.aborted) outage??="Request failed or response unreadable";
      stop();
      throw error;
    }
  };

  const engine=await createFxEngine({
    apiKey:key, model:{id:model,effort:"low"}, modelCatalog:catalog(model), instructions:system.content, fetch:send,
    tools:[{
      name:"play_turn", description:"Play your whole turn: every action, in order. An empty list passes. Call this exactly once.",
      inputSchema:{type:"object",required:["actions"],properties:{actions:{type:"array",maxItems:48,items:actionSchema}}},
      execute(input:unknown) {
        if (accepted) return "Turn already played.";
        const actions=object(input)?input.actions:undefined;
        if (!Array.isArray(actions) || actions.length>48) throw refuse("Call play_turn with an actions list of at most 48 actions.");
        const errors:string[]=[];
        const legal=legalMoves(structuredClone(pos),actions,errors);
        if (!legal.length && actions.length)
          throw refuse(`None of your actions were legal: ${errors.slice(0,6).join("; ")}. Choose legal actions, or an empty list to pass.`);
        accepted=legal;
        stop();
        return "Turn played.";
      },
    }],
  });
  try {
    let prompt=user.content;
    while (!accepted && !budget && !outage && requests<REPLIES && !signal.aborted) {
      const before=requests;
      const turn=engine.prompt(prompt,{signal});
      stop=()=>turn.cancel();
      try { for await (const _ of turn); await turn.result; } catch { /* The state below says why. */ }
      stop=()=>{};
      if (accepted || budget || outage || signal.aborted) break;
      if (requests===before) outage="The agent stopped without a request";
      // It answered in words, or was cut off, instead of calling the tool.
      else if (!told) missed();
      prompt=`${refusal} Reason briefly, then call play_turn once with your actions.`;
    }
  } finally {
    await engine.close().catch(()=>{});
  }
  if (accepted) return {actions:accepted,usage:total};
  if (budget) return {budget:true};
  if (outage) throw new ResidentError("provider",undefined,total,outage);
  if (signal.aborted) throw new ResidentError("reply","You took too long to answer.",total);
  throw new ResidentError("reply",refusal,total,undefined,true);
}
