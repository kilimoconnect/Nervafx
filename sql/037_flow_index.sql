-- ============================================================================
-- NervaFX — Persisted CONTINUOUS inverted-flow index + Renko bricks. Run in the Supabase SQL
-- Editor. Idempotent.
--
-- The 8-Index Compare and Pair Performance used to rebuild the per-currency zero-sum index from a
-- rolling window on every request. The window start and the per-EAT-day step recalibration both
-- drifted between runs, so the same as-of date could produce different bricks (and different setup
-- trigger times) in Compare vs Performance. This store fixes that: ONE continuous index is built
-- from the earliest M15 data (2025-05-19) forward and appended to forever. Because the pp baseline
-- is the dataset's inception (never moves) and confirmed bricks are frozen with the step they were
-- built under (forward-only recalibration), every as-of reads the SAME bricks — fully reproducible,
-- Compare == Performance by construction, and far cheaper (read instead of a 28-pair rebuild).
--
--   flow_index_bars   — one row per synchronized (all-28-pairs-present) M15 bar: per-currency pp
--                       (percentage points) relative to inception. Append-only; a bar never changes.
--   flow_index_bricks — confirmed Renko bricks per currency (the lean / direction-shift source).
--                       Immutable once written; each brick stamps the step_pp it was built under.
--   flow_index_cursor — single-row engine state: last appended bar ms + the resume state the writer
--                       continues from (à la signal_engine_cursor).
--
-- Touched ONLY by the service role (the writer cron, SUPABASE_SERVICE_KEY). RLS is enabled with no
-- policies, so anon/authenticated clients get nothing; the service role bypasses RLS as usual.
-- Research only — no orders, no buy/sell signal, no profitability claim.
-- ============================================================================

-- ── Per-M15-bar index values (pp from inception), append-only ───────────────────────────────────
CREATE TABLE IF NOT EXISTS flow_index_bars (
  ms          BIGINT PRIMARY KEY,                -- synchronized M15 close time (UTC ms)
  pp          JSONB  NOT NULL,                   -- { "USD": <pp>, "EUR": <pp>, ... } relative to inception
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE flow_index_bars ENABLE ROW LEVEL SECURITY;

-- ── Confirmed Renko bricks per currency, immutable ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS flow_index_bricks (
  id          BIGSERIAL PRIMARY KEY,
  currency    TEXT   NOT NULL,
  seq         INTEGER NOT NULL,                  -- 0-based brick index within the currency's continuous series
  dir         TEXT   NOT NULL CHECK (dir IN ('up','down')),
  kind        TEXT,                              -- 'opening' | 'continuation' | 'reversal'
  open_pp     DOUBLE PRECISION NOT NULL,
  close_pp    DOUBLE PRECISION NOT NULL,
  start_ms    BIGINT NOT NULL,                   -- start of the interval that confirmed this brick
  confirm_ms  BIGINT NOT NULL,                   -- confirmation instant (the bar that closed the brick)
  activity    INTEGER NOT NULL DEFAULT 0,        -- eligible observations in the confirming interval
  step_pp     DOUBLE PRECISION NOT NULL,         -- the step this brick was built under (forward-only)
  flags       JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per (currency, seq): the natural append dedup key.
CREATE UNIQUE INDEX IF NOT EXISTS flow_index_bricks_unique ON flow_index_bricks (currency, seq);
CREATE INDEX IF NOT EXISTS flow_index_bricks_confirm ON flow_index_bricks (currency, confirm_ms);

ALTER TABLE flow_index_bricks ENABLE ROW LEVEL SECURITY;

-- ── Engine cursor (single row) ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS flow_index_cursor (
  id          INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_ms     BIGINT,                            -- ms of the last appended synchronized bar (NULL = empty)
  state       JSONB,                             -- per-currency resume state + per-pair lastCloses + step epoch
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE flow_index_cursor ENABLE ROW LEVEL SECURITY;
