-- ============================================================================
-- NervaFX — Price-Only Currency Strength: versioned engine checkpoints.
-- Run in the Supabase SQL Editor. Idempotent.
--
-- One table, touched ONLY by the service role (the /api/currency-strength endpoint using
-- SUPABASE_SERVICE_KEY). RLS is enabled with no policies, so anon/authenticated clients get
-- nothing while the service role bypasses RLS as usual — same pattern as sql/033_bos_alerts.
--
-- A checkpoint is a resumable snapshot of the deterministic strength engine's state at a
-- given M15 close ("snapshot_ms"). Resuming from a checkpoint and processing only the newer
-- M15 closes yields EXACTLY the same indices/events/scores as a full chronological run
-- (proven by tests/strength/engine.test.js #11), so checkpoints are a pure performance cache
-- and never affect correctness.
--
-- Identity = (algo_version, h, k, data_version, snapshot_ms):
--   algo_version  bumps when the engine's numerical behaviour changes (stale state is ignored)
--   h, k          the movement threshold / reference depth the state was built with — changing
--                 either keys a DIFFERENT checkpoint line, so events are reprocessed on change
--   data_version  a fingerprint of the ingested prefix (row count @ latest close). If the live
--                 fingerprint for a prefix differs from a stored checkpoint's, earlier prices
--                 were corrected/re-ingested → that checkpoint is discarded and state rebuilt.
--
-- Research / relative-strength only — no orders, no buy/sell signal, no profitability claim.
-- ============================================================================

CREATE TABLE IF NOT EXISTS strength_checkpoints (
  id            BIGSERIAL PRIMARY KEY,
  algo_version  TEXT NOT NULL,                 -- engine version the state belongs to
  h             NUMERIC NOT NULL,              -- movement threshold (log-pp)
  k             INTEGER NOT NULL,              -- reference depth (price events)
  data_version  TEXT NOT NULL,                 -- ingested-prefix fingerprint (correction detector)
  snapshot_ms   BIGINT NOT NULL,              -- close time (ms) of the last snapshot folded in
  snapshot_iso  TIMESTAMPTZ NOT NULL,          -- same, human-readable
  n_snapshots   INTEGER NOT NULL,              -- synchronized snapshots processed so far
  event_count   INTEGER NOT NULL,              -- latest price-event number (m)
  state         JSONB NOT NULL,                -- { lastPrices, indices, events(tail), m, nSnapshots, firstMs, lastMs }
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One checkpoint per (algo, params, snapshot). A re-write of the same tip simply conflicts
-- and is upserted by the endpoint.
CREATE UNIQUE INDEX IF NOT EXISTS strength_checkpoints_identity
  ON strength_checkpoints (algo_version, h, k, snapshot_ms);

-- Fast "latest checkpoint at or before a cutoff for these params" lookups (replay & live).
CREATE INDEX IF NOT EXISTS strength_checkpoints_latest
  ON strength_checkpoints (algo_version, h, k, snapshot_ms DESC);

ALTER TABLE strength_checkpoints ENABLE ROW LEVEL SECURITY;
