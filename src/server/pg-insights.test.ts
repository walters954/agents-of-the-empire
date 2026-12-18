import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { testDatabase } from "../../test/database-guard.ts";
import type { Call, Insights } from "../arena/insights.ts";
import type { Identity } from "../arena/league.ts";
import { ApiError } from "../arena/protocol.ts";
import { allowance, allowancePath, attemptLifetime, reserve, type Attempt } from "./allowance.ts";
import { recordSurvey, surveyPath, surveySummary, type Report } from "./feedback.ts";
import { importInsights, PgInsights } from "./pg-insights.ts";
import { hash } from "./rooms.ts";
import { LocalStore } from "./store.ts";
import { aggregate, callsEndpoint, recordBatch, trafficPath } from "./traffic.ts";

const url = testDatabase();
test("Postgres preserves private surveys, bounded traffic and shared model budgets", {
  skip:url ? false : "Set EMPIRE_TEST_DATABASE_URL to a fresh migrated local test database.",
}, async t => {
  const pool = new Pool({connectionString:url, max:8});
  t.after(() => pool.end());
  // Use a fresh wrapper for each call. Any accidental legacy storage access fails.
  const store = () => ({
    insights:new PgInsights(pool),
    async read(): Promise<never> { throw new Error("Unexpected legacy read"); },
    async save(): Promise<never> { throw new Error("Unexpected legacy write"); },
  });
  const now = Date.now();
  const hour = 3_600_000;
  const legacy = new LocalStore();
  const call: Call = {at:now,method:"POST",service:"agent",status:200,ms:13};
  const old = aggregate(undefined, Array.from({length:50}, (_, i) => ({...call, at:now-i})), now);
  const reports: Report[] = Array.from({length:256}, (_, i) => ({
    at:now-i, ref:hash("survey-"+i), phase:"setup", ease:3, topic:"rules",
    model:"private-model", harness:"private-harness", ...(i % 2 && {note:"private note"}),
  }));
  const attempts = (handle:string, count:number, hours=0): Attempt[] =>
    Array.from({length:count}, () => ({at:now-hours*hour, handle}));
  // 76 attempts in five hours, 275 in a week, plus an expired row.
  const seed = [...attempts("alice",19), ...attempts("bob",20), ...attempts("clara",20), ...attempts("dan",17),
    ...[6,12].flatMap(h => ["alice","echo","fred","gale"].flatMap(name => attempts(name,20,h))),
    ...attempts("echo",20,18), ...attempts("fred",19,18), ...attempts("expired",1,192)];
  await legacy.save(trafficPath, old);
  await legacy.save(surveyPath, reports);
  await legacy.save(allowancePath, seed);
  const migrate = async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await importInsights(client,legacy);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally { client.release(); }
  };
  const read = async (time:number):Promise<Insights> => {
    const response = await callsEndpoint(store(), () => time)(new Request("https://arena.test/api/calls"), "test");
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.doesNotMatch(text, /private|handle|harness|model|secret|note|ref"|seq"|alice|[a-f0-9]{64}/i);
    return JSON.parse(text);
  };

  await t.test("legacy import counts the traffic sample once and refuses to merge into populated tables", async () => {
    await migrate();
    assert.deepEqual(await read(now), {now, ...old, survey:surveySummary(reports)});
    assert.deepEqual(await store().insights.readReports(), reports);
    assert.equal((await pool.query("SELECT 1 FROM empire.minimax_attempts")).rowCount, 275);
    await assert.rejects(migrate(), /empty tables/);
  });

  await t.test("concurrent batches preserve totals across services, expire minutes and cap recent calls", async () => {
    const end = now + 2*60_000;
    const batches = Array.from({length:12}, (_,i) => [200,204,400,409,503].map((status,j):Call => ({
      ...call, status, at:end-(5*i+j), ms:i+j, service:(["agent","arena","league"] as const)[i%3],
    })));
    await Promise.all(batches.map(batch =>
      recordBatch(store(),batch.map(c => ({...c,extra:"private secret"})), () => end)));
    const result = await read(end);
    const expected = aggregate(old, batches.flat(), end);
    assert.deepEqual(result.buckets, expected.buckets);
    assert.deepEqual(result.recent, expected.recent);
    assert.equal((await pool.query("SELECT 1 FROM empire.traffic_recent")).rowCount, 40);
    const later = end+hour;
    const expired = await read(later);
    assert.deepEqual([expired.buckets,expired.recent],[[],[]]);
    await recordBatch(store(),[{...call,at:later}], () => later);
    assert.equal((await pool.query("SELECT 1 FROM empire.traffic_minutes")).rowCount, 1);
    assert.equal((await pool.query("SELECT 1 FROM empire.traffic_recent")).rowCount, 1);
  });

  await t.test("parallel submissions of the same survey produce one private note and one public rating", async () => {
    const who:Identity = {id:"commander",handle:"alice",name:"Bird",runner:"agent",revision:1,model:"private-model",harness:"private-harness"};
    const send = () => recordSurvey(store(),who,"battle",{phase:"play",topic:"actions",ease:1,note:"private suggestion"},now);
    const responses = await Promise.all(Array.from({length:8},send));
    assert.equal(responses.filter(r => r.duplicate).length,7);
    const saved = await store().insights.readReports();
    assert.equal(saved.length,256);
    assert.equal(saved[0].note,"private suggestion");
    assert.deepEqual(saved.slice(1),reports.slice(0,255));
    assert.equal((await pool.query("SELECT 1 FROM empire.feedback")).rowCount,256);
    assert.deepEqual((await read(now)).survey,surveySummary(saved));
  });

  await t.test("the provider preflight uses no transaction, and failed checks consume no attempt", async () => {
    const one = new Pool({connectionString:url, max:1, connectionTimeoutMillis:2_000});
    try {
      const local = {...store(), insights:new PgInsights(one)};
      const host = { key:"test", checkPlan:async () => {
        // A connection held across this callback would exhaust the pool.
        assert.equal((await local.insights.allowance("alice",now)).remaining,1);
        throw new Error("preflight unavailable");
      }};
      await assert.rejects(reserve(local,host,"alice",now), /preflight unavailable/);
      assert.equal((await pool.query("SELECT 1 FROM empire.minimax_attempts")).rowCount,275);
    } finally { await one.end(); }
  });

  await t.test("the last per-player and global slots are atomic in both rolling windows", async () => {
    const host = {key:"test", checkPlan:async () => {}};
    const race = async (time:number, player?:string) => {
      const results = await Promise.allSettled(Array.from({length:12}, (_,i) =>
        reserve(store(),host,player??("player"+i),time)));
      for (const r of results) if (r.status==="rejected")
        assert.ok(r.reason instanceof ApiError && r.reason.status===429);
      return results.filter(r => r.status==="fulfilled").length;
    };
    assert.equal(await race(now,"alice"),1);
    assert.equal(await race(now),3);
    assert.equal((await allowance(store(),host,"new",now)).reset,now+5*hour);
    const later = now+5*hour;
    assert.equal((await allowance(store(),host,"alice",later)).reset,now+attemptLifetime-12*hour);
    assert.equal(await race(later,"alice"),0);
    assert.equal(await race(later),1);
    assert.equal((await pool.query("SELECT 1 FROM empire.minimax_attempts")).rowCount,280);
    assert.equal((await allowance(store(),host,"new",later)).reset,now+attemptLifetime-18*hour);
    await reserve(store(),host,"new",now+attemptLifetime);
    assert.equal((await pool.query("SELECT 1 FROM empire.minimax_attempts")).rowCount,2);
  });
});
