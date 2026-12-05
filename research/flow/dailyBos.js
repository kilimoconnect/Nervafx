'use strict';

/**
 * Daily break-of-structure (BoS) gate for the 8-Index Compare pair list.
 *
 * A pair qualifies for the compare list ONLY if, within the last `lookback` EAT daily candles, the MOST
 * RECENT daily BoS is in the pair's trend (lean) direction:
 *   BoS up   = a day CLOSED ABOVE the PREVIOUS day's HIGH   → a buy / leanUp pair
 *   BoS down = a day CLOSED BELOW the PREVIOUS day's LOW    → a sell / !leanUp pair
 *
 * ── Daily candle definition ────────────────────────────────────────────────────────────────────────
 * One daily candle per EAT calendar day (00:00 → 24:00 EAT, i.e. UTC+3), aggregated from finer candles
 * (M15): open = first, high = max, low = min, close = the LATEST close of the day. The current EAT day is
 * included as a FORMING daily candle (its close = the latest price so far, flagged forming:true) so the
 * gate reflects a break that has already happened TODAY — "recent" — rather than waiting for the daily
 * close. Only finer candles that have CLOSED at/before the cutoff are used (no look-ahead).
 *
 * ── Window & "recent" ──────────────────────────────────────────────────────────────────────────────
 * The last `lookback` daily candles (default 7) are scanned from newest to oldest; each is tested for a
 * BoS against its own IMMEDIATELY PRECEDING daily candle, and the FIRST (most recent) BoS found is used.
 * `barsAgo` = 0 means the break is on the latest (forming) day. No BoS in the window → null → not listed.
 *
 * Weekend note: EAT calendar days follow the clock, so the thin Saturday-morning tail of Friday's session
 * is its own daily candle and Sunday has none; the "previous day" is simply the preceding EAT day that has
 * candles. This is the literal 00:00–24:00 EAT rule as specified.
 */

const { dayStart } = require('../comparison/periods');   // EAT-midnight start of the EAT day containing ms
const DAY_MS = 86400000;

/**
 * Aggregate ascending finer candles ({ openMs, open, high, low, close }) into EAT daily candles.
 *   cutoffMs  only candles CLOSED (openMs + intMs) at/before this are used.
 *   intMs     finer-candle interval (M15 = 900000). A candle belongs to the EAT day of its open.
 * Returns ascending [{ dayMs, open, high, low, close, forming }]; the last may be a forming (partial) day.
 */
function dailyCandles(candles, cutoffMs, intMs) {
  const byDay = new Map();
  (candles || []).forEach((c) => {
    if (!isFinite(c.close)) return;
    if ((c.openMs + intMs) > cutoffMs) return;        // not yet closed at the cutoff — exclude
    const dayMs = dayStart(c.openMs);
    let d = byDay.get(dayMs);
    if (!d) { byDay.set(dayMs, { dayMs, open: c.open, high: c.high, low: c.low, close: c.close, lastMs: c.openMs }); return; }
    if (c.high > d.high) d.high = c.high;
    if (c.low < d.low) d.low = c.low;
    if (c.openMs >= d.lastMs) { d.close = c.close; d.lastMs = c.openMs; }   // latest close wins
  });
  const days = [...byDay.values()].sort((a, b) => a.dayMs - b.dayMs);
  const curDay = dayStart(cutoffMs);
  days.forEach((d) => { d.forming = (d.dayMs === curDay); delete d.lastMs; });
  return days;
}

/**
 * The most recent daily BoS within the last `lookback` EAT daily candles, or null.
 *   opts.lookback  how many daily candles to scan (default 7).
 *   opts.intMs     finer-candle interval (default M15 = 900000).
 * Returns { dir:'up'|'down', dayMs, close, prevHigh, prevLow, barsAgo, forming } or null.
 */
function dailyBos(candles, cutoffMs, opts) {
  const o = opts || {};
  const lookback = o.lookback || 7;
  const intMs = o.intMs || 900000;
  const days = dailyCandles(candles, cutoffMs, intMs);
  if (days.length < 2) return null;
  const last = days.length - 1;
  const start = Math.max(1, days.length - lookback);    // test days [start .. last], each vs its predecessor
  for (let i = last; i >= start; i--) {
    const cur = days[i], prev = days[i - 1];
    if (cur.close > prev.high) return { dir: 'up', dayMs: cur.dayMs, close: cur.close, prevHigh: prev.high, prevLow: prev.low, barsAgo: last - i, forming: !!cur.forming };
    if (cur.close < prev.low) return { dir: 'down', dayMs: cur.dayMs, close: cur.close, prevHigh: prev.high, prevLow: prev.low, barsAgo: last - i, forming: !!cur.forming };
  }
  return null;
}

module.exports = { dailyBos, dailyCandles };
