'use strict';

/**
 * NervaFX — Pair Performance Score V2 (Part B of the V2 amendment). RESEARCH / UNVALIDATED.
 *
 * A pure, direction-aware composite score for an ALREADY-QUALIFIED pair (qualification is unchanged —
 * spec §13). It answers "which qualified pair has the strongest CURRENT directional quality", NOT which
 * has the largest historical favourable move. No DB, no clock: the caller (the API) assembles the causal
 * inputs from the existing strength events + the pair's own price path; this module is only the maths, so
 * it is fully unit-testable and reproducible.
 *
 * PPS = 0.30·CP + 0.25·PE + 0.20·H4 + 0.15·RC + 0.10·GE   (each component 0..100, direction-aware)
 *   CP  current currency pressure   (gap magnitude 50% · two-sided confirmation 30% · indep. breadth 20%)
 *   PE  pair directional efficiency (since-trigger 40% · current structural leg 60%)
 *   H4  H4 price structure          (since-trigger 40% · current leg 60%)  [existing h4 raw, remapped]
 *   RC  Renko continuation          (brick dominance 40% · current fav sequence 35% · recovery 25%)
 *   GE  directional gap expansion   (immediate 40% · structural 60%)
 *
 * CONFIDENCE (spec §21): every component exposes raw, normalized score, status and sample size. A missing
 * ESSENTIAL component (CP or PE) → composite unavailable. A missing non-essential component → the composite
 * renormalizes over what remains and is flagged 'provisional'. Nothing is ever silently 0 / 50 / 100.
 *
 * Normalization is causal (percentiles vs strictly-before samples), reusing marketImbalance.percentile.
 * NO execution, buy/sell signal, probability or profitability claim.
 */

const { percentile } = require('./marketImbalance');

const PPS_VERSION = 'pps-0.1.0';

const DEFAULTS = {
  version: PPS_VERSION,
  minSamples: 30,          // min prior observations for a causal percentile
  minObs: 4,               // min price observations for an efficiency leg
  minTravelPips: 3,        // min total price travel (pips) for an efficiency score
  weights: { currencyPressure: 0.30, efficiency: 0.25, h4: 0.20, renko: 0.15, gapExpansion: 0.10 },
  cpWeights: { gapMagnitude: 0.50, twoSided: 0.30, breadth: 0.20 },
  effWeights: { trigger: 0.40, leg: 0.60 },
  h4Weights: { trigger: 0.40, leg: 0.60 },
  rcWeights: { dominance: 0.40, sequence: 0.35, recovery: 0.25 },
  geWeights: { immediate: 0.40, structural: 0.60 },
};

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

/**
 * Weighted combine of scored parts, renormalizing over AVAILABLE weight.
 *   parts: [{ key, score:(0..100|null), weight, essential }]
 * Returns { score, status:'ok'|'provisional'|'unavailable', usedWeight, dropped:[keys] }.
 * A null essential part → unavailable. A null non-essential part is dropped → 'provisional'.
 */
function combine(parts) {
  let wsum = 0, acc = 0; const dropped = [];
  for (const p of parts) {
    if (p.score == null) {
      if (p.essential) return { score: null, status: 'unavailable', usedWeight: 0, dropped: [p.key] };
      dropped.push(p.key); continue;
    }
    acc += p.weight * p.score; wsum += p.weight;
  }
  if (wsum <= 0) return { score: null, status: 'unavailable', usedWeight: 0, dropped };
  return { score: acc / wsum, status: dropped.length ? 'provisional' : 'ok', usedWeight: wsum, dropped };
}

/** Sign-preserving normalization: magnitude percentile vs prior |samples|, mapped so <50=against, >50=for. */
function signedScore(value, priorAbsSorted, minSamples) {
  const pct = percentile(Math.abs(value), priorAbsSorted, minSamples);
  if (pct == null) return null;
  return clamp(50 + 0.5 * Math.sign(value) * pct, 0, 100);
}

const h4Score = (raw) => (raw == null ? null : clamp(50 * (raw + 1), 0, 100));

/**
 * Directional efficiency of a price path in the trade direction.
 *   path: ascending pair midpoint closes; dir: +1/−1; minObs; minTravel (PRICE units, not pips).
 * raw = dir·(last−first) / Σ|consecutive Δ| ∈ [−1,1]; score = 100·max(0,raw).
 */
