'use strict';

/**
 * NervaFX — Market Imbalance Engine (Part A of the V2 amendment). RESEARCH / UNVALIDATED.
 *
 * Evaluates the WHOLE forex market (all 8 currencies / 28 pairs) from the shared PRICE-EVENT
 * layer that already exists in research/strength/* — NOT from elapsed-time windows. It is a pure
 * function: no DB, no clock, no I/O. Determinism and replay come for free because every input is
 * the causal event series the strength engine produced up to a cutoff.
 *
 * CANONICAL "current strength" (decision, spec §5): the rolling-K reference the Price-Strength board
 * already uses — S_c at event i = I_c(i) − I_c(i−K), shared across all 8 currencies. Because the
 * reference event is the SAME for every currency, the 8-vector is inherently zero-sum and there is no
 * per-currency anchor drift or reset artifact (the §5 recentering concern does not arise).
 *
 * NORMALIZATION (decision, spec §33): causal percentiles computed from the event series already
 * replayed inside the loaded window — every "now" value is ranked only against events STRICTLY BEFORE
 * it. No persisted state, reproducible at any asOf. A component returns an explicit insufficient-history
 * status when fewer than `minSamples` prior observations exist (never silently 0 / 50 / 100).
 *
 * Components (each 0..100 unless noted): dispersion, breadth, expansion, efficiency, concentration,
 * plus the composite Market Imbalance Score (MIS) and the regime matrix.
 *
 * NO execution, buy/sell signal, probability or profitability claim.
 */

const { CURRENCIES, PAIRS } = require('../research/strength/config');

const MIE_VERSION = 'mie-0.1.0';

// ── Versioned research defaults (NOT validated optima; every one is configurable) ──────────────────
const DEFAULTS = {
  version: MIE_VERSION,
  minSamples: 30,          // min prior events for a percentile normalization, else insufficient_history
  minGapThreshold: 0.02,   // pp — min |S_base − S_quote| for a directional EXPECTATION (else neutral)
  minTravel: 1e-6,         // min total vector path for an efficiency score, else unavailable
  reversalFrac: 0.33,      // fraction of the causal D IQR that confirms a dispersion reversal (anchor)
  hysteresis: { expanding: 55, contracting: 45 },          // expansion-score bands → regime direction
  intensity: { moderate: 25, high: 50, extreme: 75 },      // normalized-dispersion bands → intensity
  concentration: { concentrated: 0.30, moderate: 0.20 },   // HHI bands
  weights: { dispersion: 0.35, breadth: 0.25, expansion: 0.25, efficiency: 0.15 },
};

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const sgnT = (x, t) => (x > t ? 1 : (x < -t ? -1 : 0));   // sign with a neutral threshold

// Pairs that contain each currency, with the currency's side (+1 base / −1 quote) — the 7 relationships.
const RELATIONS = {};
for (const c of CURRENCIES) RELATIONS[c] = [];
for (const p of PAIRS) {
  const [b, q] = p.split('_');
  RELATIONS[b].push({ pair: p, side: +1, other: q });
  RELATIONS[q].push({ pair: p, side: -1, other: b });
}

/** Current-strength vector at event index i (rolling-K). Returns null when i−K < 0. */
function strengthVecAt(events, i, K) {
  if (i - K < 0) return null;
  const cur = events[i].idx, ref = events[i - K].idx;
  const v = {};
  for (const c of CURRENCIES) v[c] = cur[c] - ref[c];
  return v;
}

/** Euclidean distance between two 8-ccy vectors. */
function vecDist(a, b) {
  let s = 0;
  for (const c of CURRENCIES) { const d = a[c] - b[c]; s += d * d; }
  return Math.sqrt(s);
}

/** Market dispersion D = sqrt( Σ Sᵢ² / 8 ) and the raw max−min spread. */
function dispersionOf(vec) {
  let ss = 0, mn = Infinity, mx = -Infinity, mnC = null, mxC = null;
  for (const c of CURRENCIES) {
    const s = vec[c]; ss += s * s;
    if (s < mn) { mn = s; mnC = c; }
    if (s > mx) { mx = s; mxC = c; }
  }
  return { D: Math.sqrt(ss / CURRENCIES.length), spread: mx - mn, strongest: mxC, weakest: mnC, max: mx, min: mn };
}

