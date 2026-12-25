'use strict';
const test = require('node:test');
const assert = require('node:assert');
const inv = require('../../api/inverted-flow');

const H4 = 4 * 3600000, H1 = 3600000;
// Build an H4 bar dict as aggregateH4 emits: { openMs, high, low, close, count }.
const bar = (openMs, high, low, close, count = 4) => ({ openMs, high, low, close, count });

test('aggregateH4: buckets H1 to 4h UTC boundaries and counts H1 per bar', () => {
  const t0 = Date.parse('2026-12-14T00:00:00Z'); // 00:00 UTC bucket start
  const h1 = [0, 1, 2, 3].map((k) => ({ openMs: t0 + k * H1, open: 1, high: 1 + k, low: -k, close: 1 }));
  const bars = inv.aggregateH4(h1);
  assert.strictEqual(bars.length, 1);
  assert.strictEqual(bars[0].openMs, t0);
  assert.strictEqual(bars[0].count, 4);
  assert.strictEqual(bars[0].high, 4);
  assert.strictEqual(bars[0].low, -3);
});

test('h4BosFullContig: a clean in-week DOWN break of the prior-2 full candles', () => {
  const t = Date.parse('2026-12-15T00:00:00Z'); // Tuesday, no weekend nearby
  const bars = [
    bar(t, 110, 100, 105),
    bar(t + H4, 108, 101, 104),
    bar(t + 2 * H4, 106, 99, 98), // closes below min(100,101)=100 → DOWN
  ];
  assert.strictEqual(inv.h4BosFullContig(bars), 'down');
});

test('h4BosFullContig: a clean in-week UP break', () => {
  const t = Date.parse('2026-12-15T00:00:00Z');
  const bars = [
    bar(t, 110, 100, 105),
    bar(t + H4, 108, 101, 104),
    bar(t + 2 * H4, 115, 103, 112), // closes above max(110,108)=110 → UP
  ];
  assert.strictEqual(inv.h4BosFullContig(bars), 'up');
});

test('h4BosFullContig: PARTIAL weekend-fragment candles are excluded (the CHF/JPY case)', () => {
  // Fri last full bars, then two 2-H1 weekend fragments, then Monday opens.
  const fri = Date.parse('2026-12-11T12:00:00Z');
  const sunReopen = Date.parse('2026-12-13T20:00:00Z');
  const mon = Date.parse('2026-12-14T00:00:00Z');
  const bars = [
    bar(fri, 187.85, 187.01, 187.36, 4),       // Fri 12:00 full
    bar(fri + H4, 187.36, 186.99, 187.08, 4),  // Fri 16:00 full
    bar(fri + 2 * H4, 187.12, 186.97, 187.06, 2), // Fri 20:00 FRAGMENT (2 H1)
    bar(sunReopen, 187.51, 187.01, 187.11, 2), // Sun 20:00 FRAGMENT (2 H1)
    bar(mon, 187.16, 186.75, 186.956, 4),      // Mon 00:00 full — closes below the fragment lows
  ];
  // Fragments dropped → prior 2 of Monday's bar are Fri 12:00 & Fri 16:00, but they are NOT contiguous
  // with Monday (weekend gap) → no break forms (waits for fresh full candles).
  assert.strictEqual(inv.h4BosFullContig(bars), null);
});

test('h4BosFullContig: no break across the weekend gap — needs 2 fresh full candles after reopen', () => {
  const fri = Date.parse('2026-12-11T16:00:00Z');
  const mon = Date.parse('2026-12-14T00:00:00Z');
  // First completed Monday bar: prior-2 would be Friday's → non-contiguous → null.
  let bars = [bar(fri, 110, 100, 105), bar(mon, 106, 95, 94)];
  assert.strictEqual(inv.h4BosFullContig(bars), null);
  // After 3 contiguous Monday bars, a break can form.
  bars = [
    bar(fri, 110, 100, 105),
    bar(mon, 104, 99, 101),
    bar(mon + H4, 103, 98, 100),
    bar(mon + 2 * H4, 102, 97, 96), // closes below min(99,98)=98 → DOWN, all 3 contiguous
  ];
  assert.strictEqual(inv.h4BosFullContig(bars), 'down');
});

test('h4BosFullContig: fewer than 3 full candles → null', () => {
  const t = Date.parse('2026-12-15T00:00:00Z');
  assert.strictEqual(inv.h4BosFullContig([bar(t, 110, 100, 105), bar(t + H4, 108, 101, 104)]), null);
});

test('h4BosFullContig: REAL OANDA H4 candles (no count field) are treated as full', () => {
  const t = Date.parse('2026-12-15T00:00:00Z');
  // No `count` on these bars — as loaded from the store for real OANDA H4. They must count as full candles.
  const bars = [
    { openMs: t, high: 110, low: 100, close: 105 },
    { openMs: t + H4, high: 108, low: 101, close: 104 },
    { openMs: t + 2 * H4, high: 106, low: 99, close: 98 }, // closes below min(100,101) → DOWN
  ];
  assert.strictEqual(inv.h4BosFullContig(bars), 'down');
  // ...and the per-bar walk marks it too
  assert.deepStrictEqual(inv.h4BreaksFullContig(bars), [null, null, 'down']);
});

test('bosTierOf: H4-anchored tiers (best / good / medium / none)', () => {
  // best = all three aligned
  assert.strictEqual(inv.bosTierOf(true, true, true), 'best');
  // good = H4 + exactly one of H1/15M
  assert.strictEqual(inv.bosTierOf(true, true, false), 'good');  // H4 + H1
  assert.strictEqual(inv.bosTierOf(true, false, true), 'good');  // H4 + 15M
  // medium = H4 only, or any combo without H4 that has ≥1 BoS
  assert.strictEqual(inv.bosTierOf(true, false, false), 'medium');  // H4 only
  assert.strictEqual(inv.bosTierOf(false, false, true), 'medium');  // 15M only
  assert.strictEqual(inv.bosTierOf(false, true, false), 'medium');  // H1 only
  assert.strictEqual(inv.bosTierOf(false, true, true), 'medium');   // H1 + 15M (no H4)
  // none
  assert.strictEqual(inv.bosTierOf(false, false, false), null);
  // truthiness coercion (flags may be null/undefined)
  assert.strictEqual(inv.bosTierOf(null, undefined, 0), null);
});

test('h4BreaksFullContig: per-bar array marks the breakout bar only', () => {
  const t = Date.parse('2026-12-15T00:00:00Z');
  const bars = [
    bar(t, 110, 100, 105),
    bar(t + H4, 108, 101, 104),
    bar(t + 2 * H4, 106, 99, 98),   // DOWN break
    bar(t + 3 * H4, 107, 100, 103), // inside prior-2 range → null
  ];
  const d = inv.h4BreaksFullContig(bars);
  assert.deepStrictEqual(d, [null, null, 'down', null]);
});
