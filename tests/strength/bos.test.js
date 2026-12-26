'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { bosDir, aggregateH4, H1_MS, M15_MS, H4_MS } = require('../../research/strength/bos');

const C = (openMs, high, low, close) => ({ openMs, high, low, close });

test('bosDir: up break = latest close above the prior-N highest high', () => {
  // prior 6 H1 candles range high 1.10 / low 1.00; latest closes at 1.12 (breaks up).
  const cs = [];
  for (let i = 0; i < 6; i++) cs.push(C(i * H1_MS, 1.10, 1.00, 1.05));
  cs.push(C(6 * H1_MS, 1.13, 1.08, 1.12));
  const cutoff = 7 * H1_MS; // latest candle (open 6h, close 7h) is complete at 7h
  assert.strictEqual(bosDir(cs, 6, H1_MS, cutoff), 'up');
});

test('bosDir: down break = latest close below the prior-N lowest low', () => {
  const cs = [];
  for (let i = 0; i < 6; i++) cs.push(C(i * H1_MS, 1.10, 1.00, 1.05));
  cs.push(C(6 * H1_MS, 1.02, 0.97, 0.98));
  assert.strictEqual(bosDir(cs, 6, H1_MS, 7 * H1_MS), 'down');
});

test('bosDir: no break when the latest close stays inside the prior range', () => {
  const cs = [];
  for (let i = 0; i < 6; i++) cs.push(C(i * H1_MS, 1.10, 1.00, 1.05));
  cs.push(C(6 * H1_MS, 1.09, 1.01, 1.05));
  assert.strictEqual(bosDir(cs, 6, H1_MS, 7 * H1_MS), null);
});

test('bosDir: a still-forming latest candle is excluded (no look-ahead)', () => {
  const cs = [];
  for (let i = 0; i < 25; i++) cs.push(C(i * M15_MS, 1.10, 1.00, 1.05));
  cs.push(C(25 * M15_MS, 1.20, 1.15, 1.18)); // would break up, but...
  // cutoff falls at the OPEN of the last candle → it has not closed yet → excluded → no break.
  assert.strictEqual(bosDir(cs, 24, M15_MS, 25 * M15_MS), null);
  // once it has closed, the break shows.
  assert.strictEqual(bosDir(cs, 24, M15_MS, 26 * M15_MS), 'up');
});

test('bosDir: not enough candles → null', () => {
  const cs = [C(0, 1.1, 1.0, 1.05), C(H1_MS, 1.1, 1.0, 1.05)];
  assert.strictEqual(bosDir(cs, 6, H1_MS, 10 * H1_MS), null);
});

test('aggregateH4 marks a 4-H1 bucket full and a 2-H1 fragment partial', () => {
  const h1 = [];
  for (let i = 0; i < 4; i++) h1.push(C(i * H1_MS, 1 + i * 0.01, 1 - i * 0.01, 1 + i * 0.005)); // 00:00 bucket, 4 candles
  for (let i = 4; i < 6; i++) h1.push(C(i * H1_MS, 1.2, 0.9, 1.1)); // 04:00 bucket, only 2 candles (fragment)
  const h4 = aggregateH4(h1);
  assert.strictEqual(h4.length, 2);
  assert.strictEqual(h4[0].count, 4);
  assert.strictEqual(h4[1].count, 2);
  // fullH4 filter drops the fragment, so with prior-2 there aren't enough full candles → null.
  assert.strictEqual(bosDir(h4, 2, H4_MS, 100 * H4_MS, { fullH4: true }), null);
});
