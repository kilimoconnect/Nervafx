'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { detectSwings, structure, latestChoch, aggregateH4 } = require('../../research/choch/structure');

// Build candles from compact [high, low, close] triples (open defaults to the prior close). openMs
// increments by 1h so timestamps are monotonic; the engine only needs ascending openMs.
function candles(rows, step) {
  step = step || 3600000;
  let prev = rows.length ? rows[0][2] : 0;
  return rows.map((r, i) => {
    const [high, low, close] = r;
    const open = i === 0 ? close : prev;
    prev = close;
    return { openMs: i * step, open, high, low, close };
  });
}

test('detectSwings finds strict fractal highs and lows, confirmed k bars later', () => {
  // index:   0    1    2(peak)  3(trough)  4    5   (k=1)
  const c = candles([[10, 9, 9.5], [11, 10, 10.5], [13, 11, 12], [11, 9.5, 10], [10.5, 10, 10.2], [10, 9, 9.2]]);
  const sw = detectSwings(c, 1);
  const highs = sw.filter((s) => s.type === 'H');
  const lows = sw.filter((s) => s.type === 'L');
  assert.deepStrictEqual(highs.map((s) => s.idx), [2], 'single swing high at the peak bar');
  assert.strictEqual(highs[0].confirmIdx, 3, 'confirms one bar later (k=1)');
  assert.strictEqual(highs[0].price, 13);
  assert.ok(lows.some((s) => s.idx === 3), 'a swing low at the trough after the peak');
});

test('a flat top does not register a swing high (strict both sides)', () => {
  // two equal highs of 12 at bars 2 and 3 → neither is strictly greater than the other → no swing high.
  const c = candles([[10, 9, 9.5], [11, 10, 10.5], [12, 11, 11.5], [12, 11, 11.5], [11, 10, 10.5], [10, 9, 9.5]]);
  const sw = detectSwings(c, 1).filter((s) => s.type === 'H');
  assert.strictEqual(sw.length, 0, 'flat double-top yields no swing high');
});

test('uptrend that breaks its last swing low emits a CHoCH down and flips the trend', () => {
  // Rising: HL then HH (seeds up-trend via breaking the first high), then a drop that closes below the
  // protected swing low → CHoCH down.
  const c = candles([
    [10, 9, 9.8],    // 0
    [11, 9.5, 10.8], // 1  swing low region
    [9.6, 9.0, 9.2], // 2  low = 9.0 (swing low, confirms at 3)
    [12, 10, 11.8],  // 3  breaks above bar-1 high (11) → seeds trend up
    [13, 11, 12.8],  // 4  swing high = 13 (confirms at 5)
    [12.5, 11, 11.5],// 5
    [11, 8.5, 8.8],  // 6  close 8.8 < protected low 9.0 → CHoCH down
    [9, 7, 7.5],     // 7
  ]);
  const { events, trend } = structure(c, { strength: 1 });
  const choch = events.filter((e) => e.type === 'CHoCH');
  assert.strictEqual(choch.length, 1, 'exactly one CHoCH');
  assert.strictEqual(choch[0].dir, 'down');
  assert.strictEqual(choch[0].barIdx, 6, 'CHoCH on the bar that closes below the protected low');
  assert.strictEqual(trend, 'down', 'trend flipped to down');
});

test('downtrend that breaks its last swing high emits a CHoCH up (mirror)', () => {
  const c = candles([
    [11, 10, 10.2],  // 0
    [10.5, 9, 9.2],  // 1  swing high region (high 10.5)
    [11, 10.4, 10.8],// 2  high = 11 (swing high, confirms at 3)
    [9, 7, 8.2],     // 3  breaks below bar-1 low (9) → seeds trend down
    [8, 6, 7.2],     // 4  swing low = 6 (confirms at 5)
    [8.5, 7, 7.5],   // 5
    [12, 9, 11.5],   // 6  close 11.5 > protected high 11 → CHoCH up
    [13, 11, 12.5],  // 7
  ]);
  const { events, trend } = structure(c, { strength: 1 });
  const choch = events.filter((e) => e.type === 'CHoCH');
  assert.strictEqual(choch.length, 1);
  assert.strictEqual(choch[0].dir, 'up');
  assert.strictEqual(choch[0].barIdx, 6);
  assert.strictEqual(trend, 'up');
});

