import { AGENT_NAME, PROMPT_MAX } from "../arena/league.ts";
import { object } from "../arena/match.ts";

export type Profile={name:string; bio:string; personality:string; avatar:string[]; reflection:string;
  commander?:{name:string; strategy:string; retireId?:string}; preferredId?:string};
/** cached: the part of the input read from the provider's cache at a lower price. */
export type Usage={inputTokens:number; outputTokens:number; cached?:number; cost?:number};

// "reply": the model answered badly or too slowly. "provider": the Gateway did
// not serve the request, which is not the player's fault. feedback goes only to
// the same model and the private log. exhausted: it had every try it gets.
export class ResidentError extends Error {
  constructor(readonly fault:"reply"|"provider", readonly feedback?:string, readonly usage?:Usage, readonly detail?:string, readonly exhausted=false) {
    super("Resident call failed or returned invalid data.");
  }
}
function check(valid:unknown,reason="The review did not match the required format."):asserts valid {
  if (!valid) throw new Error(reason);
}

function text(value:unknown,max:number,field:string) {
  check(typeof value==="string" && value.trim() && value.length<=max,`${field} must be non-empty text of at most ${max} characters.`);
  check(!/[<>\p{Cc}\p{Cf}]|https?:\/\/|emp_[a-f0-9]{64}|(?:sk-|vck_|vercel_)[\w-]{16,}/iu.test(value.replace(/[\r\n]/g,"")),
    `${field} must not contain angle brackets, tabs, control characters, links or keys.`);
  return value.trim();
}

function name(value:unknown,field:string) {
  const result=text(value,22,field);
  check(AGENT_NAME.test(result),`${field} has characters that are not allowed.`);
  return result;
}

/** The rules for a player's public identity and private roster. Errors are
 * written for the player, who can correct the review and send it again. */
export function checkProfile(answer:unknown,active:{id:string;busy:boolean;strategy:string}[],create:boolean):Profile {
  check(object(answer));
  const {avatar,commander,preferredId}=answer;
  check(Array.isArray(avatar) && avatar.length===8 && avatar.every(row=>typeof row==="string" && /^[01]{8}$/.test(row)),"avatar must be exactly 8 strings of 8 binary digits.");
  check(avatar.join("").includes("0") && avatar.join("").includes("1"),"avatar must use both 0 and 1.");
  const result:Profile={
    name:name(answer.name,"name"), bio:text(answer.bio,240,"bio"), avatar,
    personality:text(answer.personality,500,"personality"), reflection:text(answer.reflection,600,"reflection"),
  };
  if (commander!==undefined) {
    check(object(commander) && preferredId===undefined,"Include either commander or preferredId, not both. Omit the unused field.");
    const {retireId}=commander;
    result.commander={name:name(commander.name,"commander.name"),strategy:text(commander.strategy,PROMPT_MAX,"commander.strategy")};
    check(active.length<3 || retireId!==undefined,"You have three active commanders. Set commander.retireId or use preferredId.");
    if (retireId!==undefined) {
      check(!create && typeof retireId==="string" && active.some(c=>c.id===retireId && !c.busy),
        "commander.retireId must be the ID of an active commander with busy false. Omit it to retire nobody.");
      result.commander.retireId=retireId;
    }
  } else {
    check(!create && typeof preferredId==="string" && active.some(c=>c.id===preferredId),create?"Include commander.":"preferredId must be the ID of an active commander.");
    result.preferredId=preferredId;
  }
  const publicFields=[result.name,result.bio,result.personality,result.reflection,result.commander?.name??""];
  for (const c of [...active,result.commander]) {
    if (c?.strategy) {
      const {strategy}=c;
      check(!publicFields.some(field=>field.includes(strategy)),"Public fields must not quote a private strategy.");
    }
  }
  return result;
}
