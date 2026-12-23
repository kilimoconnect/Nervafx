'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { rangeBosLast } = require('../../api/inverted-flow');

const H1 = 60 * 60 * 1000;
const T0 = Date.parse('2026-12-01T00:00:00Z');
// Build H1 candles from compact [high, low, close] triples.
function candles(triples) {
  return triples.map((t, i) => ({ openMs: T0 + i * H1, high: t[0], low: t[1], close: t[2] }));
}
const cutoffAfter = (n) => T0 + n * H1 + H1 + 1; // all n candles completed

// 6 range candles inside [lo, hi], then a 7th candle that closes at breakClose.
function rangeThenBreak(hi, lo, breakClose) {
  const mid = (hi + lo) / 2;
  const range = Array.from({ length: 6 }, (_, i) => [hi - 0.0002, lo + 0.0002, mid + (i % 2 ? 0.0001 : -0.0001)]);
  range.push([Math.max(hi, breakClose) + 0.0001, Math.min(lo, breakClose) - 0.0001, breakClose]);
  return candles(range);
}

test('H1 BoS (6): UP = latest H1 candle closes ABOVE the previous 6 candles\' high', () => {
  const cs = rangeThenBreak(1.1050, 1.1000, 1.1060); // prior-6 high = 1.1048; 1.1060 > it
  assert.strictEqual(rangeBosLast(cs, cutoffAfter(cs.length), 6, H1), 'up');
});

test('H1 BoS (6): DOWN = latest H1 candle closes BELOW the previous 6 candles\' low', () => {
  const cs = rangeThenBreak(1.1050, 1.1000, 1.0990); // prior-6 low = 1.1002; 1.0990 < it
  assert.strictEqual(rangeBosLast(cs, cutoffAfter(cs.length), 6, H1), 'down');
});

test('H1 BoS (6): NULL when the latest close stays inside the prior-6 range', () => {
  const cs = rangeThenBreak(1.1050, 1.1000, 1.1025); // 1.1025 inside [1.1002, 1.1048]
  assert.strictEqual(rangeBosLast(cs, cutoffAfter(cs.length), 6, H1), null);
});

test('H1 BoS (6): NULL with fewer than lookback+1 completed candles', () => {
  const cs = candles([[1.11, 1.10, 1.105], [1.11, 1.10, 1.105], [1.11, 1.10, 1.105]]);
  assert.strictEqual(rangeBosLast(cs, cutoffAfter(cs.length), 6, H1), null);
});

test('H1 BoS (6): only COMPLETED candles count (the forming bar is ignored)', () => {
  const cs = rangeThenBreak(1.1050, 1.1000, 1.1060); // the breakout is the last (7th) bar
  // Cutoff before the 7th bar completes → it is still forming, so no breakout yet.
  const cutoffMidBreak = T0 + 6 * H1 + 1; // 6 bars done, 7th forming
  assert.strictEqual(rangeBosLast(cs, cutoffMidBreak, 6, H1), null);
});