function directionalEfficiency(path, dir, { minObs, minTravel }) {
  const n = path ? path.length : 0;
  if (n < Math.max(2, minObs)) return { raw: null, net: null, total: null, score: null, status: 'insufficient_observations', obs: n };
  let total = 0; for (let i = 1; i < n; i++) total += Math.abs(path[i] - path[i - 1]);
  const net = dir * (path[n - 1] - path[0]);
  if (total < minTravel) return { raw: null, net, total, score: null, status: 'insufficient_movement', obs: n };
  const raw = clamp(net / total, -1, 1);
  return { raw, net, total, score: 100 * Math.max(0, raw), status: 'ok', obs: n };
}

/** Component 1 — current currency pressure (30%). All inputs already reflect the current rolling-K strength. */
function currencyPressure({ dir, sBase, sQuote, gapNow, priorAbsGap, priorBaseFav, priorQuoteFav, baseBreadth6, quoteBreadth6 }, cfg) {
  // A. Directional gap magnitude (signed, causal). gapNow is the SIGNED directional gap = dir·(sBase−sQuote).
  const gapMag = signedScore(gapNow, priorAbsGap || [], cfg.minSamples);
  // B. Two-sided confirmation: favourable base pressure = dir·sBase; favourable quote pressure = −dir·sQuote.
  const favBase = dir * sBase, favQuote = -dir * sQuote;
  const baseScore = signedScore(favBase, priorBaseFav || [], cfg.minSamples);
  const quoteScore = signedScore(favQuote, priorQuoteFav || [], cfg.minSamples);
  const twoSided = (baseScore == null || quoteScore == null) ? null : (baseScore + quoteScore) / 2;
  const bothSupporting = favBase > 0 && favQuote > 0;
  // C. Independent breadth (0..100) over each currency's OTHER 6 relationships, already dir-aware.
  const breadth = (baseBreadth6 == null || quoteBreadth6 == null) ? null : (baseBreadth6 + quoteBreadth6) / 2;
  const w = cfg.cpWeights;
  const c = combine([
    { key: 'gapMagnitude', score: gapMag, weight: w.gapMagnitude, essential: true },
    { key: 'twoSided', score: twoSided, weight: w.twoSided, essential: false },
    { key: 'breadth', score: breadth, weight: w.breadth, essential: false },
  ]);
  return {
    score: c.score, status: c.status, dropped: c.dropped,
    gapMagnitude: gapMag, twoSided, baseScore, quoteScore, bothSupporting, breadth,
    favBase, favQuote,
  };
}

/** Component 2 — pair directional efficiency (25%). */
function efficiencyComponent({ dir, triggerPath, legPath, minObs, minTravel }, cfg) {
  const trig = directionalEfficiency(triggerPath, dir, { minObs, minTravel });
  const leg = directionalEfficiency(legPath, dir, { minObs, minTravel });
  const w = cfg.effWeights;
  const c = combine([
    { key: 'trigger', score: trig.score, weight: w.trigger, essential: false },
    { key: 'leg', score: leg.score, weight: w.leg, essential: true },   // current leg is the essential one
  ]);
  // If the leg is missing but the trigger exists, fall back to the trigger but flag provisional.
  if (c.status === 'unavailable' && trig.score != null) {
    return { score: trig.score, status: 'provisional', dropped: ['leg'], trigger: trig, leg };
  }
  return { score: c.score, status: c.status, dropped: c.dropped, trigger: trig, leg };
}

/** Component 3 — H4 structure (20%). raw ∈ [−1,1] (existing h4StructureScore). */
function h4Component({ h4RawTrigger, h4RawLeg }, cfg) {
  const trig = h4Score(h4RawTrigger);
  const leg = h4Score(h4RawLeg);
  const w = cfg.h4Weights;
  const c = combine([
    { key: 'trigger', score: trig, weight: w.trigger, essential: false },
    { key: 'leg', score: leg, weight: w.leg, essential: false },
  ]);
  // Provisional when the current-leg H4 is unavailable but the trigger H4 exists (spec §17).
  if (c.score != null && leg == null && trig != null) return { score: trig, status: 'provisional', dropped: ['leg'], trigger: trig, leg };
  return { score: c.score, status: c.status, dropped: c.dropped, trigger: trig, leg };
}

