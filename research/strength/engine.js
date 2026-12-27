'use strict';

/**
 * Price-Only Currency Strength — deterministic engine (the single source of truth for
 * history, live and replay). Pure: no DB, no clock, no I/O. See config.js for the math.
 *
 * Determinism / invariance guarantees (exercised by tests/strength/engine.test.js):
 *  - Scores depend ONLY on the ordered sequence of price snapshots, never on the wall-clock
 *    gaps between them. Timestamps are carried for labelling/replay, never used in a formula.
 *  - Repeated snapshots with unchanged prices add zero return → no event, no score change.
 *  - No calendar/session resets. No rolling windows. No velocity/decay/MA/ATR/volume.
 *  - A single price jump records at most ONE event (the real overshoot is kept; no fabricated
 *    intermediate events or intrabar path).
 *  - Resuming from a saved state equals an uninterrupted run (checkpoint correctness).
 */

const { CURRENCIES, PAIRS, legsFor, INDEX_SCALE, M15_MS } = require('./config');

// Pre-compute the 7 oriented legs per currency once (stable for the fixed basket).
const LEGS = {};
for (const c of CURRENCIES) LEGS[c] = legsFor(c);

const zeroIdx = () => { const o = {}; for (const c of CURRENCIES) o[c] = 0; return o; };
const cloneIdx = (src) => { const o = {}; for (const c of CURRENCIES) o[c] = +src[c] || 0; return o; };

/**
 * Per-step currency index deltas from the previous→current pair prices.
 *   ΔI_c = (100/8) · Σ_{legs} sign · ln(P_now / P_prev)
 * `legsByCcy` is injectable only so a test can prove quote-inversion + orientation-flip
 * equivalence; production always uses the canonical LEGS.
 */
function currencyDeltas(prev, now, legsByCcy = LEGS) {
  const out = {};
  // Log return per pair, computed once per pair actually referenced by the legs in use
  // (so a test can inject an inverted quote/pair that is outside the canonical PAIRS list).
  const r = {};
  for (const c of CURRENCIES) for (const leg of legsByCcy[c]) { if (r[leg.pair] === undefined) r[leg.pair] = Math.log(now[leg.pair] / prev[leg.pair]); }
  for (const c of CURRENCIES) {
    let s = 0;
    for (const leg of legsByCcy[c]) s += leg.sign * r[leg.pair];
    out[c] = INDEX_SCALE * s;
  }
  return out;
}

/**
 * Build the synchronized, validated snapshot series from raw per-pair M15 candles.
 * Each candle is keyed by its CLOSE time (openMs + M15_MS) — the moment the price is
 * actually observed. Only close times present for ALL 28 pairs become snapshots; the rest
 * are flagged incomplete and excluded (never forward-filled). Non-positive/invalid prices
 * are rejected. Returns snapshots ascending with gap reporting.
 *
 *   candlesByPair: { PAIR: [{ openMs, close }, ...] }  (ascending; completed candles only)
 */
function buildSnapshots(candlesByPair) {
  const byTime = new Map();          // closeMs → { pair: close }
  let dupConflicts = 0, rejected = 0;
  for (const p of PAIRS) {
    const cs = candlesByPair[p] || [];
    for (const c of cs) {
      const openMs = (c.openMs != null ? c.openMs : Date.parse(c.time));
      if (!isFinite(openMs)) { rejected++; continue; }
      const closeMs = openMs + M15_MS;
      const px = +c.close;
      if (!isFinite(px) || px <= 0) { rejected++; continue; }   // reject invalid / non-positive
      let m = byTime.get(closeMs);
      if (!m) { m = {}; byTime.set(closeMs, m); }
      if (m[p] != null) { if (m[p] !== px) dupConflicts++; continue; }  // keep first; flag conflicts
      m[p] = px;
    }
  }
  const snapshots = [];
  let incomplete = 0;
  const times = Array.from(byTime.keys()).sort((a, b) => a - b);
  for (const t of times) {
    const m = byTime.get(t);
    let full = true;
    for (const p of PAIRS) { if (m[p] == null) { full = false; break; } }
    if (!full) { incomplete++; continue; }
    snapshots.push({ ms: t, prices: m });
  }
  // gaps: spacing between consecutive SYNCHRONIZED snapshots longer than one M15 interval.
  const gaps = [];
  for (let i = 1; i < snapshots.length; i++) {
    const d = snapshots[i].ms - snapshots[i - 1].ms;
    if (d > M15_MS) gaps.push({ fromMs: snapshots[i - 1].ms, toMs: snapshots[i].ms, ms: d, missing: Math.round(d / M15_MS) - 1 });
  }
  return {
    snapshots, gaps,
    nSnapshots: snapshots.length, nIncomplete: incomplete, nRejected: rejected, nDupConflicts: dupConflicts,
    firstMs: snapshots.length ? snapshots[0].ms : null,
    lastMs: snapshots.length ? snapshots[snapshots.length - 1].ms : null,
  };
}

/** Keep only snapshots observed at or before a cutoff (close ≤ cutoff — no look-ahead). */
function truncate(snapshots, cutoffMs) {
  if (cutoffMs == null) return snapshots;
  const out = [];
  for (const s of snapshots) { if (s.ms <= cutoffMs) out.push(s); else break; }
  return out;
}

/** The event with absolute number `n` within a (possibly tail-only) contiguous events array. */
function eventByNumber(events, n) {
  if (!events.length) return null;
  const idx = n - events[0].n;
  return (idx >= 0 && idx < events.length) ? events[idx] : null;
}

