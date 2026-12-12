'use strict';

/**
 * NervaFX Inverted Flow — small per-pair ENTRY Renko (pure, deterministic).
 *
 * The big per-currency index Renko gives DIRECTION / the big picture (unchanged). This is a SECOND,
 * finer Renko built on each PAIR's own price for ENTRY timing. Same engine (runBlocks), same brick
 * logic — only smaller bricks, and on the pair instead of the index.
 *
 * Each pair gets its OWN step, calibrated from its OWN trailing-90-day movement (never one shared step):
 *     baseStep_pair  = meanDailyRange_pair / targetBricksPerDay      (the pair's "big" brick, ~2.5/day)
 *     entryStep_pair = baseStep_pair / 3                             (the entry brick — 3× finer)
 * So a wide-ranging pair (e.g. GBP/JPY) gets a wide entry brick and a quiet one (e.g. EUR/CHF) a narrow
 * one, each proportional to how far that pair actually travels. Floored at 1 pip, rounded to the pair's
 * price precision, recomputed each EAT day (cache upstream), fully causal.
 *
 * The ENTRY read is the latest CONFIRMED entry brick's colour. A pair is "aligned" when that colour
 * agrees with its big-picture lean: LONG (buy base) → green/up, SHORT → red/down. Research only — a
 * timing overlay, never an order or a signal.
 */

const { closeObs } = require('./observations');
const { runBlocks } = require('./blocks');
const { pairPip, pairPrecision, roundPrice } = require('./config');

const EAT_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Design parameters (fixed; the step floats per pair with volatility).
const ENTRY = {
  lookbackDays: 90,          // calibration window — "past 90 days performance"
  buildDays: 5,              // M5 window used to establish the current entry brick (weekend-safe)
  buildResMs: 5 * 60 * 1000, // the entry Renko runs on M5 closes
  targetBricksPerDay: 2.5,   // base cadence (same as the big-picture index) before the ÷3
  divisor: 3,                // entry step = base step ÷ 3
  minFloorPips: 1,           // an entry brick is never smaller than 1 pip
  minPointsPerDay: 6,        // skip thin days (weekends/holidays) in the calibration
};

/**
 * Mean daily PRICE range of a pair over its candles (trailing window), by EAT calendar day.
 * A day's range = max(high) − min(low) across that day's candles (falls back to close when a candle
 * has no high/low). Thin days (< minPointsPerDay candles) are skipped. Returns a price number or null.
 */
function meanDailyRange(candles, minPointsPerDay) {
  const minPts = minPointsPerDay || ENTRY.minPointsPerDay;
  const days = new Map();
  for (const c of (candles || [])) {
    const openMs = (c && c.openMs != null) ? c.openMs : (c ? Date.parse(c.time) : NaN);
    const cl = c ? +c.close : NaN;
    if (!isFinite(openMs) || !isFinite(cl)) continue;
    const hi = isFinite(+c.high) ? +c.high : cl;
    const lo = isFinite(+c.low) ? +c.low : cl;
    const d = Math.floor((openMs + EAT_OFFSET_MS) / DAY_MS);
    let a = days.get(d); if (!a) { a = { hi: -Infinity, lo: Infinity, n: 0 }; days.set(d, a); }
    if (hi > a.hi) a.hi = hi; if (lo < a.lo) a.lo = lo; a.n++;
  }
  const ranges = [];
  days.forEach((a) => { if (a.n >= minPts && a.hi > a.lo) ranges.push(a.hi - a.lo); });
  return ranges.length ? ranges.reduce((x, y) => x + y, 0) / ranges.length : null;
}

/**
 * The per-pair entry step from its mean daily range (price units).
 *   entryStep = (range / targetBricksPerDay) / divisor, floored at minFloorPips, rounded to precision.
 * Returns a positive price step, or null when the range is unusable.
 */
function entryStep(pair, range, opts) {
  const o = opts || {};
  const target = o.targetBricksPerDay || ENTRY.targetBricksPerDay;
  const divisor = o.divisor || ENTRY.divisor;
  const pip = pairPip(pair);
  const precision = pairPrecision(pair);
  const floor = (o.minFloorPips != null ? o.minFloorPips : ENTRY.minFloorPips) * pip;
  if (!(range > 0)) return null;
  let s = (range / target) / divisor;
  if (s < floor) s = floor;
  s = roundPrice(s, precision);
  return s > 0 ? s : null;
}

/**
 * Build the entry Renko for one pair and return its latest CONFIRMED brick direction.
 *   candles  the pair's M5 candles (completed closes are used)
 *   step     the pair's entry step (price units)
 *   cutoffMs only closes completed at/before this instant are used (no look-ahead)
 * The brick GRID is anchored on the absolute step-grid nearest the first close, so the current brick's
 * colour does not depend on where the loaded window happens to start. Returns { dir, step, nBricks,
 * nObs } or null (no step / too little data / no confirmed brick yet).
 */
function entryBrick(candles, step, precision, cutoffMs, resMs) {
  if (!(step > 0)) return null;
  let obs = closeObs(candles, resMs || ENTRY.buildResMs);
  if (cutoffMs != null) obs = obs.filter((o) => o.ms <= cutoffMs);
  if (obs.length < 2) return null;
  // Absolute-grid anchor → window-independent brick boundaries for a stable, deterministic read.
  const anchor = Math.round(obs[0].value / step) * step;
  const r = runBlocks(obs, { anchor, step, precision: precision == null ? 6 : precision, intervalMs: resMs || ENTRY.buildResMs });
  if (!r || !r.ok) return null;
  const blocks = r.blocks || [];
  const dir = blocks.length ? blocks[blocks.length - 1].dir : (r.finalDir || null);
  if (dir !== 'up' && dir !== 'down') return null;
  return { dir, step, nBricks: blocks.length, nObs: r.nObs };
}

/** Does the entry brick colour agree with the pair's big-picture lean? LONG → up, SHORT → down. */
function entryAligned(dir, leanUp) {
  if (dir !== 'up' && dir !== 'down') return false;
  return leanUp ? dir === 'up' : dir === 'down';
}

module.exports = { meanDailyRange, entryStep, entryBrick, entryAligned, ENTRY, EAT_OFFSET_MS, DAY_MS };
