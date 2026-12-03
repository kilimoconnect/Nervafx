'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { dailyRangeByCcy, stepFromRange, calibrateSteps } = require('../../research/flow/calibration');

// Build a synthetic index: `days` EAT days, `ptsPerDay` hourly points, each currency a triangular
// up-then-down path whose amplitude = ampByCcy[ccy] (so its daily pp range ≈ amplitude).
function builtWith(ampByCcy, days, ptsPerDay) {
  const ccys = Object.keys(ampByCcy);
  const tl = [], index = {}; ccys.forEach((c) => { index[c] = []; });
  for (let d = 0; d < days; d++) {
    const base = Date.UTC(2026, 0, 5 + d, 1, 0, 0); // ~04:00 EAT, well inside one EAT day
    for (let i = 0; i < ptsPerDay; i++) {
      tl.push(base + i * 3600000);
      const tri = i < ptsPerDay / 2 ? i : (ptsPerDay - i); // triangular 0..peak..0
      const frac = tri / (ptsPerDay / 2);                  // 0..1
      ccys.forEach((c) => { index[c].push(100 * (1 + (ampByCcy[c] / 100) * frac)); });
    }
  }
  return { ok: true, timeline: tl, index };
}

test('dailyRangeByCcy: a louder currency has a larger mean daily range', () => {
  const built = builtWith({ AUD: 0.5, EUR: 0.2 }, 3, 20);
  const r = dailyRangeByCcy(built, 10);
  assert.ok(r.AUD > r.EUR, 'AUD range > EUR range');
  assert.ok(Math.abs(r.AUD - 0.5) < 0.05, 'AUD range ≈ its amplitude');
  assert.ok(Math.abs(r.EUR - 0.2) < 0.05, 'EUR range ≈ its amplitude');
});

test('stepFromRange: step = range / target, floored and rounded; null → fallback', () => {
  assert.strictEqual(stepFromRange(0.5, { targetBricksPerDay: 2.5, floorPp: 0.10, roundPp: 0.01, fallbackStep: 0.15 }), 0.2);
  // 0.2/2.5 = 0.08 < floor → floored to 0.10
  assert.strictEqual(stepFromRange(0.2, { targetBricksPerDay: 2.5, floorPp: 0.10, roundPp: 0.01, fallbackStep: 0.15 }), 0.10);
  assert.strictEqual(stepFromRange(null, { targetBricksPerDay: 2.5, floorPp: 0.10, roundPp: 0.01, fallbackStep: 0.15 }), 0.15);
  assert.strictEqual(stepFromRange(0, { targetBricksPerDay: 2.5, fallbackStep: 0.15 }), 0.15);
});

test('calibrateSteps: louder currency gets a larger step; floor + fallback honoured; deterministic', () => {
  const built = builtWith({ AUD: 0.6, JPY: 0.45, EUR: 0.2 }, 4, 20);
  const opts = { targetBricksPerDay: 2.5, floorPp: 0.10, roundPp: 0.01, fallbackStep: 0.15, minPointsPerDay: 10 };
  const a = calibrateSteps(built, opts);
  assert.ok(a.steps.AUD > a.steps.JPY && a.steps.JPY > a.steps.EUR, 'steps ordered by volatility');
  assert.strictEqual(a.steps.EUR, 0.10, 'quiet EUR floored to 0.10');          // 0.2/2.5=0.08 → floor
  assert.ok(Math.abs(a.steps.AUD - 0.24) < 0.011, 'AUD ≈ 0.6/2.5 = 0.24');
  assert.ok(a.meta.EUR.floored === true, 'EUR flagged floored');
  // deterministic: same input → identical output
  const b = calibrateSteps(built, opts);
  assert.deepStrictEqual(a.steps, b.steps);
});

test('calibrateSteps: a currency with no usable days falls back to fallbackStep', () => {
  // only 5 pts/day but minPointsPerDay 10 → every day skipped → range null → fallback.
  const built = builtWith({ AUD: 0.5 }, 3, 5);
  const c = calibrateSteps(built, { targetBricksPerDay: 2.5, fallbackStep: 0.15, minPointsPerDay: 10 });
  assert.strictEqual(c.steps.AUD, 0.15);
  assert.strictEqual(c.ranges.AUD, null);
});