/**
 * Process an ordered snapshot series into indices, shared price-events and scores.
 *
 *  opts.h          movement threshold (log-pp)         — required
 *  opts.K          reference depth (price events)      — required
 *  opts.resumeState  optional saved state to continue from (checkpoint resume)
 *  opts.legsByCcy  test-only orientation override
 *  opts.keepEvents how many trailing events to keep in finalState (default K+64)
 *
 * Returns { history, events, m, scoresNow, referenceEvent, warmup, finalState } where
 * history[i] = { ms, idx:{ccy}, eventNo } is the running index after snapshot i (eventNo =
 * number of the latest event recorded by then). finalState is the resumable checkpoint.
 */
function process(snapshots, opts) {
  const h = opts.h, K = opts.K;
  const legsByCcy = opts.legsByCcy || LEGS;
  const rs = opts.resumeState || null;

  let indices = rs ? cloneIdx(rs.indices) : zeroIdx();
  let lastPrices = rs && rs.lastPrices ? rs.lastPrices : null;
  const events = rs && rs.events ? rs.events.map((e) => ({ n: e.n, ms: e.ms, idx: cloneIdx(e.idx) })) : [];
  let m = rs ? rs.m : -1;                 // latest event number (-1 = none yet)
  let nSnap = rs ? rs.nSnapshots : 0;     // snapshots folded in so far (across resumes)
  let firstMs = rs ? rs.firstMs : null;
  // Anchor the event comparison on the latest recorded event's index vector.
  let anchorIdx = events.length ? events[events.length - 1].idx : (rs ? cloneIdx(rs.indices) : zeroIdx());

  const history = [];
  const keep = Math.max(opts.keepEvents || (K + 64), K + 1);
  const stride = opts.checkpointStride || 0;   // emit a resumable ladder checkpoint every N snapshots
  const checkpoints = [];

  const recordEvent = (ms) => { m += 1; const idx = cloneIdx(indices); events.push({ n: m, ms, idx }); anchorIdx = idx; };
  // A resumable state as of the current cursor (last snapshot folded in has close = atMs).
  const makeState = (atMs) => ({
    lastPrices, indices: cloneIdx(indices),
    events: events.slice(Math.max(0, events.length - keep)).map((e) => ({ n: e.n, ms: e.ms, idx: cloneIdx(e.idx) })),
    m, nSnapshots: nSnap, firstMs, lastMs: atMs,
  });

  // On resume, seed the series with the checkpoint's own last snapshot so the returned history
  // (and the chart/tail built from it) is never empty when few or no new snapshots follow.
  if (rs && rs.lastPrices != null && rs.lastMs != null) history.push({ ms: rs.lastMs, idx: cloneIdx(indices), eventNo: m });

  for (let i = 0; i < snapshots.length; i++) {
    const s = snapshots[i];
    if (lastPrices == null) {
      // First snapshot ever (fresh run): E0, all indices as initialized (0 fresh).
      lastPrices = s.prices;
      if (firstMs == null) firstMs = s.ms;
      if (m < 0) recordEvent(s.ms);       // E0
    } else {
      const d = currencyDeltas(lastPrices, s.prices, legsByCcy);
      for (const c of CURRENCIES) indices[c] += d[c];
      lastPrices = s.prices;
      // D_n = max_c |I_c − I_c(anchor)| ; one event max per snapshot, overshoot retained.
      let dmax = 0;
      for (const c of CURRENCIES) { const a = Math.abs(indices[c] - anchorIdx[c]); if (a > dmax) dmax = a; }
      if (dmax >= h) recordEvent(s.ms);
    }
    nSnap += 1;
    history.push({ ms: s.ms, idx: cloneIdx(indices), eventNo: m });
    if (stride && nSnap % stride === 0 && i < snapshots.length - 1) checkpoints.push({ snapshotMs: s.ms, state: makeState(s.ms) });
  }

  // Current scores: reference the event K back (shared by every currency). Warm up until EK exists.
  let scoresNow = null, referenceEvent = null;
  const warmup = m < K;
  if (!warmup) {
    const ref = eventByNumber(events, m - K);
    if (ref) {
      scoresNow = {}; for (const c of CURRENCIES) scoresNow[c] = indices[c] - ref.idx[c];
      referenceEvent = { n: ref.n, ms: ref.ms };
    }
  }

  const lastMs = snapshots.length ? snapshots[snapshots.length - 1].ms : (rs ? rs.lastMs : null);
  const finalState = makeState(lastMs);

  return { history, events, m, scoresNow, referenceEvent, warmup, firstMs, lastMs, finalState, checkpoints };
}

/** Ranked currency strengths (desc by signed score) from a scores map. */
function rankCurrencies(scores) {
  if (!scores) return [];
  return CURRENCIES.map((c) => ({ ccy: c, score: scores[c] })).sort((a, b) => b.score - a.score);
}

/** Pair score S_{A/B} = S_A − S_B for every one of the 28 pairs. */
function pairScores(scores) {
  if (!scores) return [];
  return PAIRS.map((p) => { const [a, b] = p.split('_'); return { pair: p, base: a, quote: b, score: scores[a] - scores[b] }; });
}

/**
 * Ranked scores AT a given event number, reconstructed purely from an events array — lets
 * the client animate playback across events with no recomputation and no look-ahead
 * (event m references event m−K, both already in the array). Returns null during warm-up.
 */
function scoresAtEvent(events, m, K) {
  if (m < K) return null;
  const cur = eventByNumber(events, m), ref = eventByNumber(events, m - K);
  if (!cur || !ref) return null;
  const scores = {}; for (const c of CURRENCIES) scores[c] = cur.idx[c] - ref.idx[c];
  return scores;
}

module.exports = {
  buildSnapshots, truncate, process, currencyDeltas,
  rankCurrencies, pairScores, scoresAtEvent, eventByNumber,
  CURRENCIES, PAIRS, M15_MS, LEGS,
};
