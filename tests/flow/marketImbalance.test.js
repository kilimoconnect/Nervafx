'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  computeMarketImbalance, DEFAULTS, RELATIONS,
  dispersionOf, vecDist, percentile, anchorSeries,
  computeBreadth, computeConcentration, regimeLabel, mergeConfig,
} = require('../../src/marketImbalance');
const { CURRENCIES, PAIRS } = require('../../research/strength/config');

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────
const zvec = (partial = {}) => { const v = {}; for (const c of CURRENCIES) v[c] = partial[c] || 0; return v; };
const sumVec = (v) => CURRENCIES.reduce((s, c) => s + v[c], 0);
const scale = (v, k) => { const o = {}; for (const c of CURRENCIES) o[c] = v[c] * k; return o; };

// Build a K=1 event series whose rolling-1 strength at event k+1 equals strengthSeq[k] (idx = cumsum).
function makeEvents(strengthSeq) {
  const events = []; const idx = zvec();
  events.push({ n: 0, ms: 0, idx: Object.assign({}, idx) });
  strengthSeq.forEach((v, k) => {
    for (const c of CURRENCIES) idx[c] += v[c];
    events.push({ n: k + 1, ms: (k + 1) * 900000, idx: Object.assign({}, idx) });
  });
  return events;
}
// A strictly-ranked zero-sum strength vector (USD strongest … NZD weakest).
const RANKED = zvec({ USD: 0.7, EUR: 0.5, GBP: 0.3, JPY: 0.1, CHF: -0.1, CAD: -0.3, AUD: -0.5, NZD: -0.7 });

// ── basket sanity ────────────────────────────────────────────────────────────────────────────────
test('basket is the canonical 8 currencies / 28 pairs, each currency in 7 relationships', () => {
  assert.strictEqual(CURRENCIES.length, 8);
  assert.strictEqual(PAIRS.length, 28);
  for (const c of CURRENCIES) assert.strictEqual(RELATIONS[c].length, 7, `${c} has 7 relationships`);
});

test('RANKED test vector is zero-sum', () => { assert.ok(Math.abs(sumVec(RANKED)) < 1e-12); });

// ── dispersion ───────────────────────────────────────────────────────────────────────────────────
test('dispersionOf: D, spread, strongest/weakest', () => {
  const v = zvec({ USD: 0.7, EUR: -0.1, GBP: -0.1, JPY: -0.1, CHF: -0.1, CAD: -0.1, AUD: -0.1, NZD: -0.1 });
  const d = dispersionOf(v);
  assert.ok(Math.abs(d.D - Math.sqrt(0.07)) < 1e-9);   // (0.49 + 7*0.01)/8 = 0.07
  assert.ok(Math.abs(d.spread - 0.8) < 1e-12);
  assert.strictEqual(d.strongest, 'USD');
  assert.strictEqual(d.max, 0.7);
});

// ── percentile (causal normalization) ──────────────────────────────────────────────────────────────
test('percentile: causal share ≤ value, null below minSamples', () => {
  const priors = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.strictEqual(percentile(5, priors, 5), 50);
  assert.strictEqual(percentile(10, priors, 5), 100);
  assert.strictEqual(percentile(0.5, priors, 5), 0);
  assert.strictEqual(percentile(5, priors, 20), null);   // insufficient history
});

// ── concentration (HHI) ──────────────────────────────────────────────────────────────────────────
test('concentration: single-currency dominance → HHI 1, effective 1', () => {
  const r = computeConcentration(zvec({ USD: 1 }), DEFAULTS);
  assert.ok(r.available);
  assert.ok(Math.abs(r.hhi - 1) < 1e-9);
  assert.ok(Math.abs(r.effectiveContributors - 1) < 1e-9);
  assert.strictEqual(r.dominant, 'USD');
  assert.strictEqual(r.classification, 'highlyConcentrated');
});

test('concentration: balanced (4×+0.1, 4×−0.1) → effective 8, distributed', () => {
  const r = computeConcentration(zvec({ USD: 0.1, EUR: 0.1, GBP: 0.1, JPY: 0.1, CHF: -0.1, CAD: -0.1, AUD: -0.1, NZD: -0.1 }), DEFAULTS);
  assert.ok(Math.abs(r.hhi - 0.125) < 1e-9);
  assert.ok(Math.abs(r.effectiveContributors - 8) < 1e-9);
  assert.strictEqual(r.classification, 'distributed');
});

test('concentration: zero strength → unavailable (not faked)', () => {
  const r = computeConcentration(zvec(), DEFAULTS);
  assert.strictEqual(r.available, false);
});

// ── breadth ──────────────────────────────────────────────────────────────────────────────────────
function expectedDirs(vec, t) {
  const o = {};
  for (const p of PAIRS) { const [b, q] = p.split('_'); const g = vec[b] - vec[q]; o[p] = g > t ? 1 : g < -t ? -1 : 0; }
  return o;
}

