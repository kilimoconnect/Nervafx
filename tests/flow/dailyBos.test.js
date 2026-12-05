'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { dailyBos, dailyCandles, currentDayBreakH1, dailyBosBars } = require('../../research/flow/dailyBos');

const M15 = 900000;
const DAY = 86400000;
const EAT = 3 * 3600000;
// 00:00 EAT of a given UTC day-count offset from a fixed Monday (2026-11-30 is a Monday).
const MON = Date.parse('2026-11-30T00:00:00+03:00');   // EAT midnight

// Build one EAT day of M15 candles with a given o/h/l/c shape (flat except the extremes).
function dayCandles(eatMidnightMs, { open, high, low, close }) {
  const out = [];
  // 96 M15 candles across the EAT day; put the high early, low mid, close at the end.
  for (let i = 0; i < 96; i++) {
    const openMs = eatMidnightMs + i * M15;
    let h = open, l = open, c = open;
    if (i === 10) { h = high; }
    if (i === 40) { l = low; }
    if (i === 95) { c = close; h = Math.max(open, close); l = Math.min(open, close); }
    out.push({ openMs, open, high: Math.max(open, h), low: Math.min(open, l), close: c });
  }
  return out;
}

test('dailyCandles aggregates EAT days and flags the forming day; respects the cutoff', () => {
  const c0 = dayCandles(MON, { open: 1.10, high: 1.11, low: 1.09, close: 1.105 });
  const c1 = dayCandles(MON + DAY, { open: 1.105, high: 1.12, low: 1.10, close: 1.118 });
  const candles = c0.concat(c1);
  // Cutoff mid-way through day 1 (its last M15 not yet closed) → day 1 is forming, day 0 complete.
  const cutoff = MON + DAY + 50 * M15;
  const days = dailyCandles(candles, cutoff, M15);
  assert.strictEqual(days.length, 2);
  assert.strictEqual(days[0].forming, false);
  assert.strictEqual(days[1].forming, true, 'the cutoff day is the forming daily candle');
  assert.ok(Math.abs(days[0].high - 1.11) < 1e-9 && Math.abs(days[0].low - 1.09) < 1e-9);
});

test('BoS up = a day closed above the previous day high; most recent within 7 days is used', () => {
  const d0 = dayCandles(MON, { open: 1.10, high: 1.11, low: 1.09, close: 1.105 });
  // Day 1 closes 1.118, ABOVE day0 high 1.11 → BoS up.
  const d1 = dayCandles(MON + DAY, { open: 1.105, high: 1.12, low: 1.10, close: 1.118 });
  const cutoff = MON + 2 * DAY;   // both days complete, no forming day with candles
  const b = dailyBos(d0.concat(d1), cutoff, { lookback: 7, intMs: M15 });
  assert.ok(b && b.dir === 'up');
  assert.strictEqual(b.barsAgo, 0);
  assert.ok(b.close > b.prevHigh);
});

test('BoS down = a day closed below the previous day low', () => {
  const d0 = dayCandles(MON, { open: 1.10, high: 1.11, low: 1.09, close: 1.095 });
  const d1 = dayCandles(MON + DAY, { open: 1.095, high: 1.10, low: 1.08, close: 1.085 });  // closes below 1.09
  const b = dailyBos(d0.concat(d1), MON + 2 * DAY, { lookback: 7, intMs: M15 });
  assert.ok(b && b.dir === 'down');
  assert.ok(b.close < b.prevLow);
});

test('no break within the window → null (pair would not be listed)', () => {
  // Three inside days — each close stays within the prior day range.
  const d0 = dayCandles(MON, { open: 1.10, high: 1.12, low: 1.08, close: 1.10 });
  const d1 = dayCandles(MON + DAY, { open: 1.10, high: 1.11, low: 1.09, close: 1.10 });
  const d2 = dayCandles(MON + 2 * DAY, { open: 1.10, high: 1.11, low: 1.09, close: 1.105 });
  const b = dailyBos(d0.concat(d1, d2), MON + 3 * DAY, { lookback: 7, intMs: M15 });
  assert.strictEqual(b, null);
});