/** Component 4 — Renko continuation (15%), within the ACTIVE episode only. */
function renkoContinuation({ favBricks, oppBricks, curSeq, priorFavSeq, recovery }, cfg) {
  // A. Directional brick dominance → 0..100.
  const tot = (favBricks || 0) + (oppBricks || 0);
  const dominance = tot > 0 ? clamp(50 * (((favBricks - oppBricks) / tot) + 1), 0, 100) : null;
  // B. Current favourable sequence (signed): a favourable run scores ≥50 by its historical rarity; an
  //    opposing run scores <50. Needs a causal prior distribution of favourable sequence lengths.
  let seqScore = null;
  if (curSeq != null) {
    const pct = percentile(Math.abs(curSeq), priorFavSeq || [], cfg.minSamples);
    if (pct != null) seqScore = curSeq >= 0 ? clamp(50 + 0.5 * pct, 0, 100) : clamp(50 - 0.5 * pct, 0, 100);
  }
  // C. Structural recovery/continuation — N/A (dropped) when there has been no confirmed pullback.
  let recScore = null;
  if (recovery && recovery.hadPullback) {
    recScore = clamp(100 * (recovery.recoveredPct || 0), 0, 100);
    if (recovery.newProgress) recScore = Math.max(recScore, 80);   // recovered AND broke to new progress
  }
  const w = cfg.rcWeights;
  const c = combine([
    { key: 'dominance', score: dominance, weight: w.dominance, essential: true },
    { key: 'sequence', score: seqScore, weight: w.sequence, essential: false },
    { key: 'recovery', score: recScore, weight: w.recovery, essential: false },
  ]);
  return { score: c.score, status: c.status, dropped: c.dropped, dominance, sequence: seqScore, recovery: recScore, favBricks, oppBricks, curSeq };
}

/** Component 5 — directional gap expansion (10%). gap values are SIGNED directional gaps (dir applied). */
function gapExpansion({ gapNow, gapPrevEvent, gapAnchor, priorAbsGapExp }, cfg) {
  const immediate = (gapPrevEvent == null) ? null : gapNow - gapPrevEvent;
  const structural = (gapAnchor == null) ? null : gapNow - gapAnchor;
  const immScore = immediate == null ? null : signedScore(immediate, priorAbsGapExp || [], cfg.minSamples);
  const strScore = structural == null ? null : signedScore(structural, priorAbsGapExp || [], cfg.minSamples);
  const w = cfg.geWeights;
  const c = combine([
    { key: 'immediate', score: immScore, weight: w.immediate, essential: false },
    { key: 'structural', score: strScore, weight: w.structural, essential: true },
  ]);
  const direction = c.score == null ? 'unknown' : c.score >= 55 ? 'expanding' : c.score <= 45 ? 'contracting' : 'neutral';
  return { score: c.score, status: c.status, dropped: c.dropped, immediate, structural, immScore, strScore, direction };
}

const classify = (pps) => pps == null ? 'unavailable'
  : pps >= 85 ? 'veryStrong' : pps >= 75 ? 'strong' : pps >= 60 ? 'moderate' : pps >= 45 ? 'weak' : 'poor';

/**
 * computePairPerformanceScore — the full 5-component composite for one qualified pair.
 * `input` carries the assembled causal inputs (see the component functions). Returns the PPS, its
 * classification, every component's breakdown, and an overall confidence flag.
 */