test('a continuation (new higher high) emits BoS up, not CHoCH', () => {
  const c = candles([
    [10, 9, 9.8],    // 0
    [11, 9.5, 10.8], // 1
    [9.8, 9.2, 9.4], // 2  swing low 9.2
    [12, 10, 11.8],  // 3  breaks bar-1 high → seed up
    [12.5, 11, 11.2],// 4  swing high 12.5 (confirms 5)
    [11.8, 11, 11.2],// 5
    [13, 11.5, 12.9],// 6  close 12.9 > 12.5 → BoS up (continuation)
    [13.5, 12, 13.2],// 7
  ]);
  const { events } = structure(c, { strength: 1 });
  assert.ok(events.some((e) => e.type === 'BoS' && e.dir === 'up'), 'a BoS up fires');
  assert.strictEqual(events.filter((e) => e.type === 'CHoCH').length, 0, 'no CHoCH while the trend holds');
});

test('a broken level does not re-fire: staying above a broken swing high emits one BoS, not many', () => {
  const c = candles([
    [10, 9, 9.8],    // 0
    [11, 9.5, 10.8], // 1
    [9.8, 9.2, 9.4], // 2  swing low
    [12, 10, 11.8],  // 3  seed up (breaks bar-1 high 11)
    [12.5, 11, 11.2],// 4  swing high 12.5
    [11.8, 11, 11.2],// 5
    [13, 11.5, 12.9],// 6  BoS up (break 12.5)
    [13.2, 12, 13.0],// 7  still above 12.5 — must NOT re-fire BoS on the same level
    [13.1, 12, 12.95],// 8 still above — no re-fire
  ]);
  const { events } = structure(c, { strength: 1 });
  const bos = events.filter((e) => e.type === 'BoS');
  assert.strictEqual(bos.length, 1, 'the broken high fires exactly once');
  assert.strictEqual(bos[0].barIdx, 6);
});

test('deterministic + no look-ahead: a prefix yields exactly the events of that prefix', () => {
  const c = candles([
    [10, 9, 9.8], [11, 9.5, 10.8], [9.6, 9.0, 9.2], [12, 10, 11.8], [13, 11, 12.8],
    [12.5, 11, 11.5], [11, 8.5, 8.8], [9, 7, 7.5], [10, 7, 9.5], [12, 9, 11.9],
  ]);
  const full = structure(c, { strength: 1 }).events;
  const prefix = structure(c.slice(0, 7), { strength: 1 }).events;
  // every event in the prefix run must appear identically (same bar/type/dir) in the full run.
  prefix.forEach((e, i) => {
    assert.strictEqual(full[i].type, e.type);
    assert.strictEqual(full[i].dir, e.dir);
    assert.strictEqual(full[i].barIdx, e.barIdx);
  });
  // re-running the full set is identical.
  assert.deepStrictEqual(structure(c, { strength: 1 }).events, full);
});

test('event carries the broken level price, its swing time, and the close time when tfMs is given', () => {
  const c = candles([
    [10, 9, 9.8], [11, 9.5, 10.8], [9.6, 9.0, 9.2], [12, 10, 11.8], [13, 11, 12.8],
    [12.5, 11, 11.5], [11, 8.5, 8.8],
  ], 3600000);
  const { events } = structure(c, { strength: 1, tfMs: 3600000 });
  const choch = events.find((e) => e.type === 'CHoCH');
  assert.strictEqual(choch.level, 9.0, 'broken protected-low price');
  assert.strictEqual(choch.levelMs, c[2].openMs, 'the swing low that was broken');
  assert.strictEqual(choch.ms, c[6].openMs + 3600000, 'event stamped at the breaking candle close');
});

test('aggregateH4 buckets H1 candles to fixed 4h UTC boundaries', () => {
  // 6 H1 candles spanning 00:00–06:00 UTC → two H4 bars (00:00 and 04:00).
  const h1 = [];
  for (let i = 0; i < 6; i++) h1.push({ openMs: i * 3600000, open: 10 + i, high: 11 + i, low: 9 + i, close: 10.5 + i });
  const h4 = aggregateH4(h1);
  assert.strictEqual(h4.length, 2, 'two 4h buckets');
  assert.strictEqual(h4[0].openMs, 0);
  assert.strictEqual(h4[0].count, 4, 'first bucket holds 4 H1 candles');
  assert.strictEqual(h4[0].high, Math.max(11, 12, 13, 14), 'bucket high = max of its H1 highs');
  assert.strictEqual(h4[0].close, 10.5 + 3, 'bucket close = last H1 close');
  assert.strictEqual(h4[1].count, 2, 'second bucket holds the remaining 2');
});

test('latestChoch returns the most recent CHoCH, ignoring BoS', () => {
  const events = [
    { type: 'BoS', dir: 'up', barIdx: 3 },
    { type: 'CHoCH', dir: 'down', barIdx: 6 },
    { type: 'BoS', dir: 'down', barIdx: 9 },
  ];
  assert.strictEqual(latestChoch(events).barIdx, 6);
  assert.strictEqual(latestChoch([]), null);
});