test('the most recent break is returned even if an older opposite break exists', () => {
  const d0 = dayCandles(MON, { open: 1.10, high: 1.11, low: 1.09, close: 1.118 });            // (no prev → not tested)
  const d1 = dayCandles(MON + DAY, { open: 1.118, high: 1.13, low: 1.11, close: 1.132 });     // up break vs d0 high 1.11
  const d2 = dayCandles(MON + 2 * DAY, { open: 1.132, high: 1.135, low: 1.10, close: 1.105 }); // down break vs d1 low 1.11
  const b = dailyBos(d0.concat(d1, d2), MON + 3 * DAY, { lookback: 7, intMs: M15 });
  assert.ok(b && b.dir === 'down', 'the latest (down) break wins over the earlier up break');
  assert.strictEqual(b.barsAgo, 0);
});

test('weekends are excluded: a Monday move does not spuriously break the thin Saturday candle', () => {
  // Real-world shape (GBP/AUD, 27–30 Nov 2026). MON = 2026-11-30 (Monday).
  const THU = MON - 4 * DAY, FRI = MON - 3 * DAY, SAT = MON - 2 * DAY;   // Thu 26th, Fri 27th, Sat 28th
  const thu = dayCandles(THU, { open: 1.980, high: 1.981, low: 1.9706, close: 1.9753 });
  // Friday CLOSES 1.9699, BELOW Thursday's low 1.9706 → the real down break (sell).
  const fri = dayCandles(FRI, { open: 1.9753, high: 1.9770, low: 1.9645, close: 1.9699 });
  // Thin Saturday tail — a tiny range just above Friday's close (the Friday-session spillover).
  const sat = dayCandles(SAT, { open: 1.9699, high: 1.9707, low: 1.9694, close: 1.9703 });
  // Monday CLOSES 1.9755 — ABOVE the thin Saturday high 1.9707 (that WOULD be a spurious up break if the
  // Saturday candle counted) but WITHIN Friday's range (1.9645–1.9770), so no real Monday break.
  const mon = dayCandles(MON, { open: 1.9700, high: 1.9778, low: 1.9685, close: 1.9755 });
  const b = dailyBos(thu.concat(fri, sat, mon), MON + 2 * DAY, { lookback: 7, intMs: M15 });
  assert.ok(b && b.dir === 'down', 'the most recent WEEKDAY BoS is Friday down, not a spurious Monday up');
  assert.strictEqual(b.barsAgo, 1, 'Friday is one weekday candle before Monday (Saturday is dropped)');
});

test('Saturday and Sunday EAT days never appear as daily candles', () => {
  const FRI = MON - 3 * DAY, SAT = MON - 2 * DAY, SUN = MON - DAY;
  const candles = [].concat(
    dayCandles(FRI, { open: 1.10, high: 1.11, low: 1.09, close: 1.10 }),
    dayCandles(SAT, { open: 1.10, high: 1.12, low: 1.08, close: 1.11 }),   // would-be weekend candle
    dayCandles(SUN, { open: 1.11, high: 1.13, low: 1.07, close: 1.12 }),   // would-be weekend candle
    dayCandles(MON, { open: 1.12, high: 1.125, low: 1.10, close: 1.12 }),
  );
  const days = dailyCandles(candles, MON + 2 * DAY, M15);
  const weekdays = days.map((d) => new Date(d.dayMs + EAT).getUTCDay());
  assert.ok(weekdays.every((w) => w !== 0 && w !== 6), 'no Sat(6)/Sun(0) candles');
  assert.strictEqual(days.length, 2, 'only Friday and Monday survive');
});

