'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { flowRankScore } = require('../../research/flow/flowRank');

const M15 = 900000;
const H = 3600000;
const CUT = 1000 * M15;                 // an arbitrary cutoff well past 12h of bars
const START = CUT - 12 * H;

// Build ascending M15 candles from an array of closes, ending so the LAST closes exactly at CUT.
function candles(closes) {
  const n = closes.length;
  return closes.map((c, i) => {
    const openMs = CUT - (n - i) * M15;   // last bar: openMs = CUT - M15, closes at CUT
    return { openMs, close: c };
  });
}
// A per-currency index series {ms,pp} spanning the window, linear from pp0 to pp1.
function series(pp0, pp1, n) {
  n = n || 48;
  const ms = [], pp = [];
  for (let i = 0; i < n; i++) { ms.push(START + i * M15); pp.push(pp0 + (pp1 - pp0) * (i / (n - 1))); }
  return { ms, pp };
}

test('a clean favourable uptrend scores > 0 on all four factors', () => {
  const closes = []; for (let i = 0; i < 48; i++) closes.push(1.1000 + i * 0.0002);   // steady rise
  const buy = series(0, 0.8);     // buy currency rises (favourable)
  const sell = series(0, -0.6);   // sell currency falls (favourable)
  const r = flowRankScore(candles(closes), buy, sell, true, CUT, 12 * H, M15);
  assert.ok(r && r.score > 0, 'positive composite score');
  assert.ok(r.movement > 0, 'favourable movement');
  assert.ok(r.buyerSeller > 0 && Math.abs(r.buyerSeller - 0.6) < 1e-9, 'weaker leg (sell 0.6) drives buyer/seller');
  assert.ok(Math.abs(r.smooth - 1) < 1e-9, 'a monotone run is perfectly smooth');
  assert.ok(Math.abs(r.structure - 1) < 1e-9, 'every step is in the lean direction');
});

test('against-trend movement → movement 0 → score 0 (pair sinks, not dropped)', () => {
  const closes = []; for (let i = 0; i < 48; i++) closes.push(1.1000 - i * 0.0002);   // falling, but LONG
  const r = flowRankScore(candles(closes), series(0, 0.8), series(0, -0.6), true, CUT, 12 * H, M15);
  assert.ok(r, 'still returns a score object');
  assert.strictEqual(r.movement, 0, 'no favourable movement for a long that fell');
  assert.strictEqual(r.score, 0, 'product collapses to 0');
});

test('a choppy round-trip is penalised by smoothness', () => {
  const up = []; for (let i = 0; i < 48; i++) up.push(1.1000 + i * 0.0002);
  const zig = []; for (let i = 0; i < 48; i++) zig.push(1.1000 + (i % 2 === 0 ? 0 : 0.0002) + i * 0.00004);
  const clean = flowRankScore(candles(up), series(0, 0.8), series(0, -0.6), true, CUT, 12 * H, M15);
  const choppy = flowRankScore(candles(zig), series(0, 0.8), series(0, -0.6), true, CUT, 12 * H, M15);
  assert.ok(choppy.smooth < clean.smooth, 'the zig-zag path is less efficient');
});

test('a one-sided pair (seller not favourable) gets buyerSeller 0 → score 0', () => {
  const closes = []; for (let i = 0; i < 48; i++) closes.push(1.1000 + i * 0.0002);
  const buy = series(0, 0.8);     // buyer rises (favourable)
  const sell = series(0, 0.3);    // seller ALSO rises → NOT favourable for a sell leg
  const r = flowRankScore(candles(closes), buy, sell, true, CUT, 12 * H, M15);
  assert.strictEqual(r.buyerSeller, 0, 'the weaker (seller) leg contributes 0');
  assert.strictEqual(r.score, 0);
});

test('SHORT lean: a falling pair with falling base is favourable', () => {
  const closes = []; for (let i = 0; i < 48; i++) closes.push(1.1000 - i * 0.0002);   // falling
  // leanUp=false → favourable move is DOWN; buy(green) currency is the one that should rise, sell should fall.
  const r = flowRankScore(candles(closes), series(0, 0.8), series(0, -0.6), false, CUT, 12 * H, M15);
  assert.ok(r.movement > 0, 'a short on a falling pair has favourable movement');
  assert.ok(Math.abs(r.structure - 1) < 1e-9, 'every down step is favourable for a short');
});

test('too little data → null', () => {
  const r = flowRankScore(candles([1.10, 1.11]), series(0, 0.8), series(0, -0.6), true, CUT, 12 * H, M15);
  assert.strictEqual(r, null);
});

test('deterministic — same inputs give the same score', () => {
  const closes = []; for (let i = 0; i < 48; i++) closes.push(1.1000 + i * 0.00015);
  const a = flowRankScore(candles(closes), series(0, 0.5), series(0, -0.4), true, CUT, 12 * H, M15);
  const b = flowRankScore(candles(closes), series(0, 0.5), series(0, -0.4), true, CUT, 12 * H, M15);
  assert.deepStrictEqual(a, b);
});