/**
 * Causal percentile of `value` against `priorSorted` (ascending, STRICTLY-before observations),
 * as 0..100. Uses the share of prior samples ≤ value. Returns null if fewer than minSamples priors.
 */
function percentile(value, priorSorted, minSamples) {
  const n = priorSorted.length;
  if (n < minSamples) return null;
  let lo = 0, hi = n;                       // count of priors ≤ value (upper bound via binary search)
  while (lo < hi) { const mid = (lo + hi) >> 1; if (priorSorted[mid] <= value) lo = mid + 1; else hi = mid; }
  return clamp((lo / n) * 100, 0, 100);
}

/** Insert into an ascending array (kept sorted) — small per-step cost for the causal expanding sample. */
function sortedInsert(arr, v) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] <= v) lo = mid + 1; else hi = mid; }
  arr.splice(lo, 0, v);
}

const quantile = (sorted, q) => {
  if (!sorted.length) return 0;
  const idx = clamp(Math.round(q * (sorted.length - 1)), 0, sorted.length - 1);
  return sorted[idx];
};

/**
 * Walk the dispersion series D[] (one value per valid event, oldest→newest) and return, for EACH
 * position, the active structural anchor index (by confirmed reversal) and the episode high. The
 * reversal amount is reversalFrac × IQR of the causal D seen so far (robust, self-scaling). An episode
 * is a monotone-ish run of D; it ends when D retraces from its running extreme by ≥ the reversal amount,
 * which re-anchors at that extreme and flips direction. Purely causal (uses only D[0..i]).
 */
function anchorSeries(D, reversalFrac) {
  const out = new Array(D.length);
  if (!D.length) return out;
  const causalSorted = [];
  let dir = 0;                 // +1 expanding, −1 contracting, 0 undecided
  let anchorIdx = 0;           // start of the current episode
  let extVal = D[0], extIdx = 0;   // running extreme of the current episode
  for (let i = 0; i < D.length; i++) {
    sortedInsert(causalSorted, D[i]);
    const iqr = quantile(causalSorted, 0.75) - quantile(causalSorted, 0.25);
    const revAmt = Math.max(1e-12, reversalFrac * iqr);
    const d = D[i];
    if (dir >= 0 && d >= extVal) { extVal = d; extIdx = i; }            // new expansion high
    else if (dir <= 0 && d <= extVal) { extVal = d; extIdx = i; }       // new contraction low
    // Confirmed reversal from the running extreme?
    if (dir >= 0 && (extVal - d) >= revAmt) { anchorIdx = extIdx; dir = -1; extVal = d; extIdx = i; }
    else if (dir <= 0 && (d - extVal) >= revAmt) { anchorIdx = extIdx; dir = 1; extVal = d; extIdx = i; }
    else if (dir === 0 && i > 0) { dir = d >= D[i - 1] ? 1 : -1; }
    // Episode high = max D from the anchor to here (for giveback).
    let hi = -Infinity; for (let j = anchorIdx; j <= i; j++) if (D[j] > hi) hi = D[j];
    out[i] = { anchorIdx, dir, episodeHigh: hi };
  }
  return out;
}

