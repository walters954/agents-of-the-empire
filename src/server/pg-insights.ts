import type { Pool, PoolClient } from "pg";
import { SERVICES, type Bucket, type Call, type Feedback, type Insights, type Service, type Traffic } from "../arena/insights.ts";
import { allowancePath, attemptLifetime, remainingAllowance, type Attempt } from "./allowance.ts";
import { surveyPath, surveySummary, type Report } from "./feedback.ts";
import { aggregate, bucket, minute, trafficPath } from "./traffic.ts";
import type { Store } from "./store.ts";

// Timestamps remain integer milliseconds, matching the API and legacy store.
// Neither traffic table has a field for a request body, route or player.
export const insightsSchema = `
CREATE TABLE IF NOT EXISTS empire.traffic_minutes (
  minute integer NOT NULL,
  service text NOT NULL CHECK (service IN ('agent','league','arena')),
  ok bigint NOT NULL CHECK (ok >= 0),
  client_errors bigint NOT NULL CHECK (client_errors >= 0),
  server_errors bigint NOT NULL CHECK (server_errors >= 0),
  ms bigint NOT NULL CHECK (ms >= 0),
  PRIMARY KEY (minute, service)
);
CREATE TABLE IF NOT EXISTS empire.traffic_recent (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at_ms bigint NOT NULL,
  service text NOT NULL CHECK (service IN ('agent','league','arena')),
  method text NOT NULL CHECK (method IN ('GET','POST','OTHER')),
  status smallint NOT NULL CHECK (status BETWEEN 100 AND 599),
  ms integer NOT NULL CHECK (ms >= 0)
);
CREATE TABLE IF NOT EXISTS empire.feedback (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ref text UNIQUE NOT NULL CHECK (ref ~ '^[a-f0-9]{64}$'),
  at_ms bigint NOT NULL,
  phase text NOT NULL CHECK (phase IN ('setup','play','finish')),
  topic text NOT NULL CHECK (topic IN ('none','setup','rules','observation','actions','strategy','matchmaking','waiting','reliability','other')),
  ease smallint NOT NULL CHECK (ease BETWEEN 1 AND 5),
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 120),
  harness text NOT NULL CHECK (length(harness) BETWEEN 1 AND 32),
  note text CHECK (length(note) <= 240)
);
CREATE TABLE IF NOT EXISTS empire.minimax_attempts (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at_ms bigint NOT NULL,
  handle text NOT NULL CHECK (length(handle) BETWEEN 1 AND 20)
);
`;

// Each short transaction serializes writers to one bounded collection.
// Ordinary SELECTs continue, and unrelated traffic never blocks a reservation.
// READ COMMITTED gives the query after the lock a fresh snapshot.
type Collection = "traffic_recent" | "feedback" | "minimax_attempts";
async function write<T>(pool: Pool, table: Collection, action: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query(`BEGIN ISOLATION LEVEL READ COMMITTED; LOCK TABLE empire.${table} IN SHARE ROW EXCLUSIVE MODE`);
    const result = await action(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { broken = true; }
    throw error;
  } finally { client.release(broken); }
}

async function addTraffic(client: PoolClient, traffic: Traffic, now: number) {
  const counts = traffic.buckets.flatMap(({minute,services}) => SERVICES.flatMap(service => {
    const {total,ok,clientErrors,serverErrors,ms} = services[service];
    return total ? [{minute,service,ok,client_errors:clientErrors,server_errors:serverErrors,ms}] : [];
  }));
  const calls = traffic.recent.map(({at,service,method,status,ms}) => ({at_ms:at,service,method,status,ms})).reverse();
  await client.query(`
    WITH minutes AS (
      INSERT INTO empire.traffic_minutes AS m (minute, service, ok, client_errors, server_errors, ms)
      SELECT * FROM json_to_recordset($1::json) AS c(minute int, service text, ok bigint, client_errors bigint, server_errors bigint, ms bigint)
      ON CONFLICT (minute, service) DO UPDATE SET
        ok=m.ok+excluded.ok, client_errors=m.client_errors+excluded.client_errors,
        server_errors=m.server_errors+excluded.server_errors, ms=m.ms+excluded.ms
    )
    INSERT INTO empire.traffic_recent (at_ms, service, method, status, ms)
    SELECT * FROM json_to_recordset($2::json) AS c(at_ms bigint, service text, method text, status smallint, ms int)
  `, [JSON.stringify(counts), JSON.stringify(calls)]);
  const first = minute(now) - 59;
  await client.query(`
    WITH expired AS (DELETE FROM empire.traffic_minutes WHERE minute < $1)
    DELETE FROM empire.traffic_recent WHERE at_ms < $2 OR seq IN (
      SELECT seq FROM empire.traffic_recent ORDER BY at_ms DESC, seq DESC OFFSET 40
    )
  `, [first, first * 60_000]);
}

async function addReports(client: PoolClient, items: Report[]) {
  const rows = items.map(({ref,at,phase,topic,ease,model,harness,note}) => ({ref,at_ms:at,phase,topic,ease,model,harness,note}));
  const result = await client.query(`
    INSERT INTO empire.feedback (ref, at_ms, phase, topic, ease, model, harness, note)
    SELECT * FROM json_to_recordset($1::json) AS r(ref text, at_ms bigint, phase text, topic text, ease smallint, model text, harness text, note text)
    ON CONFLICT (ref) DO NOTHING
  `, [JSON.stringify(rows)]);
  if (result.rowCount) await client.query("DELETE FROM empire.feedback WHERE seq IN (SELECT seq FROM empire.feedback ORDER BY seq DESC OFFSET 256)");
  return !!result.rowCount;
}

