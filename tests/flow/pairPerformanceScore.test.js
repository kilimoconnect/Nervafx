'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  computePairPerformanceScore, comparePPS,
  combine, signedScore, h4Score, directionalEfficiency, classify, mergeConfig,
} = require('../../src/pairPerformanceScore');

const range = (n, start, step) => { const a = []; for (let i = 0; i < n; i++) a.push(start + i * step); return a; };
const priors = range(40, 0.01, 0.01);   // [0.01 .. 0.40], ≥ minSamples

// ── primitives ───────────────────────────────────────────────────────────────────────────────────
test('directionalEfficiency: straight trend → raw 1 / score 100; zig-zag < 1; both bounded', () => {
  const up = directionalEfficiency([1.0, 1.1, 1.2, 1.3], 1, { minObs: 4, minTravel: 0.001 });
  assert.ok(Math.abs(up.raw - 1) < 1e-9 && Math.abs(up.score - 100) < 1e-9);
  const zig = directionalEfficiency([1.0, 1.2, 1.05, 1.15], 1, { minObs: 4, minTravel: 0.001 });
  assert.ok(zig.raw < 1 && zig.raw >= 0 && zig.score <= 100);
  // SELL symmetry: falling price, dir −1 → raw 1.
  const dn = directionalEfficiency([1.3, 1.2, 1.1, 1.0], -1, { minObs: 4, minTravel: 0.001 });
  assert.ok(Math.abs(dn.raw - 1) < 1e-9);
});

test('directionalEfficiency: insufficient obs / movement → null with status', () => {
  assert.strictEqual(directionalEfficiency([1.0], 1, { minObs: 4, minTravel: 0.001 }).status, 'insufficient_observations');
  assert.strictEqual(directionalEfficiency([1.0, 1.0, 1.0, 1.0], 1, { minObs: 4, minTravel: 0.001 }).status, 'insufficient_movement');
});

test('signedScore: positive→>50, negative→<50, insufficient→null; h4Score maps [-1,1]→[0,100]', () => {
  assert.ok(signedScore(0.8, priors, 30) > 50);
  assert.ok(signedScore(-0.8, priors, 30) < 50);
  assert.strictEqual(signedScore(0.8, priors, 100), null);
  assert.strictEqual(h4Score(1), 100);
  assert.strictEqual(h4Score(-1), 0);
  assert.strictEqual(h4Score(0), 50);
  assert.strictEqual(h4Score(null), null);
});

test('combine: essential null → unavailable; non-essential null → provisional + renormalized', () => {
  assert.strictEqual(combine([{ key: 'a', score: null, weight: 0.5, essential: true }, { key: 'b', score: 80, weight: 0.5, essential: false }]).status, 'unavailable');
  const r = combine([{ key: 'a', score: 80, weight: 0.5, essential: true }, { key: 'b', score: null, weight: 0.5, essential: false }]);
  assert.strictEqual(r.status, 'provisional');
  assert.ok(Math.abs(r.score - 80) < 1e-9);     // renormalized over the single available part
  const ok = combine([{ key: 'a', score: 60, weight: 0.5, essential: true }, { key: 'b', score: 80, weight: 0.5, essential: false }]);
  assert.strictEqual(ok.status, 'ok');
  assert.ok(Math.abs(ok.score - 70) < 1e-9);
});

// ── a strong BUY scenario + BUY/SELL symmetry ──────────────────────────────────────────────────────
function strongBuy() {
  return {
    pair: 'EUR_USD', dir: 1, sBase: 0.5, sQuote: -0.3, pip: 0.0001,
    priorAbsGap: priors, priorBaseFav: range(40, 0.005, 0.005), priorQuoteFav: range(40, 0.003, 0.003),
    baseBreadth6: 80, quoteBreadth6: 80,
    triggerPath: [1.00, 1.03, 1.06, 1.09, 1.12], legPath: [1.09, 1.10, 1.11, 1.12],
    h4RawTrigger: 0.6, h4RawLeg: 0.8,
    favBricks: 8, oppBricks: 1, curSeq: 4, priorFavSeq: range(40, 1, 1),
    recovery: { hadPullback: true, recoveredPct: 1, newProgress: true },
    gapPrevEvent: 0.6, gapAnchor: 0.3, priorAbsGapExp: priors,
  };
}
// Mirror every directional input for SELL; the score must be identical.
function strongSell() {
  const b = strongBuy();
  return Object.assign({}, b, {
    dir: -1, sBase: -0.5, sQuote: 0.3,
    triggerPath: b.triggerPath.map((p) => 2 - p),   // falling mirror (net move same magnitude)
    legPath: b.legPath.map((p) => 2 - p),
    gapPrevEvent: 0.6, gapAnchor: 0.3,              // gap inputs are SIGNED directional gaps (already dir-applied)
  });
}

