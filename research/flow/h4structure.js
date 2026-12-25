'use strict';

/**
 * H4 CANDLE-STRUCTURE score for the Pair Performance ranking.
 *
 * Scores COMPLETED H4 candles for how strongly their STRUCTURE agrees with the trade direction — body
 * size, body colour/direction, and wicks (size + which side they sit on). Higher = the H4 price action is
 * decisively in the trade's favour; negative = it is against it. By default it scores EVERY candle passed
 * in (the caller feeds the candles SINCE the trigger, so the window length differs per pair); pass opts.n
 * to score only the last N instead.
 *
 * Per candle (open o, high h, low l, close c), range = h - l (guarded > 0):
 *   trendBody = leanUp ? (c - o) : (o - c)        // > 0 when the candle CLOSED in the trade direction
 *   bodyFrac  = trendBody / range                 // -1..1: SIGN = colour/direction, |·| = body size vs range
 *   upWick = h - max(o,c);  dnWick = min(o,c) - l
 *   favWick = leanUp ? dnWick : upWick            // a wick that REJECTS the counter-trend side (supportive)
 *   advWick = leanUp ? upWick : dnWick            // a wick on the trade side (shows the move was faded)
 *   wickFrac = (favWick - advWick) / range        // -1..1: supportive wick dominance
 *   candleScore = Wb*bodyFrac + Ww*wickFrac       // Wb=0.7, Ww=0.3 → -1..1
 *
 * Candles are combined with a gentle RECENCY weight that spans the window regardless of its length
 * (oldest=1 … newest=2, normalised by the window size so no single candle dominates whether the window is
 * 3 candles or 30) and a SIZE weight (a candle whose range is large vs the window's median range counts
 * more than a doji), so one big decisive H4 bar moves the score more than several tiny ones:
 *   score = Σ(recency_i · size_i · candleScore_i) / Σ(recency_i · size_i)   → -1..1
 *
 * Pure and deterministic. Returns null when there are fewer than `minCandles` usable candles.
 */

function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }

function median(xs) {
  const a = xs.filter((x) => isFinite(x)).slice().sort((p, q) => p - q);
  if (!a.length) return 0;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// candles: ascending array of { open, high, low, close }. leanUp: true = long, false = short.
function h4StructureScore(candles, leanUp, opts = {}) {
  // opts.n limits to the last N candles; omit it (or ≤0) to score ALL candles passed in (since-trigger).
  const N = (opts.n && opts.n > 0) ? opts.n : null;
  const Wb = opts.bodyWeight != null ? opts.bodyWeight : 0.7;
  const Ww = opts.wickWeight != null ? opts.wickWeight : 0.3;
  const minCandles = opts.minCandles || 3;
  const sizeCap = opts.sizeCap || 3;
  const sizeFloor = opts.sizeFloor || 0.25;

  const norm = (candles || [])
    .map((c) => ({ o: +c.open, h: +c.high, l: +c.low, c: +c.close }))
    .filter((c) => isFinite(c.o) && isFinite(c.h) && isFinite(c.l) && isFinite(c.c) && (c.h - c.l) > 0);
  const win = N ? norm.slice(-N) : norm;
  if (win.length < minCandles) return null;

  const ranges = win.map((c) => c.h - c.l);
  const medRange = median(ranges) || ranges[ranges.length - 1] || 1;

  let num = 0, den = 0, aligned = 0;
  const per = [];
  win.forEach((c, i) => {
    const range = c.h - c.l;
    const trendBody = leanUp ? (c.c - c.o) : (c.o - c.c);
    const bodyFrac = trendBody / range;
    const upWick = c.h - Math.max(c.o, c.c);
    const dnWick = Math.min(c.o, c.c) - c.l;
    const favWick = leanUp ? dnWick : upWick;
    const advWick = leanUp ? upWick : dnWick;
    const wickFrac = (favWick - advWick) / range;
    const candleScore = clamp(Wb * bodyFrac + Ww * wickFrac, -1, 1);

    const recency = win.length > 1 ? 1 + i / (win.length - 1) : 1;   // oldest=1 … newest=2, normalised by window size
    const sizeW = clamp(range / medRange, sizeFloor, sizeCap);
    const w = recency * sizeW;
    num += w * candleScore;
    den += w;
    if (trendBody > 0) aligned += 1;
    per.push({ dir: trendBody >= 0 ? (leanUp ? 'up' : 'down') : (leanUp ? 'down' : 'up'), score: Math.round(candleScore * 1000) / 1000, aligned: trendBody > 0 });
  });

  const score = den > 0 ? num / den : 0;
  return {
    score: Math.round(score * 1000) / 1000,     // -1..1
    candles: win.length,
    aligned,                                    // how many of the window closed in the trade direction
    per,                                        // per-candle {dir, score, aligned}, oldest→newest
  };
}

module.exports = { h4StructureScore };