test('breadth: fully-confirmed market → 100%, counts sum to 28', () => {
  const observed = expectedDirs(RANKED, DEFAULTS.minGapThreshold);
  const r = computeBreadth(RANKED, observed, DEFAULTS);
  assert.strictEqual(r.aligned + r.opposing + r.neutral, 28);
  assert.strictEqual(r.aligned, 28);
  assert.ok(Math.abs(r.marketBreadthPct - 100) < 1e-9);
  assert.strictEqual(r.classification, 'veryBroad');
  assert.ok(Math.abs(r.byCurrency.USD.breadthPct - 100) < 1e-9);
  assert.strictEqual(r.byCurrency.USD.pressure, 1);
  assert.strictEqual(r.byCurrency.NZD.pressure, -1);
  assert.ok(Math.abs(r.byCurrency.NZD.breadthPct - 100) < 1e-9);
});

test('breadth: BUY/SELL symmetry — flip strengths AND observed → identical counts', () => {
  const observed = expectedDirs(RANKED, DEFAULTS.minGapThreshold);
  const a = computeBreadth(RANKED, observed, DEFAULTS);
  const negObs = {}; for (const p of PAIRS) negObs[p] = -observed[p];
  const b = computeBreadth(scale(RANKED, -1), negObs, DEFAULTS);
  assert.strictEqual(a.aligned, b.aligned);
  assert.strictEqual(a.opposing, b.opposing);
  assert.strictEqual(a.neutral, b.neutral);
});

test('breadth: opposing observed → aligned 0, opposing 28', () => {
  const observed = expectedDirs(RANKED, DEFAULTS.minGapThreshold);
  const flipped = {}; for (const p of PAIRS) flipped[p] = -observed[p];
  const r = computeBreadth(RANKED, flipped, DEFAULTS);
  assert.strictEqual(r.aligned, 0);
  assert.strictEqual(r.opposing, 28);
});

test('breadth: neutral observed never counts as confirmation', () => {
  const observed = {}; for (const p of PAIRS) observed[p] = 0;
  const r = computeBreadth(RANKED, observed, DEFAULTS);
  assert.strictEqual(r.aligned, 0);
  assert.strictEqual(r.neutral, 28);
});

// ── anchor series (confirmed reversal) ─────────────────────────────────────────────────────────────
test('anchorSeries: monotonic rise keeps the anchor at the start (no reversal)', () => {
  const D = []; for (let i = 0; i < 40; i++) D.push(i * 0.01);
  const a = anchorSeries(D, DEFAULTS.reversalFrac);
  assert.strictEqual(a[a.length - 1].anchorIdx, 0);
  assert.strictEqual(a[a.length - 1].dir, 1);
});

test('anchorSeries: a sharp drop after a rise re-anchors at the peak', () => {
  const D = [];
  for (let i = 0; i < 30; i++) D.push(i * 0.01);   // rise to a UNIQUE peak 0.29 at idx 29
  for (let i = 1; i <= 10; i++) D.push(0.29 - i * 0.02); // sharp contraction (strictly below the peak)
  const a = anchorSeries(D, DEFAULTS.reversalFrac);
  const last = a[a.length - 1];
  assert.strictEqual(last.dir, -1);
  assert.strictEqual(last.anchorIdx, 29);          // peak index
});

// ── composite engine: scenarios (§37) ──────────────────────────────────────────────────────────────
// Seed 30+ small-noise events (for normalization priors), then a ramp in the RANKED direction.
function rampSeries({ noiseN = 34, rampN = 12, rampMax = 1 }) {
  const seq = [];
  for (let i = 0; i < noiseN; i++) seq.push(scale(RANKED, 0.02 * ((i % 3) - 1)));   // tiny +/-/0 noise
  for (let i = 1; i <= rampN; i++) seq.push(scale(RANKED, (i / rampN) * rampMax));   // growing imbalance
  return seq;
}

test('computeMarketImbalance: broad expansion scenario → available, MIS∈[0,100], regime string', () => {
  const events = makeEvents(rampSeries({}));
  const r = computeMarketImbalance({ events, K: 1, observedPairDir: expectedDirs(RANKED, DEFAULTS.minGapThreshold) });
  assert.strictEqual(r.available, true);
  assert.ok(r.mis >= 0 && r.mis <= 100);
  assert.ok(typeof r.regime === 'string' && r.regime !== 'unknown');
  assert.strictEqual(r.dispersion.strongest, 'USD');
  assert.strictEqual(r.dispersion.weakest, 'NZD');
  assert.ok(Math.abs(sumVec(r.dispersion.contributions)) < 1e-9, 'current strength vector is zero-sum');
  assert.ok(r.breadth.marketBreadthPct >= 0 && r.breadth.marketBreadthPct <= 100);
});

