import { MAX_GAMES, isResident, residents, type ResidentProfile } from "../arena/residents.ts";
import { cost } from "./resident-budget.ts";
import type { Pool, PoolClient } from "pg";
import { HANDLE, LIVE_WINDOW, MATCH_TTL, REPLAY_LIFETIME, type BattleHistory, type Commander, type Directory, type PromptDirectory, type Leaderboard, type MatchSummary } from "../arena/league.ts";
import { ROOM_LIFETIME } from "../arena/protocol.ts";
import { directoryQuery, historyOffset, historyPageSize, identity, promptPageSize, promptQuery, publicPrompt, publicOwner, publicStandings, type Message } from "./rankings.ts";

// Select only public documents. Keep an explicit output boundary as well so
// adding a field to a stored profile or match cannot make it public by default.
const match = (m:MatchSummary):MatchSummary => ({
  id:m.id, ranked:m.ranked, started:m.started, round:m.round, index:m.index, updated:m.updated, winner:m.winner,
  ...(m.resident && {resident:m.resident,residentStatus:m.residentStatus}),
  ...(m.promptBattle && {promptBattle:true}),
  ...(m.expiresAt && {expiresAt:m.expiresAt}),
  agents:{A:identity(m.agents.A), B:identity(m.agents.B)},
  options:{field:m.options.field, rounds:m.options.rounds},
  ...(m.next !== undefined && {next:m.next}),
  ...(m.counted !== undefined && {counted:m.counted}),
  ...(m.reason !== undefined && {reason:m.reason}),
  ...(m.scores && {scores:{A:m.scores.A, B:m.scores.B}}),
});

// One row per mode and participant, even when a commander played both modes.
// Aggregate and rank these records before applying any panel's limit.
const recordLines = (doc:"profile"|"c.data") => `
  CROSS JOIN LATERAL (
    SELECT line.*
    FROM jsonb_to_record(${doc}) AS r(wins int, losses int, draws int)
    CROSS JOIN jsonb_to_record(${doc}->'practice') AS p(wins int, losses int, draws int)
    CROSS JOIN LATERAL (VALUES
      ('ranked', r.wins, r.losses, r.draws),
      ('practice', p.wins, p.losses, p.draws),
      ('global', r.wins + p.wins, r.losses + p.losses, r.draws + p.draws)
    ) AS line(mode, wins, losses, draws)
    WHERE line.wins + line.losses + line.draws > 0
  ) AS result`;

function byWins(mode:"global"|"practice") {
  const totals=mode==="global" ? " || jsonb_build_object('wins',wins, 'losses',losses, 'draws',draws)" : "";
  const order="wins DESC, wins::float8 / (wins + losses + draws) DESC, draws DESC";
  return `jsonb_build_object(
      'players', ARRAY(
        SELECT profile${totals} FROM empire.players
        ${recordLines("profile")}
        WHERE mode = '${mode}'
        ORDER BY ${order}, ordinal LIMIT 100
      ),
      'commanders', ARRAY(
        SELECT c.data${totals} FROM empire.commanders c JOIN empire.players p USING (handle)
        ${recordLines("c.data")}
        WHERE mode = '${mode}'
        ORDER BY ${order}, p.ordinal, c.ordinal LIMIT 100
      ),
      'models', ARRAY(
        SELECT standing FROM models WHERE mode = '${mode}'
        ORDER BY ${order}, player_order, commander_order LIMIT 100
      )
    )`;
}

// One statement gives all panels the same snapshot, even if a game ends
// mid-request. Only the bounded lists and counts cross the database boundary.
const leaderboardSQL = `
  WITH appearances AS (
    SELECT c.handle, p.ordinal AS player_order, c.ordinal AS commander_order,
      c.data->>'model' AS model, lower((c.data->>'model') COLLATE "C") AS model_key,
      c.data->>'runner' IN ('minimax','resident') AS hosted,
      coalesce(nullif(c.data->>'harness',''),
        CASE WHEN c.data->>'runner' NOT IN ('agent','minimax') THEN c.data->>'runner' END) AS harness,
      mode, wins, losses, draws
    FROM empire.commanders c JOIN empire.players p USING (handle)
    ${recordLines("c.data")}
    WHERE lower((c.data->>'model') COLLATE "C") NOT IN ('local','unknown','unspecified','agent','compatible','other')
  ), labels AS (
    -- The first qualifying commander in each mode supplies the spelling.
    SELECT DISTINCT ON (mode, model_key, hosted) mode, model_key, hosted, model, player_order, commander_order
    FROM appearances ORDER BY mode, model_key, hosted, player_order, commander_order
  ), totals AS (
    SELECT mode, model_key, hosted, sum(wins) AS wins, sum(losses) AS losses, sum(draws) AS draws,
      3 * sum(wins) + sum(draws) AS points, count(*) AS commanders, count(DISTINCT handle) AS players,
      coalesce((array_agg(DISTINCT harness COLLATE "C" ORDER BY harness COLLATE "C")
        FILTER (WHERE harness IS NOT NULL))[1:6], '{}'::text[]) AS harnesses
    FROM appearances GROUP BY mode, model_key, hosted
  ), models AS (
    SELECT mode, model_key, model, player_order, commander_order, points, wins, losses, draws,
      jsonb_build_object('model',model, 'hosted',hosted, 'wins',wins, 'losses',losses, 'draws',draws,
        'points',points, 'commanders',commanders, 'players',players, 'harnesses',harnesses) AS standing
    FROM totals JOIN labels USING (mode, model_key, hosted)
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
      SELECT standing FROM models WHERE mode = 'ranked'
      ORDER BY points DESC, wins::float8 / (wins + losses + draws) DESC,
        -- Match English locale order for the allowed ASCII model alphabet,
        -- regardless of the database collation. Lowercase wins a case-only tie.
        translate(model_key, '_-:./', '!#$%&') COLLATE "C", regexp_replace(model COLLATE "C", '[A-Z]', '~', 'g'),
        player_order, commander_order
      LIMIT 100
    ) AS models,
    ${byWins("global")} AS global,
    ${byWins("practice")} AS practice,
    ARRAY(
      SELECT summary FROM empire.matches WHERE NOT finished AND updated_at > $1 AND
        (summary->>'residentStatus' IN ('budget','retry','queued') OR coalesce((summary->>'expiresAt')::bigint, (summary->>'started')::bigint + $6::bigint) > $3)
      ORDER BY updated_at DESC, id LIMIT 100
    ) AS live,
    ARRAY(
      SELECT summary FROM empire.matches WHERE NOT finished AND updated_at <= $1 AND
        (summary->>'residentStatus' IN ('budget','retry','queued') OR coalesce((summary->>'expiresAt')::bigint, (summary->>'started')::bigint + $6::bigint) > $3)
      ORDER BY updated_at DESC, id LIMIT 100
    ) AS paused,
    ARRAY(
      SELECT summary FROM empire.matches WHERE finished AND counted AND updated_at > $2
      ORDER BY updated_at DESC, id LIMIT 40
    ) AS recent,
    (SELECT count(*)::int FROM empire.tickets WHERE against IS NULL AND expires_at > $3) AS waiting,
    -- The expiry index narrows this to recent saves. JSON containment requires
    -- two seat objects, at least one turn object and an unfinished game.
    (SELECT count(*)::int FROM empire.private_rooms
      WHERE expires_at > $4 AND expires_at <= $5
        AND state @> '{"players":{"A":{},"B":{}},"battle":{"turns":[{}],"game":{"winner":null}}}'
    ) AS "privateActive"
`;

