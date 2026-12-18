import type { Pool, PoolClient } from "pg";
import {
  HANDLE, LIVE_WINDOW, REPLAY_LIFETIME, type Commander, type Directory, type Identity,
  type Leaderboard, type MatchSummary, type Owner, type RecordLine,
} from "../arena/league.ts";
import { directoryQuery, type Message } from "./rankings.ts";

// Select only public documents. Keep an explicit output boundary as well so
// adding a field to a stored profile or match cannot make it public by default.
const record = ({wins, losses, draws}:RecordLine) => ({wins, losses, draws});
const owner = (p:Owner):Owner => ({
  handle:p.handle, rating:p.rating, ...record(p), practice:record(p.practice),
});
const identity = ({id, handle, name, revision, runner, model, harness}:Identity):Identity => ({
  id, handle, name, revision, runner, model, ...(harness !== undefined && {harness}),
});
const commander = (c:Commander):Commander => ({...owner(c), ...identity(c), published:c.published});
const match = (m:MatchSummary):MatchSummary => ({
  id:m.id, ranked:m.ranked, started:m.started, round:m.round, index:m.index, updated:m.updated, winner:m.winner,
  agents:{A:identity(m.agents.A), B:identity(m.agents.B)},
  options:{field:m.options.field, rounds:m.options.rounds},
  ...(m.next !== undefined && {next:m.next}),
  ...(m.counted !== undefined && {counted:m.counted}),
  ...(m.reason !== undefined && {reason:m.reason}),
  ...(m.scores && {scores:{A:m.scores.A, B:m.scores.B}}),
});

// One statement gives all panels the same snapshot, even if a game ends
// mid-request. Only the bounded lists and counts cross the database boundary.
const leaderboardSQL = `
  WITH appearances AS (
    SELECT c.handle, p.ordinal AS player_order, c.ordinal AS commander_order,
      c.data->>'model' AS model, lower((c.data->>'model') COLLATE "C") AS model_key,
      c.data->>'runner' = 'minimax' AS hosted,
      coalesce(nullif(c.data->>'harness',''),
        CASE WHEN c.data->>'runner' NOT IN ('agent','minimax') THEN c.data->>'runner' END) AS harness,
      (c.data->>'wins')::int AS wins, (c.data->>'losses')::int AS losses, (c.data->>'draws')::int AS draws
    FROM empire.commanders c JOIN empire.players p USING (handle)
    WHERE (c.data->>'wins')::int + (c.data->>'losses')::int + (c.data->>'draws')::int > 0
      AND lower((c.data->>'model') COLLATE "C") NOT IN ('local','unknown','unspecified','agent','compatible','other')
  ), labels AS (
    -- The first qualifying commander in member order supplies the spelling.
    SELECT DISTINCT ON (model_key, hosted) model_key, hosted, model, player_order, commander_order
    FROM appearances ORDER BY model_key, hosted, player_order, commander_order
  ), totals AS (
    SELECT model_key, hosted, sum(wins) AS wins, sum(losses) AS losses, sum(draws) AS draws,
      3 * sum(wins) + sum(draws) AS points, count(*) AS commanders, count(DISTINCT handle) AS players,
      coalesce((array_agg(DISTINCT harness COLLATE "C" ORDER BY harness COLLATE "C")
        FILTER (WHERE harness IS NOT NULL))[1:6], '{}'::text[]) AS harnesses
    FROM appearances GROUP BY model_key, hosted
  )
  SELECT
    ARRAY(
      SELECT profile FROM empire.players
      WHERE (profile->>'wins')::int + (profile->>'losses')::int + (profile->>'draws')::int > 0
      ORDER BY (profile->>'rating')::int DESC, (profile->>'wins')::int DESC, (profile->>'losses')::int, ordinal
      LIMIT 100
    ) AS players,
    ARRAY(
      SELECT c.data FROM empire.commanders c JOIN empire.players p USING (handle)
      WHERE (c.data->>'wins')::int + (c.data->>'losses')::int + (c.data->>'draws')::int > 0
      ORDER BY (c.data->>'rating')::int DESC, (c.data->>'wins')::int DESC, (c.data->>'losses')::int, p.ordinal, c.ordinal
      LIMIT 100
    ) AS commanders,
    ARRAY(
      SELECT jsonb_build_object('model',model, 'hosted',hosted, 'wins',wins, 'losses',losses, 'draws',draws,
        'points',points, 'commanders',commanders, 'players',players, 'harnesses',harnesses)
      FROM totals JOIN labels USING (model_key, hosted)
      ORDER BY points DESC, wins::float8 / (wins + losses + draws) DESC,
        -- Match English locale order for the allowed ASCII model alphabet,
        -- regardless of the database collation. Lowercase wins a case-only tie.
        translate(model_key, '_-:./', '!#$%&') COLLATE "C", regexp_replace(model COLLATE "C", '[A-Z]', '~', 'g'),
        player_order, commander_order
      LIMIT 100
    ) AS models,
    ARRAY(
      SELECT summary FROM empire.matches WHERE NOT finished AND updated_at > $1
      ORDER BY updated_at DESC, id LIMIT 100
    ) AS live,
    ARRAY(
      SELECT summary FROM empire.matches WHERE NOT finished AND updated_at <= $1
      ORDER BY updated_at DESC, id LIMIT 100
    ) AS paused,
    ARRAY(
      SELECT summary FROM empire.matches WHERE finished AND counted AND updated_at > $2
      ORDER BY updated_at DESC, id LIMIT 40
    ) AS recent,
    (SELECT count(*)::int FROM empire.tickets WHERE against IS NULL AND expires_at > $3) AS waiting
`;

export async function pgStandings(pool:Pool|PoolClient, now:number):Promise<Leaderboard> {
  const {rows:[board]} = await pool.query<Leaderboard>(leaderboardSQL, [now - LIVE_WINDOW, now - REPLAY_LIFETIME, now]);
  return {
    players:board.players.map(owner), commanders:board.commanders.map(commander), models:board.models,
    live:board.live.map(match), paused:board.paused.map(match), recent:board.recent.map(match), waiting:board.waiting,
  };
}

export async function pgDirectory(pool:Pool|PoolClient, d:Message):Promise<Directory> {
  const {q, exclude, offset} = directoryQuery(d);
  // An arbitrary exclusion cannot match a handle. Avoid sending malformed
  // text such as a NUL to a Postgres text parameter.
  const excludedHandle = HANDLE.test(exclude) ? exclude : "";
  // strpos treats underscores literally. Count all matching handles even on
  // an empty page, and fetch profiles only for the requested twelve players.
  const {rows:[page]} = await pool.query<Pick<Directory,"players"|"total">>(`
    WITH matches AS (
      SELECT handle FROM empire.players WHERE handle <> $2 AND strpos(handle, $1) > 0
    ), selected AS (
      SELECT handle, CASE WHEN handle = $1 THEN 0 WHEN strpos(handle, $1) = 1 THEN 1 ELSE 2 END AS priority,
        translate(handle, '_', '!') COLLATE "C" AS sort_key
      FROM matches ORDER BY priority, sort_key LIMIT 12 OFFSET $3
    )
    SELECT (SELECT count(*)::int FROM matches) AS total,
      ARRAY(SELECT p.profile FROM selected s JOIN empire.players p USING (handle)
        ORDER BY s.priority, s.sort_key) AS players
  `, [q, excludedHandle, offset]);
  return {players:page.players.map(owner), total:page.total, next:offset + 12 < page.total ? offset + 12 : null};
}
