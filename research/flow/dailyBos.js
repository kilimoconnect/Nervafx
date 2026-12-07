'use strict';

/**
 * Daily break-of-structure (BoS) GATE for the 8-Index Compare pair list (and the BoS email alert).
 *
 * A pair qualifies ONLY if, within the last `lookback` EAT weekday candles, the MOST RECENT daily BoS is in
 * the pair's trend (lean) direction:
 *   BoS up   = a day CLOSED ABOVE the PREVIOUS weekday's HIGH   → a buy / leanUp pair
 *   BoS down = a day CLOSED BELOW the PREVIOUS weekday's LOW    → a sell / !leanUp pair
 * No BoS in the window, or one the wrong way, and the pair is not listed (and does not alert).
 *
 * ── Daily candle definition ────────────────────────────────────────────────────────────────────────
 * One daily candle per EAT WEEKDAY (00:00 → 24:00 EAT, i.e. UTC+3), aggregated from finer candles (M15):
 * open = first, high = max, low = min, close = the LATEST close of the day. The break is the day's CLOSE vs
 * the previous weekday's high/low. COMPLETED DAYS ONLY — the current EAT day is still aggregated as a FORMING
 * daily candle (flagged forming:true) for the live break-today badge, but the daily-BoS GATE excludes it:
 * a break is counted only once the EAT day has CLOSED, so a transient intraday poke past the prior day's
 * high/low on a still-open day does not flip the gate (it would reverse later). Only finer candles that have
 * CLOSED at/before the cutoff are used (no look-ahead).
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
 * used. `barsAgo` = 0 means the break is on the latest COMPLETED weekday. No BoS → null → not listed.
 */

const { dayStart, EAT_OFFSET_MS } = require('../comparison/periods');   // EAT-midnight start + UTC+3 offset
const DAY_MS = 86400000;

// Is the EAT day beginning at dayMs (a UTC ms of EAT midnight) a weekend (Sat/Sun) in EAT?
function isEatWeekend(dayMs) {
  const dow = new Date(dayMs + EAT_OFFSET_MS).getUTCDay();   // 0 = Sunday … 6 = Saturday, in EAT
  return dow === 0 || dow === 6;
}

/**
 * Aggregate ascending finer candles ({ openMs, open, high, low, close }) into EAT WEEKDAY daily candles.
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
    if (isEatWeekend(dayMs)) return;                   // Sat/Sun EAT — not a trading day; skip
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
 * The most recent daily BoS within the last `lookback` EAT weekday candles, or null. The break is a day's
 * CLOSE beyond the previous weekday's high/low: day d breaks up if its close exceeds day (d−1)'s high, down
 * if its close is below day (d−1)'s low.
 *   opts.lookback  how many weekday candles to scan (default 7).
 *   opts.intMs     finer-candle interval (default M15 = 900000).
 * COMPLETED DAYS ONLY — today's forming (partial) EAT day is excluded, so a brief intraday poke past the
 * prior day's high/low on a still-open day does NOT register a break (it would flip a trend on a transient
 * spike and reverse later). A break on TODAY is recognised only once the EAT day has closed. The separate
 * `currentDayBreakH1` badge still reports an intraday break-today on an H1 close.
 * Returns { dir:'up'|'down', dayMs, close, prevHigh, prevLow, barsAgo, forming:false } or null.
 */
function dailyBos(candles, cutoffMs, opts) {
  const o = opts || {};
  const lookback = o.lookback || 7;
  const intMs = o.intMs || 900000;
  const days = dailyCandles(candles, cutoffMs, intMs).filter((d) => !d.forming);   // completed days only
  if (days.length < 2) return null;
  const last = days.length - 1;
  const start = Math.max(1, days.length - lookback);    // test days [start .. last], each vs its predecessor
  for (let i = last; i >= start; i--) {
    const cur = days[i], prev = days[i - 1];
    if (cur.close > prev.high) return { dir: 'up', dayMs: cur.dayMs, close: cur.close, prevHigh: prev.high, prevLow: prev.low, barsAgo: last - i, forming: false };
    if (cur.close < prev.low) return { dir: 'down', dayMs: cur.dayMs, close: cur.close, prevHigh: prev.high, prevLow: prev.low, barsAgo: last - i, forming: false };
  }
  return null;
}