// ── Breadth (spec §7) ──────────────────────────────────────────────────────────────────────────────
// Uses the pair's OWN observed direction (price-event / Renko lean), never the reconstructed index
// difference, so confirmation is not circular. observedPairDir: { PAIR: +1 base-up / −1 base-down / 0 }.
function computeBreadth(vec, observedPairDir, cfg) {
  const t = cfg.minGapThreshold;
  // Market breadth over all 28 pairs.
  let aligned = 0, opposing = 0, neutral = 0;
  const alignedPairs = [], opposingPairs = [];
  for (const p of PAIRS) {
    const [b, q] = p.split('_');
    const expected = sgnT(vec[b] - vec[q], t);              // expected from current strength differential
    const observed = observedPairDir && observedPairDir[p] != null ? Math.sign(observedPairDir[p]) : 0;
    if (expected === 0 || observed === 0) { neutral++; continue; }
    if (expected === observed) { aligned++; alignedPairs.push(p); }
    else { opposing++; opposingPairs.push(p); }
  }
  const marketBreadthPct = (aligned / PAIRS.length) * 100;

  // Currency breadth — each currency's 7 relationships vs its own current pressure sign.
  const byCcy = {};
  for (const c of CURRENCIES) {
    const pressure = sgnT(vec[c], t);
    let conf = 0, opp = 0, neu = 0; const confList = [], oppList = [];
    for (const rel of RELATIONS[c]) {
      const od = observedPairDir && observedPairDir[rel.pair] != null ? Math.sign(observedPairDir[rel.pair]) : 0;
      const ccySide = od === 0 ? 0 : (rel.side > 0 ? od : -od);   // is THIS ccy strengthening in that pair?
      if (pressure === 0 || ccySide === 0) { neu++; continue; }
      if (ccySide === pressure) { conf++; confList.push(rel.pair); } else { opp++; oppList.push(rel.pair); }
    }
    byCcy[c] = {
      pressure, confirming: conf, opposing: opp, neutral: neu,
      breadthPct: (conf / RELATIONS[c].length) * 100,
      confirmingPairs: confList, opposingPairs: oppList,
    };
  }
  return {
    marketBreadthPct, aligned, opposing, neutral, alignedPairs, opposingPairs,
    byCurrency: byCcy,
    classification: marketBreadthPct < 40 ? 'weak' : marketBreadthPct < 60 ? 'mixed' : marketBreadthPct <= 75 ? 'broad' : 'veryBroad',
  };
}

// ── Concentration (spec §10) ─────────────────────────────────────────────────────────────────────
function computeConcentration(vec, cfg) {
  let sumSq = 0; for (const c of CURRENCIES) sumSq += vec[c] * vec[c];
  const contrib = {};
  if (sumSq <= 0) { for (const c of CURRENCIES) contrib[c] = 0; return { available: false, reason: 'no_strength', contributions: contrib }; }
  let hhi = 0; const arr = [];
  for (const c of CURRENCIES) { const w = (vec[c] * vec[c]) / sumSq; contrib[c] = w; hhi += w * w; arr.push({ ccy: c, w }); }
  arr.sort((a, b) => b.w - a.w);
  const effective = 1 / hhi;
  const cls = hhi >= cfg.concentration.concentrated ? 'highlyConcentrated'
    : hhi >= cfg.concentration.moderate ? 'moderatelyConcentrated' : 'distributed';
  return {
    available: true, contributions: contrib, hhi, effectiveContributors: effective,
    dominant: arr[0].ccy, topTwo: [arr[0].ccy, arr[1].ccy], classification: cls,
  };
}

/**
 * computeMarketImbalance — the whole Part A engine at one cutoff.
 *
 *   events           ascending [{ n, ms, idx:{ccy} }] — FULL event series within the loaded window
 *                    (replay in-window; NOT the checkpoint tail) so normalization has causal samples.
 *   K                reference depth (price events) — same K as the strength board.
 *   observedPairDir  { PAIR: +1 | −1 | 0 } from each pair's OWN price-event / Renko lean (spec §7).
 *   config           partial override of DEFAULTS (deep-merged shallowly per group).
 *
 * Returns a fully-explained result: every component exposes raw, normalized, status and the anchor /
 * sample size it used. Essential missing data → the composite is marked unavailable (never faked).
 */
