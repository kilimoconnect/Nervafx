'use strict';

/**
 * NervaFX Inverted Flow — dynamic per-currency index-step calibration (pure, deterministic).
 *
 * A flat Renko step (e.g. 0.15 pp for every currency) is wrong: the zero-sum indices move by very
 * different amounts (a currency correlated with the basket has a quiet index; a divergent one a loud
 * index), so a flat step makes a loud currency flip bricks far more often than a quiet one. Instead,
 * each currency's step is scaled by its OWN trailing volatility so every currency confirms roughly the
 * same number of bricks per day — the cadence is the fixed design parameter, the step floats.
 *
 *     step_ccy = clamp( meanDailyRange_ccy / targetBricksPerDay , floor , ∞ ) , rounded to roundPp
 *
 * meanDailyRange is the average, over the trailing window, of each EAT day's pp range (max−min of the
 * index value expressed as % from that day's first snapshot). Because bricks/day ≈ range/step, a fixed
 * target makes every currency self-tune to ~target bricks/day regardless of regime: when a currency's
 * index quietens its step shrinks, when it gets wild its step grows. Recomputed each EAT day from the
 * last N days, so the calibration tracks the market. No orders, no signal — research only.
 */

const { CURRENCIES } = require('../comparison/config');

const EAT_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Mean daily pp range per currency over a built index.
 *   built           result of buildIndices(byPair, {baseMs}) — any resolution (H1 is enough for a
 *                   daily-range estimate and far lighter than M15; the cross-currency ratios hold).
 *   minPointsPerDay skip thin days (weekends/holidays) with fewer than this many snapshots.
 * Returns { CCY: meanRangePp | null }. A day's range = max−min of 100·(value/dayFirst − 1).
 */
function dailyRangeByCcy(built, minPointsPerDay) {
  const minPts = minPointsPerDay || 10;
  const out = {};
  if (!built || !built.ok) { CURRENCIES.forEach((c) => { out[c] = null; }); return out; }
  const tl = built.timeline;
  CURRENCIES.forEach((c) => {
    const s = built.index[c];
    if (!s) { out[c] = null; return; }
    const days = new Map();
    for (let i = 0; i < tl.length; i++) {
      const d = Math.floor((tl[i] + EAT_OFFSET_MS) / DAY_MS);
      let a = days.get(d); if (!a) { a = []; days.set(d, a); }
      a.push(s[i]);
    }
    const ranges = [];
    days.forEach((vals) => {
      const base = vals.find((v) => v > 0);
      if (!(base > 0)) return;
      const pp = [];
      for (const v of vals) if (v > 0) pp.push(100 * (v / base - 1));
      if (pp.length < minPts) return;
      let hi = -Infinity, lo = Infinity;
      for (const x of pp) { if (x > hi) hi = x; if (x < lo) lo = x; }
      ranges.push(hi - lo);
    });
    out[c] = ranges.length ? ranges.reduce((x, y) => x + y, 0) / ranges.length : null;
  });
  return out;
}

/** One currency's step from its mean daily range. A null/zero range falls back to fallbackStep. */
function stepFromRange(range, opts) {
  const o = opts || {};
  const target = o.targetBricksPerDay || 2.5;
  const floorPp = o.floorPp != null ? o.floorPp : 0.10;
  const roundPp = o.roundPp != null ? o.roundPp : 0.01;
  const fallback = o.fallbackStep != null ? o.fallbackStep : 0.15;
  if (!(range > 0)) return fallback;
  let s = range / target;
  if (s < floorPp) s = floorPp;
  if (roundPp > 0) s = Math.round(s / roundPp) * roundPp;
  // kill float drift and never allow a non-positive step
  s = Math.round(s * 1e6) / 1e6;
  return s > 0 ? s : (roundPp || 0.01);
}

/**
 * Calibrate per-currency steps from a built index.
 *   opts: { targetBricksPerDay, floorPp, roundPp, fallbackStep, minPointsPerDay, lookbackDays }
 * Returns { steps:{CCY:step}, ranges:{CCY:meanRangePp|null}, meta:{CCY:{dailyRangePp,floored}}, params }.
 */
function calibrateSteps(built, opts) {
  const o = opts || {};
  const target = o.targetBricksPerDay || 2.5;
  const floorPp = o.floorPp != null ? o.floorPp : 0.10;
  const roundPp = o.roundPp != null ? o.roundPp : 0.01;
  const fallback = o.fallbackStep != null ? o.fallbackStep : 0.15;
  const ranges = dailyRangeByCcy(built, o.minPointsPerDay);
  const steps = {}, meta = {};
  CURRENCIES.forEach((c) => {
    const r = ranges[c];
    steps[c] = stepFromRange(r, { targetBricksPerDay: target, floorPp, roundPp, fallbackStep: fallback });
    meta[c] = { dailyRangePp: (r != null && isFinite(r)) ? Math.round(r * 1e4) / 1e4 : null, floored: !!(r > 0 && r / target < floorPp) };
  });
  return { steps, ranges, meta, params: { targetBricksPerDay: target, floorPp, roundPp, lookbackDays: o.lookbackDays || null } };
}

/**
 * Mean daily pp range of ONE PAIR's RELATIVE INDEX (base currency ÷ quote currency) over a built index.
 * The pair's "colour" (its directional lean) is a Renko on this relative index, so — exactly like the
 * per-currency steps — each pair gets its OWN brick step from its own trailing volatility (never a flat
 * step). relVal = value_base / value_quote; a day's range = max−min of 100·(relVal/dayFirst − 1).
 *   built  result of buildIndices(byPair, {baseMs}); b,q = the pair's base/quote currency codes.
 * Returns the mean daily range (pp) or null when there isn't enough data.
 */
function pairDailyRangeFromBuilt(built, b, q, minPointsPerDay) {
  const minPts = minPointsPerDay || 10;
  if (!built || !built.ok) return null;
  const tl = built.timeline, sb = built.index[b], sq = built.index[q];
  if (!tl || !sb || !sq) return null;
  const days = new Map();
  for (let i = 0; i < tl.length; i++) {
    const vb = sb[i], vq = sq[i];
    if (!(vb > 0) || !(vq > 0)) continue;
    const d = Math.floor((tl[i] + EAT_OFFSET_MS) / DAY_MS);
    let a = days.get(d); if (!a) { a = []; days.set(d, a); }
    a.push(vb / vq);
  }
  const ranges = [];
  days.forEach((vals) => {
    const base = vals.find((v) => v > 0);
    if (!(base > 0)) return;
    let hi = -Infinity, lo = Infinity, cnt = 0;
    for (const v of vals) { if (!(v > 0)) continue; const pp = 100 * (v / base - 1); if (pp > hi) hi = pp; if (pp < lo) lo = pp; cnt++; }
    if (cnt < minPts) return;
    ranges.push(hi - lo);
  });
  return ranges.length ? ranges.reduce((x, y) => x + y, 0) / ranges.length : null;
}

module.exports = { dailyRangeByCcy, stepFromRange, calibrateSteps, pairDailyRangeFromBuilt, EAT_OFFSET_MS, DAY_MS };