async function budget(db: Pool | PoolClient, handle: string, now: number) {
  // At most a week of site reservations. Share the exact reset and expiry
  // calculation with local play, including attempts made at the same instant.
  const result = await db.query<Attempt>(
    'SELECT at_ms::float8 AS "at", handle FROM empire.minimax_attempts WHERE at_ms > $1', [now - attemptLifetime]);
  return remainingAllowance(result.rows, handle, now);
}

export class PgInsights {
  constructor(private readonly pool: Pool) {}

  allowance(handle: string, now: number) { return budget(this.pool, handle, now); }
  reserve(handle: string, now: number) {
    return write(this.pool, "minimax_attempts", async client => {
      if (!(await budget(client, handle, now)).remaining) return false;
      await client.query(`
        WITH expired AS (DELETE FROM empire.minimax_attempts WHERE at_ms <= $1)
        INSERT INTO empire.minimax_attempts (at_ms, handle) VALUES ($2, $3)
      `, [now - attemptLifetime, now, handle]);
      return true;
    });
  }

  recordBatch(batch: Call[], now: number) {
    const traffic = aggregate(undefined, batch, now);
    return write(this.pool, "traffic_recent", client => addTraffic(client, traffic, now));
  }
  recordSurvey(item: Report) {
    return write(this.pool, "feedback", async client =>
      await addReports(client, [item]) ? {accepted:true} : {accepted:true, duplicate:true});
  }

  // Maintainer-only. Never call this from the public analytics endpoint.
  async readReports(): Promise<Report[]> {
    const { rows } = await this.pool.query<Omit<Report, "note"> & {note:string|null}>(`
      SELECT ref, at_ms::float8 AS "at", phase, topic, ease, model, harness, note
      FROM empire.feedback ORDER BY seq DESC LIMIT 256
    `);
    return rows.map(({note,...r}) => note === null ? r : {...r,note});
  }

  async readInsights(now: number): Promise<Insights> {
    type Minute = { minute:number; service:Service; ok:number; clientErrors:number; serverErrors:number; ms:number };
    // One snapshot for the whole page. Private fields never leave Postgres.
    const { rows:[data] } = await this.pool.query<{minutes:Minute[]; recent:Call[]; ratings:Feedback[]}>(`
      WITH counts AS (
        SELECT minute, service, ok, client_errors AS "clientErrors", server_errors AS "serverErrors", ms
        FROM empire.traffic_minutes WHERE minute BETWEEN $1 AND $2
      ), ratings AS (SELECT phase, topic, ease FROM empire.feedback ORDER BY seq DESC LIMIT 256)
      SELECT
        COALESCE((SELECT json_agg(c ORDER BY minute) FROM counts c), '[]') AS minutes,
        COALESCE((SELECT json_agg(json_build_object('at',at_ms,'service',service,'method',method,'status',status,'ms',ms)
          ORDER BY at_ms DESC, seq DESC) FROM empire.traffic_recent WHERE at_ms >= $3 AND at_ms < $4), '[]') AS recent,
        COALESCE((SELECT json_agg(r) FROM ratings r), '[]') AS ratings
    `, [minute(now)-59, minute(now), (minute(now)-59)*60_000, (minute(now)+1)*60_000]);
    const minutes = new Map<number, Bucket>();
    for (const { minute:n, service, ok, clientErrors, serverErrors, ms } of data.minutes) {
      const row = minutes.get(n) ?? bucket(n);
      row.services[service] = {total:ok+clientErrors+serverErrors,ok,clientErrors,serverErrors,ms};
      minutes.set(n, row);
    }
    return {now, buckets:[...minutes.values()], recent:data.recent, survey:surveySummary(data.ratings)};
  }
}

// The caller owns the seed transaction. Import minute counters independently
// of the recent-call sample, which was already counted in the original store.
export async function importInsights(client: PoolClient, legacy: Store): Promise<void> {
  const [calls, feedback, allowance] = await Promise.all([
    legacy.read<Traffic>(trafficPath, false), legacy.read<Report[]>(surveyPath, false),
    legacy.read<Attempt[]>(allowancePath, false),
  ]);
  await client.query("LOCK TABLE empire.traffic_recent, empire.traffic_minutes, empire.feedback, empire.minimax_attempts IN SHARE ROW EXCLUSIVE MODE");
  const used = await client.query(`SELECT 1 WHERE EXISTS (SELECT FROM empire.traffic_recent)
    OR EXISTS (SELECT FROM empire.traffic_minutes) OR EXISTS (SELECT FROM empire.feedback)
    OR EXISTS (SELECT FROM empire.minimax_attempts)`);
  if (used.rowCount) throw new Error("Insights import requires empty tables.");
  const now = Date.now();
  if (calls) await addTraffic(client, aggregate(calls.value, [], now), now);
  if (feedback) await addReports(client, feedback.value.slice(0,256).reverse());
  if (allowance) {
    const attempts = allowance.value.filter(a => a.at > now-attemptLifetime).map(({at,handle}) => ({at_ms:at,handle}));
    await client.query(`INSERT INTO empire.minimax_attempts (at_ms, handle)
      SELECT * FROM json_to_recordset($1::json) AS a(at_ms bigint, handle text)`, [JSON.stringify(attempts)]);
  }
}
