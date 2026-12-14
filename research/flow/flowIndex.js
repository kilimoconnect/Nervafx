'use strict';

/**
 * NervaFX — append-only CONTINUOUS inverted-flow index engine (pure, deterministic).
 *
 * Builds the per-currency zero-sum 1/8 index as ONE continuous series from the dataset's inception
 * forward, and runs the Renko block engine over it append-only, so the persisted store (sql/037) is:
 *   - reproducible: pp is measured from a FIXED inception baseline, so a bar's value depends only on
 *     the returns up to its own time and NEVER changes (level_T/level_inception cancels any window
 *     factor). Confirmed bricks are frozen with the step they were built under.
 *   - cheap to extend: `advanceIndex` folds only the NEW synchronized M15 bars onto a carried running
 *     level + Renko resume state, so the cron appends a handful of bars per tick instead of rebuilding.
 *
 * Step policy = FORWARD-ONLY recalibration. The caller supplies `stepFor(ccy, barMs)` = the step that
 * applies to a brick forming at barMs (constant within an EAT month epoch). When the applicable step
 * changes, the series RE-ANCHORS at the last confirmed close value and continues with the new step —
 * already-confirmed bricks keep their original step and are never rewritten. (Renko bricks chain by
 * close value, so this is exact.)
 *
 * Pure: no DB, no clock. The impure writer (api/cron-flow-index.js) loads candles, computes `stepFor`
 * from research/flow/calibration.js per epoch, calls advanceIndex, and upserts the result.
 */

const { CURRENCIES, PAIRS, legsFor, M15_MS, BASE_VALUE } = require('../comparison/config');
const { runBlocks } = require('./blocks');

/**
 * Run the Renko engine over a pp observation stream [{value, ms}], segmenting at forward-only step
 * changes (`stepFor(ccy, ms)`), resuming from an optional `seed` tail state. Reproduces the continuous
 * bricks exactly — used by BOTH the writer (append new bars) and the reader (re-derive the window from
 * the persisted pp + the resume brick). Each emitted block is tagged `.stepPp` (its segment's step).
 *   seed: null (fresh — obs[0] is the inception/anchor seed) OR { anchor, step, resume } where resume is
 *         a blocks.js tail state (see runBlocks opts.resume); use it to continue a stored series.
 * Returns { ok, events, blocks, forming, finalDir, finalUnit, anchor, step, state }.
 */
function runSegmented(obs, stepFor, seed, ccy, precision) {
  precision = precision == null ? 3 : precision;
  if (!obs || !obs.length) return { ok: false, reason: 'no observations' };
  let anchor = seed ? seed.anchor : null;
  let stepCur = seed ? seed.step : null;
  let resume = seed ? seed.resume : null;
  const events = [], blocks = [];
  let forming = null, finalDir = resume ? resume.dir : null, finalUnit = 0;
  let i = 0;
  while (i < obs.length) {
    const stepSeg = stepFor(ccy, obs[i].ms);
    let j = i; while (j < obs.length && stepFor(ccy, obs[j].ms) === stepSeg) j++;
    const segObs = obs.slice(i, j);
    let runOpts;
    if (anchor == null && resume == null) {
      anchor = segObs[0].value; stepCur = stepSeg;
      runOpts = { anchor, step: stepSeg, precision };
    } else {
      if (stepCur !== stepSeg) {
        const lastCloseVal = anchor + ((resume && resume.Cu) || 0) * stepCur;
        resume = {
          Cu: 0, dir: resume ? resume.dir : null,
          startValue: resume ? resume.startValue : lastCloseVal,
          startMs: resume ? resume.startMs : segObs[0].ms,
          eventSeq: resume ? resume.eventSeq : 0,
          prevMs: resume ? resume.prevMs : segObs[0].ms,
          pending: resume ? resume.pending : [],
        };
        anchor = lastCloseVal; stepCur = stepSeg;
      }
      runOpts = { anchor, step: stepSeg, precision, resume };
    }
    const r = runBlocks(segObs, runOpts);
    if (r && r.ok) {
      for (const e of r.events) events.push(e);
      for (const b of r.blocks) { b.stepPp = stepSeg; blocks.push(b); }
      forming = r.forming; resume = r.state; finalDir = r.finalDir; finalUnit = r.finalUnit;
    }
    i = j;
  }
  return { ok: true, events, blocks, forming, finalDir, finalUnit, anchor, step: stepCur, state: resume };
}

/** Synchronized timeline from M15 pair candles: ordered [ms, {pair:close}] where ALL 28 pairs are
 *  present (so the basket composition never silently changes). ms = candle close time. */
