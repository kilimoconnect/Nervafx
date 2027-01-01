'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  computePerformanceV2, ccyStrengthSeries, brickStats, recoveryOf, independentBreadth6,
} = require('../../src/performanceV2');
const { CURRENCIES, PAIRS } = require('../../research/strength/config');

const zvec = (partial = {}) => { const v = {}; for (const c of CURRENCIES) v[c] = partial[c] || 0; return v; };
const scale = (v, k) => { const o = {}; for (const c of CURRENCIES) o[c] = v[c] * k; return o; };
const RANKED = zvec({ USD: 0.7, EUR: 0.5, GBP: 0.3, JPY: 0.1, CHF: -0.1, CAD: -0.3, AUD: -0.5, NZD: -0.7 });
const expectedDirs = (vec, t) => { const o = {}; for (const p of PAIRS) { const [b, q] = p.split('_'); const g = vec[b] - vec[q]; o[p] = g > t ? 1 : g < -t ? -1 : 0; } return o; };

function makeEvents(strengthSeq) {
  const events = []; const idx = zvec();
  events.push({ n: 0, ms: 0, idx: Object.assign({}, idx) });
  strengthSeq.forEach((v, k) => { for (const c of CURRENCIES) idx[c] += v[c]; events.push({ n: k + 1, ms: (k + 1) * 900000, idx: Object.assign({}, idx) }); });
  return events;
}

test('ccyStrengthSeries: K=1 → length events−1, vec = per-event delta', () => {
  const ev = makeEvents([scale(RANKED, 0.1), scale(RANKED, 0.2)]);
  const s = ccyStrengthSeries(ev, 1);
  assert.strictEqual(s.length, 2);
  assert.ok(Math.abs(s[0].vec.USD - 0.07) < 1e-9);   // 0.1*0.7
});

test('brickStats: counts, signed current run, favourable run history', () => {
  const r = brickStats([1, 1, -1, 1, 1, 1], 1);
  assert.strictEqual(r.favBricks, 5);
  assert.strictEqual(r.oppBricks, 1);
  assert.strictEqual(r.curSeq, 3);
  assert.deepStrictEqual(r.favRuns, [2, 3]);
  // SELL: same bricks, dir −1 → fav/opp swap, current run opposing (negative).
  const s = brickStats([1, 1, -1, 1, 1, 1], -1);
  assert.strictEqual(s.favBricks, 1);
  assert.strictEqual(s.oppBricks, 5);
  assert.strictEqual(s.curSeq, -3);
});

test('recoveryOf: pullback then partial recovery; monotonic → no pullback', () => {
  const r = recoveryOf([1.0, 1.1, 1.2, 1.1, 1.15], 1);
  assert.strictEqual(r.hadPullback, true);
  assert.ok(Math.abs(r.recoveredPct - 0.5) < 1e-9);
  assert.strictEqual(r.newProgress, false);
  assert.strictEqual(recoveryOf([1.0, 1.1, 1.2, 1.3], 1).hadPullback, false);
  // new high after dip → newProgress true
  const r2 = recoveryOf([1.0, 1.2, 1.1, 1.3], 1);
  assert.strictEqual(r2.hadPullback, true);
  assert.strictEqual(r2.newProgress, true);
});

test('independentBreadth6: excludes the target pair; aligned market → 100%', () => {
  const observed = expectedDirs(RANKED, 0.02);
  const b = independentBreadth6('USD', 'EUR_USD', RANKED, observed, 0.02);
  assert.ok(Math.abs(b - 100) < 1e-9);               // USD strong, all 6 other relations confirm
  // neutral pressure → null
  assert.strictEqual(independentBreadth6('USD', 'EUR_USD', zvec(), observed, 0.02), null);
});

test('computePerformanceV2: integration — market available + ranked pairs with market context', () => {
  // 46 events ramping in the RANKED direction (enough for normalization).
  const seq = []; for (let i = 1; i <= 46; i++) seq.push(scale(RANKED, i / 46));
  const events = makeEvents(seq);
  const cutoffMs = events[events.length - 1].ms;
  const observedPairDir = expectedDirs(RANKED, 0.02);
  // GBP_JPY: base GBP(0.3) > quote JPY(0.1) → favourable for dir +1.
  const closes = []; for (let k = 6; k < events.length; k++) closes.push({ ms: events[k].ms, close: 150 + (k - 6) * 0.1 });
  const qualified = [{
    pair: 'GBP_JPY', dir: 1, triggerMs: events[6].ms, legAnchorMs: events[30].ms,
    closes, pip: 0.01, h4RawTrigger: 0.5, h4RawLeg: 0.6, bricks: [1, 1, -1, 1, 1, 1, 1],
  }];
  const r = computePerformanceV2({ events, K: 1, cutoffMs, observedPairDir, qualified });
  assert.strictEqual(r.available, true);
  assert.strictEqual(r.market.available, true);
  assert.strictEqual(r.pairs.length, 1);
  const p = r.pairs[0];
  assert.strictEqual(p.pair, 'GBP_JPY');
  assert.ok(p.pps == null || (p.pps >= 0 && p.pps <= 100));
  assert.ok(['full', 'provisional', 'unavailable'].includes(p.confidence));
  assert.strictEqual(p.marketContext.mis, r.market.mis);   // market context attached, not folded in
  assert.ok(p.components.currencyPressure.gapMagnitude > 50, 'GBP>JPY gap is favourable');
});

test('computePerformanceV2: empty events → unavailable', () => {
  assert.strictEqual(computePerformanceV2({ events: [], K: 1 }).available, false);
});
