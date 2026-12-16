-- ============================================================================
-- NervaFX — Pair-Performance TOP-3 change email alert. Run in the Supabase SQL Editor. Idempotent.
--
-- Replaces the old BoS / direction-shift email alerts. A single email now fires ONLY when the SET of
-- the top-3 pairs on the Pair Performance page (ranked by net Renko bricks over 48h) CHANGES — i.e. a
-- pair enters or leaves the top 3. The email lists all tracked pairs with their H4-BoS and last-closed-
-- candle status, exactly as the page shows them at that moment.
--
-- Two tables, touched ONLY by the service role (the alert cron, using SUPABASE_SERVICE_KEY). RLS is
-- enabled with no policies, so anon/authenticated clients get nothing while the service role bypasses
-- RLS as usual. Recipients are reused from bos_alert_recipients (sql/033).
--
--   flow_perf_top_state  — single row: the top-3 pair SET last emailed (+ full snapshot), for change
--                          detection across ~15-min cron ticks.
--   flow_perf_alert_runs — heartbeat: one row per invocation so the trigger is observable.
--
-- Research/notification only — no orders, no buy/sell signal, no profitability claim.
-- ============================================================================

-- ── Last-emailed top-3 state (single row, id=1) ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS flow_perf_top_state (
  id          INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  top_pairs   JSONB NOT NULL DEFAULT '[]'::jsonb,   -- ordered top-3 pairs at last send, e.g. ["AUD_USD","AUD_CAD","AUD_NZD"]
  snapshot    JSONB,                                 -- full status list [{pair,dir,net,h4,lastClose}] at last send
  as_of_utc   TIMESTAMPTZ,                           -- the cutoff the last send was evaluated at
  sent_at     TIMESTAMPTZ,                           -- when the last email actually went out
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE flow_perf_top_state ENABLE ROW LEVEL SECURITY;

-- ── Heartbeat / run log ───────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS flow_perf_alert_runs (
  id          BIGSERIAL PRIMARY KEY,
  ran_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  source      TEXT,
  as_of_utc   TIMESTAMPTZ,
  top_pairs   JSONB,                                 -- the top-3 observed on this run
  changed     BOOLEAN NOT NULL DEFAULT FALSE,
  recipients  INTEGER NOT NULL DEFAULT 0,
  sent        BOOLEAN NOT NULL DEFAULT FALSE,
  reason      TEXT
);

CREATE INDEX IF NOT EXISTS flow_perf_alert_runs_ran_at ON flow_perf_alert_runs (ran_at DESC);

ALTER TABLE flow_perf_alert_runs ENABLE ROW LEVEL SECURITY;
