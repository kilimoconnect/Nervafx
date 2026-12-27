'use strict';
// The pair/index "structures" H1 BoS (bosDirH1) and the participation per-bar H1 BoS (bosBarsForPair)
// must use the SAME prior-6 range rule as the Price Strength / Side-by-Side / Pair Performance views:
// the latest COMPLETED H1 close breaks above the highest high / below the lowest low of the previous 6
// H1 candles. (Replaces the old prior-2 rule.)
const test = require('node:test');
const assert = require('node:assert');
const { bosDirH1, bosBarsForPair } = require('../../api/inverted-flow');

const H1 = 60 * 60 * 1000;
const T0 = Date.parse('2026-12-01T00:00:00Z');
const cand = (triples) => triples.map((t, i) => ({ openMs: T0 + i * H1, high: t[0], low: t[1], close: t[2] }));
// 6 range candles inside [lo,hi] then a 7th that closes at breakClose.
function rangeThenBreak(hi, lo, breakClose) {
  const mid = (hi + lo) / 2;
  const r = Array.from({ length: 6 }, (_, i) => [hi - 0.0002, lo + 0.0002, mid + (i % 2 ? 0.0001 : -0.0001)]);
  r.push([Math.max(hi, breakClose) + 0.0001, Math.min(lo, breakClose) - 0.0001, breakClose]);
  return cand(r);
}

test('bosDirH1: UP when latest H1 close breaks above the previous 6 highs', () => {
  assert.strictEqual(bosDirH1(rangeThenBreak(1.1050, 1.1000, 1.1060)), 'up');
});
test('bosDirH1: DOWN when latest H1 close breaks below the previous 6 lows', () => {
  assert.strictEqual(bosDirH1(rangeThenBreak(1.1050, 1.1000, 1.0990)), 'down');
});
test('bosDirH1: NULL when the latest close stays inside the prior-6 range', () => {
  assert.strictEqual(bosDirH1(rangeThenBreak(1.1050, 1.1000, 1.1025)), null);
});
test('bosDirH1: NULL with fewer than 7 candles (needs 6 prior + 1)', () => {
  assert.strictEqual(bosDirH1(cand([[1.11, 1.10, 1.105], [1.11, 1.10, 1.105], [1.11, 1.10, 1.105]])), null);
});
test('bosDirH1: a break against only the prior TWO (but inside the prior SIX) does NOT fire', () => {
  // Last candle closes above the 2 immediately-prior highs but still below the max high of all 6 →
  // would have been 'up' under the old prior-2 rule, must be null under prior-6.
  const cs = cand([
    [1.2000, 1.1900, 1.1950], // high 1.2000 (within first 4 of the six)
    [1.1500, 1.1400, 1.1450],
    [1.1500, 1.1400, 1.1450],
    [1.1500, 1.1400, 1.1450],
    [1.1300, 1.1200, 1.1250], // prior-2 highs = 1.1300, 1.1300
    [1.1300, 1.1200, 1.1250],
    [1.1350, 1.1250, 1.1320], // closes above 1.1300 (prior-2) but below 1.2000 (prior-6 max) → null
  ]);
  assert.strictEqual(bosDirH1(cs), null);
});

test('bosBarsForPair: per-bar H1 BoS uses prior-6 (fires only after 6 prior H1 highs are cleared)', () => {
  const cs = rangeThenBreak(1.1050, 1.1000, 1.1060); // 7 H1 candles, break on the 7th
  // timeline bars at each H1 completion time
  const timeline = cs.map((c) => c.openMs + H1);
  const out = bosBarsForPair(cs, [], timeline);
  // The 7th bar (index 6) is the first point where 6 prior H1 exist and the break has completed.
  assert.strictEqual(out[6] && out[6].h1, 'up');
  // Earlier bars cannot have an H1 BoS (not enough prior candles / no break yet).
  for (let i = 0; i < 6; i++) assert.ok(!(out[i] && out[i].h1), 'bar ' + i + ' should have no H1 BoS');
});
