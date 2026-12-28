-- ============================================================================
-- NervaFX — Price-Strength alert: switch from the #1 pair to the TOP-3 set. Run in the Supabase SQL
-- Editor. Idempotent.
--
-- The alert (sql/040) now keys on the SET of the top-3 Price-Strength pairs (like the Pair-Performance
-- top-3 alert) instead of the single #1 pair. It fires when the top-3 SET changes, or when ANY of the
-- top-3 pairs makes a new maximum in favourable pips since it entered the top-3. Per-pair tracking
-- (entry price/time + peak favPips for each tracked pair) lives in the existing `snapshot` JSONB; the
-- ordered top-3 set is stored in the new `top_pairs` column. The old single-pair columns (top1,
-- entry_price, entry_utc, max_fav_pips, dir) are left in place but unused. A state row without
-- top_pairs is treated as a first run by the code, so it re-seeds a top-3 baseline silently (no email).
--
-- Research/notification only — no orders, no buy/sell signal, no profitability claim.
-- ============================================================================

ALTER TABLE flow_strength_top_state  ADD COLUMN IF NOT EXISTS top_pairs JSONB;  -- ordered top-3 set last emailed
ALTER TABLE flow_strength_alert_runs ADD COLUMN IF NOT EXISTS top_pairs JSONB;  -- top-3 observed on this run