function computeMarketImbalance({ events, K, observedPairDir, config } = {}) {
  const cfg = mergeConfig(config);
  const out = { version: cfg.version, config: cfg, available: false };
  if (!Array.isArray(events) || events.length === 0 || !(K >= 1)) {
    out.reason = 'no_events'; return out;
  }
  const L = events.length - 1;
  const firstValid = K;                              // first event with a rolling-K strength vector
  if (L < firstValid) { out.reason = 'warmup'; out.sampleEvents = 0; return out; }

  // Build the causal strength-vector series and the dispersion series over valid events.
  const idxs = [];                                   // event indices that have a strength vector
  const vecs = [];                                   // strength vectors, aligned to idxs
  const D = [];                                      // dispersion, aligned to idxs
  for (let i = firstValid; i <= L; i++) {
    const v = strengthVecAt(events, i, K);
    idxs.push(i); vecs.push(v); D.push(dispersionOf(v).D);
  }
  const lastPos = D.length - 1;                      // position of "now" within the valid series
  const nowVec = vecs[lastPos];
  const nowDisp = dispersionOf(nowVec);
  const anchors = anchorSeries(D, cfg.reversalFrac);
  const nowAnchor = anchors[lastPos];

  // 1) DISPERSION — normalized causally against all dispersion values STRICTLY before "now".
  const priorD = D.slice(0, lastPos).sort((a, b) => a - b);
  const dNorm = percentile(nowDisp.D, priorD, cfg.minSamples);
  const dispersion = {
    raw: nowDisp.D, spread: nowDisp.spread, strongest: nowDisp.strongest, weakest: nowDisp.weakest,
    contributions: (() => { const o = {}; for (const c of CURRENCIES) o[c] = nowVec[c]; return o; })(),
    normalized: dNorm, status: dNorm == null ? 'insufficient_history' : 'ok', samples: priorD.length,
  };

  // 2) BREADTH (independent of time/history).
  const breadth = computeBreadth(nowVec, observedPairDir || {}, cfg);

  // 3) EXPANSION — immediate (vs previous event) and structural (vs active anchor), signed, then
  //    normalized by MAGNITUDE against prior structural-expansion magnitudes (sign preserved: a
  //    negative expansion can never score >50).
  const anchorPos = nowAnchor.anchorIdx;             // position within the valid series
  const anchorDisp = D[anchorPos];
  const prevDisp = lastPos > 0 ? D[lastPos - 1] : nowDisp.D;
  const immediateExp = nowDisp.D - prevDisp;
  const structuralExp = nowDisp.D - anchorDisp;
  // Causal prior structural-expansion magnitudes: |D_i − D_(anchor at i)| for every position before now.
  const priorExpMag = [];
  for (let i = 0; i < lastPos; i++) priorExpMag.push(Math.abs(D[i] - D[anchors[i].anchorIdx]));
  priorExpMag.sort((a, b) => a - b);
  const expPct = percentile(Math.abs(structuralExp), priorExpMag, cfg.minSamples);
  let expansionScore = null;
  if (expPct != null) expansionScore = clamp(50 + 0.5 * Math.sign(structuralExp) * expPct, 0, 100);
  const expDir = expansionScore == null ? 'unknown'
    : expansionScore >= cfg.hysteresis.expanding ? 'expanding'
      : expansionScore <= cfg.hysteresis.contracting ? 'contracting' : 'established';
  const expansion = {
    currentDispersion: nowDisp.D, previousDispersion: prevDisp, anchorDispersion: anchorDisp,
    episodeHigh: D[nowAnchor.anchorIdx] != null ? nowAnchor.episodeHigh : null,
    immediateExpansion: immediateExp, structuralExpansion: structuralExp,
    giveback: nowAnchor.episodeHigh - nowDisp.D,
    normalized: expansionScore, direction: expDir,
    status: expansionScore == null ? 'insufficient_history' : 'ok', samples: priorExpMag.length,
    anchorEvent: events[idxs[anchorPos]] ? events[idxs[anchorPos]].n : null,
  };

  // 4) EFFICIENCY — net vector displacement (now vs anchor) ÷ total vector path from anchor to now.
  let pathDist = 0;
  for (let i = anchorPos + 1; i <= lastPos; i++) pathDist += vecDist(vecs[i], vecs[i - 1]);
  const displacement = vecDist(nowVec, vecs[anchorPos]);
  let effRaw = null, effStatus = 'ok';
  if (pathDist < cfg.minTravel) { effStatus = 'insufficient_movement'; }
  else effRaw = clamp(displacement / pathDist, 0, 1);
  const efficiency = {
    raw: effRaw, displacement, pathDistance: pathDist,
    normalized: effRaw == null ? null : effRaw * 100,
    status: effStatus,
    classification: effRaw == null ? 'unavailable'
      : effRaw < 0.30 ? 'choppy' : effRaw < 0.50 ? 'mixed' : effRaw < 0.70 ? 'directional' : 'highlyDirectional',
    anchorEvent: events[idxs[anchorPos]] ? events[idxs[anchorPos]].n : null,
  };

  // 5) CONCENTRATION (independent context).
  const concentration = computeConcentration(nowVec, cfg);

  // COMPOSITE — only when the weighted components are all available (essential = dispersion, expansion,
  // efficiency; breadth is always available). Missing essential → composite unavailable, not faked.
  const w = cfg.weights;
  const parts = { dispersion: dNorm, breadth: breadth.marketBreadthPct, expansion: expansionScore, efficiency: efficiency.normalized };
  const missing = [];
  if (parts.dispersion == null) missing.push('dispersion');
  if (parts.expansion == null) missing.push('expansion');
  if (parts.efficiency == null) missing.push('efficiency');
  let mis = null;
  if (missing.length === 0) {
    mis = w.dispersion * parts.dispersion + w.breadth * parts.breadth + w.expansion * parts.expansion + w.efficiency * parts.efficiency;
  }
  const misClass = mis == null ? 'unavailable'
    : mis < 30 ? 'veryWeak' : mis < 50 ? 'weak' : mis < 70 ? 'moderate' : mis < 85 ? 'strong' : 'veryStrong';

  // REGIME — intensity from normalized dispersion; direction from expansion. Two independent axes.
  const intensity = dNorm == null ? 'unknown'
    : dNorm >= cfg.intensity.extreme ? 'extreme' : dNorm >= cfg.intensity.high ? 'high'
      : dNorm >= cfg.intensity.moderate ? 'moderate' : 'low';
  const regime = regimeLabel(intensity, expDir);

  return {
    version: cfg.version, config: cfg, available: mis != null,
    asOfEvent: events[L].n, asOfMs: events[L].ms, sampleEvents: D.length, K,
    dispersion, breadth, expansion, efficiency, concentration,
    mis, misClassification: misClass, misComponents: parts, misMissing: missing,
    intensity, regime,
  };
}

