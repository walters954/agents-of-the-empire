import { RESIDENT_BUDGET_SQL } from "./resident-budget.ts";
// The schema is private to this game. The only columns used in public queries
// are profile, commander data, ticket counts and sanitized match summaries.
// Mutable, private state and credentials never appear inside these documents.
export const gameSchema=`
CREATE SCHEMA IF NOT EXISTS empire;
REVOKE ALL ON SCHEMA empire FROM PUBLIC;
CREATE TABLE IF NOT EXISTS empire.schema_versions (
  version integer PRIMARY KEY, source_digest text, applied_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS empire.players (
  handle text PRIMARY KEY CHECK (handle ~ '^[a-z][a-z0-9_-]{2,19}$'),
  ordinal bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  profile jsonb NOT NULL CHECK (profile->>'handle'=handle),
  claim jsonb, pair jsonb, passkey jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS players_claim ON empire.players ((claim->>'id')) WHERE claim IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS players_passkey ON empire.players ((passkey->>'id')) WHERE passkey IS NOT NULL;
CREATE INDEX IF NOT EXISTS players_rating ON empire.players (((profile->>'rating')::int) DESC);
CREATE TABLE IF NOT EXISTS empire.credentials (
  digest text PRIMARY KEY CHECK (digest ~ '^[a-f0-9]{64}$'),
  handle text NOT NULL REFERENCES empire.players(handle),
  purpose text NOT NULL CHECK (purpose IN ('owner','agent','session')),
  expires_at bigint,
  CHECK ((purpose='session') = (expires_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS credentials_player ON empire.credentials(handle);
CREATE UNIQUE INDEX IF NOT EXISTS permanent_credentials ON empire.credentials(handle,purpose) WHERE expires_at IS NULL;
CREATE TABLE IF NOT EXISTS empire.commanders (
  id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{20}$'),
  ordinal bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  handle text NOT NULL REFERENCES empire.players(handle),
  data jsonb NOT NULL CHECK (data->>'handle'=handle AND data->>'id'=id),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  prompt text CHECK (prompt IS NULL OR (length(prompt)<=2000 AND (data->>'published')::boolean)),
  UNIQUE(handle,id)
);
-- Opt-in prompt battles are independent of public visibility. The sealed
-- text is authenticated and encrypted by the app before it reaches SQL.
ALTER TABLE empire.commanders ADD COLUMN IF NOT EXISTS sealed_prompt text;
ALTER TABLE empire.commanders ADD COLUMN IF NOT EXISTS prompt_locked boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS available_prompts ON empire.commanders(id) WHERE sealed_prompt IS NOT NULL;
CREATE INDEX IF NOT EXISTS commanders_rating ON empire.commanders (((data->>'rating')::int) DESC);
CREATE TABLE IF NOT EXISTS empire.tickets (
  id text UNIQUE NOT NULL CHECK (id ~ '^[a-f0-9]{20}$'),
  handle text PRIMARY KEY REFERENCES empire.players(handle),
  commander text NOT NULL,
  against text REFERENCES empire.players(handle) CHECK (against<>handle),
  expires_at bigint NOT NULL,
  FOREIGN KEY(handle,commander) REFERENCES empire.commanders(handle,id)
);
-- Older invitations and random challenges keep a null field until accepted.
ALTER TABLE empire.tickets ADD COLUMN IF NOT EXISTS field text
  CHECK (field IS NULL OR (against IS NOT NULL AND field IN ('valley','pass','reach')));
CREATE INDEX IF NOT EXISTS invitations ON empire.tickets(against,expires_at);
CREATE TABLE IF NOT EXISTS empire.matches (
  id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{20}$'),
  azure text NOT NULL REFERENCES empire.players(handle),
  ember text REFERENCES empire.players(handle) CHECK (ember<>azure),
  summary jsonb NOT NULL CHECK (summary->>'id'=id),
  updated_at bigint NOT NULL,
  finished boolean NOT NULL,
  counted boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 0,
  state jsonb,
  replay_until bigint,
  CHECK (finished OR (NOT counted AND replay_until IS NULL))
);
CREATE INDEX IF NOT EXISTS active_battles ON empire.matches (updated_at DESC) WHERE NOT finished;
CREATE INDEX IF NOT EXISTS battle_results ON empire.matches (updated_at DESC) WHERE finished AND counted;
CREATE INDEX IF NOT EXISTS azure_battles ON empire.matches(azure,finished,updated_at DESC);
CREATE INDEX IF NOT EXISTS ember_battles ON empire.matches(ember,finished,updated_at DESC);
CREATE INDEX IF NOT EXISTS replay_cleanup ON empire.matches(replay_until) WHERE replay_until IS NOT NULL;
CREATE TABLE IF NOT EXISTS empire.webauthn_challenges (
  id text PRIMARY KEY, version bigint NOT NULL DEFAULT 1, state jsonb NOT NULL, expires_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS challenge_cleanup ON empire.webauthn_challenges(expires_at);
CREATE TABLE IF NOT EXISTS empire.private_rooms (
  id text PRIMARY KEY, version bigint NOT NULL DEFAULT 1, state jsonb NOT NULL, expires_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS private_room_cleanup ON empire.private_rooms(expires_at);
CREATE TABLE IF NOT EXISTS empire.residents (
  handle text PRIMARY KEY REFERENCES empire.players(handle),
  persona jsonb NOT NULL, strategies jsonb NOT NULL, preferred text NOT NULL
);
CREATE TABLE IF NOT EXISTS empire.resident_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT false, daily_cap numeric NOT NULL DEFAULT 5 CHECK(daily_cap BETWEEN 0 AND 1000),
  lease text, lease_until bigint NOT NULL DEFAULT 0
);
INSERT INTO empire.resident_control DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS empire.resident_challenges (
  handle text REFERENCES empire.players(handle), day date, match_id text NOT NULL REFERENCES empire.matches(id),
  PRIMARY KEY(handle,day)
);
CREATE TABLE IF NOT EXISTS empire.resident_jobs (
  job text PRIMARY KEY, attempts integer NOT NULL DEFAULT 0, retry_at bigint NOT NULL DEFAULT 0,
  status text NOT NULL, updated_at bigint NOT NULL
);
${RESIDENT_BUDGET_SQL}
`;
