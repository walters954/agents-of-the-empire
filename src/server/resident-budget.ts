import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { easternTime } from "../arena/residents.ts";

export const DEFAULT_DAILY_CAP = 5;

// Public list rates in tenths of a dollar per million tokens. Compute in
// integer units before converting to USD; never round a small request to cents.
const rates = new Map<string, [number, number]>([
  ["openai/gpt-6.3-astra", [80, 400]],
  ["anthropic/claude-fable-5.2", [80, 400]],
  ["google/gemini-4-argon", [40, 200]],
]);

export function cost(model:string, input:number, output:number):number {
  const rate = rates.get(model);
  if (!rate) throw new Error("Unknown resident model price.");
  if (![input,output].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 2_147_483_647))
    throw new Error("Invalid resident token counts.");
  return (input*rate[0] + output*rate[1])/10_000_000;
}

export function budgetDay(now:number):string {
  // Subtract a calendar day, not eight elapsed hours: the clock jumps on DST days.
  const {day,hour} = easternTime(now);
  return new Date((day - Number(hour < 8))*86_400_000).toISOString().slice(0,10);
}

// Private, per-request ledger. No prompts, responses, credentials or user data.
// An unanswered call continues to consume its full reservation for that day.
export const RESIDENT_BUDGET_SQL = `
CREATE TABLE IF NOT EXISTS empire.resident_budget (
  id uuid PRIMARY KEY,
  budget_day date NOT NULL,
  at_ms bigint NOT NULL,
  model text NOT NULL,
  kind text NOT NULL,
  match_id text,
  max_input integer NOT NULL CHECK (max_input >= 0),
  max_output integer NOT NULL CHECK (max_output >= 0),
  reserved_usd numeric NOT NULL CHECK (reserved_usd > 0),
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0),
  list_usd numeric CHECK (list_usd >= 0),
  billed_usd numeric CHECK (billed_usd >= 0),
  counted_usd numeric GENERATED ALWAYS AS (
    CASE WHEN input_tokens > max_input OR output_tokens > max_output
      THEN greatest(reserved_usd,billed_usd,list_usd)
      ELSE COALESCE(billed_usd,list_usd,reserved_usd) END
  ) STORED,
  CHECK ((input_tokens IS NULL) = (list_usd IS NULL) AND (output_tokens IS NULL) = (list_usd IS NULL)),
  CHECK (billed_usd IS NULL OR list_usd IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS resident_budget_day ON empire.resident_budget (budget_day);
`;

type Reservation = {
  model:string; kind:string; matchId?:string; inputTokens:number; outputTokens:number; now:number; cap:number;
};

export async function reserve(pool:Pool, args:Reservation):Promise<string|null> {
  const {model,kind,matchId,inputTokens,outputTokens,now,cap} = args;
  const amount = cost(model,inputTokens,outputTokens);
  if (!Number.isFinite(cap) || cap < 0 || !amount) throw new Error("Invalid resident budget.");
  const day = budgetDay(now);
  const id = randomUUID();
  const db = await pool.connect();
  let broken = false;
  try {
    // Serialize the check and insert across workers, including the first call
    // of a new day. READ COMMITTED takes a fresh snapshot after acquiring the
    // lock. Release it before the provider request, never during network I/O.
    await db.query("BEGIN ISOLATION LEVEL READ COMMITTED; LOCK TABLE empire.resident_budget IN SHARE ROW EXCLUSIVE MODE");
    const result = await db.query(`
      INSERT INTO empire.resident_budget
        (id,budget_day,at_ms,model,kind,match_id,max_input,max_output,reserved_usd)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9::numeric
      WHERE $9::numeric + (SELECT COALESCE(sum(counted_usd),0)
        FROM empire.resident_budget WHERE budget_day=$2::date) <= $10::numeric`,
      [id,day,now,model,kind,matchId,inputTokens,outputTokens,amount,cap]);
    await db.query("COMMIT");
    return result.rowCount === 1 ? id : null;
  } catch (error) {
    try { await db.query("ROLLBACK"); } catch { broken = true; }
    throw error;
  } finally { db.release(broken); }
}

type Usage = { inputTokens:number; outputTokens:number; cost?:number };

export async function settle(pool:Pool, id:string, usage:Usage):Promise<void> {
  const {inputTokens,outputTokens,cost:billed} = usage;
  if (billed !== undefined && (!Number.isFinite(billed) || billed < 0))
    throw new Error("Invalid resident charge.");
  const {rows:[row]} = await pool.query("SELECT model FROM empire.resident_budget WHERE id=$1", [id]);
  if (!row) throw new Error("Missing resident reservation.");
  const list = cost(row.model,inputTokens,outputTokens);
  if (!list && !billed) throw new Error("Missing resident usage.");
  // A late or duplicate response must not overwrite an already recorded bill.
  const result = await pool.query(`
    UPDATE empire.resident_budget SET input_tokens=$2,output_tokens=$3,list_usd=$4,billed_usd=$5
    WHERE id=$1 AND list_usd IS NULL`, [id,inputTokens,outputTokens,list,billed]);
  if (result.rowCount !== 1) throw new Error("Resident reservation already settled.");
}

/** Give back a reservation when the request certainly never ran. */
export async function release(pool:Pool, id:string):Promise<void> {
  await pool.query("DELETE FROM empire.resident_budget WHERE id=$1 AND list_usd IS NULL",[id]);
}

// Private operator report only. Keep unconfirmed holds and estimated charges
// separate from provider bills, even when a request produced no usable move.
export async function budgetReport(pool:Pool, now:number) {
  const day = budgetDay(now);
  const {rows} = await pool.query(`
    SELECT model,kind,count(*)::int AS requests,
      count(*) FILTER (WHERE list_usd IS NULL)::int AS pending,
      COALESCE(sum(input_tokens),0)::float8 AS "inputTokens",
      COALESCE(sum(output_tokens),0)::float8 AS "outputTokens",
      COALESCE(sum(reserved_usd) FILTER (WHERE list_usd IS NULL),0)::float8 AS "heldUsd",
      COALESCE(sum(list_usd) FILTER (WHERE billed_usd IS NULL),0)::float8 AS "estimatedUsd",
      COALESCE(sum(billed_usd),0)::float8 AS "billedUsd",
      sum(counted_usd)::float8 AS "countedUsd"
    FROM empire.resident_budget WHERE budget_day=$1 GROUP BY GROUPING SETS ((model,kind),())
    ORDER BY model NULLS FIRST,kind`, [day]);
  return {day, countedUsd:rows[0].countedUsd ?? 0, breakdown:rows.slice(1)};
}
