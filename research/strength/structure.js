'use strict';

/**
 * Price-Only Currency Strength — per-pair 15M candle-structure scoring (research, UNVALIDATED).
 *
 * Two pure helpers, no DB / no clock:
 *
 *  1. directionRunStart() — WHEN the pair's current strength direction (buy=+1 / sell=-1) began:
 *     the ms of the first event in the latest consecutive same-sign run of the pair score
 *     S_{A/B} = S_A − S_B, using the engine's own rolling K-event reference. This is the anchor
 *     from which the candle structure is measured ("from the point the pair started as buy/sell
 *     based on currency price strength").
 *
 *  2. candleStructure() — HOW WELL the pair's 15M candles SINCE that anchor move in the trade
 *     direction. A composite of the ingredients that describe candle structure:
 *        body (close vs open, size-weighted) · wicks (rejection on the trade side) ·
 *        candle-direction consistency · break-of-structure continuation · net momentum.
 *     Returns raw ∈ ~[-1, +1]: +1 = textbook continuation in the trade direction, -1 = the
 *     opposite, 0 = neutral/choppy.
 *
 * The caller blends structure 50/50 with the currency gap to rank the pairs.
 */

const sgn = (x) => (x > 1e-12 ? 1 : (x < -1e-12 ? -1 : 0));
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

/**
 * events: contiguous ascending [{ n, ms, idx:{ccy} }] (the engine's retained tail). The pair
 * score at event i uses the reference K events back (events[i-K]) — identical to the live score.
 * Returns { startMs, dir, nEvents } or null when there are too few events to score.
 */
function directionRunStart(events, K, base, quote) {
  if (!events || events.length <= K) return null;
  const L = events.length - 1;
  const pscore = (i) => {
    const cur = events[i].idx, ref = events[i - K].idx;
    return (cur[base] - ref[base]) - (cur[quote] - ref[quote]);
  };
  const now = sgn(pscore(L));
  if (now === 0) return { startMs: events[L].ms, dir: 0, nEvents: 1 };
  let startIdx = K; // no opposite sign found in the retained window → run extends to its start
  for (let i = L; i >= K; i--) {
    if (sgn(pscore(i)) === -now) { startIdx = i + 1; break; }
  }
  if (startIdx > L) startIdx = L;
  return { startMs: events[startIdx].ms, dir: now, nEvents: L - startIdx + 1 };
}

/**
 * candles: ascending, already filtered to [anchor, cutoff] and COMPLETE. Each { open, high,
 * low, close } (openMs optional, not used here). dir: +1 buy / -1 sell. Returns the composite.
 */
function candleStructure(candles, dir, opts) {
  const o = opts || {};
  const bosN = o.bosN || 6;
  const n = candles ? candles.length : 0;
  const empty = { raw: 0, n: 0, parts: { body: 0, wick: 0, dir: 0, bos: 0, momentum: 0 }, bos: false };
  if (!n || !dir) return empty;

  let avgRange = 0;
  for (const c of candles) avgRange += Math.max(1e-9, c.high - c.low);
  avgRange /= n;

  let wBodySum = 0, wWickSum = 0, wSum = 0, up = 0, down = 0;
  candles.forEach((c, i) => {
    const range = Math.max(1e-9, c.high - c.low);
    const body = c.close - c.open;
    const bodyRatio = clamp((dir * body) / range, -1, 1);          // closed in the trade direction?
    const upperWick = c.high - Math.max(c.open, c.close);
    const lowerWick = Math.min(c.open, c.close) - c.low;
    const favWick = dir > 0 ? lowerWick : upperWick;               // rejection on the trade side
    const advWick = dir > 0 ? upperWick : lowerWick;               // supply/demand against the trade
    const wickTerm = clamp((favWick - advWick) / range, -1, 1);
    const sizeW = Math.min(3, range / avgRange);                   // bigger candles weigh more (capped)
    const recW = (i + 1) / n;                                      // newer candles weigh more
    const w = sizeW * recW;
    wBodySum += w * bodyRatio; wWickSum += w * wickTerm; wSum += w;
    if (dir * body > 1e-12) up++; else if (dir * body < -1e-12) down++;  // flat candles are neutral
  });
  const bodyTerm = wSum ? wBodySum / wSum : 0;
  const wickTerm = wSum ? wWickSum / wSum : 0;
  const dirTerm = (up - down) / n;                                 // -1..+1 net candle direction

  // BoS continuation: a later candle CLOSES beyond the prior-bosN extreme in the trade direction.
  let bos = false;
  for (let i = bosN; i < n && !bos; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - bosN; j < i; j++) { if (candles[j].high > hi) hi = candles[j].high; if (candles[j].low < lo) lo = candles[j].low; }
    if (dir > 0 ? candles[i].close > hi : candles[i].close < lo) bos = true;
  }
  const bosTerm = bos ? 1 : 0;

  // Net directional momentum since the anchor, scaled by typical candle size and run length.
  const net = dir * (candles[n - 1].close - candles[0].open);
  const momentum = clamp(net / (avgRange * Math.sqrt(n)), -1, 1);

  const raw = clamp(0.35 * bodyTerm + 0.25 * wickTerm + 0.20 * dirTerm + 0.10 * bosTerm + 0.10 * momentum, -1, 1);
  return { raw, n, parts: { body: bodyTerm, wick: wickTerm, dir: dirTerm, bos: bosTerm, momentum }, bos };
}

