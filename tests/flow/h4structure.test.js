'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { h4StructureScore } = require('../../research/flow/h4structure');

const C = (open, high, low, close) => ({ open, high, low, close });
// A clean bullish "marubozu" (big up body, tiny symmetric wicks).
const bullBody = (base) => C(base, base + 10.2, base - 0.2, base + 10);
// A clean bearish marubozu (big down body).
const bearBody = (base) => C(base, base + 0.2, base - 10.2, base - 10);
// A doji (tiny body, tiny wicks).
const doji = (base) => C(base, base + 0.3, base - 0.3, base + 0.02);

test('five clean bullish bodies score strongly POSITIVE for a LONG and all align', () => {
  const cs = [bullBody(100), bullBody(110), bullBody(120), bullBody(130), bullBody(140)];
  const r = h4StructureScore(cs, true, { n: 5 });
  assert.ok(r.score > 0.5, `expected >0.5, got ${r.score}`);
  assert.strictEqual(r.aligned, 5);
  assert.strictEqual(r.candles, 5);
});

test('the SAME bullish bodies score strongly NEGATIVE for a SHORT (mirror)', () => {
  const cs = [bullBody(100), bullBody(110), bullBody(120), bullBody(130), bullBody(140)];
  const long = h4StructureScore(cs, true, { n: 5 }).score;
  const short = h4StructureScore(cs, false, { n: 5 }).score;
  assert.ok(short < -0.5, `expected <-0.5, got ${short}`);
  assert.ok(Math.abs(long + short) < 1e-9, 'long and short scores mirror');
  assert.strictEqual(h4StructureScore(cs, false, { n: 5 }).aligned, 0);
});

test('five clean bearish bodies score strongly POSITIVE for a SHORT', () => {
  const cs = [bearBody(140), bearBody(130), bearBody(120), bearBody(110), bearBody(100)];
  const r = h4StructureScore(cs, false, { n: 5 });
  assert.ok(r.score > 0.5, `expected >0.5, got ${r.score}`);
  assert.strictEqual(r.aligned, 5);
});

test('dojis score near zero (no structure in either direction)', () => {
  const cs = [doji(100), doji(100), doji(100), doji(100), doji(100)];
  const r = h4StructureScore(cs, true, { n: 5 });
  assert.ok(Math.abs(r.score) < 0.15, `expected ~0, got ${r.score}`);
});

test('a supportive wick (rejection of the counter-trend side) beats an adverse wick for the same body', () => {
  // small up body; version A rejects the lows (big lower wick = supportive for a LONG);
  // version B is faded from above (big upper wick = adverse for a LONG).
  const supportive = [C(108, 110.2, 100, 110)]; // dnWick 8, upWick 0.2
  const adverse = [C(108, 118, 107.8, 110)];     // upWick 8, dnWick 0.2
  const sA = h4StructureScore(supportive.concat(supportive, supportive), true, { n: 3 }).score;
  const sB = h4StructureScore(adverse.concat(adverse, adverse), true, { n: 3 }).score;
  assert.ok(sA > sB, `supportive ${sA} should beat adverse ${sB}`);
});

test('recency: a strong in-trend candle LAST scores higher than the same candle FIRST', () => {
  const strong = bullBody(100), weak = C(100, 101, 97, 98); // weak = small down body (against a LONG)
  const strongLast = h4StructureScore([weak, weak, weak, weak, strong], true, { n: 5 }).score;
  const strongFirst = h4StructureScore([strong, weak, weak, weak, weak], true, { n: 5 }).score;
  assert.ok(strongLast > strongFirst, `recency: last ${strongLast} > first ${strongFirst}`);
});

test('fewer than minCandles usable candles → null', () => {
  assert.strictEqual(h4StructureScore([bullBody(100), bullBody(110)], true, { n: 5, minCandles: 3 }), null);
  assert.strictEqual(h4StructureScore([], true), null);
});

test('no n → scores EVERY candle passed in (since-trigger window of any length)', () => {
  const cs = [bullBody(100), bullBody(110), bullBody(120), bullBody(130), bullBody(140), bullBody(150), bullBody(160)];
  const r = h4StructureScore(cs, true); // no n → use all 7
  assert.strictEqual(r.candles, 7, `expected all 7 candles, got ${r.candles}`);
  assert.strictEqual(r.aligned, 7);
  assert.ok(r.score > 0.5, `expected >0.5, got ${r.score}`);
});

test('recency is window-size-independent: strong candle LAST beats FIRST in a 7-candle window', () => {
  const strong = bullBody(100), weak = C(100, 101, 97, 98);
  const base = [weak, weak, weak, weak, weak, weak];
  const strongLast = h4StructureScore(base.concat([strong]), true).score;             // all 7
  const strongFirst = h4StructureScore([strong].concat(base), true).score;            // all 7
  assert.ok(strongLast > strongFirst, `recency: last ${strongLast} > first ${strongFirst}`);
});

test('minCandles:1 → a single completed candle since the trigger still scores', () => {
  const r = h4StructureScore([bullBody(100)], true, { minCandles: 1 });
  assert.ok(r && r.candles === 1 && r.score > 0.5, `expected a 1-candle score, got ${JSON.stringify(r)}`);
});
