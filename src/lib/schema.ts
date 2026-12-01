export const SCHEMA_SQL = `
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE IF NOT EXISTS businesses (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,
  timezone    TEXT NOT NULL DEFAULT 'America/New_York',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS services (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id     BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
  price_cents     INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0)
);

CREATE TABLE IF NOT EXISTS resources (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name        TEXT NOT NULL
);

-- Weekly recurring availability, stored as local wall-clock times in the
-- business timezone. weekday: 0 = Sunday .. 6 = Saturday.
CREATE TABLE IF NOT EXISTS availability_windows (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resource_id BIGINT NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
  weekday     SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time  TIME NOT NULL,
  end_time    TIME NOT NULL,
  CHECK (end_time > start_time)
);

CREATE TABLE IF NOT EXISTS appointments (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id     BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  service_id      BIGINT NOT NULL REFERENCES services(id),
  resource_id     BIGINT NOT NULL REFERENCES resources(id),
  customer_name   TEXT NOT NULL,
  customer_email  TEXT NOT NULL,
  starts_at       TIMESTAMPTZ NOT NULL,
  ends_at         TIMESTAMPTZ NOT NULL,
  status          TEXT NOT NULL DEFAULT 'HELD'
                  CHECK (status IN ('HELD','CONFIRMED','CANCELLED','EXPIRED')),
  hold_expires_at TIMESTAMPTZ,
  idempotency_key TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  -- The core correctness rule of the product: for a given resource, no two
  -- active (HELD or CONFIRMED) appointments may overlap in time. Enforced by
  -- the database itself, so concurrent booking attempts cannot double-book
  -- no matter how the application code races.
  EXCLUDE USING gist (
    resource_id WITH =,
    tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (status IN ('HELD','CONFIRMED'))
);

CREATE UNIQUE INDEX IF NOT EXISTS appointments_idempotency
  ON appointments (business_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS appointments_resource_time
  ON appointments (resource_id, starts_at);
`;
