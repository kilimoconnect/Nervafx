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
// cutoff well after the last candle completes, so every candle counts as COMPLETED.
const cutoffAfter = (n) => T0 + n * M15 + M15 + 1;

// A swing HIGH pivot (K=2) sits at index 2: its high (1.1050) tops the 2 bars on each side. A later
// candle then CLOSES above that swing high → BoS up. Bars after the pivot stay below it until the break.
test('m15BosLast24: UP break = close above a confirmed prior swing HIGH (K=2 fractal)', () => {
  const cs = candles([
    [1.1020, 1.1010, 1.1015],
    [1.1030, 1.1018, 1.1025],
    [1.1050, 1.1030, 1.1040], // swing HIGH pivot (high 1.1050 tops ±2 neighbours)
    [1.1035, 1.1020, 1.1028],
    [1.1033, 1.1018, 1.1026],
    [1.1060, 1.1030, 1.1055], // closes 1.1055 > swing high 1.1050 → UP break
  ]);
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 24), 'up');
});

test('m15BosLast24: DOWN break = close below a confirmed prior swing LOW', () => {
  const cs = candles([
    [1.1040, 1.1030, 1.1035],
    [1.1032, 1.1022, 1.1026],
    [1.1028, 1.1000, 1.1010], // swing LOW pivot (low 1.1000 undercuts ±2 neighbours)
    [1.1030, 1.1015, 1.1022],
    [1.1033, 1.1018, 1.1026],
    [1.1020, 1.0990, 1.0995], // closes 1.0995 < swing low 1.1000 → DOWN break
  ]);
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 24), 'down');
});

test('m15BosLast24: tiny 1-2 pip oscillation does NOT register a break (noise rejected)', () => {
  // Closes wander within a few pips with no bar closing beyond a real swing pivot → null.
  const cs = candles([
    [1.65130, 1.65100, 1.65122],
    [1.65125, 1.65095, 1.65106],
    [1.65128, 1.65100, 1.65112],
    [1.65120, 1.65085, 1.65090],
    [1.65124, 1.65088, 1.65094],
    [1.65130, 1.65100, 1.65118],
    [1.65128, 1.65098, 1.65110],
    [1.65126, 1.65096, 1.65108],
  ]);
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 24), null);
});

test('m15BosLast24: the MOST RECENT break wins (up then a later down)', () => {
  const cs = candles([
    [1.1020, 1.1010, 1.1015],
    [1.1030, 1.1018, 1.1025],
    [1.1050, 1.1030, 1.1040], // swing high
    [1.1035, 1.1020, 1.1028],
    [1.1033, 1.1018, 1.1026],
    [1.1060, 1.1030, 1.1055], // UP break
    [1.1058, 1.1040, 1.1050],
    [1.1045, 1.1005, 1.1008], // swing low forms low here area
    [1.1047, 1.1020, 1.1030],
    [1.1049, 1.1022, 1.1032],
    [1.1040, 1.0995, 1.1000], // closes below the recent swing low → later DOWN break
  ]);
  assert.strictEqual(m15BosLast24(cs, cutoffAfter(cs.length), 24), 'down');
});

test('m15BosLast24: too few completed candles → null', () => {
  assert.strictEqual(m15BosLast24(candles([[1.1, 1.0, 1.05], [1.1, 1.0, 1.05], [1.1, 1.0, 1.05]]), cutoffAfter(3), 24), null);
  assert.strictEqual(m15BosLast24([], 0, 24), null);
});

test('m15BosLast24: not-yet-completed candles (open+15m > cutoff) are excluded', () => {
  const cs = candles([
    [1.1020, 1.1010, 1.1015],
    [1.1030, 1.1018, 1.1025],
    [1.1050, 1.1030, 1.1040],
    [1.1035, 1.1020, 1.1028],
    [1.1033, 1.1018, 1.1026],
    [1.1060, 1.1030, 1.1055], // the breaking bar — cut off before it completes
  ]);
  // cutoff lands DURING the last candle → it is dropped → no break confirmed from the remaining bars.
  assert.strictEqual(m15BosLast24(cs, T0 + 5 * M15 + 1, 24), null);
});
