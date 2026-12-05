'use strict';

/**
 * Daily break-of-structure (BoS) GATE for the 8-Index Compare pair list (and the BoS email alert).
 *
 * A pair qualifies ONLY if, within the last `lookback` EAT weekday candles, the MOST RECENT daily BoS is in
 * the pair's trend (lean) direction:
 *   BoS up   = an H1 candle CLOSED ABOVE the PREVIOUS weekday's HIGH   → a buy / leanUp pair
 *   BoS down = an H1 candle CLOSED BELOW the PREVIOUS weekday's LOW    → a sell / !leanUp pair
 * No BoS in the window, or one the wrong way, and the pair is not listed (and does not alert).
 *
 * ── Detection uses H1 CLOSES ───────────────────────────────────────────────────────────────────────
 * The break is an H1 close beyond the previous weekday's high/low — not the final daily close — so an
 * intraday break is caught as soon as an H1 bar closes through the level (and stays flagged even if price
 * later retraces: structure has broken). Per EAT weekday we track the HIGHEST and LOWEST H1 close
 * (maxClose / minClose); day d breaks up if maxClose(d) > high(d−1), down if minClose(d) < low(d−1).
 *
 * ── Daily candle definition ────────────────────────────────────────────────────────────────────────
 * One daily candle per EAT WEEKDAY (00:00 → 24:00 EAT, i.e. UTC+3), aggregated from H1 candles: high = max,
 * low = min, maxClose/minClose = the extreme H1 closes. The current EAT day is included as a FORMING daily
 * candle (flagged forming:true) so a break that has already happened TODAY counts — "recent" — rather than
 * waiting for the daily close. Only H1 candles that have CLOSED at/before the cutoff are used (no look-ahead).
 *
 * WEEKENDS ARE EXCLUDED — Saturday and Sunday EAT days are dropped. FX closes Fri 22:00 UTC (= Sat 01:00
 * EAT) and reopens Sun 22:00 UTC (= Mon 01:00 EAT), so an EAT "Saturday" is only the thin 1-hour tail of
 * Friday's session and an EAT "Sunday" has no trading at all. Keeping them made Monday's "previous day" the
 * thin Saturday candle, and a Monday move almost always breaks that tiny range → a spurious daily BoS that
 * masked Friday's real break. With weekends dropped, Monday's previous day is Friday (the trading day).
 *
 * ── Window & "recent" ──────────────────────────────────────────────────────────────────────────────
 * The last `lookback` WEEKDAY daily candles (default 7) are scanned from newest to oldest; each is tested
 * for a BoS against its own IMMEDIATELY PRECEDING weekday candle, and the FIRST (most recent) BoS found is
 * used. `barsAgo` = 0 means the break is on the latest (forming) day. No BoS → null → not listed.
 */

const { dayStart, EAT_OFFSET_MS } = require('../comparison/periods');   // EAT-midnight start + UTC+3 offset
const DAY_MS = 86400000;

// Is the EAT day beginning at dayMs (a UTC ms of EAT midnight) a weekend (Sat/Sun) in EAT?
function isEatWeekend(dayMs) {
  const dow = new Date(dayMs + EAT_OFFSET_MS).getUTCDay();   // 0 = Sunday … 6 = Saturday, in EAT
  return dow === 0 || dow === 6;
}

/**
 * Aggregate ascending candles ({ openMs, open, high, low, close }) into EAT WEEKDAY daily candles. Intended
 * for H1 candles — maxClose/minClose are the extreme H1 CLOSES of the day, used to detect an intraday break.
 *   cutoffMs  only candles CLOSED (openMs + intMs) at/before this are used.
 *   intMs     candle interval (H1 = 3600000). A candle belongs to the EAT day of its open.
 * Returns ascending [{ dayMs, open, high, low, close, maxClose, minClose, forming }]; the last may be forming.
 */
function dailyCandles(candles, cutoffMs, intMs) {
  const byDay = new Map();
  (candles || []).forEach((c) => {
    if (!isFinite(c.close)) return;
    if ((c.openMs + intMs) > cutoffMs) return;        // not yet closed at the cutoff — exclude
    const dayMs = dayStart(c.openMs);
    if (isEatWeekend(dayMs)) return;                   // Sat/Sun EAT — not a trading day; skip
    let d = byDay.get(dayMs);
    if (!d) { byDay.set(dayMs, { dayMs, open: c.open, high: c.high, low: c.low, close: c.close, maxClose: c.close, minClose: c.close, lastMs: c.openMs }); return; }
    if (c.high > d.high) d.high = c.high;
    if (c.low < d.low) d.low = c.low;
    if (c.close > d.maxClose) d.maxClose = c.close;   // highest H1 close of the day
    if (c.close < d.minClose) d.minClose = c.close;   // lowest H1 close of the day
    if (c.openMs >= d.lastMs) { d.close = c.close; d.lastMs = c.openMs; }   // latest close wins
  });
  const days = [...byDay.values()].sort((a, b) => a.dayMs - b.dayMs);
  const curDay = dayStart(cutoffMs);
  days.forEach((d) => { d.forming = (d.dayMs === curDay); delete d.lastMs; });
  return days;
}

/**
 * The most recent daily BoS within the last `lookback` EAT weekday candles, or null. The break is an H1
 * CLOSE beyond the previous weekday's high/low: day d breaks up if its highest H1 close exceeds day (d−1)'s
 * high, down if its lowest H1 close is below day (d−1)'s low.
 *   opts.lookback  how many weekday candles to scan (default 7).
 *   opts.intMs     candle interval (default H1 = 3600000).
 * Returns { dir:'up'|'down', dayMs, close, prevHigh, prevLow, barsAgo, forming } or null.
 */
function dailyBos(candles, cutoffMs, opts) {
  const o = opts || {};
  const lookback = o.lookback || 7;
  const intMs = o.intMs || 3600000;
  const days = dailyCandles(candles, cutoffMs, intMs);
  if (days.length < 2) return null;
  const last = days.length - 1;
  const start = Math.max(1, days.length - lookback);    // test days [start .. last], each vs its predecessor
  for (let i = last; i >= start; i--) {
    const cur = days[i], prev = days[i - 1];
    if (cur.maxClose > prev.high) return { dir: 'up', dayMs: cur.dayMs, close: cur.maxClose, prevHigh: prev.high, prevLow: prev.low, barsAgo: last - i, forming: !!cur.forming };
    if (cur.minClose < prev.low) return { dir: 'down', dayMs: cur.dayMs, close: cur.minClose, prevHigh: prev.high, prevLow: prev.low, barsAgo: last - i, forming: !!cur.forming };
  }
  return null;
}

module.exports = { dailyBos, dailyCandles };
