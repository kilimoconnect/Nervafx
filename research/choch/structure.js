'use strict';

/**
 * CHoCH (Change of Character) engine — a SEPARATE system from the Inverted Flow BoS alert.
 *
 * Where the flow BoS answers "is the current trend continuing?" (a close beyond the last N-bar
 * range), this engine answers "has the trend TURNED?" by tracking real swing structure:
 *
 *   • Swing pivots (fractals)  — a bar whose high is strictly the highest over ±`strength` bars is a
 *     swing HIGH; mirror for a swing LOW. A pivot only CONFIRMS once `strength` later candles have
 *     closed to its right, so nothing repaints.
 *   • Working trend            — up while the last decisive break was of a swing high, down while it
 *     was of a swing low.
 *   • BoS   (Break of Structure)   — a close beyond the last UNBROKEN swing IN the trend direction
 *     (an uptrend closing above its last swing high). Continuation. Reported for context.
 *   • CHoCH (Change of Character)  — a close beyond the last UNBROKEN swing AGAINST the trend (an
 *     uptrend closing below its last swing low). This FLIPS the trend and is the headline signal.
 *
 * Everything is judged on CLOSED candles only and uses no look-ahead: pass the candles completed by a
 * cutoff and the result is deterministic — the same candles always yield the same events, and a prefix
 * (replay) yields exactly the events of that prefix. Candle shape = the loaders' { openMs, open, high,
 * low, close } (ascending). Research only — relative-structure detection, no orders.
 */

const H1_MS = 3600000, H4_MS = 4 * 3600000;

// Aggregate native H1 candles into fixed 4-hour H4 bars (the store keeps only M5/M15/H1). Bars bucket
// to 00:00/04:00/.../20:00 UTC by open time: open = first H1 open, close = last H1 close, high/low the
// extremes. A bar completes at openMs + H4_MS. Returns bars ascending.
function aggregateH4(candles) {
  if (!candles || !candles.length) return [];
  const sorted = candles.slice().sort((a, b) => a.openMs - b.openMs);
  const buckets = new Map();
  for (const c of sorted) {
    const om = c.openMs;
    if (!isFinite(om)) continue;
    const bs = Math.floor(om / H4_MS) * H4_MS;
    let b = buckets.get(bs);
    if (!b) { b = { openMs: bs, open: +c.open, high: +c.high, low: +c.low, close: +c.close, count: 0 }; buckets.set(bs, b); }
    else { b.high = Math.max(b.high, +c.high); b.low = Math.min(b.low, +c.low); b.close = +c.close; }
    b.count += 1;
  }
  return Array.from(buckets.values()).sort((a, b) => a.openMs - b.openMs);
}

// Fractal swing pivots. `strength` k: bar i is a swing HIGH when its high is STRICTLY greater than the
// high of each of the k bars on either side (strict both sides, so flat tops never register and no bar
// is double-counted across equal highs); mirror for a swing LOW. Each pivot confirms at bar i+k (after
// k closes to its right). Returns pivots ascending by bar index: { idx, confirmIdx, type:'H'|'L', price,
// ms }.
function detectSwings(candles, strength) {
  const k = Math.max(1, strength | 0);
  const n = candles.length, out = [];
  for (let i = k; i < n - k; i++) {
    const h = +candles[i].high, l = +candles[i].low;
    let isH = isFinite(h), isL = isFinite(l);
    for (let d = 1; d <= k && (isH || isL); d++) {
      if (isH && !(+candles[i - d].high < h && +candles[i + d].high < h)) isH = false;
      if (isL && !(+candles[i - d].low > l && +candles[i + d].low > l)) isL = false;
    }
    if (isH) out.push({ idx: i, confirmIdx: i + k, type: 'H', price: h, ms: candles[i].openMs });
    if (isL) out.push({ idx: i, confirmIdx: i + k, type: 'L', price: l, ms: candles[i].openMs });
  }
  return out;
}

// Walk the candles, ingesting each swing on the bar it confirms, and emit BoS / CHoCH on closed bars.
//   opts.strength  fractal half-width k (default 3).
//   opts.tfMs      interval in ms, so each event carries the breaking candle's CLOSE time (default 0 →
//                  the open time is used). Pass M15_MS / H1_MS / H4_MS for real close timestamps.
// A reference swing fires at most once (a `broken` flag), so a trend that stays above a broken high does
// not re-emit; only a newer confirmed swing can fire again. In an uptrend CHoCH (break of the last low)
// is tested before BoS (break of the last high): a reversal outranks a continuation on the same bar.
// Returns { swings, events, trend, lastHigh, lastLow }. events: { type, dir, ms, barIdx, price, level,
// levelMs, prevTrend } ascending.
function structure(candles, opts) {
  opts = opts || {};
  const k = Math.max(1, (opts.strength != null ? opts.strength : 3) | 0);
  const tfMs = opts.tfMs || 0;
  const cs = (candles || []).slice().sort((a, b) => a.openMs - b.openMs);
  const swings = detectSwings(cs, k);
  const events = [];
  let trend = null, refHigh = null, refLow = null, si = 0;
  for (let j = 0; j < cs.length; j++) {
    while (si < swings.length && swings[si].confirmIdx <= j) {
      const s = swings[si++];
      if (s.type === 'H') refHigh = { price: s.price, ms: s.ms, broken: false };
      else refLow = { price: s.price, ms: s.ms, broken: false };
    }
    const close = +cs[j].close;
    if (!isFinite(close)) continue;
    const evMs = cs[j].openMs + tfMs;
    const brokeHigh = refHigh && !refHigh.broken && close > refHigh.price;
    const brokeLow = refLow && !refLow.broken && close < refLow.price;
    if (trend == null) {
      // Seed the working trend on the first decisive break of a confirmed swing.
      if (brokeHigh) { refHigh.broken = true; trend = 'up'; }
      else if (brokeLow) { refLow.broken = true; trend = 'down'; }
      continue;
    }
    if (trend === 'up') {
      if (brokeLow) {
        events.push({ type: 'CHoCH', dir: 'down', ms: evMs, barIdx: j, price: close, level: refLow.price, levelMs: refLow.ms, prevTrend: 'up' });
        refLow.broken = true; trend = 'down';
      } else if (brokeHigh) {
        events.push({ type: 'BoS', dir: 'up', ms: evMs, barIdx: j, price: close, level: refHigh.price, levelMs: refHigh.ms, prevTrend: 'up' });
        refHigh.broken = true;
      }
    } else { // trend === 'down'
      if (brokeHigh) {
        events.push({ type: 'CHoCH', dir: 'up', ms: evMs, barIdx: j, price: close, level: refHigh.price, levelMs: refHigh.ms, prevTrend: 'down' });
        refHigh.broken = true; trend = 'up';
      } else if (brokeLow) {
        events.push({ type: 'BoS', dir: 'down', ms: evMs, barIdx: j, price: close, level: refLow.price, levelMs: refLow.ms, prevTrend: 'down' });
        refLow.broken = true;
      }
    }
  }
  return { swings, events, trend, lastHigh: refHigh, lastLow: refLow };
}

// The most recent CHoCH event (or null) — the headline "the trend just turned" signal.
function latestChoch(events) {
  for (let i = (events || []).length - 1; i >= 0; i--) if (events[i].type === 'CHoCH') return events[i];
  return null;
}

module.exports = { aggregateH4, detectSwings, structure, latestChoch, H1_MS, H4_MS };