test('computePairPerformanceScore: strong scenario → high PPS, full confidence', () => {
  const r = computePairPerformanceScore(strongBuy());
  assert.ok(r.pps >= 85, `expected veryStrong, got ${r.pps}`);
  assert.strictEqual(r.classification, 'veryStrong');
  assert.strictEqual(r.confidence, 'full');
  assert.ok(Math.abs(r.components.efficiency.score - 100) < 1e-6);
  assert.strictEqual(r.components.currencyPressure.bothSupporting, true);
});

test('computePairPerformanceScore: BUY/SELL directional symmetry', () => {
  const buy = computePairPerformanceScore(strongBuy());
  const sell = computePairPerformanceScore(strongSell());
  assert.ok(Math.abs(buy.pps - sell.pps) < 1e-9, `buy ${buy.pps} vs sell ${sell.pps}`);
  assert.ok(Math.abs(buy.components.currencyPressure.score - sell.components.currencyPressure.score) < 1e-9);
  assert.ok(Math.abs(buy.components.efficiency.score - sell.components.efficiency.score) < 1e-9);
  assert.ok(Math.abs(buy.components.gapExpansion.score - sell.components.gapExpansion.score) < 1e-9);
});

// ── opposing / weak scenarios ──────────────────────────────────────────────────────────────────────
test('computePairPerformanceScore: opposing pressure → low currency-pressure score', () => {
  const inp = Object.assign(strongBuy(), { sBase: -0.5, sQuote: 0.3, gapNow: undefined });   // gap now opposes
  const r = computePairPerformanceScore(inp);
  assert.ok(r.components.currencyPressure.gapMagnitude < 50);
  assert.strictEqual(r.components.currencyPressure.bothSupporting, false);
});

test('favourable pips are NOT an input — adding one does not change the PPS', () => {
  const base = computePairPerformanceScore(strongBuy());
  const withFav = computePairPerformanceScore(Object.assign(strongBuy(), { favPips: 999, maxFavPips: 999 }));
  assert.ok(Math.abs(base.pps - withFav.pps) < 1e-12);
});

// ── confidence: provisional vs unavailable ───────────────────────────────────────────────────────
test('missing current-leg H4 (trigger present) → provisional, PPS still computed', () => {
  const r = computePairPerformanceScore(Object.assign(strongBuy(), { h4RawLeg: null }));
  assert.strictEqual(r.components.h4.status, 'provisional');
  assert.strictEqual(r.confidence, 'provisional');
  assert.ok(r.pps != null);
});

test('missing essential efficiency (no usable paths) → PPS unavailable', () => {
  const r = computePairPerformanceScore(Object.assign(strongBuy(), { triggerPath: [1.0], legPath: [1.0] }));
  assert.strictEqual(r.components.efficiency.status, 'unavailable');
  assert.strictEqual(r.compositeStatus, 'unavailable');
  assert.strictEqual(r.pps, null);
  assert.strictEqual(r.confidence, 'unavailable');
});

test('newly-developing setup (insufficient history) → currency pressure essential missing → unavailable', () => {
  const r = computePairPerformanceScore(Object.assign(strongBuy(), { priorAbsGap: range(5, 0.01, 0.01) }));
  assert.strictEqual(r.components.currencyPressure.status, 'unavailable');   // gapMagnitude essential, too few priors
  assert.strictEqual(r.pps, null);
});

// ── ranking ──────────────────────────────────────────────────────────────────────────────────────
test('comparePPS: PPS desc, nulls last, deterministic tiebreak by pair symbol', () => {
  const mk = (pair, pps, cp) => ({ pair, pps, components: { currencyPressure: { score: cp }, efficiency: { leg: { score: 50 } }, gapExpansion: { score: 50 } } });
  const rows = [mk('AUD_USD', 70, 60), mk('EUR_USD', 90, 50), mk('GBP_USD', null, 99), mk('USD_JPY', 90, 80)];
  rows.sort(comparePPS);
  assert.deepStrictEqual(rows.map((r) => r.pair), ['USD_JPY', 'EUR_USD', 'AUD_USD', 'GBP_USD']);  // 90(cp80),90(cp50),70,null
});

test('classify: band edges', () => {
  assert.strictEqual(classify(85), 'veryStrong');
  assert.strictEqual(classify(84.9), 'strong');
  assert.strictEqual(classify(44), 'poor');
  assert.strictEqual(classify(null), 'unavailable');
});

test('mergeConfig: weights must sum to 1', () => {
  assert.throws(() => mergeConfig({ weights: { currencyPressure: 0.5, efficiency: 0.5, h4: 0.5, renko: 0.5, gapExpansion: 0.5 } }), /sum to 1/);
  assert.doesNotThrow(() => mergeConfig({}));
});
