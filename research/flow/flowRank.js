'use strict';

/**
 * Composite 12-hour M15 ranking score for the 8-Index Compare pair table AND the email alert order.
 *
 * The idea: compare opposing-currency setups by the QUALITY of their recent price action — a clean,
 * currently-advancing trend should rank first. PRICE STRUCTURE and SMOOTHNESS lead; movement scales it;
 * the two currency legs count only as a DIRECTIONAL check (both trending the right way), NOT as a raw
 * magnitude — so a pair with one flat leg but a clean chart is not sunk by a pair whose legs merely moved
 * more. All four factors multiply (a product):
 *
 *   score = structure × smooth × movement × legDir
 *
 *   structure  0..1 trend-structure quality = ½·rangePos + ½·trendFit.
 *                rangePos = where the last close sits in the window's range, in the lean direction
 *                           (1 = closing at the favourable extreme / making highs for a long, lows for a
 *                           short; a pulled-back pair scores low).
 *                trendFit = R² of a straight-line fit to the closes, counted only when the slope is in the
 *                           lean direction (0 otherwise) — a clean one-way trend ≈ 1, a round trip ≈ 0.
 *   smooth     0..1 efficiency ratio = |net move| ÷ Σ|bar-to-bar move| (1 = a straight run, ~0 = chop).
 *   movement   favourable net % move of the pair over the window (lean direction; against-trend → 0).
 *   legDir     directional agreement of the two currency legs over the window, NOT magnitude: 1 when BOTH
 *                the buy (green) currency is net up and the sell (red) currency net down, 0.5 when only one
 *                is, 0 when neither — so one flat/contrary leg softly dampens but does not dominate.
 *
 * Every factor is ≥ 0; against-trend movement (→0) or both legs contrary (→0) zeroes the score (the pair
 * stays listed, it just sinks). Units are a mix, but the score is only a RANKING key (the bar scales it to
 * the current max). Ties fall back to structure, then movement, then gap, then pair (handled by the caller).
 *
 * Inputs (all ascending):
 *   pairCandles  [{ openMs, close }]   the pair's real M15 candles (causal: a candle closes at openMs+intMs;
 *                                      only candles closed at/before cutoff and inside the window are used).
 *   buyPp        { ms:[], pp:[] }      the BUY (green) currency's index series (pp vs baseline).
 *   sellPp       { ms:[], pp:[] }      the SELL (red) currency's index series.
 *   leanUp       true = long (buy the base), false = short.
 *   cutoffMs     the as-of instant. windowMs default 12h, intMs default M15 (900000).
 * Returns { score, structure, smooth, movement, legDir, rangePos, trendFit, nBars } or null (too little data).
 */
function flowRankScore(pairCandles, buyPp, sellPp, leanUp, cutoffMs, windowMs, intMs) {
  windowMs = windowMs || 12 * 3600000;
  intMs = intMs || 900000;
  const startMs = cutoffMs - windowMs;
  const sgn = leanUp ? 1 : -1;

  // Pair closes in the window (closed candles only, no look-ahead).
  const cl = (pairCandles || [])
    .filter((c) => c && isFinite(c.close) && (c.openMs + intMs) <= cutoffMs && c.openMs >= startMs)
    .sort((a, b) => a.openMs - b.openMs)
    .map((c) => c.close);
  if (cl.length < 4) return null;
  const first = cl[0], last = cl[cl.length - 1];
  if (!(first > 0)) return null;

  // movement: favourable net % move (against-trend → 0)
  const movePct = sgn * (last - first) / first * 100;
  const movement = Math.max(0, movePct);

  // smooth: efficiency ratio over the closes
  let path = 0;
  for (let i = 1; i < cl.length; i++) path += Math.abs(cl[i] - cl[i - 1]);
  const smooth = path > 0 ? Math.abs(last - first) / path : 0;

  // structure.rangePos: where the last close sits in the window range, lean-adjusted (1 = favourable extreme)
  let min = cl[0], max = cl[0];
  for (let i = 1; i < cl.length; i++) { if (cl[i] < min) min = cl[i]; if (cl[i] > max) max = cl[i]; }
  const rangePos = (max > min) ? (leanUp ? (last - min) / (max - min) : (max - last) / (max - min)) : 0.5;

  // structure.trendFit: R² of a straight-line fit to the closes, counted only if the slope is in the lean dir
  const n = cl.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) { sx += i; sy += cl[i]; sxx += i * i; sxy += i * cl[i]; syy += cl[i] * cl[i]; }
  const sxxN = n * sxx - sx * sx, syyN = n * syy - sy * sy, sxyN = n * sxy - sx * sy;
  const slope = sxxN ? sxyN / sxxN : 0;
  const denom = Math.sqrt(sxxN) * Math.sqrt(syyN);
  const corr = denom ? sxyN / denom : 0;
  const trendFit = (sgn * slope > 0) ? corr * corr : 0;

  const structure = 0.5 * rangePos + 0.5 * trendFit;

  // legDir: directional agreement of the two legs over the window (NOT magnitude). Buy should be net up,
  // sell net down. 1 = both, 0.5 = one, 0 = neither.
  const legUp = (series) => {
    if (!series || !series.ms || !series.pp) return null;
    const ms = series.ms, pp = series.pp;
    let i0 = -1, i1 = -1;
    for (let i = 0; i < ms.length; i++) { if (ms[i] < startMs || ms[i] > cutoffMs) continue; if (i0 < 0) i0 = i; i1 = i; }
    if (i0 < 0 || i1 <= i0) return null;
    return pp[i1] - pp[i0];                       // signed net index move over the window
  };
  const buyMove = legUp(buyPp), sellMove = legUp(sellPp);
  const buyOk = (buyMove != null && buyMove > 0) ? 1 : 0;      // buy currency net up = correct
  const sellOk = (sellMove != null && sellMove < 0) ? 1 : 0;   // sell currency net down = correct
  const legDir = (buyOk + sellOk) / 2;

  const score = structure * smooth * movement * legDir;
  return { score, structure, smooth, movement, legDir, rangePos, trendFit, nBars: cl.length };
}

module.exports = { flowRankScore };