/**
 * vals: ascending 1-D series of the pair's STRENGTH GAP (S_base − S_quote) at each M15 snapshot since
 * the direction anchor. The gap is built from the zero-sum currency indices, which aggregate ALL 28
 * pairs — so this scores the 15M structure from the cross-pair strength comparison, not the pair's own
 * price candles. dir: +1 buy / −1 sell. Returns the same { raw, n, parts, bos } shape as candleStructure.
 *   slope       recency- & size-weighted mean step in the trade direction (is the gap extending?)
 *   consistency net share of steps that moved in the trade direction
 *   bos         +1 the gap broke beyond its prior-bosN extreme in the trade direction (continuation),
 *               −1 it broke the opposite way, 0 neither
 *   momentum    net gap change since the anchor, scaled by typical step size and run length
 */
function seriesStructure(vals, dir, opts) {
  const o = opts || {};
  const bosN = o.bosN || 6;
  const n = vals ? vals.length : 0;
  const empty = { raw: 0, n: 0, parts: { slope: 0, consistency: 0, bos: 0, momentum: 0 }, bos: false };
  if (n < 2 || !dir) return empty;

  const steps = [];
  for (let i = 1; i < n; i++) steps.push(vals[i] - vals[i - 1]);
  const m = steps.length;
  let avgAbs = 0; for (const s of steps) avgAbs += Math.abs(s); avgAbs = Math.max(1e-12, avgAbs / m);

  let wSlope = 0, wSum = 0, up = 0, down = 0;
  steps.forEach((s, i) => {
    const sizeW = Math.min(3, Math.abs(s) / avgAbs);               // bigger steps weigh more (capped)
    const recW = (i + 1) / m;                                      // newer steps weigh more
    const w = sizeW * recW;
    wSlope += w * clamp((dir * s) / avgAbs, -1, 1);
    wSum += w;
    if (dir * s > 1e-12) up++; else if (dir * s < -1e-12) down++;
  });
  const slopeTerm = wSum ? wSlope / wSum : 0;                      // -1..+1 weighted directional slope
  const consistency = (up - down) / m;                            // -1..+1 net step direction

  // Break of structure: a later value closes beyond the prior-bosN extreme of the gap series.
  let bos = false, bosAgainst = false;
  for (let i = bosN; i < n; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - bosN; j < i; j++) { if (vals[j] > hi) hi = vals[j]; if (vals[j] < lo) lo = vals[j]; }
    if (dir > 0 ? vals[i] > hi : vals[i] < lo) bos = true;
    if (dir > 0 ? vals[i] < lo : vals[i] > hi) bosAgainst = true;
  }
  const bosTerm = bos ? 1 : (bosAgainst ? -1 : 0);

  const net = dir * (vals[n - 1] - vals[0]);
  const momentum = clamp(net / (avgAbs * Math.sqrt(m)), -1, 1);

  const raw = clamp(0.40 * slopeTerm + 0.25 * consistency + 0.20 * momentum + 0.15 * bosTerm, -1, 1);
  return { raw, n, parts: { slope: slopeTerm, consistency, bos: bosTerm, momentum }, bos };
}

/** Map the composite raw ∈ [-1,1] to a 0..1 structure component for blending. */
const structComponent = (raw) => clamp((raw + 1) / 2, 0, 1);

module.exports = { directionRunStart, candleStructure, seriesStructure, structComponent };