/**
 * Has the CURRENT (forming) EAT weekday broken the PREVIOUS weekday candle, detected on an H1 CLOSE?
 * Independent of the daily-close gate above — this is a live "today broke yesterday's level" badge.
 *   up   = an H1 candle TODAY closed ABOVE the previous weekday's HIGH
 *   down = an H1 candle TODAY closed BELOW the previous weekday's LOW
 * Pass H1 candles. Returns null if the cutoff falls on a weekend, there is no previous weekday, today has no
 * H1 close yet, or nothing is broken. A volatile day can break both ways (up and down both true).
 *   { up, down, curDayMs, prevDayMs, prevHigh, prevLow, upClose, downClose }
 */
function currentDayBreakH1(candles, cutoffMs, intMs) {
  intMs = intMs || 3600000;
  const curDay = dayStart(cutoffMs);
  if (isEatWeekend(curDay)) return null;                 // cutoff on a weekend → no current trading day
  const days = dailyCandles(candles, cutoffMs, intMs);   // EAT weekday daily candles incl. the forming day
  let ci = -1;
  for (let i = days.length - 1; i >= 0; i--) { if (days[i].dayMs === curDay) { ci = i; break; } }
  if (ci < 1) return null;                               // no current-day candle, or no previous weekday
  const prev = days[ci - 1];
  // Today's extreme H1 closes (only H1 bars that opened on curDay and have closed at/before the cutoff).
  let maxC = -Infinity, minC = Infinity, has = false;
  (candles || []).forEach((c) => {
    if (!isFinite(c.close)) return;
    if ((c.openMs + intMs) > cutoffMs) return;
    if (dayStart(c.openMs) !== curDay) return;
    if (c.close > maxC) maxC = c.close;
    if (c.close < minC) minC = c.close;
    has = true;
  });
  if (!has) return null;
  const up = maxC > prev.high, down = minC < prev.low;
  if (!up && !down) return null;
  return { up, down, curDayMs: curDay, prevDayMs: prev.dayMs, prevHigh: prev.high, prevLow: prev.low, upClose: up ? maxC : null, downClose: down ? minC : null };
}

// EAT Monday-00:00 that starts the trading week containing `ms`. Weekends carry no FX candles, so a week
// is simply Mon→Fri in EAT; a weekend ms maps to its own (just-finished) week's Monday.
function eatWeekStart(ms) {
  const ds = dayStart(ms);                                    // EAT midnight of the day
  const dow = new Date(ds + EAT_OFFSET_MS).getUTCDay();       // 0=Sun … 6=Sat, in EAT
  const sinceMon = (dow + 6) % 7;                             // Mon→0, Tue→1, … Sun→6
  return ds - sinceMon * DAY_MS;
}

/**
 * Has the CURRENT EAT week broken the PREVIOUS EAT week's high/low, confirmed on an H4 CLOSE? BADGE ONLY —
 * this never gates the list. Pass H4 bars ({ openMs, high, low, close }); an H4 bar completes at openMs+intMs.
 *   up   = an H4 bar THIS week closed ABOVE the previous week's HIGH (prev-week high = PWH)
 *   down = an H4 bar THIS week closed BELOW the previous week's LOW  (prev-week low  = PWL)
 * Only H4 bars CLOSED at/before the cutoff are used (no look-ahead). Returns null if there is no previous
 * week, no current-week H4 close yet, or nothing is broken. A volatile week can break both ways.
 *   { up, down, curWeekMs, prevWeekMs, prevHigh, prevLow, upClose, downClose }
 */
function currentWeekBreakH4(h4bars, cutoffMs, intMs) {
  intMs = intMs || 4 * 3600000;
  const cur = eatWeekStart(cutoffMs);
  // Previous week's extremes = max high / min low of its completed H4 bars.
  const weeks = new Map();
  (h4bars || []).forEach((b) => {
    if (!isFinite(b.close)) return;
    if ((b.openMs + intMs) > cutoffMs) return;               // not yet closed at the cutoff — exclude
    const w = eatWeekStart(b.openMs);
    const m = weeks.get(w);
    if (!m) weeks.set(w, { high: b.high, low: b.low });
    else { if (b.high > m.high) m.high = b.high; if (b.low < m.low) m.low = b.low; }
  });
  let prevMs = -Infinity;
  for (const w of weeks.keys()) { if (w < cur && w > prevMs) prevMs = w; }   // newest week strictly before cur
  if (prevMs === -Infinity) return null;
  const prev = weeks.get(prevMs);
  // This week's extreme H4 closes (bars opened in the current week, closed at/before the cutoff).
  let maxC = -Infinity, minC = Infinity, has = false;
  (h4bars || []).forEach((b) => {
    if (!isFinite(b.close)) return;
    if ((b.openMs + intMs) > cutoffMs) return;
    if (eatWeekStart(b.openMs) !== cur) return;
    if (b.close > maxC) maxC = b.close;
    if (b.close < minC) minC = b.close;
    has = true;
  });
  if (!has) return null;
  const up = maxC > prev.high, down = minC < prev.low;
  if (!up && !down) return null;
  return { up, down, curWeekMs: cur, prevWeekMs: prevMs, prevHigh: prev.high, prevLow: prev.low, upClose: up ? maxC : null, downClose: down ? minC : null };
}

