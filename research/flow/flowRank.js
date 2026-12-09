'use strict';

/**
 * Composite 12-hour M15 ranking score for the 8-Index Compare pair table AND the email alert order.
 *
 * The idea: compare opposing-currency setups by how they are ACTUALLY behaving over the recent window —
 * not by confirmation speed. Four factors, all measured over the trailing `windowMs` (default 12h) from the
 * pair's own M15 candles and the two currencies' M15 index series, then MULTIPLIED:
 *
 *   score = movement × buyerSeller × structure × smooth
 *
 * A product (not a sum) means a pair ranks high only when it is good on ALL four — a choppy path, a
 * one-sided pair (only the buyer or only the seller pulling), or an against-trend drift each drags the
 * score down. Every factor is ≥ 0; against-trend movement or a missing leg yields 0 (the pair stays listed,
 * it just sinks in the order). Units are mixed (%, pp, ratios) but the score is only a RANKING key — the
 * strength bar scales it to the current max.
 *
 *   movement     favourable net % move of the pair over the window (lean direction; against-trend → 0).
 *   buyerSeller  the WEAKER leg's favourable index move (pp): min(buy-currency up, sell-currency down), so
 *                both the buyer and the seller must be contributing — one strong side cannot carry it.
 *   structure    share of M15 steps moving in the lean direction (directional consistency, 0..1) — a proxy
 *                for trend price structure (mostly higher closes for a long, lower for a short).
 *   smooth       efficiency ratio = |net move| ÷ Σ|bar-to-bar move| over the window (0..1): 1 = a clean
 *                straight run, near 0 = a round trip / chop.
 *
 * Inputs (all ascending):
 *   pairCandles  [{ openMs, close }]              the pair's real M15 candles (causal: a candle closes at
 *                                                 openMs + intMs; only closed candles at/before cutoff used).
 *   buyPp        { ms:[], pp:[] }                 the BUY (green) currency's index series (pp vs baseline).
 *   sellPp       { ms:[], pp:[] }                 the SELL (red) currency's index series.
 *   leanUp       true = long (buy the base), false = short.
 *   cutoffMs     the as-of instant. windowMs default 12h, intMs default M15 (900000).
 * Returns { score, movement, buyerSeller, structure, smooth, nBars } or null (too little data).
 */
function flowRankScore(pairCandles, buyPp, sellPp, leanUp, cutoffMs, windowMs, intMs) {
  windowMs = windowMs || 12 * 3600000;
  intMs = intMs || 900000;
  const startMs = cutoffMs - windowMs;

  // Pair closes in the window (closed candles only, no look-ahead).
  const cl = (pairCandles || [])
    .filter((c) => c && isFinite(c.close) && (c.openMs + intMs) <= cutoffMs && c.openMs >= startMs)
    .sort((a, b) => a.openMs - b.openMs)
    .map((c) => c.close);
  if (cl.length < 4) return null;
  const first = cl[0], last = cl[cl.length - 1];
  if (!(first > 0)) return null;

  // movement: favourable net % move
  const rawPct = (last - first) / first * 100;
  const movePct = leanUp ? rawPct : -rawPct;
  const movement = Math.max(0, movePct);

  // smooth: efficiency ratio over the closes
  let path = 0;
  for (let i = 1; i < cl.length; i++) path += Math.abs(cl[i] - cl[i - 1]);
  const smooth = path > 0 ? Math.abs(last - first) / path : 0;

  // structure: share of M15 steps in the lean direction
  let favSteps = 0, steps = 0;
  for (let i = 1; i < cl.length; i++) {
    const d = cl[i] - cl[i - 1];
    if (d === 0) continue;
    steps++;
    if (leanUp ? d > 0 : d < 0) favSteps++;
  }
  const structure = steps ? favSteps / steps : 0;

  // buyerSeller: the weaker leg's favourable index move (pp) over the window. buy should rise, sell fall.
  const legFavMove = (series, favUp) => {
    if (!series || !series.ms || !series.pp) return null;
    const ms = series.ms, pp = series.pp;
    let i0 = -1, i1 = -1;
    for (let i = 0; i < ms.length; i++) {
      if (ms[i] < startMs || ms[i] > cutoffMs) continue;
      if (i0 < 0) i0 = i;
      i1 = i;
    }
    if (i0 < 0 || i1 <= i0) return null;
    const d = pp[i1] - pp[i0];
    return Math.max(0, favUp ? d : -d);
  };
  const buyMove = legFavMove(buyPp, true);     // buy (green) currency should go UP
  const sellMove = legFavMove(sellPp, false);  // sell (red) currency should go DOWN
  const buyerSeller = (buyMove == null || sellMove == null) ? 0 : Math.min(buyMove, sellMove);

  const score = movement * buyerSeller * structure * smooth;
  return { score, movement, buyerSeller, structure, smooth, nBars: cl.length };
}

module.exports = { flowRankScore };