function syncTimeline(candlesByPair) {
  const byTime = new Map();
  for (const p of PAIRS) {
    const cs = candlesByPair[p] || [];
    for (const c of cs) {
      const t = (c.openMs != null ? c.openMs : Date.parse(c.time)) + M15_MS;
      let m = byTime.get(t); if (!m) { m = {}; byTime.set(t, m); } m[p] = +c.close;
    }
  }
  const out = [];
  for (const [t, m] of byTime) { let ok = true; for (const p of PAIRS) { if (m[p] == null) { ok = false; break; } } if (ok) out.push([t, m]); }
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

/**
 * Advance the continuous index by the NEW synchronized bars in `candlesByPair`.
 *
 * opts:
 *   prevState      the carried state from the previous call (null = start from inception):
 *                  { lastMs, running:{CCY:level}, lastCloses:{PAIR:close}, renko:{CCY:{anchor,step,resumeState,seq}} }
 *   candlesByPair  { PAIR: [ {openMs|time, close} ] } — NEW M15 candles (ascending). Only bars with
 *                  ms > prevState.lastMs are processed; earlier/equal bars just refresh lastCloses.
 *   stepFor        (ccy, barMs) => step  — the step applicable to a brick forming at barMs (forward-only).
 *   baseValue      index base at inception (default BASE_VALUE=100).
 *   precision      pp rounding for brick open/close (default 3, matching the compare panels).
 *
 * Returns { ok, bars:[{ms, pp:{CCY}}], bricks:[row…], nextState, lastMs, nBars }. A brick row is
 * { currency, seq, dir, kind, open_pp, close_pp, start_ms, confirm_ms, activity, step_pp, flags }.
 */
function advanceIndex(opts) {
  const o = opts || {};
  const prev = o.prevState || null;
  const baseValue = o.baseValue || BASE_VALUE;
  const precision = o.precision == null ? 3 : o.precision;
  const stepFor = o.stepFor;
  if (typeof stepFor !== 'function') return { ok: false, reason: 'stepFor required' };

  const legs = {}; for (const c of CURRENCIES) legs[c] = legsFor(c);
  const timeline = syncTimeline(o.candlesByPair || {});

  const prevLastMs = prev && prev.lastMs != null ? prev.lastMs : null;
  let running = prev && prev.running ? Object.assign({}, prev.running) : null;
  let lastCloses = prev && prev.lastCloses ? Object.assign({}, prev.lastCloses) : null;

  const bars = [];
  const obsByCcy = {}; for (const c of CURRENCIES) obsByCcy[c] = [];

  for (const [t, m] of timeline) {
    if (prevLastMs != null && t <= prevLastMs) { lastCloses = m; continue; }   // overlap guard
    if (!lastCloses || !running) {
      // inception seed: level = base, pp = 0 for every currency (the Renko anchor seed).
      running = {}; const pp0 = {};
      for (const c of CURRENCIES) { running[c] = baseValue; pp0[c] = 0; obsByCcy[c].push({ value: 0, ms: t }); }
      bars.push({ ms: t, pp: pp0 });
      lastCloses = m;
      continue;
    }
    // per-pair log return from the previous bar, then per-currency zero-sum 1/8 basket return.
    const pr = {}; for (const p of PAIRS) pr[p] = Math.log(m[p] / lastCloses[p]);
    const pp = {};
    for (const c of CURRENCIES) {
      let s = 0; for (const leg of legs[c]) s += leg.sign * pr[leg.pair];
      running[c] = running[c] * Math.exp(s / 8);
      const v = 100 * (running[c] / baseValue - 1);
      pp[c] = v;
      obsByCcy[c].push({ value: v, ms: t });
    }
    bars.push({ ms: t, pp });
    lastCloses = m;
  }

  // Run the Renko per currency, segmenting the new observations at forward-only step changes.
  const renkoPrev = (prev && prev.renko) || {};
  const nextRenko = {};
  const bricks = [];
  for (const c of CURRENCIES) {
    const obs = obsByCcy[c];
    const rp = renkoPrev[c] || null;
    let seq = rp ? (rp.seq || 0) : 0;
    if (!obs.length) { nextRenko[c] = rp; continue; }

    const seed = rp ? { anchor: rp.anchor, step: rp.step, resume: rp.resumeState } : null;
    const r = runSegmented(obs, stepFor, seed, c, precision);
    if (r && r.ok) {
      for (const b of r.blocks) {
        bricks.push({
          currency: c, seq: seq++, dir: b.dir, kind: b.kind,
          open_pp: b.theoreticalOpen, close_pp: b.theoreticalClose,
          start_ms: b.startMs, confirm_ms: b.confirmMs, activity: b.activity,
          step_pp: b.stepPp, flags: b.flags || null,
        });
      }
      nextRenko[c] = { anchor: r.anchor, step: r.step, resumeState: r.state, seq };
    } else {
      nextRenko[c] = rp;
    }
  }

  const newLastMs = bars.length ? bars[bars.length - 1].ms : prevLastMs;
  const nextState = { lastMs: newLastMs, running, lastCloses, renko: nextRenko };
  return { ok: true, bars, bricks, nextState, lastMs: newLastMs, nBars: bars.length };
}

module.exports = { advanceIndex, syncTimeline, runSegmented };
