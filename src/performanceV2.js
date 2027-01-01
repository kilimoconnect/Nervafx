'use strict';

/**
 * NervaFX — Performance V2 assembly (Part C glue). RESEARCH / UNVALIDATED.
 *
 * Turns the existing causal building blocks into the inputs the two V2 engines need, then runs them:
 *   • the Market Imbalance engine (src/marketImbalance.js), and
 *   • the Pair Performance V2 score (src/pairPerformanceScore.js) for each qualified pair.
 *
 * Pure: every input is injected (the strength event series + per-pair price-derived arrays the caller
 * already computes with the existing helpers). No DB, no clock → fully unit-testable and reproducible.
 * The thin api/performance-v2.js endpoint only loads data and calls this.
 *
 * Normalization is causal throughout: for the "now" event, priors are the STRICTLY-EARLIER events only.
 * Observed pair direction (for breadth) is the pair's OWN raw-price lean (supplied by the caller) — never
 * the index difference — so breadth is not circular (spec §7).
 */

const { computeMarketImbalance, RELATIONS, DEFAULTS: MI_DEFAULTS } = require('./marketImbalance');
const { computePairPerformanceScore, comparePPS } = require('./pairPerformanceScore');
const { directionRunStart } = require('../research/strength/structure');
const { CURRENCIES: CCYS } = require('../research/strength/config');

const sgnT = (x, t) => (x > t ? 1 : (x < -t ? -1 : 0));

/** Rolling-K current-strength vector series over events[K..L]: [{ n, ms, vec:{ccy} }]. */
function ccyStrengthSeries(events, K) {
  const out = [];
  for (let i = K; i < events.length; i++) {
    const cur = events[i].idx, ref = events[i - K].idx; const vec = {};
    for (const c of CCYS) vec[c] = cur[c] - ref[c];
    out.push({ n: events[i].n, ms: events[i].ms, vec });
  }
  return out;
}

/** Favourable/opposing brick counts, current signed run, and prior favourable-run lengths. */
function brickStats(bricks, dir) {
  const n = bricks ? bricks.length : 0;
  if (!n) return { favBricks: 0, oppBricks: 0, curSeq: 0, favRuns: [] };
  let fav = 0, opp = 0;
  for (const b of bricks) { if (b * dir > 0) fav++; else if (b * dir < 0) opp++; }
  // current consecutive run (signed: + favourable length, − opposing length)
  const lastFav = bricks[n - 1] * dir > 0;
  let run = 0;
  for (let i = n - 1; i >= 0; i--) { if ((bricks[i] * dir > 0) === lastFav) run++; else break; }
  const curSeq = lastFav ? run : -run;
  // completed favourable-run lengths (history for sequence normalization)
  const favRuns = []; let i = 0;
  while (i < n) { const f = bricks[i] * dir > 0; let j = i; while (j < n && (bricks[j] * dir > 0) === f) j++; if (f) favRuns.push(j - i); i = j; }
  return { favBricks: fav, oppBricks: opp, curSeq, favRuns };
}

/**
 * Recovery/continuation from an episode price path (closes), in the trade direction. Tracks the MOST
 * RECENT drawdown (a dip below a running favourable peak) and does NOT forget it when a new high follows,
 * so "recovered past the prior peak" is detectable: recoveredPct = how much of that drawdown is recovered
 * (0..1), newProgress = current favourable excursion ≥ the pre-drawdown peak.
 */
function recoveryOf(closes, dir, eps = 0) {
  const n = closes ? closes.length : 0;
  if (n < 3) return { hadPullback: false };
  const fav = (p) => dir * (p - closes[0]);
  let runPeak = fav(closes[0]), minSince = runPeak;
  let ddPeak = null, ddTrough = null;
  for (let i = 1; i < n; i++) {
    const f = fav(closes[i]);
    if (f > runPeak) { runPeak = f; minSince = f; }                 // new running peak (reset the dip tracker)
    else if (f < minSince) { minSince = f; ddPeak = runPeak; ddTrough = minSince; }   // a dip = a drawdown
  }
  const cur = fav(closes[n - 1]);
  if (ddPeak == null || (ddPeak - ddTrough) <= eps) return { hadPullback: false, cur };
  return {
    hadPullback: true,
    recoveredPct: Math.max(0, Math.min(1, (cur - ddTrough) / (ddPeak - ddTrough))),
    newProgress: cur >= ddPeak - 1e-12,
    peak: ddPeak, trough: ddTrough, cur,
  };
}

/** Independent breadth (%) for a currency over its OTHER 6 relationships (excluding `excludePair`). */
function independentBreadth6(ccy, excludePair, vec, observedPairDir, t) {
  const pressure = sgnT(vec[ccy], t);
  if (pressure === 0) return null;                 // neutral pressure → breadth undefined (drops, provisional)
  let conf = 0, total = 0;
  for (const rel of RELATIONS[ccy]) {
    if (rel.pair === excludePair) continue;
    total++;
    const od = observedPairDir && observedPairDir[rel.pair] != null ? Math.sign(observedPairDir[rel.pair]) : 0;
    const ccySide = od === 0 ? 0 : (rel.side > 0 ? od : -od);
    if (ccySide === 0) continue;
    if (ccySide === pressure) conf++;
  }
  return total ? (conf / total) * 100 : null;
}

const sortedAbs = (arr) => arr.map((x) => Math.abs(x)).sort((a, b) => a - b);
const findByMs = (series, ms) => { for (let i = 0; i < series.length; i++) if (series[i].ms === ms) return i; return -1; };

