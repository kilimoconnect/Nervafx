'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { directionRunStart, candleStructure, seriesStructure, structComponent } = require('../../research/strength/structure');

// Build an events array where the EUR/USD pair score flips at a known point.
// idx carries only the two currencies we score; the reference is K events back.
function ev(n, eur, usd) { return { n, ms: n * 60000, idx: { EUR: eur, USD: usd } }; }

test('directionRunStart: finds the ms where the current (buy) run began', () => {
  const K = 2;
  // pair score at i = (EUR_i-EUR_{i-K}) - (USD_i-USD_{i-K}). Make it negative early, then positive.
  // EUR rising, USD flat from event 4 onward → pair score positive (buy) for the latest run.
  const events = [
    ev(0, 0.0, 0.0), ev(1, 0.0, 0.0),
    ev(2, 0.0, 0.5), ev(3, 0.0, 1.0),   // USD stronger → pair score negative (sell)
    ev(4, 0.5, 1.0), ev(5, 1.2, 1.0),   // EUR overtakes → flips to buy here
    ev(6, 2.0, 1.0), ev(7, 3.0, 1.0),
  ];
  const run = directionRunStart(events, K, 'EUR', 'USD');
  assert.strictEqual(run.dir, 1, 'current direction is buy');
  // score(5)=(1.2-0.0)-(1.0-0.5)=+0.7 (buy); score(4)=(0.5-0.0)-(1.0-1.0)=+0.5 (buy);
  // score(3)=(0.0-0.0)-(1.0-0.0)=-1.0 (sell) → run starts at event 4.
  assert.strictEqual(run.startMs, events[4].ms);
});

test('directionRunStart: null when too few events to reference', () => {
  assert.strictEqual(directionRunStart([ev(0, 0, 0), ev(1, 1, 0)], 5, 'EUR', 'USD'), null);
});

const C = (open, high, low, close) => ({ open, high, low, close });

test('candleStructure: strong bullish continuation scores high positive for a buy', () => {
  // Big up-bodies, long lower wicks, each closing above the prior range → BoS continuation.
  const cs = [];
  let base = 1.00;
  for (let i = 0; i < 10; i++) { const o = base, c = base + 0.010; cs.push(C(o, c + 0.001, o - 0.004, c)); base = c; }
  const st = candleStructure(cs, +1, { bosN: 3 });
  assert.ok(st.raw > 0.6, 'raw should be strongly positive, got ' + st.raw);
  assert.ok(st.parts.body > 0.5 && st.parts.dir === 1 && st.bos === true);
});

test('candleStructure: the same candles score strongly NEGATIVE if the trade is a sell', () => {
  const cs = [];
  let base = 1.00;
  for (let i = 0; i < 10; i++) { const o = base, c = base + 0.010; cs.push(C(o, c + 0.001, o - 0.004, c)); base = c; }
  const st = candleStructure(cs, -1, { bosN: 3 });
  assert.ok(st.raw < -0.5, 'raw should be strongly negative for a sell, got ' + st.raw);
});

test('candleStructure: choppy doji-like candles score near zero', () => {
  const cs = [];
  for (let i = 0; i < 8; i++) cs.push(C(1.00, 1.004, 0.996, 1.0005 * (i % 2 ? 1 : 1))); // tiny bodies, symmetric wicks
  const st = candleStructure(cs.map(() => C(1.00, 1.004, 0.996, 1.00)), +1, { bosN: 3 });
  assert.ok(Math.abs(st.raw) < 0.2, 'near-neutral, got ' + st.raw);
});

test('candleStructure: empty window or zero direction → neutral', () => {
  assert.strictEqual(candleStructure([], +1).raw, 0);
  assert.strictEqual(candleStructure([C(1, 1.01, 0.99, 1.005)], 0).raw, 0);
});

test('seriesStructure: a gap steadily widening in the buy direction scores high positive', () => {
  const vals = [0.0, 0.2, 0.5, 0.9, 1.4, 2.0, 2.7, 3.5]; // monotone rising gap
  const st = seriesStructure(vals, +1, { bosN: 3 });
  assert.ok(st.raw > 0.6, 'raw should be strongly positive, got ' + st.raw);
  assert.strictEqual(st.parts.consistency, 1, 'every step in the trade direction');
  assert.strictEqual(st.parts.bos, 1, 'breaks the prior extreme (continuation)');
});

test('seriesStructure: the same rising gap scores strongly NEGATIVE for a sell', () => {
  const vals = [0.0, 0.2, 0.5, 0.9, 1.4, 2.0, 2.7, 3.5];
  const st = seriesStructure(vals, -1, { bosN: 3 });
  assert.ok(st.raw < -0.5, 'raw should be strongly negative for a sell, got ' + st.raw);
});

test('seriesStructure: a choppy flat gap scores near zero', () => {
  const vals = [1.0, 1.02, 0.98, 1.01, 0.99, 1.02, 0.98, 1.0];
  const st = seriesStructure(vals, +1, { bosN: 3 });
  assert.ok(Math.abs(st.raw) < 0.3, 'near-neutral, got ' + st.raw);
});

test('seriesStructure: too few points or zero direction → neutral', () => {
  assert.strictEqual(seriesStructure([1.0], +1).raw, 0);
  assert.strictEqual(seriesStructure([1, 2, 3], 0).raw, 0);
});

test('structComponent maps [-1,1] → [0,1]', () => {
  assert.strictEqual(structComponent(-1), 0);
  assert.strictEqual(structComponent(0), 0.5);
  assert.strictEqual(structComponent(1), 1);
  assert.strictEqual(structComponent(5), 1); // clamped
});
