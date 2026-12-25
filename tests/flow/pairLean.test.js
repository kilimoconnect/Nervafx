'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { currentPairLeanEpisode } = require('../../research/flow/performance');
const { pairDailyRangeFromBuilt, stepFromRange } = require('../../research/flow/calibration');
const { runBlocks } = require('../../research/flow/blocks');
const { dirSeries } = require('../../research/flow/ranking');

// Hourly bars on a weekday (Mon 21 Dec 2026) so businessDurationMs == clock time (no weekend).
const T0 = Date.parse('2026-12-21T00:00:00Z');
const H = 3600000;
const msFor = (n) => Array.from({ length: n }, (_, i) => T0 + i * H);
const TOL = 3 * H; // bridge lapses up to 3h of trading time

test('currentPairLeanEpisode: a continuous lean spans from its first brick', () => {
  const dir = ['down', 'down', 'down', 'down', 'down', 'down'];
  const ep = currentPairLeanEpisode(dir, msFor(dir.length), TOL, 0);
  assert.strictEqual(ep.lean, 'down');
  assert.strictEqual(ep.startIdx, 0);
});

test('currentPairLeanEpisode: a BRIEF opposite dip (< tolerance) is bridged — episode holds', () => {
  //            0      1      2      3      4     5     6     7       8      9
  const dir = ['down','down','down','down','down','up','up','down','down','down'];
  const ep = currentPairLeanEpisode(dir, msFor(dir.length), TOL, 0);
  assert.strictEqual(ep.lean, 'down');
  assert.strictEqual(ep.startIdx, 0, 'the 2h up dip is bridged, not a reset');
});

test('currentPairLeanEpisode: a SUSTAINED flip (> tolerance) starts a new episode', () => {
  //            0      1      2      3      4     5    6    7    8    9    10   11
  const dir = ['down','down','down','down','down','up','up','up','up','up','up','up'];
  const ep = currentPairLeanEpisode(dir, msFor(dir.length), TOL, 0);
  assert.strictEqual(ep.lean, 'up', 'pair colour flipped and held → new lean');
  assert.ok(ep.startIdx >= 5, 'new episode starts in the up run, not at 0');
});

test('currentPairLeanEpisode: null (no confirmed brick) beyond tolerance ends the setup', () => {
  const dir = ['down', 'down', null, null, null, null, null, null];
  const ep = currentPairLeanEpisode(dir, msFor(dir.length), TOL, 0);
  assert.strictEqual(ep.lean, null);
  assert.strictEqual(ep.startIdx, -1);
});

test('currentPairLeanEpisode: flipTol=0 is strict — any opposite bar ends the prior episode', () => {
  const dir = ['down', 'down', 'down', 'up', 'down', 'down'];
  const ep = currentPairLeanEpisode(dir, msFor(dir.length), 0, 0);
  assert.strictEqual(ep.lean, 'down');
  assert.strictEqual(ep.startIdx, 4, 'strict: the final down run starts a fresh episode');
});

test('pairDailyRangeFromBuilt: per-pair relative-index daily range (base ÷ quote), not a flat step', () => {
  // One EAT day, 4 synchronized bars. rel = base/quote. dayFirst rel = 100/100 = 1.
  // rel series: 1.000, 1.010, 0.990, 1.000 → pp = 0, +1, -1, 0 → range = 2.00 pp.
  const day = Date.parse('2026-12-21T06:00:00Z'); // mid-day EAT, same EAT day for all 4
  const built = {
    ok: true,
    timeline: [day, day + H, day + 2 * H, day + 3 * H],
    index: {
      AAA: [100, 101, 99, 100],
      BBB: [100, 100, 100, 100],
    },
  };
  const range = pairDailyRangeFromBuilt(built, 'AAA', 'BBB', 2);
  assert.ok(Math.abs(range - 2.0) < 1e-6, 'range ≈ 2.00 pp, got ' + range);
  // And the step is derived from THAT range (range / cadence), never a constant.
  const step = stepFromRange(range, { targetBricksPerDay: 2.5, floorPp: 0.1, roundPp: 0.01, fallbackStep: 0.15 });
  assert.ok(Math.abs(step - 0.8) < 1e-6, 'step = 2.0/2.5 = 0.80 pp, got ' + step);
});

test('lean is baseline-invariant: inception-anchored rel gives the SAME current-episode start from any window start', () => {
  // Simulate an immutable INCEPTION-anchored relative index (pp per bar). The pair-colour lean builds an
  // anchor:0 Renko on this. Because the grid is absolute (units = value/step) and the values are immutable,
  // the CURRENT episode start must be identical whether the exposed window begins early or late — which is
  // exactly what the ppIncep fix guarantees (the rebased display pp would have shifted it). Regression for
  // the USD/CHF trigger drift across replay cutoffs.
  const H = 3600000, EAT = 3 * 3600000, step = 0.25;
  // 240 hourly bars with a real episode boundary INSIDE both windows: up-leg, then a sustained DOWN leg,
  // then a sustained UP leg from bar ~100. The current up-episode start (the up-reversal ~bar 100) is after
  // both window starts and is pinned by the down bricks before it — so it must not move with the window.
  const incep = [];
  let v = 10.0; // inception pp well away from 0 (store values are large)
  for (let i = 0; i < 240; i++) {
    if (i < 50) v += 0.05;            // early up-leg (only the early window sees its start)
    else if (i < 100) v -= 0.06;      // sustained DOWN leg (both windows see it → pins the next flip)
    else v += 0.06;                    // sustained UP leg → the CURRENT episode
    incep.push({ ms: T0 + i * H, value: +v.toFixed(4) });
  }
  const leanFrom = (startIdx) => {
    const slice = incep.slice(startIdx);
    const rb = runBlocks(slice, { anchor: 0, step, precision: 3, intervalMs: H });
    const ms = slice.map((o) => o.ms);
    const ld = dirSeries(ms.map((m) => ({ ms: m })), rb.events);
    const ep = currentPairLeanEpisode(ld, ms, 24 * H, EAT);
    return { lean: ep.lean, startMs: ep.startIdx >= 0 ? ms[ep.startIdx] : null };
  };
  const early = leanFrom(0);   // window starts at inception
  const late = leanFrom(40);   // window starts 40 bars later (a slid baseline)
  assert.strictEqual(early.lean, 'up');
  assert.strictEqual(late.lean, 'up');
  assert.ok(early.startMs > T0 + 40 * H, 'episode start is inside both windows (not pinned to an edge)');
  assert.strictEqual(late.startMs, early.startMs, 'current-episode start must not move with the window start');
});

test('pairDailyRangeFromBuilt: missing currency or not-ok build returns null (→ fallback)', () => {
  assert.strictEqual(pairDailyRangeFromBuilt({ ok: false }, 'AAA', 'BBB', 2), null);
  assert.strictEqual(pairDailyRangeFromBuilt({ ok: true, timeline: [1], index: { AAA: [100] } }, 'AAA', 'ZZZ', 2), null);
});