export async function pgStandings(pool:Pool|PoolClient, now:number):Promise<Leaderboard> {
  const expiry=now+ROOM_LIFETIME;
  const {rows:[board]} = await pool.query<Leaderboard>(leaderboardSQL,
    [now - LIVE_WINDOW, now - REPLAY_LIFETIME, now, expiry - LIVE_WINDOW, expiry, MATCH_TTL]);
  // Only the availability switch is needed, never the cap or ledger.
  const {rows}=await pool.query(`SELECT r.handle,r.persona,c.enabled,
    (SELECT count(*)::int FROM empire.matches m WHERE NOT m.finished AND (m.azure=r.handle OR m.ember=r.handle)
      AND (m.summary->>'residentStatus'<>'opponent' OR m.updated_at>$1)) games
    FROM empire.residents r CROSS JOIN empire.resident_control c ORDER BY r.handle`,[now-MATCH_TTL]);
  const profiles:ResidentProfile[]=[];
  for(const {handle,persona,enabled,games} of rows){
    if(!isResident(handle))continue;
    const {name,bio,avatar,personality,active,reflections}=persona;
    const model=residents[handle];
    profiles.push({handle,model,name,bio,avatar,personality,active,games,available:enabled&&games<MAX_GAMES,
      reflections:reflections.map(({at,text}:{at:number;text:string})=>({at,text})),estimate:cost(model,1400*40,500*40)});
  }
  return {
    ...(profiles.length && {residents:profiles}),
    ...publicStandings(board), global:publicStandings(board.global), practice:publicStandings(board.practice),
    live:board.live.map(match), privateActive:board.privateActive,
    paused:board.paused.map(match), recent:board.recent.map(match), waiting:board.waiting,
  };
}

// A battle nobody moved in has nothing to show. Later no contests are listed.
const played="finished AND (summary->>'index')::int>0";
export async function pgBattles(pool:Pool|PoolClient, d:Message):Promise<BattleHistory> {
  const offset=historyOffset(d);
  const {rows:[page]}=await pool.query<{total:number; matches:MatchSummary[]}>(`
    SELECT (SELECT count(*)::int FROM empire.matches WHERE ${played}) AS total, ARRAY(
      SELECT summary FROM empire.matches WHERE ${played} ORDER BY updated_at DESC, id LIMIT $1 OFFSET $2) AS matches`,
    [historyPageSize,offset]);
  const end=offset+historyPageSize;
  return {matches:page.matches.map(match),total:page.total,next:end<page.total?end:null};
}
export async function pgResult(pool:Pool|PoolClient, id:string):Promise<MatchSummary|undefined> {
  const {rows}=await pool.query<{summary:MatchSummary}>(`SELECT summary FROM empire.matches WHERE id=$1 AND ${played}`,[id]);
  return rows[0]&&match(rows[0].summary);
}

export async function pgPrompts(pool:Pool|PoolClient, d:Message):Promise<PromptDirectory> {
  const {q,offset}=promptQuery(d);
  const {rows:[page]}=await pool.query<{total:number; commanders:Commander[]}>(`
    WITH choices AS (
      SELECT data FROM empire.commanders
      WHERE sealed_prompt IS NOT NULL AND data->>'promptEnabled'='true'
        AND (strpos(handle,$1)>0 OR strpos(lower(data->>'name'),$1)>0)
    )
    SELECT count(*)::int AS total, ARRAY(
      SELECT data FROM choices
      ORDER BY coalesce((data->'defense'->>'wins')::int,0) DESC, (data->>'id') COLLATE "C"
      LIMIT $2 OFFSET $3
    ) AS commanders FROM choices`,[q,promptPageSize,offset]);
  const end=offset+promptPageSize;
  return {commanders:page.commanders.map(publicPrompt),total:page.total,next:end<page.total?end:null};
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
  return {players:page.players.map(publicOwner), total:page.total, next:offset + 12 < page.total ? offset + 12 : null};
}