function regimeLabel(intensity, direction) {
  const M = {
    low: { expanding: 'emergingImbalance', established: 'marketBalance', contracting: 'returningToBalance' },
    moderate: { expanding: 'developingTrend', established: 'moderateTrend', contracting: 'weakeningTrend' },
    high: { expanding: 'strongExpansion', established: 'establishedTrend', contracting: 'deterioratingTrend' },
    extreme: { expanding: 'extremeExpansion', established: 'extendedTrend', contracting: 'potentialExhaustion' },
  };
  if (!M[intensity] || !M[intensity][direction]) return 'unknown';
  return M[intensity][direction];
}

/** Shallow-per-group merge of a partial config over DEFAULTS, then validate the weights sum to 1. */
function mergeConfig(config) {
  const c = config || {};
  const cfg = {
    version: c.version || DEFAULTS.version,
    minSamples: c.minSamples != null ? c.minSamples : DEFAULTS.minSamples,
    minGapThreshold: c.minGapThreshold != null ? c.minGapThreshold : DEFAULTS.minGapThreshold,
    minTravel: c.minTravel != null ? c.minTravel : DEFAULTS.minTravel,
    reversalFrac: c.reversalFrac != null ? c.reversalFrac : DEFAULTS.reversalFrac,
    hysteresis: Object.assign({}, DEFAULTS.hysteresis, c.hysteresis),
    intensity: Object.assign({}, DEFAULTS.intensity, c.intensity),
    concentration: Object.assign({}, DEFAULTS.concentration, c.concentration),
    weights: Object.assign({}, DEFAULTS.weights, c.weights),
  };
  const sum = cfg.weights.dispersion + cfg.weights.breadth + cfg.weights.expansion + cfg.weights.efficiency;
  if (Math.abs(sum - 1) > 1e-6) throw new Error(`marketImbalance: component weights must sum to 1 (got ${sum})`);
  return cfg;
}

module.exports = {
  computeMarketImbalance,
  // exported for tests + reuse by the pair engine / API
  MIE_VERSION, DEFAULTS, RELATIONS,
  strengthVecAt, vecDist, dispersionOf, percentile, anchorSeries,
  computeBreadth, computeConcentration, regimeLabel, mergeConfig,
};
