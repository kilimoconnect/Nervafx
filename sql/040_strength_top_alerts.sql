-- ============================================================================
-- NervaFX — Price-Strength #1 (top pair) email alert. Run in the Supabase SQL Editor. Idempotent.
--
-- A second market email, parallel to the Pair-Performance top-3 alert (sql/038) but keyed on the
-- Price Strength board's #1 pair (top row, ranked by the blended rankScore). It fires on either:
--   (1) the #1 pair CHANGES — a different pair takes the top rank; or
--   (2) NEW MAXIMUM — the current #1 pair makes a new peak in FAVOURABLE PIPS since it became #1
--       (de-duped against the peak last emailed, so it fires once per new high).
-- GATES (both must pass, else no email and state is NOT persisted so the event still alerts once it
-- qualifies): (a) MORE THAN 69% of the top-10 Price-Strength pairs have a widening Gap Δ1h — the same
-- gate as the other alert; AND (b) at least one of the top-3 pairs has structure breaks in its trade
-- direction right now on ≥2 of the three timeframes H4/H1/M15 (H4+M15, H1+M15, H4+H1 or H4+H1+M15).
-- Uses the BoS the Price Strength board already computes.
--
-- Two tables, touched ONLY by the service role (the alert cron, using SUPABASE_SERVICE_KEY). RLS is
-- enabled with no policies, so anon/authenticated clients get nothing while the service role bypasses
-- RLS as usual. Recipients are reused from bos_alert_recipients (sql/033).
--
--   flow_strength_top_state  — single row (id=1): the #1 pair last emailed, its trade direction, the
--                              entry price + time it became #1, and the peak favourable pips last
--                              emailed (so a NEW MAXIMUM is measured from where monitoring started).
--   flow_strength_alert_runs — heartbeat: one row per invocation so the trigger is observable.
--
-- Research/notification only — no orders, no buy/sell signal, no profitability claim.
-- ============================================================================

-- ── Last-emailed #1 state (single row, id=1) ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS flow_strength_top_state (
  id            INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  top1          TEXT,                                  -- the #1 pair last emailed/seeded, e.g. "EUR_USD"
  dir           TEXT,                                  -- trade direction at that time: 'up' | 'down'
  entry_price   DOUBLE PRECISION,                      -- #1 pair's price when it became #1 (favPips anchor)
  entry_utc     TIMESTAMPTZ,                           -- when the current #1 became #1 (monitoring start)
  max_fav_pips  DOUBLE PRECISION NOT NULL DEFAULT 0,   -- peak favourable pips since entry, last emailed
  score         DOUBLE PRECISION,                      -- the #1 pair's gap/score at last send (info)
  snapshot      JSONB,                                 -- top-10 strength board at last send (info)
  as_of_utc     TIMESTAMPTZ,                           -- the cutoff the last send was evaluated at
  sent_at       TIMESTAMPTZ,                           -- when the last email actually went out
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE flow_strength_top_state ENABLE ROW LEVEL SECURITY;

-- ── Heartbeat / run log ───────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS flow_strength_alert_runs (
  id          BIGSERIAL PRIMARY KEY,
  ran_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  source      TEXT,
  as_of_utc   TIMESTAMPTZ,
  top1        TEXT,                                    -- the #1 pair observed on this run
  event       TEXT,                                    -- 'change' | 'newmax' | null
  changed     BOOLEAN NOT NULL DEFAULT FALSE,
  new_max     BOOLEAN NOT NULL DEFAULT FALSE,
  recipients  INTEGER NOT NULL DEFAULT 0,
  sent        BOOLEAN NOT NULL DEFAULT FALSE,
  reason      TEXT
);

CREATE INDEX IF NOT EXISTS flow_strength_alert_runs_ran_at ON flow_strength_alert_runs (ran_at DESC);

ALTER TABLE flow_strength_alert_runs ENABLE ROW LEVEL SECURITY;
