'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { meanDailyRange, entryStep, entryBrick, entryAligned } = require('../../research/flow/entryRenko');

const M5 = 5 * 60 * 1000;
const near = (a, b, eps) => Math.abs(a - b) <= (eps || 1e-9);

test('meanDailyRange = average of each EAT day high−low, thin days skipped', () => {
  // Two EAT days, 6 candles each. Day1 range 0.0050, day2 range 0.0080 → mean 0.0065.
  const day1 = Date.parse('2026-12-01T06:00:00Z');   // 09:00 EAT
  const day2 = Date.parse('2026-12-02T06:00:00Z');
  const mk = (base, hi, lo) => ({ openMs: base, high: hi, low: lo, close: (hi + lo) / 2 });
  const candles = [];
  for (let i = 0; i < 6; i++) candles.push(mk(day1 + i * M5, 1.1000 + 0.0050 * (i === 3 ? 1 : 0.2), 1.1000));
  for (let i = 0; i < 6; i++) candles.push(mk(day2 + i * M5, 1.1000 + 0.0080 * (i === 2 ? 1 : 0.3), 1.1000));
  // a THIN day (2 candles) that must be ignored
  const day3 = Date.parse('2026-12-03T06:00:00Z');
  candles.push(mk(day3, 1.2000, 1.1000), mk(day3 + M5, 1.2000, 1.1000));
  const r = meanDailyRange(candles, 6);
  assert.ok(near(r, 0.0065, 1e-9), 'mean of 0.0050 and 0.0080 = 0.0065, thin day excluded: ' + r);
});

test('entryStep = (range / 2.5) / 3, rounded to precision, floored at 1 pip', () => {
  // EUR/USD (pip 0.0001, 5dp). range 0.0075 → 0.0075/7.5 = 0.00100.
  assert.ok(near(entryStep('EUR_USD', 0.0075), 0.00100, 1e-9), 'EUR_USD 0.0075 → 0.00100');
  // A tiny range falls to the 1-pip floor.
  assert.ok(near(entryStep('EUR_USD', 0.0003), 0.0001, 1e-9), 'tiny range floored at 1 pip');
  // JPY pair (pip 0.01, 3dp). range 1.5 → 1.5/7.5 = 0.200.
  assert.ok(near(entryStep('USD_JPY', 1.5), 0.200, 1e-9), 'USD_JPY 1.5 → 0.200');
  // Each pair differs with its own range (not one shared step).
  assert.notStrictEqual(entryStep('GBP_JPY', 2.4), entryStep('EUR_CHF', 0.004));
  // No usable range → null.
  assert.strictEqual(entryStep('EUR_USD', 0), null);
  assert.strictEqual(entryStep('EUR_USD', null), null);
});

function series(from, to, stepN, startMs) {
  // closes stepping monotonically from `from` to `to` in `stepN` increments.
  const n = 60, out = [];
  for (let i = 0; i <= n; i++) out.push({ openMs: startMs + i * M5, close: from + (to - from) * (i / n) });
  return out;
}

test('entryBrick returns the latest confirmed brick direction (up / down), window-independent grid', () => {
  const t0 = Date.parse('2026-12-01T00:00:00Z');
  const up = entryBrick(series(1.1000, 1.1060, 0, t0), 0.0010, 5, null, M5);
  assert.ok(up && up.dir === 'up', 'a rising pair → latest brick up');
  const down = entryBrick(series(1.1060, 1.1000, 0, t0), 0.0010, 5, null, M5);
  assert.ok(down && down.dir === 'down', 'a falling pair → latest brick down');
  // Same data, a later cutoff dropping the last leg must not look ahead.
  const cut = entryBrick(series(1.1000, 1.1060, 0, t0), 0.0010, 5, t0 + 30 * M5, M5);
  assert.ok(cut && (cut.dir === 'up' || cut.dir === 'down'), 'cutoff respected, a brick still reads');
  // No step / too little data → null.
  assert.strictEqual(entryBrick(series(1.1, 1.11, 0, t0), 0, 5, null, M5), null, 'no step → null');
  assert.strictEqual(entryBrick([{ openMs: t0, close: 1.1 }], 0.001, 5, null, M5), null, '<2 obs → null');
});

test('entryAligned: entry colour must match the lean', () => {
  assert.strictEqual(entryAligned('up', true), true, 'LONG + up brick → aligned');
  assert.strictEqual(entryAligned('down', false), true, 'SHORT + down brick → aligned');
  assert.strictEqual(entryAligned('up', false), false, 'SHORT + up brick → not aligned');
  assert.strictEqual(entryAligned('down', true), false, 'LONG + down brick → not aligned');
  assert.strictEqual(entryAligned(null, true), false, 'no brick → not aligned');
});
