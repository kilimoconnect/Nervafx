'use strict';

/**
 * Price-Only Currency Strength — checkpoint persistence (performance cache, NOT correctness).
 *
 * The engine (engine.js) is the single source of truth: resuming from a saved state and
 * processing only the newer M15 closes yields EXACTLY the same result as a full chronological
 * run (tests/strength/engine.test.js #11). Checkpoints just let us avoid reprocessing 18
 * months of M15 on every request. If no valid checkpoint exists, we recompute from the true
 * origin — always correct, just slower (a one-time cold build that seeds the ladder).
 *
 * Correction detection: each checkpoint stores data_version = "<rawRowCount>@<snapshotMs>",
 * the number of M15 rows (across the 28 pairs) whose candle CLOSE is ≤ snapshotMs. On load we
 * recompute that count with one head query; a mismatch means earlier rows were added/removed
 * (a gap backfill or re-ingest), so the checkpoint is discarded and state rebuilt. (In-place
 * price edits that keep the row count are not detected cheaply; bump STRENGTH_VERSION or clear
 * the table to force a full rebuild in that rare case — documented in research/strength/README.)
 */

const { loadM15Parallel } = require('../comparison/dbload');
const { buildSnapshots, truncate, process: runEngine } = require('./engine');
const { STRENGTH_VERSION, PAIRS, M15_MS } = require('./config');

const TABLE = 'strength_checkpoints';
const iso = (ms) => new Date(ms).toISOString();
const DEFAULT_STRIDE = 500;       // a ladder rung every ~500 synchronized snapshots (≈ a trading week)
const CANDIDATES = 6;             // how many recent checkpoints to try validating before a cold rebuild

/** In-memory tally of candles whose CLOSE (openMs + M15) ≤ ms, across the loaded pairs. */
function countRowsCloseLE(candlesByPair, ms) {
  const cutOpen = ms - M15_MS;
  let n = 0;
  for (const p of PAIRS) { const cs = candlesByPair[p] || []; for (const c of cs) { const o = (c.openMs != null ? c.openMs : Date.parse(c.time)); if (o <= cutOpen) n++; } }
  return n;
}

/** One head count query: M15 rows (28 pairs) with candle close ≤ throughCloseMs. null on error. */
async function dbRowCount(sb, throughCloseMs) {
  try {
    const { count, error } = await sb.from('backtest_candles')
      .select('*', { count: 'exact', head: true })
      .eq('timeframe', 'M15').in('instrument', PAIRS)
      .lte('time', iso(throughCloseMs - M15_MS));
    if (error) return null;
    return count == null ? null : count;
  } catch (_) { return null; }
}

const parseCount = (dataVersion) => { const n = parseInt(String(dataVersion || '').split('@')[0], 10); return isFinite(n) ? n : null; };

/**
 * Newest checkpoint with snapshot_ms ≤ (cutoff − minHistoryMs) whose stored row count still matches
 * the DB. minHistoryMs (default 0) forces the resume point far enough back that the replayed snapshot
 * history spans at least that many ms — needed by callers that reconstruct values N hours back (the
 * Gap Δ1h–Δ4h columns and the 36-hour Gap-Evolution chart). 0 ⇒ newest checkpoint at/ before cutoff.
 */
async function loadLatestValid(sb, { h, K, cutoffMs, minHistoryMs = 0 }) {
  let rows = null;
  try {
    const { data, error } = await sb.from(TABLE).select('snapshot_ms,data_version,state')
      .eq('algo_version', STRENGTH_VERSION).eq('h', h).eq('k', K)
      .lte('snapshot_ms', cutoffMs - (minHistoryMs || 0))
      .order('snapshot_ms', { ascending: false }).limit(CANDIDATES);
    if (error) return null;
    rows = data || [];
  } catch (_) { return null; }
  for (const r of rows) {
    const stored = parseCount(r.data_version);
    const live = await dbRowCount(sb, Number(r.snapshot_ms));
    if (stored != null && live != null && stored === live) return { snapshotMs: Number(r.snapshot_ms), state: r.state };
  }
  return null;
}

/** Upsert checkpoint rows (best-effort; any failure is swallowed). */
async function persist(sb, { h, K }, items) {
  const rows = items.map((it) => ({
    algo_version: STRENGTH_VERSION, h, k: K,
    data_version: `${it.rowCount}@${it.snapshotMs}`,
    snapshot_ms: it.snapshotMs, snapshot_iso: iso(it.snapshotMs),
    n_snapshots: it.state.nSnapshots, event_count: it.state.m,
    state: it.state,
  }));
  if (!rows.length) return;
  try { await sb.from(TABLE).upsert(rows, { onConflict: 'algo_version,h,k,snapshot_ms', ignoreDuplicates: false }); } catch (_) { /* cache-only */ }
}

/**
 * Resume (or cold-build) the engine up to a causal cutoff, persisting an updated checkpoint
 * ladder. Returns { res, built, loadedFromCheckpoint }. `res` is the engine output; `built`
 * carries gap/coverage info over the loaded window.
 */
async function resumeToCutoff(sb, { h, K, cutoffMs, stride = DEFAULT_STRIDE, minHistoryMs = 0 }) {
  const latest = await loadLatestValid(sb, { h, K, cutoffMs, minHistoryMs });
  // Load only the candles the engine still needs: after a checkpoint (open ≥ its snapshot ms,
  // so close > it), or the whole prefix on a cold build. Upper bound at the cutoff.
  const fromIso = latest ? iso(latest.snapshotMs) : undefined;
  const candlesByPair = await loadM15Parallel(sb, PAIRS, { fromIso, toIso: iso(cutoffMs) }, 8);
  const built = buildSnapshots(candlesByPair);
  const snaps = truncate(built.snapshots, cutoffMs);
  // Keep a generous event tail in each checkpoint so a resumed run still has enough recent
  // events to draw the strength chart (not just the K+ needed for correctness).
  const keepEvents = Math.max(600, K + 64);
  const res = runEngine(snaps, { h, K, resumeState: latest ? latest.state : null, checkpointStride: stride, keepEvents });

  // Row-count base for data_version: rows with close ≤ the parent checkpoint (0 on cold build).
  const base = latest ? (await dbRowCount(sb, latest.snapshotMs)) : 0;
  const baseCount = base == null ? 0 : base;
  // Persist ONLY the stride rungs (deterministic snapshot_ms at fixed boundaries) — never the
  // live tip. Writing the exact tip would (a) grow the table one row per distinct latest-close,
  // and (b) make the next request resume from a checkpoint equal to the cutoff, i.e. with zero
  // new candles to replay and so an empty chart tail. Resuming from the newest rung instead
  // always replays a real window (≤ stride snapshots), giving a rich, causal tail.
  const toPersist = [];
  for (const cp of (res.checkpoints || [])) toPersist.push({ snapshotMs: cp.snapshotMs, state: cp.state, rowCount: baseCount + countRowsCloseLE(candlesByPair, cp.snapshotMs) });
  // AWAIT the cache write — on serverless the function can be frozen the moment the response is
  // sent, so a fire-and-forget upsert may never land. persist() is internally best-effort (it
  // swallows its own errors), so awaiting never fails the request but guarantees the ladder is
  // saved before we return — avoiding repeated full cold builds under concurrent first-hits.
  await persist(sb, { h, K }, toPersist);

  return { res, built, loadedFromCheckpoint: !!latest };
}

module.exports = { resumeToCutoff, loadLatestValid, countRowsCloseLE, dbRowCount, DEFAULT_STRIDE };
