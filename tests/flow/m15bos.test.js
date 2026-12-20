'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { m15BosLast24 } = require('../../api/inverted-flow');

const M15 = 15 * 60 * 1000;
const T0 = Date.parse('2026-12-01T00:00:00Z');
// Build M15 candles from compact [high, low, close] triples (open ignored by the BoS rule).
function candles(triples) {
  return triples.map((t, i) => ({ openMs: T0 + i * M15, high: t[0], low: t[1], close: t[2] }));
}
// cutoff well after the last candle completes, so every candle counts as COMPLETED.
const cutoffAfter = (n) => T0 + n * M15 + M15 + 1;

test('m15BosLast24: UP break when the latest close clears the prior-2-bar high', () => {
  const cs = candles([
    [1.1010, 1.1000, 1.1005],
    [1.1012, 1.1002, 1.1008],
    [1.1020, 1.1006, 1.1018], // closes above max(1.1012, 1.1010) → UP break
  ]);
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 24), 'up');
});

test('m15BosLast24: DOWN break when the latest close breaks the prior-2-bar low', () => {
  const cs = candles([
    [1.1010, 1.1000, 1.1005],
    [1.1008, 1.0998, 1.1002],
    [1.1004, 1.0990, 1.0992], // closes below min(1.0998, 1.1000) → DOWN break
  ]);
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 24), 'down');
});

test('m15BosLast24: the MOST RECENT break within the window wins', () => {
  const cs = candles([
    [1.1010, 1.1000, 1.1005],
    [1.1012, 1.1002, 1.1008],
    [1.1030, 1.1006, 1.1028], // UP break
    [1.1031, 1.1004, 1.1020],
    [1.1025, 1.0995, 1.0996], // later DOWN break → final answer
  ]);
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 24), 'down');
});

test('m15BosLast24: a break OUTSIDE the lookback window is ignored', () => {
  // bar 2 is an UP break, but with lookback=2 only the last 2 bars (indexes 3,4) are scanned,
  // and neither of those breaks its own prior-2 range → null.
  const cs = candles([
    [1.1010, 1.1000, 1.1005],
    [1.1012, 1.1002, 1.1008],
    [1.1030, 1.1006, 1.1028], // UP break (index 2) — outside a 2-bar lookback
    [1.1031, 1.1020, 1.1026], // inside range of prior 2 (no break)
    [1.1032, 1.1021, 1.1027], // inside range of prior 2 (no break)
  ]);
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 2), null);
});

test('m15BosLast24: not-yet-completed candles (open+15m > cutoff) are excluded', () => {
  const cs = candles([
    [1.1010, 1.1000, 1.1005],
    [1.1012, 1.1002, 1.1008],
    [1.1020, 1.1006, 1.1018], // would be an UP break, but we cut off before it completes
  ]);
  // cutoff lands DURING the 3rd candle → only the first two count → too few bars → null.
  assert.strictEqual(m15BosLast24(cs, T0 + 2 * M15 + 1, 24), null);
});

test('m15BosLast24: no break → null; too few candles → null', () => {
  const flat = candles([[1.1010, 1.1000, 1.1005], [1.1011, 1.1001, 1.1006], [1.1010, 1.1002, 1.1007]]);
  assert.strictEqual(m15BosLast24(flat, cutoffAfter(flat.length), 24), null);
  assert.strictEqual(m15BosLast24(candles([[1.1, 1.0, 1.05], [1.1, 1.0, 1.05]]), cutoffAfter(2), 24), null);
  assert.strictEqual(m15BosLast24([], 0, 24), null);
});