/**
 * Per-bar daily-BoS DIRECTION aligned to `timelineMs` (ascending). For each timeline instant t it reports
 * the direction ('up'|'down'|null) of the MOST RECENT daily BoS within the last `lookback` EAT weekday
 * candles AS OF t — the same rule as dailyBos(), evaluated at every bar so the participation breadth series
 * can apply the daily-BoS gate historically (not just at "now"). COMPLETED DAYS ONLY — the forming (partial)
 * day at t is excluded, exactly as dailyBos() now does, so an intraday poke past the prior day's level on a
 * still-open day does not register a historical break. Completed days use their final high/low/close.
 * Weekends excluded. No look-ahead: only finer candles CLOSED (openMs + intMs) at/before each t are used.
 *   opts.lookback (default 7), opts.intMs (finer-candle interval, default M15 = 900000).
 * Returns an array the same length as timelineMs, each 'up' | 'down' | null.
 */
function dailyBosBars(candles, timelineMs, opts) {
  const o = opts || {};
  const lookback = o.lookback || 7;
  const intMs = o.intMs || 900000;
  const tl = timelineMs || [];
  const out = new Array(tl.length).fill(null);
  if (!tl.length) return out;
  const cs = (candles || []).filter((c) => isFinite(c.close)).sort((a, b) => a.openMs - b.openMs);
  const completed = [];           // finalised weekday daily candles (ascending), { high, low, close }
  let form = null;                // the latest weekday day still accumulating: { dayMs, high, low, close, lastMs }
  let ci = 0;
  // COMPLETED DAYS ONLY — ignore the forming day, matching dailyBos(). "Forming" is the day whose dayMs ==
  // dayStart(t) (the cutoff's own EAT day); `form` is only still-accumulating when its dayMs == curDay, so
  // once the cutoff moves into a later day (a gap/weekend with no candle yet) `form` is already a completed
  // day and is included. Return the most recent BoS within the last `lookback` completed days (newest first).
  const lastDir = (t) => {
    const curDay = dayStart(t);
    const days = (form && form.dayMs !== curDay) ? completed.concat(form) : completed;
    const n = days.length;
    if (n < 2) return null;
    const last = n - 1;
    const start = Math.max(1, n - lookback);
    for (let i = last; i >= start; i--) {
      const cur = days[i], prev = days[i - 1];
      if (cur.close > prev.high) return 'up';
      if (cur.close < prev.low) return 'down';
    }
    return null;
  };
  for (let k = 0; k < tl.length; k++) {
    const t = tl[k];
    while (ci < cs.length && (cs[ci].openMs + intMs) <= t) {
      const c = cs[ci]; ci++;
      const dm = dayStart(c.openMs);
      if (isEatWeekend(dm)) continue;                       // Sat/Sun EAT — not a trading day; skip
      if (form && dm !== form.dayMs) { completed.push({ high: form.high, low: form.low, close: form.close }); form = null; }
      if (!form) { form = { dayMs: dm, high: c.high, low: c.low, close: c.close, lastMs: c.openMs }; }
      else {
        if (c.high > form.high) form.high = c.high;
        if (c.low < form.low) form.low = c.low;
        if (c.openMs >= form.lastMs) { form.close = c.close; form.lastMs = c.openMs; }   // latest close wins
      }
    }
    out[k] = lastDir(t);
  }
  return out;
}

module.exports = { dailyBos, dailyCandles, currentDayBreakH1, currentWeekBreakH4, dailyBosBars };