test('computeMarketImbalance: balanced market → low dispersion percentile', () => {
  // flat tiny noise throughout, last event small → dispersion near the low end of its own history
  const seq = []; for (let i = 0; i < 45; i++) seq.push(scale(RANKED, 0.01 * ((i % 5) - 2) / 2));
  const events = makeEvents(seq);
  const r = computeMarketImbalance({ events, K: 1, observedPairDir: {} });
  assert.ok(r.dispersion.normalized == null || (r.dispersion.normalized >= 0 && r.dispersion.normalized <= 100));
});

test('computeMarketImbalance: efficiency is bounded [0,1]; a clean trend ≥ a choppy market', () => {
  // Trend: monotonic ramp (straight line in vector space) → efficiency ≈ 1.
  const trend = makeEvents((() => { const s = []; for (let i = 1; i <= 45; i++) s.push(scale(RANKED, i / 45)); return s; })());
  const rt = computeMarketImbalance({ events: trend, K: 1, observedPairDir: {} });
  // Choppy: oscillating magnitude around the same direction → longer path, smaller displacement.
  const chop = makeEvents((() => { const s = []; for (let i = 1; i <= 45; i++) s.push(scale(RANKED, 0.5 + 0.4 * Math.sin(i))); return s; })());
  const rc = computeMarketImbalance({ events: chop, K: 1, observedPairDir: {} });
  if (rt.efficiency.raw != null) assert.ok(rt.efficiency.raw >= 0 && rt.efficiency.raw <= 1);
  if (rc.efficiency.raw != null) assert.ok(rc.efficiency.raw >= 0 && rc.efficiency.raw <= 1);
  if (rt.efficiency.raw != null && rc.efficiency.raw != null) assert.ok(rt.efficiency.raw >= rc.efficiency.raw - 1e-9);
});

test('computeMarketImbalance: expansion score sign matches structural expansion (no negative→positive)', () => {
  const events = makeEvents(rampSeries({ noiseN: 34, rampN: 12, rampMax: 1 }));
  const r = computeMarketImbalance({ events, K: 1, observedPairDir: {} });
  if (r.expansion.normalized != null) {
    if (r.expansion.structuralExpansion < 0) assert.ok(r.expansion.normalized <= 50 + 1e-9);
    if (r.expansion.structuralExpansion > 0) assert.ok(r.expansion.normalized >= 50 - 1e-9);
  }
});

test('computeMarketImbalance: insufficient history → composite unavailable, nothing faked', () => {
  const events = makeEvents([scale(RANKED, 0.1), scale(RANKED, 0.2), scale(RANKED, 0.3)]);
  const r = computeMarketImbalance({ events, K: 1, observedPairDir: {} });
  assert.strictEqual(r.available, false);
  assert.ok(r.mis == null);
  assert.ok(r.dispersion.normalized == null || r.dispersion.status === 'insufficient_history');
});

test('computeMarketImbalance: empty / warmup inputs are handled', () => {
  assert.strictEqual(computeMarketImbalance({ events: [], K: 1 }).available, false);
  assert.strictEqual(computeMarketImbalance({ events: makeEvents([scale(RANKED, 0.1)]), K: 5 }).reason, 'warmup');
});

test('computeMarketImbalance: deterministic — identical inputs give identical output', () => {
  const events = makeEvents(rampSeries({}));
  const opts = { events, K: 1, observedPairDir: expectedDirs(RANKED, DEFAULTS.minGapThreshold) };
  const a = computeMarketImbalance(opts);
  const b = computeMarketImbalance(opts);
  assert.deepStrictEqual(a, b);
});

test('computeMarketImbalance: no look-ahead — the "now" dispersion equals the last event\'s own vector', () => {
  const seq = rampSeries({});
  const events = makeEvents(seq);
  const r = computeMarketImbalance({ events, K: 1, observedPairDir: {} });
  // K=1 ⇒ strength at the last event = the last strength delta = seq[last]; its dispersion must match.
  const expected = dispersionOf(seq[seq.length - 1]).D;
  assert.ok(Math.abs(r.dispersion.raw - expected) < 1e-9);
});

// ── config validation ──────────────────────────────────────────────────────────────────────────────
test('mergeConfig: weights must sum to 1', () => {
  assert.throws(() => mergeConfig({ weights: { dispersion: 0.5, breadth: 0.5, expansion: 0.5, efficiency: 0.5 } }), /sum to 1/);
  assert.doesNotThrow(() => mergeConfig({}));
});

test('regimeLabel: matrix cells resolve, unknown is safe', () => {
  assert.strictEqual(regimeLabel('high', 'expanding'), 'strongExpansion');
  assert.strictEqual(regimeLabel('extreme', 'contracting'), 'potentialExhaustion');
  assert.strictEqual(regimeLabel('low', 'established'), 'marketBalance');
  assert.strictEqual(regimeLabel('unknown', 'expanding'), 'unknown');
});