function computePairPerformanceScore(input, config) {
  const cfg = mergeConfig(config);
  const dir = input.dir >= 0 ? 1 : -1;
  const gapNow = input.gapNow != null ? input.gapNow : dir * ((input.sBase || 0) - (input.sQuote || 0));
  const minTravel = (input.minTravel != null) ? input.minTravel : (cfg.minTravelPips * (input.pip || 0.0001));

  const cp = currencyPressure({
    dir, sBase: input.sBase, sQuote: input.sQuote, gapNow,
    priorAbsGap: input.priorAbsGap, priorBaseFav: input.priorBaseFav, priorQuoteFav: input.priorQuoteFav,
    baseBreadth6: input.baseBreadth6, quoteBreadth6: input.quoteBreadth6,
  }, cfg);
  const pe = efficiencyComponent({ dir, triggerPath: input.triggerPath, legPath: input.legPath, minObs: cfg.minObs, minTravel }, cfg);
  const h4 = h4Component({ h4RawTrigger: input.h4RawTrigger, h4RawLeg: input.h4RawLeg }, cfg);
  const rc = renkoContinuation({ favBricks: input.favBricks, oppBricks: input.oppBricks, curSeq: input.curSeq, priorFavSeq: input.priorFavSeq, recovery: input.recovery }, cfg);
  const ge = gapExpansion({ gapNow, gapPrevEvent: input.gapPrevEvent, gapAnchor: input.gapAnchor, priorAbsGapExp: input.priorAbsGapExp }, cfg);

  const w = cfg.weights;
  const composite = combine([
    { key: 'currencyPressure', score: cp.score, weight: w.currencyPressure, essential: true },
    { key: 'efficiency', score: pe.score, weight: w.efficiency, essential: true },
    { key: 'h4', score: h4.score, weight: w.h4, essential: false },
    { key: 'renko', score: rc.score, weight: w.renko, essential: false },
    { key: 'gapExpansion', score: ge.score, weight: w.gapExpansion, essential: false },
  ]);

  const provisional = composite.status === 'provisional'
    || [cp, pe, h4, rc, ge].some((c) => c.status === 'provisional');
  const confidence = composite.status === 'unavailable' ? 'unavailable'
    : provisional ? 'provisional' : 'full';

  return {
    version: cfg.version, pair: input.pair, dir,
    pps: composite.score, classification: classify(composite.score),
    confidence, compositeStatus: composite.status, dropped: composite.dropped,
    components: { currencyPressure: cp, efficiency: pe, h4, renko: rc, gapExpansion: ge },
    gapNow,
  };
}

/** Deterministic ranking: PPS desc, then CP, current-leg efficiency, gap expansion, pair symbol. Nulls last. */
function comparePPS(a, b) {
  const av = a.pps == null ? -Infinity : a.pps, bv = b.pps == null ? -Infinity : b.pps;
  if (bv !== av) return bv - av;
  const acp = a.components.currencyPressure.score ?? -Infinity, bcp = b.components.currencyPressure.score ?? -Infinity;
  if (bcp !== acp) return bcp - acp;
  const ale = a.components.efficiency.leg && a.components.efficiency.leg.score != null ? a.components.efficiency.leg.score : -Infinity;
  const ble = b.components.efficiency.leg && b.components.efficiency.leg.score != null ? b.components.efficiency.leg.score : -Infinity;
  if (ble !== ale) return ble - ale;
  const age = a.components.gapExpansion.score ?? -Infinity, bge = b.components.gapExpansion.score ?? -Infinity;
  if (bge !== age) return bge - age;
  return String(a.pair).localeCompare(String(b.pair));
}

function mergeConfig(config) {
  const c = config || {};
  const cfg = {
    version: c.version || DEFAULTS.version,
    minSamples: c.minSamples != null ? c.minSamples : DEFAULTS.minSamples,
    minObs: c.minObs != null ? c.minObs : DEFAULTS.minObs,
    minTravelPips: c.minTravelPips != null ? c.minTravelPips : DEFAULTS.minTravelPips,
    weights: Object.assign({}, DEFAULTS.weights, c.weights),
    cpWeights: Object.assign({}, DEFAULTS.cpWeights, c.cpWeights),
    effWeights: Object.assign({}, DEFAULTS.effWeights, c.effWeights),
    h4Weights: Object.assign({}, DEFAULTS.h4Weights, c.h4Weights),
    rcWeights: Object.assign({}, DEFAULTS.rcWeights, c.rcWeights),
    geWeights: Object.assign({}, DEFAULTS.geWeights, c.geWeights),
  };
  const sum = Object.values(cfg.weights).reduce((s, x) => s + x, 0);
  if (Math.abs(sum - 1) > 1e-6) throw new Error(`pairPerformanceScore: component weights must sum to 1 (got ${sum})`);
  return cfg;
}

module.exports = {
  computePairPerformanceScore, comparePPS,
  PPS_VERSION, DEFAULTS,
  combine, signedScore, h4Score, directionalEfficiency,
  currencyPressure, efficiencyComponent, h4Component, renkoContinuation, gapExpansion,
  classify, mergeConfig,
};
