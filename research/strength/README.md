# Price-Only Currency Strength (`research/strength`)

A **price-event** measure of relative currency strength for the 8 majors — a distinct system
from `research/comparison` (multiplicative, time-gridded indices) and `research/flow` (Renko /
BoS). Surfaced in the app as the **Price Strength** tab on the Inverted Flow page
(`/api/currency-strength`).

> Research / relative-strength only. **UNVALIDATED.** No execution, buy/sell signal, probability
> or profitability claim. It measures strength over recent **price events**, not a fixed time
> period, and its predictive value must not be assumed without separate validation.

## What makes it "price-only"
Elapsed time never enters a score. There are **no** daily/weekly/session resets, **no** rolling
hour/day or fixed candle-count windows, **no** velocity or time-decay, and **no** MA/ATR/volume.
Timestamps are used only to order, synchronize and select the replay moment. The same ordered
price snapshots produce identical scores regardless of the wall-clock gaps between them.

## Formulas
For each consecutive pair of synchronized snapshots, per quoted pair `A/B`:

```
r_{A/B,n} = ln( P_{A/B,n} / P_{A/B,n-1} )
```

Per currency `c` (eight-currency zero-sum 1/8 construction; a pair quoted with `c` as the quote
currency contributes with sign −1):

```
ΔI_{c,n} = (100/8) · Σ_{j≠c} sign(c,j) · r_{c/j,n}
I_{c,n}  = I_{c,n-1} + ΔI_{c,n}          (all eight indices start at 0 at E0)
```

Indices are **additive log-percentage-point** values and sum to ~0 across the basket.

### Shared price-event engine
One event clock for the whole basket. `E0` = the first complete snapshot. For each later
snapshot, with `E_m` the most recent event:

```
D_n = max_c | I_{c,n} − I_{c,E_m} |
```

If `D_n ≥ h`, record the snapshot as the next event and store all eight index values. **At most
one event per snapshot**; a large jump keeps its real overshoot (no fabricated intermediate
events, no intrabar path).

### Current strength
With `K` the reference depth and `m` the latest event number, once `m ≥ K`:

```
S_{c,n} = I_{c,n} − I_{c,E_{m−K}}        (every currency uses the SAME reference event)
S_{A/B} = S_A − S_B                       (pair score)
```

Before `E_K` exists the dashboard shows **Warming up** — no shorter reference depth is
substituted. The absolute index origin (0 at E0) cancels in every score.

## Parameters (research defaults — not validated optima)
| name | default | meaning | override |
|------|---------|---------|----------|
| `h`  | `0.10` log-pp | movement threshold for an event | `?h=`, `NFX_STRENGTH_H` (clamped 0.01–5.0) |
| `K`  | `20` events   | reference depth | `?k=`, `NFX_STRENGTH_K` (clamped 1–500) |

## Data assumptions
- Source: `backtest_candles`, `timeframe='M15'`, `complete=true`, midpoint closes only, the 28
  canonical pairs (`research/comparison/config.js`). Loaded read-only via `loadM15Parallel`.
- The `time` column is the candle **open**; a snapshot is keyed by its **close** (`open + 15m`),
  the moment the price is observed. Replay includes only snapshots whose close ≤ the selected
  moment — a still-forming candle is never used (no look-ahead).
- Snapshots require **all 28 pairs** present; incomplete times are flagged and excluded, never
  forward-filled. Non-positive/invalid prices are rejected. Gaps (weekends/closures) are reported.
- "Latest completed M15 data" — no intrabar high/low ordering is inferred from OHLC.

## Architecture
- `engine.js` — pure, deterministic engine (no DB/clock). Single source of truth for history,
  live and replay; supports resuming from a saved state and emits a checkpoint ladder.
- `checkpoint.js` — persistence **cache only** (correctness is independent of it). Resumes from the
  newest valid checkpoint ≤ the cutoff, else recomputes from the true origin.
- `api/currency-strength.js` — GET endpoint; anchors live to the latest stored close so
  replay-at-latest == live; returns the event series (chart), a recent snapshot tail (fine
  stepping), ranked currency scores, 28 pair scores, reference event, and warm-up/stale/gap state.
- `sql/039_strength_checkpoints.sql` — `strength_checkpoints` table (service-role only, RLS no-policy).

### Checkpoints & versioning (spec §9)
Identity = `(algo_version, h, k, data_version, snapshot_ms)`.
- `algo_version` = `STRENGTH_VERSION` — bump when engine numerics change; stale state is ignored.
- `h`, `k` — a different threshold/depth keys a different ladder, so events are reprocessed on change.
- `data_version` = `"<rawRowCount>@<snapshotMs>"` — the number of M15 rows (28 pairs) with candle
  close ≤ the checkpoint. On load it is recomputed with one head query; a mismatch means earlier
  rows were **added/removed** (a gap backfill or re-ingest) → the checkpoint is discarded and state
  rebuilt (implements "rebuild on correction"). **Limitation:** an *in-place* edit that keeps the
  row count is not detected cheaply — bump `STRENGTH_VERSION` or clear the table to force a rebuild.

The first request after deploy (or after a version bump) is a one-time **cold build** from the true
origin that seeds the ladder; subsequent live requests resume cheaply, and historical replays resume
from the nearest earlier rung.

## Acceptance tests (spec §10)
`tests/strength/engine.test.js` — run `node --test tests/strength/engine.test.js`. 13 pass / 0 fail.
Covers: (1) time-gap invariance · (2) unchanged-snapshot no-op · (3) no midnight/session reset ·
(4) quote-inversion + orientation equivalence · (5) zero-sum of changes & scores · (6) one shared
reference event · (7) one event per jump with overshoot kept · (8) replay == truncated run ·
(9) appending future data never changes the past · (10) close-time keying prevents look-ahead ·
(11) checkpoint-resume == full run · (12) explicit warm-up & missing-data states · plus ranking/
pair-score coherence.

Validated against **real** M15 data (offline, via `pg`): ~1340 synchronized snapshots over ~18
days → 196 events at `h=0.10`, Σ|index| ≤ 1.4e-15, Σ scores ≈ 0, coherent ranking (JPY weakest with
JPY pairs topping the spread table), cadence ≈ 11 events/day.
