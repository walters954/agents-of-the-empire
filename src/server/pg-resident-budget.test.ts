import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { testDatabase } from "../../test/database-guard.ts";
import { budgetDay, budgetReport, cost, DEFAULT_DAILY_CAP, RESIDENT_BUDGET_SQL, reserve, settle } from "./resident-budget.ts";

const model = "openai/gpt-6.3-astra";

test("resident budget resets at 08:00 New York time even on DST transition days", () => {
  for (const [before,after,utc] of [
    ["2025-12-31","2026-01-01","13:00"],
    ["2026-03-07","2026-03-08","12:00"],
    ["2026-10-31","2026-11-01","13:00"],
  ]) {
    const reset = Date.parse(`${after}T${utc}:00Z`);
    assert.equal(budgetDay(reset-1),before);
    assert.equal(budgetDay(reset),after);
  }
});

test("resident model list prices use unrounded token counts and reject invalid inputs", async () => {
  assert.equal(DEFAULT_DAILY_CAP,5);
  for (const [id,input,output] of [
    [model,8,40], ["anthropic/claude-fable-5.2",8,40], ["google/gemini-4-argon",4,20],
  ] as const) {
    assert.equal(cost(id,1_000_000,0),input);
    assert.equal(cost(id,0,1_000_000),output);
  }
  assert.equal(cost("google/gemini-4-argon",1,1),0.000024);
  assert.throws(() => cost("unknown",1,1));
  for (const n of [-1,0.5,NaN,Infinity,Number.MAX_SAFE_INTEGER]) assert.throws(() => cost(model,n,0));
  const pool = new Pool();
  await pool.end();
  const args = {model,kind:"turn",inputTokens:12,outputTokens:1,now:Date.now(),cap:5};
  await assert.rejects(reserve(pool,{...args,cap:Infinity}), /Invalid resident budget/);
  await assert.rejects(reserve(pool,args), /pool/i);
});

const url = testDatabase();
test("shared resident budget covers concurrent requests, uncertain charges and late settlement", {
  skip:url ? false : "Use the disposable Postgres test cluster.",
}, async t => {
  const pool = new Pool({connectionString:url,max:8});
  t.after(() => pool.end());
  await pool.query(RESIDENT_BUDGET_SQL);
  const now = Date.parse("2026-03-08T11:59:59Z");
  const args = {model,kind:"turn",matchId:"private-match",inputTokens:10_000,outputTokens:500,now,cap:0.3};
  assert.equal(await reserve(pool,{...args,cap:0}),null);
  const ids = (await Promise.all(Array.from({length:16},() => reserve(pool,args)))).filter(id => id !== null);
  assert.equal(ids.length,3);
  assert.equal(new Set(ids).size,3);
  assert.equal((await budgetReport(pool,now)).countedUsd,0.3);
  const next = {...args,now:now+1000};
  assert.deepEqual(await budgetReport(pool,next.now),{day:"2026-03-08",countedUsd:0,breakdown:[]});
  assert.ok(await reserve(pool,next));

  const usage = {inputTokens:5_000,outputTokens:250};
  await assert.rejects(settle(pool,ids[0],{...usage,cost:NaN}));
  await assert.rejects(settle(pool,ids[0],{inputTokens:0,outputTokens:0}));
  await assert.rejects(settle(pool,ids[0],{...usage,outputTokens:-1}));
  assert.equal(await reserve(pool,args),null);
  await settle(pool,ids[0],{...usage,cost:0.04});
  await assert.rejects(settle(pool,ids[0],{...usage,cost:0.01}));
  await settle(pool,ids[1],usage);
  assert.deepEqual(await budgetReport(pool,now),{
    day:"2026-03-07",countedUsd:0.19,breakdown:[{
      model,kind:"turn",requests:3,pending:1,inputTokens:10_000,outputTokens:500,
      heldUsd:0.1,estimatedUsd:0.05,billedUsd:0.04,countedUsd:0.19,
    }],
  });
  assert.equal((await budgetReport(pool,next.now)).countedUsd,0.1);
  const review = {...args,kind:"review",model:"google/gemini-4-argon",inputTokens:25_000};
  assert.ok(await reserve(pool,review));
  assert.equal(await reserve(pool,{...args,inputTokens:1,outputTokens:0}),null);
  // A provider exceeding the request bounds cannot release budget, and a
  // charge larger than the hold counts in full against this day's ledger.
  await settle(pool,ids[2],{inputTokens:10_001,outputTokens:0,cost:0.13});
  assert.equal((await budgetReport(pool,now)).countedUsd,0.33);
  assert.equal(await reserve(pool,args),null);
});
