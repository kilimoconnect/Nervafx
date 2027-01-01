'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { pairRenko } = require('../../api/performance-v2');

const closes = (vals) => vals.map((v, i) => ({ ms: (i + 1) * 900000, close: v }));

test('pairRenko: steady rise → observed lean +1, run starts at the first brick', () => {
  const vals = []; for (let i = 0; i < 20; i++) vals.push(100 + i);   // +1 per step
  const r = pairRenko(closes(vals), 3, false);
  assert.ok(r && r.blocks.length > 0);
  assert.strictEqual(r.observedDir, 1);
  assert.ok(r.blocks.every((b) => b.dir === 1));
  assert.strictEqual(r.runStartMs, r.blocks[0].ms);
});

test('pairRenko: steady fall → observed lean −1', () => {
  const vals = []; for (let i = 0; i < 20; i++) vals.push(100 - i);
  const r = pairRenko(closes(vals), 3, false);
  assert.strictEqual(r.observedDir, -1);
  assert.ok(r.blocks.every((b) => b.dir === -1));
});

test('pairRenko: rise then fall → observed lean −1, run starts at the reversal', () => {
  const vals = []; for (let i = 0; i < 12; i++) vals.push(100 + i); for (let i = 1; i <= 12; i++) vals.push(111 - i);
  const r = pairRenko(closes(vals), 3, false);
  assert.strictEqual(r.observedDir, -1);
  const firstDown = r.blocks.find((b) => b.dir === -1);
  assert.strictEqual(r.runStartMs, firstDown.ms);
});

test('pairRenko: too few / flat observations → null', () => {
  assert.strictEqual(pairRenko(closes([100, 100]), 3, false), null);
  assert.strictEqual(pairRenko(closes([100, 100, 100, 100]), 3, false), null);  // no movement → no bricks
});
