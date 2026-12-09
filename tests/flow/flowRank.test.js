'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { flowRankScore } = require('../../research/flow/flowRank');

const M15 = 900000;
const H = 3600000;
const CUT = 1000 * M15;
const START = CUT - 12 * H;

// Build ascending M15 candles from closes, ending so the LAST closes exactly at CUT.
function candles(closes) {
  const n = closes.length;
  return closes.map((c, i) => ({ openMs: CUT - (n - i) * M15, close: c }));
}
// A per-currency index series {ms,pp} spanning the window, linear pp0→pp1.
function series(pp0, pp1, n) {
  n = n || 48; const ms = [], pp = [];
  for (let i = 0; i < n; i++) { ms.push(START + i * M15); pp.push(pp0 + (pp1 - pp0) * (i / (n - 1))); }
  return { ms, pp };
}
const upLegs = () => ({ buy: series(0, 0.5), sell: series(0, -0.4) });   // both legs correct for a long

test('a clean favourable uptrend scores high on structure and smoothness', () => {
  const closes = []; for (let i = 0; i < 48; i++) closes.push(1.1000 + i * 0.0002);   // steady rise
  const { buy, sell } = upLegs();
  const r = flowRankScore(candles(closes), buy, sell, true, CUT, 12 * H, M15);
  assert.ok(r && r.score > 0);
  assert.ok(Math.abs(r.smooth - 1) < 1e-9, 'a monotone run is perfectly smooth');
  assert.ok(Math.abs(r.rangePos - 1) < 1e-9, 'closing at the favourable extreme');
  assert.ok(r.trendFit > 0.99, 'near-perfect linear trend fit');
  assert.ok(Math.abs(r.structure - 1) < 1e-9, 'structure = ½·rangePos + ½·trendFit ≈ 1');
  assert.strictEqual(r.legDir, 1, 'both legs trending the right way');
});

test('STRUCTURE leads: a cleaner pair outranks a bigger-but-stalled mover even with a flatter leg', () => {
  // A: gentle, clean steady rise that closes at its highs (strong structure, smooth); buyer leg nearly flat.
  const aCloses = []; for (let i = 0; i < 48; i++) aCloses.push(1.1000 + i * 0.00010);
  const A = flowRankScore(candles(aCloses), series(0, 0.02), series(0, -0.40), true, CUT, 12 * H, M15);
  // B: a bigger spike early (both legs strong) that then PULLS BACK well off its highs (weak structure/smooth).
  const bCloses = [];
  for (let i = 0; i < 24; i++) bCloses.push(1.1000 + i * 0.00060);           // sharp run up to 1.1138
  for (let i = 0; i < 24; i++) bCloses.push(1.1138 - (i + 1) * 0.00030);     // then drift well back down
  const B = flowRankScore(candles(bCloses), series(0, 0.40), series(0, -0.40), true, CUT, 12 * H, M15);
  assert.ok(B.movement > A.movement, 'B moved more in net %');
  assert.ok(A.rangePos > B.rangePos, 'A is closing nearer its highs; B pulled back');
  assert.ok(A.smooth > B.smooth, 'A is the cleaner path');
  assert.ok(A.score > B.score, 'the cleaner-structure pair ranks first despite a flat leg and less movement');
});

test('leg direction is directional, not magnitude: both=1, one=0.5, neither=0', () => {
  const closes = []; for (let i = 0; i < 48; i++) closes.push(1.1000 + i * 0.0002);
  const both = flowRankScore(candles(closes), series(0, 0.5), series(0, -0.4), true, CUT, 12 * H, M15);
  const one = flowRankScore(candles(closes), series(0, 0.5), series(0, 0.3), true, CUT, 12 * H, M15);   // sell rose (wrong)
  const none = flowRankScore(candles(closes), series(0, -0.5), series(0, 0.3), true, CUT, 12 * H, M15);  // both wrong
  assert.strictEqual(both.legDir, 1);
  assert.strictEqual(one.legDir, 0.5);
  assert.strictEqual(none.legDir, 0);
  assert.strictEqual(none.score, 0, 'both legs contrary zeroes the score');
  // A tiny buyer move still counts as the right direction (magnitude does not matter).
  const tiny = flowRankScore(candles(closes), series(0, 0.001), series(0, -0.4), true, CUT, 12 * H, M15);
  assert.strictEqual(tiny.legDir, 1, 'a small-but-correct leg gets full directional credit');
});

test('against-trend movement → 0 → score 0 (pair sinks, not dropped)', () => {
  const closes = []; for (let i = 0; i < 48; i++) closes.push(1.1000 - i * 0.0002);   // falling, but LONG
  const { buy, sell } = upLegs();
  const r = flowRankScore(candles(closes), buy, sell, true, CUT, 12 * H, M15);
  assert.strictEqual(r.movement, 0);
  assert.strictEqual(r.score, 0);
});

test('a choppy round-trip is penalised on smoothness and trend fit', () => {
  const up = []; for (let i = 0; i < 48; i++) up.push(1.1000 + i * 0.0002);
  const zig = []; for (let i = 0; i < 48; i++) zig.push(1.1000 + (i % 2 ? 0.0002 : 0) + i * 0.00004);
  const { buy, sell } = upLegs();
  const clean = flowRankScore(candles(up), buy, sell, true, CUT, 12 * H, M15);
  const choppy = flowRankScore(candles(zig), buy, sell, true, CUT, 12 * H, M15);
  assert.ok(choppy.smooth < clean.smooth);
  assert.ok(choppy.trendFit < clean.trendFit);
});

test('SHORT lean: a falling pair closing at its lows is favourable', () => {
  const closes = []; for (let i = 0; i < 48; i++) closes.push(1.1000 - i * 0.0002);
  // leanUp=false → favourable is DOWN; buy(green) currency should rise, sell(red) should fall.
  const r = flowRankScore(candles(closes), series(0, 0.5), series(0, -0.4), false, CUT, 12 * H, M15);
  assert.ok(r.movement > 0, 'a short on a falling pair has favourable movement');
  assert.ok(Math.abs(r.rangePos - 1) < 1e-9, 'closing at the lows is the favourable extreme for a short');
  assert.ok(r.trendFit > 0.99);
});

test('too little data → null; deterministic otherwise', () => {
  assert.strictEqual(flowRankScore(candles([1.10, 1.11]), series(0, 0.5), series(0, -0.4), true, CUT, 12 * H, M15), null);
  const closes = []; for (let i = 0; i < 48; i++) closes.push(1.1000 + i * 0.00015);
  const a = flowRankScore(candles(closes), series(0, 0.5), series(0, -0.4), true, CUT, 12 * H, M15);
  const b = flowRankScore(candles(closes), series(0, 0.5), series(0, -0.4), true, CUT, 12 * H, M15);
  assert.deepStrictEqual(a, b);
});
