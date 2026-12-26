'use strict';

/**
 * Break-of-Structure helpers for the Price Strength view.
 *
 * A BoS fires when the latest COMPLETED candle's close breaks beyond the range of the N
 * candles immediately before it: close above the max high of the prior N → 'up'; below the
 * min low of the prior N → 'down'; otherwise null. Lookbacks per timeframe are set by the
 * caller (H4=2, H1=6, M15=24). The view only shows a BoS when its direction matches the
 * pair's strength trend — the filtering is done at the display layer.
 *
 * Self-contained (its own H4 aggregation) so it never pulls the heavy inverted-flow handler.
 */

const H4_MS = 4 * 60 * 60 * 1000;
const H1_MS = 60 * 60 * 1000;
const M15_MS = 15 * 60 * 1000;
const H4_FULL_H1 = 4;

// A real OANDA H4 candle has no `count` (already a finished 4-hour candle) → always full. An
// H1→H4 aggregate is full only with all 4 constituent H1 candles (weekend/gap fragments < 4).
const isFullH4 = (b) => b && (b.count == null || b.count >= H4_FULL_H1);

/** Aggregate H1 candles into fixed 4-hour buckets (fallback when no real H4 is stored). */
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

/**
 * Direction of a break-of-structure on completed candles at a cutoff.
 *   candles : [{ openMs, high, low, close, count? }]  (ascending or not)
 *   priorN  : how many candles before the latest completed one define the range
 *   tfMs    : timeframe length (a candle is complete when openMs + tfMs ≤ cutoffMs)
 *   opts.fullH4 : keep only full H4 candles (drop weekend fragments) before evaluating
 * Returns 'up' | 'down' | null.
 */
function bosDir(candles, priorN, tfMs, cutoffMs, opts) {
  let done = (candles || []).filter((c) => isFinite(c.openMs) && (c.openMs + tfMs) <= cutoffMs);
  if (opts && opts.fullH4) done = done.filter(isFullH4);
  done.sort((a, b) => a.openMs - b.openMs);
  if (done.length < priorN + 1) return null;
  const last = done[done.length - 1];
  const prior = done.slice(done.length - 1 - priorN, done.length - 1);
  let hi = -Infinity, lo = Infinity;
  for (const c of prior) { if (+c.high > hi) hi = +c.high; if (+c.low < lo) lo = +c.low; }
  const cl = +last.close;
  if (!isFinite(cl) || !isFinite(hi) || !isFinite(lo)) return null;
  if (cl > hi) return 'up';
  if (cl < lo) return 'down';
  return null;
}

module.exports = { bosDir, aggregateH4, isFullH4, H4_MS, H1_MS, M15_MS };
