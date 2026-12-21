'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { m15BosLast24 } = require('../../api/inverted-flow');

const M15 = 15 * 60 * 1000;
const T0 = Date.parse('2026-12-01T00:00:00Z');
// Build M15 candles from compact [high, low, close] triples.
function candles(triples) {
  return triples.map((t, i) => ({ openMs: T0 + i * M15, high: t[0], low: t[1], close: t[2] }));
}
const cutoffAfter = (n) => T0 + n * M15 + M15 + 1; // all n candles completed

// 24 range candles whose highs/lows stay inside [lo, hi], then a 25th candle that breaks out.
function rangeThenBreak(hi, lo, breakClose) {
  const mid = (hi + lo) / 2;
  const range = Array.from({ length: 24 }, (_, i) => [hi - 0.0002, lo + 0.0002, mid + (i % 2 ? 0.0001 : -0.0001)]);
  range.push([Math.max(hi, breakClose) + 0.0001, Math.min(lo, breakClose) - 0.0001, breakClose]);
  return candles(range);
}

test('m15BosLast24: UP = latest candle closes ABOVE the previous 24 candles\' high', () => {
  const cs = rangeThenBreak(1.1050, 1.1000, 1.1055); // prior-24 high = 1.1048; 1.1055 > it
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 24), 'up');
});

test('m15BosLast24: DOWN = latest candle closes BELOW the previous 24 candles\' low', () => {
  const cs = rangeThenBreak(1.1050, 1.1000, 1.0995); // prior-24 low = 1.1002; 1.0995 < it
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 24), 'down');
});

test('m15BosLast24: latest close INSIDE the previous 24-candle range → null', () => {
  const cs = rangeThenBreak(1.1050, 1.1000, 1.1025); // 1.1025 is within [1.1002, 1.1048]
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 24), null);
});

test('m15BosLast24: only the LATEST completed candle counts (an earlier breakout that is not last → null)', () => {
  // A breakout bar in the middle, then the final bar closes back inside the range → null.
  const cs = rangeThenBreak(1.1050, 1.1000, 1.1060); // 25 bars, last one breaks up
  cs.push({ openMs: T0 + 25 * M15, high: 1.1049, low: 1.1001, close: 1.1030 }); // 26th closes back inside
  // now the prior-24 window for the last bar includes the breakout bar's extreme, and 1.1030 is inside → null
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 24), null);
});

test('m15BosLast24: not-yet-completed latest candle (open+15m > cutoff) is excluded', () => {
  const cs = rangeThenBreak(1.1050, 1.1000, 1.1055); // 25 bars; breakout is the last (index 24)
  // cut off DURING the breakout bar → it drops → only 24 range bars remain → fewer than 25 → null
  assert.strictEqual(m15BosLast24(cs, T0 + 24 * M15 + 1, 24), null);
});

test('m15BosLast24: fewer than lookback+1 completed candles → null', () => {
  const cs = candles(Array.from({ length: 20 }, () => [1.1010, 1.1000, 1.1005]));
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 24), null);
  assert.strictEqual(m15BosLast24([], 0, 24), null);
});

test('m15BosLast24: respects a custom lookback window', () => {
  // 5 flat range candles then a breakout; with lookback=5 it fires, matching the smaller window.
  const cs = candles([
    [1.1010, 1.1000, 1.1005], [1.1011, 1.1001, 1.1006], [1.1012, 1.1002, 1.1007],
    [1.1010, 1.1000, 1.1005], [1.1011, 1.1001, 1.1006],
    [1.1030, 1.1005, 1.1025], // closes 1.1025 > prior-5 high 1.1012 → up
  ]);
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 5), 'up');
});
