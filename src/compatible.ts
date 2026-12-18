// Personal desktop / CLI integration only. Neither the public server nor a
// match or commander card can choose an endpoint or read this API key.
import type { Commander, CommanderConfig, TurnContext, TurnRecord } from "./commanders.ts";
import { TURN_SCHEMA, singleTurnSystem, recordAnswer, extractJson, type TurnAnswer } from "./turn-format.ts";
import { withCost } from "./pricing.ts";

export class CompatibleCommander implements Commander {
  readonly label: string;
  private url: URL;
  private key?: string;
  private model: string;
  private format: string;

  constructor(private cfg: CommanderConfig, env: NodeJS.ProcessEnv = process.env, private request = fetch) {
    const model = cfg.model?.trim() || env.COMMANDER_MODEL?.trim();
    if (!model) throw new Error("Select a compatible model with --model or COMMANDER_MODEL.");
    this.model = model;
    this.label = `${cfg.name} [compatible:${this.model}]`;
    this.url = new URL(env.COMMANDER_BASE_URL?.trim() || "http://127.0.0.1:11434/v1");
    const loopback = ["localhost","127.0.0.1","[::1]"].includes(this.url.hostname);
    if (this.url.username || this.url.password || this.url.search || this.url.hash ||
        !(this.url.protocol === "https:" || (loopback && this.url.protocol === "http:")))
      throw new Error("COMMANDER_BASE_URL needs an HTTPS or localhost base URL without credentials or a query.");
    this.url.pathname = this.url.pathname.replace(/\/+$/, "") + "/chat/completions";
    this.key = env.COMMANDER_API_KEY?.trim();
    this.format = env.COMMANDER_FORMAT || "json_schema";
    if (!["json_schema", "json_object", "prompt"].includes(this.format))
      throw new Error("Set COMMANDER_FORMAT to json_schema, json_object or prompt.");
  }

  async takeTurn(ctx: TurnContext): Promise<TurnRecord> {
    const failure = (error:string): TurnRecord => ({thoughts:[],actions:[],error:`${error} (turn passed)`});
    const response_format = this.format === "json_schema" ?
      {type:"json_schema",json_schema:{name:"battle_turn",strict:true,schema:TURN_SCHEMA}} :
      this.format === "json_object" ? {type:"json_object"} : undefined;
    let response: Response;
    try {
      response = await this.request(this.url, {
        method:"POST", redirect:"error", signal:AbortSignal.timeout(this.cfg.turnTimeoutMs ?? 120_000),
        headers:{"content-type":"application/json", ...(this.key && {authorization:`Bearer ${this.key}`})},
        body:JSON.stringify({
          model:this.model, max_tokens:1800, stream:false, response_format,
          messages:[
            {role:"system",content:singleTurnSystem(this.cfg.prompt,ctx.maxTurns)},
            {role:"user",content:ctx.observation},
          ],
        }),
      });
    } catch {
      return failure("Couldn’t reach the model. Check COMMANDER_BASE_URL and your local server.");
    }
    if (!response.ok) return failure(`Model returned HTTP ${response.status}. Check the model ID, credentials and COMMANDER_FORMAT.`);
    try {
      const { choices,usage } = await response.json();
      const text = choices?.[0]?.message?.content;
      if (typeof text !== "string") return failure("Expected a model message.");
      const clean = this.key ? text.replaceAll(this.key, "[hidden]") : text;
      const answer = extractJson(clean) as TurnAnswer;
      if (!answer || !Array.isArray(answer.actions)) return failure("Expected a JSON list of moves.");
      const rec = recordAnswer(ctx,answer);
      if (Number.isSafeInteger(usage?.prompt_tokens) && Number.isSafeInteger(usage?.completion_tokens)) {
        const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
        rec.usage = withCost(this.model,{
          input:Math.max(0,usage.prompt_tokens-cached),output:usage.completion_tokens,cacheRead:cached,cacheWrite:0,
        });
      }
      return rec;
    } catch {
      return failure("Couldn’t read the model’s turn. Check structured JSON support.");
    }
  }
}