test('currentDayBreakH1: today breaks the previous weekday high/low on an H1 close', () => {
  const FRI = MON - 3 * DAY;   // Fri 27th; Sat/Sun skipped → Monday's previous weekday is Friday
  const fri = dayCandles(FRI, { open: 1.9753, high: 1.9770, low: 1.9645, close: 1.9699 });  // high 1.9770 / low 1.9645
  // Today's (Monday, forming) H1 closes, each its own M15 bar early in the EAT day.
  const mon = (closes) => closes.map((c, i) => ({ openMs: MON + i * M15, open: c, high: c, low: c, close: c }));
  const cut = MON + 10 * M15;   // Monday still forming, after those bars
  // Up: an intraday close 1.9785 ABOVE Friday's high 1.9770.
  const up = currentDayBreakH1(fri.concat(mon([1.9760, 1.9785, 1.9775])), cut, M15);
  assert.ok(up && up.up === true && up.down === false, 'today broke the previous weekday high');
  assert.ok(up.upClose > up.prevHigh && Math.abs(up.prevHigh - 1.9770) < 1e-9);
  // Inside Friday's range → no break → null (no badge).
  assert.strictEqual(currentDayBreakH1(fri.concat(mon([1.9700, 1.9710, 1.9705])), cut, M15), null, 'inside-range → no badge');
  // Down: an intraday close 1.9635 BELOW Friday's low 1.9645.
  const dn = currentDayBreakH1(fri.concat(mon([1.9660, 1.9635, 1.9640])), cut, M15);
  assert.ok(dn && dn.down === true && dn.up === false, 'today broke the previous weekday low');
  // Cutoff on a weekend (Saturday) → no current trading day → null.
  assert.strictEqual(currentDayBreakH1(fri.concat(mon([1.9785])), FRI + DAY + 5 * M15, M15), null, 'Saturday cutoff → null');
});

test('dailyBosBars gives the same direction at each bar as dailyBos at that cutoff', () => {
  const d0 = dayCandles(MON, { open: 1.10, high: 1.11, low: 1.09, close: 1.105 });
  const d1 = dayCandles(MON + DAY, { open: 1.105, high: 1.12, low: 1.10, close: 1.118 });   // up break vs d0 high 1.11
  const d2 = dayCandles(MON + 2 * DAY, { open: 1.118, high: 1.119, low: 1.09, close: 1.095 }); // down break vs d1 low 1.10
  const candles = d0.concat(d1, d2);
  const times = [MON + 50 * M15, MON + DAY, MON + DAY + 50 * M15, MON + 2 * DAY, MON + 2 * DAY + 50 * M15, MON + 3 * DAY];
  const bars = dailyBosBars(candles, times, { lookback: 7, intMs: M15 });
  times.forEach((t, i) => {
    const direct = dailyBos(candles, t, { lookback: 7, intMs: M15 });
    assert.strictEqual(bars[i], direct ? direct.dir : null, `bar ${i} matches dailyBos at its cutoff`);
  });
  assert.strictEqual(bars[3], 'up', 'at the d1 close the latest break is up');
  assert.strictEqual(bars[5], 'down', 'at the d2 close the latest break is down');
});

test('a break older than the lookback window is not used', () => {
  // Up break on day 1, then many inside days; lookback 3 should not reach back to day 1.
  const days = [dayCandles(MON, { open: 1.10, high: 1.11, low: 1.09, close: 1.10 }),
                dayCandles(MON + DAY, { open: 1.10, high: 1.12, low: 1.10, close: 1.118 })];   // up break
  for (let k = 2; k < 8; k++) days.push(dayCandles(MON + k * DAY, { open: 1.118, high: 1.119, low: 1.117, close: 1.118 }));
  const candles = [].concat(...days);
  const near = dailyBos(candles, MON + 8 * DAY, { lookback: 3, intMs: M15 });
  assert.strictEqual(near, null, 'the day-1 break is outside the 3-day window');
  const far = dailyBos(candles, MON + 8 * DAY, { lookback: 7, intMs: M15 });
  assert.ok(far && far.dir === 'up', 'a wider window reaches the break');
});