/**
 * assemblePair — build the PPS inputs for one qualified pair and score it.
 *   ctx: { events, K, series, vecNow, observedPairDir, breadthThreshold }
 *   pd:  { pair, dir, triggerMs, legAnchorMs, closes:[{ms,close}], pip,
 *          h4RawTrigger, h4RawLeg, bricks:[+1|-1] }   (price-derived bits the caller already has)
 */
function assemblePair(ctx, pd, config) {
  const { events, K, series, vecNow, observedPairDir, breadthThreshold } = ctx;
  const dir = pd.dir >= 0 ? 1 : -1;
  const [base, quote] = pd.pair.split('_');

  // Signed directional gap series over the event history (dir applied).
  const signedGap = series.map((s) => dir * (s.vec[base] - s.vec[quote]));
  const last = signedGap.length - 1;
  const gapNow = signedGap[last];
  const priorAbsGap = sortedAbs(signedGap.slice(0, last));
  const priorBaseFav = sortedAbs(series.slice(0, last).map((s) => dir * s.vec[base]));
  const priorQuoteFav = sortedAbs(series.slice(0, last).map((s) => -dir * s.vec[quote]));
  const gapPrevEvent = last >= 1 ? signedGap[last - 1] : null;

  // Structural gap anchor = the pair's current directional-run start (confirmed sign run on the gap).
  const run = directionRunStart(events, K, base, quote);
  let gapAnchor = null;
  if (run && run.startMs != null) { const ai = findByMs(series, run.startMs); if (ai >= 0) gapAnchor = signedGap[ai]; }
  // Normalization scale for gap expansion = historical immediate |Δ signed gap|.
  const gapDeltas = []; for (let i = 1; i <= last; i++) gapDeltas.push(signedGap[i] - signedGap[i - 1]);
  const priorAbsGapExp = sortedAbs(gapDeltas.slice(0, Math.max(0, gapDeltas.length - 1)));

  // Price paths (the pair's own closes) since trigger and within the current structural leg.
  const legAnchorMs = pd.legAnchorMs != null ? pd.legAnchorMs : pd.triggerMs;
  const pathBetween = (fromMs) => (pd.closes || []).filter((c) => c.ms >= fromMs && c.ms <= (ctx.cutoffMs ?? Infinity)).map((c) => c.close);
  const triggerPath = pathBetween(pd.triggerMs);
  const legPath = pathBetween(legAnchorMs);

  const bs = brickStats(pd.bricks, dir);
  const recovery = recoveryOf(legPath, dir);

  const baseBreadth6 = independentBreadth6(base, pd.pair, vecNow, observedPairDir, breadthThreshold);
  const quoteBreadth6 = independentBreadth6(quote, pd.pair, vecNow, observedPairDir, breadthThreshold);

  return computePairPerformanceScore({
    pair: pd.pair, dir, pip: pd.pip,
    sBase: vecNow[base], sQuote: vecNow[quote], gapNow,
    priorAbsGap, priorBaseFav, priorQuoteFav,
    baseBreadth6, quoteBreadth6,
    triggerPath, legPath,
    h4RawTrigger: pd.h4RawTrigger, h4RawLeg: pd.h4RawLeg,
    favBricks: bs.favBricks, oppBricks: bs.oppBricks, curSeq: bs.curSeq, priorFavSeq: bs.favRuns,
    recovery,
    gapPrevEvent, gapAnchor, priorAbsGapExp,
  }, config);
}

/**
 * computePerformanceV2 — the whole research layer at one cutoff.
 *   input: {
 *     events, K, cutoffMs,
 *     observedPairDir: { PAIR: +1|−1|0 }        // pair's OWN raw-price lean
 *     qualified: [ pairData … ]                  // see assemblePair pd
 *     marketConfig, pairConfig
 *   }
 * Returns { market, pairs:[…ranked], asOfMs, sampleEvents }.
 */
function computePerformanceV2(input = {}) {
  const { events, K, observedPairDir = {}, qualified = [], marketConfig, pairConfig } = input;
  if (!Array.isArray(events) || events.length === 0 || !(K >= 1)) {
    return { available: false, reason: 'no_events', market: null, pairs: [] };
  }
  const series = ccyStrengthSeries(events, K);
  if (!series.length) return { available: false, reason: 'warmup', market: null, pairs: [] };
  const vecNow = series[series.length - 1].vec;
  const breadthThreshold = (marketConfig && marketConfig.minGapThreshold != null) ? marketConfig.minGapThreshold : MI_DEFAULTS.minGapThreshold;

  const market = computeMarketImbalance({ events, K, observedPairDir, config: marketConfig });

  const ctx = { events, K, series, vecNow, observedPairDir, breadthThreshold, cutoffMs: input.cutoffMs };
  const pairs = qualified.map((pd) => {
    const r = assemblePair(ctx, pd, pairConfig);
    // attach the independent market context (spec §22) — do NOT fold it into the PPS.
    r.marketContext = { mis: market.mis, regime: market.regime, intensity: market.intensity };
    return r;
  });
  pairs.sort(comparePPS);

  return {
    available: true, asOfMs: events[events.length - 1].ms, sampleEvents: series.length,
    market, pairs,
  };
}

module.exports = {
  computePerformanceV2, assemblePair,
  ccyStrengthSeries, brickStats, recoveryOf, independentBreadth6,
};
