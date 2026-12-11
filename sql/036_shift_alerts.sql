-- ============================================================================
-- NervaFX — Currency DIRECTION-SHIFT email alerts. Run in the Supabase SQL Editor. Idempotent.
--
-- A SEPARATE alert from the BoS one (033/035): it flags a currency whose last three confirmed index
-- Renko bricks have turned (down,up,up = shift up; up,down,down = shift down). It REUSES the existing
-- bos_alert_recipients list (same people) — no new recipient table. It needs only its own de-dup log
-- and its own run-log, both touched ONLY by the service role (the alert cron, SUPABASE_SERVICE_KEY).
-- RLS is enabled with no policies, so anon/authenticated clients get nothing; the service role bypasses
-- RLS as usual.
--
--   shift_alert_log  — one row per (currency, direction) first seen on an EAT day, for de-duplication
--                      (a currency alerts once per 4h rolling window while the shift persists, not on
--                      every 15-min cron tick). sent_at is refreshed on a re-alert.
--   shift_alert_runs — one row per runShiftAlerts() invocation (heartbeat / observability).
--
-- Research/notification only — no orders, no buy/sell signal, no profitability claim.
-- ============================================================================

-- ── De-duplication log ───────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS shift_alert_log (
  id               BIGSERIAL PRIMARY KEY,
  currency         TEXT NOT NULL,
  direction        TEXT NOT NULL CHECK (direction IN ('up','down')),
  eat_date         DATE NOT NULL,                    -- Africa/Nairobi (EAT, UTC+3) calendar day
  last_pp          NUMERIC,
  recipient_count  INTEGER NOT NULL DEFAULT 0,
  sent_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per currency+direction per EAT day; sent_at is refreshed on a same-day re-alert so the
-- rolling window restarts from the latest send (matches the BoS alert's 4h rolling reset).
CREATE UNIQUE INDEX IF NOT EXISTS shift_alert_log_unique_day
  ON shift_alert_log (currency, direction, eat_date);

CREATE INDEX IF NOT EXISTS shift_alert_log_sent_at ON shift_alert_log (sent_at DESC);

ALTER TABLE shift_alert_log ENABLE ROW LEVEL SECURITY;

-- ── Run-log (heartbeat) ────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS shift_alert_runs (
  id          BIGSERIAL PRIMARY KEY,
  ran_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  source      TEXT NOT NULL DEFAULT 'unknown',   -- 'candle-sync' | 'dedicated-cron' | 'manual'
  available   BOOLEAN NOT NULL DEFAULT TRUE,      -- was the compare view computable this run
  candidates  INTEGER NOT NULL DEFAULT 0,         -- currencies with a direction shift found
  fresh       INTEGER NOT NULL DEFAULT 0,         -- not already alerted in the rolling window
  recipients  INTEGER NOT NULL DEFAULT 0,         -- active recipients at send time
  sent        BOOLEAN NOT NULL DEFAULT FALSE,     -- email actually went out
  reason      TEXT                                -- why nothing sent, when applicable
);

CREATE INDEX IF NOT EXISTS shift_alert_runs_ran_at ON shift_alert_runs (ran_at DESC);

ALTER TABLE shift_alert_runs ENABLE ROW LEVEL SECURITY;
