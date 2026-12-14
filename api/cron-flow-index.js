'use strict';

/**
 * GET /api/cron-flow-index
 *
 * Advances the PERSISTED continuous inverted-flow index (sql/037): flow_index_bars (per-M15-bar pp
 * from inception) + flow_index_bricks (immutable Renko bricks) + flow_index_cursor (engine state).
 *
 * The 8-Index Compare / Pair Performance used to rebuild the index from a rolling window every
 * request, so the sliding window start + per-EAT-day step recalibration made the same as-of date
 * produce different bricks (and setup trigger times). This cron builds ONE continuous index from the
 * earliest M15 data forward and appends to it, so every as-of reads the SAME immutable bricks.
 *
 * Append-only + idempotent: it reads the cursor, folds only the NEW synchronized M15 bars onto the
 * carried running level + Renko resume state (research/flow/flowIndex.js), and upserts with the natural
 * UNIQUE keys. On the first runs it BACKFILLS from inception in bounded ~45-day chunks over a few cron
 * cycles; thereafter it appends the handful of new bars each tick. Step recalibration is FORWARD-ONLY
 * (per EAT month, from trailing-180d H1 volatility) — confirmed bricks keep their original step.
 *
 * Runs on its own Vercel cron (offset from the others). Auth: Vercel Cron header or CRON_SECRET.
 */

const { createClient } = require('@supabase/supabase-js');
const { loadM15Parallel, loadH1Parallel } = require('../research/comparison/dbload');
const { buildIndices } = require('../research/comparison/index-build');
const { advanceIndex } = require('../research/flow/flowIndex');
const { calibrateSteps } = require('../research/flow/calibration');
const { monthStart } = require('../research/comparison/periods');
const { DAY_MS, M15_MS, PAIRS, CURRENCIES } = require('../research/comparison/config');
const { INDEX_CALIBRATION, DEFAULT_INDEX_STEP_PP } = require('../research/flow/config');

const CAL_H1_MS = 3600000;
const CHUNK_DAYS = 45;           // M15 bars folded per chunk
const GUARD_MS = 240000;         // stop before the 300s Vercel timeout
const UPSERT_BATCH = 500;

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
function getDB() { return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY); }
function verifyCron(req) {
  if (req.headers['x-vercel-cron'] === '1') return true;
  const auth = (req.headers.authorization || '').replace('Bearer ', '');
  return !!(process.env.CRON_SECRET && auth === process.env.CRON_SECRET);
}
function flatSteps(v) { const o = {}; CURRENCIES.forEach((c) => { o[c] = v; }); return o; }

// ── step table (forward-only, per EAT month, from trailing-180d H1) ─────────────────────────────
// One H1 load per invocation covers every epoch the chunk loop will touch; each epoch's step is
// calibrated from the fixed historical window [epoch−180d, epoch), so it is deterministic across runs
// (the current month's step uses data only up to the 1st of the month — no intra-month dependence).
function sliceBuilt(built, fromMs, toMs) {
  if (!built || !built.ok) return { ok: false };
  const tl = built.timeline, timeline = [], index = {};
  CURRENCIES.forEach((c) => { index[c] = []; });
  for (let i = 0; i < tl.length; i++) {
    if (tl[i] >= fromMs && tl[i] < toMs) { timeline.push(tl[i]); CURRENCIES.forEach((c) => index[c].push(built.index[c] ? built.index[c][i] : undefined)); }
  }
  return timeline.length ? { ok: true, timeline, index } : { ok: false };
}
async function buildStepTable(sb, startMs, nowMs) {
  const lb = INDEX_CALIBRATION.lookbackDays;
  const h1From = monthStart(startMs) - lb * DAY_MS;
  const by = await loadH1Parallel(sb, PAIRS, { fromIso: iso(h1From), toIso: iso(nowMs) }, 8);
  const built = buildIndices(by, { baseMs: CAL_H1_MS });
  const cache = new Map();
  function stepsForEpoch(epoch) {
    let s = cache.get(epoch);
    if (!s) {
      const sub = sliceBuilt(built, epoch - lb * DAY_MS, epoch);
      const cal = sub.ok ? calibrateSteps(sub, Object.assign({}, INDEX_CALIBRATION, { fallbackStep: DEFAULT_INDEX_STEP_PP })) : null;
      s = (cal && cal.steps) ? cal.steps : flatSteps(DEFAULT_INDEX_STEP_PP);
      cache.set(epoch, s);
    }
    return s;
  }
  return (ccy, barMs) => stepsForEpoch(monthStart(barMs))[ccy];
}

// ── upserts ──────────────────────────────────────────────────────────────────────────────────────
const round6 = (x) => Math.round(x * 1e6) / 1e6;
async function upsertBars(sb, bars) {
  for (let i = 0; i < bars.length; i += UPSERT_BATCH) {
    const batch = bars.slice(i, i + UPSERT_BATCH).map((b) => {
      const pp = {}; for (const c of CURRENCIES) pp[c] = round6(b.pp[c]);
      return { ms: b.ms, pp };
    });
    const { error } = await sb.from('flow_index_bars').upsert(batch, { onConflict: 'ms', ignoreDuplicates: true });
    if (error) throw new Error('bars upsert: ' + error.message);
  }
}
async function upsertBricks(sb, bricks) {
  for (let i = 0; i < bricks.length; i += UPSERT_BATCH) {
    const batch = bricks.slice(i, i + UPSERT_BATCH);
    const { error } = await sb.from('flow_index_bricks').upsert(batch, { onConflict: 'currency,seq', ignoreDuplicates: true });
    if (error) throw new Error('bricks upsert: ' + error.message);
  }
}
async function saveCursor(sb, lastMs, state) {
  const { error } = await sb.from('flow_index_cursor').upsert({ id: 1, last_ms: lastMs, state, updated_at: new Date().toISOString() }, { onConflict: 'id' });
  if (error) throw new Error('cursor upsert: ' + error.message);
}

async function readCursor(sb) {
  const { data, error } = await sb.from('flow_index_cursor').select('last_ms,state').eq('id', 1).limit(1);
  if (error) throw new Error('cursor read: ' + error.message);
  return (data && data[0]) || { last_ms: null, state: null };
}
async function earliestM15(sb) {
  const { data, error } = await sb.from('backtest_candles').select('time').eq('timeframe', 'M15').order('time', { ascending: true }).limit(1);
  if (error) throw new Error('earliest M15: ' + error.message);
  return (data && data[0]) ? Date.parse(data[0].time) : null;
}

// ── handler ───────────────────────────────────────────────────────────────────────────────────────
module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (!verifyCron(req)) return res.status(401).json({ error: 'Unauthorized' });

  const t0 = Date.now();
  const sb = getDB();
  const log = [];
  let chunks = 0, totalBars = 0, totalBricks = 0, caughtUp = false;

  try {
    const cursor = await readCursor(sb);
    let state = cursor.state || null;
    let lastMs = cursor.last_ms != null ? Number(cursor.last_ms) : null;
    const nowMs = Date.now();

    const inception = lastMs == null ? await earliestM15(sb) : null;
    if (lastMs == null && inception == null) return res.json({ ok: true, empty: true, reason: 'no M15 candles' });

    // one H1 load / step table for the whole invocation (covers every epoch the chunks touch)
    const stepFor = await buildStepTable(sb, lastMs != null ? lastMs : inception, nowMs);

    while (Date.now() - t0 < GUARD_MS) {
      const fromMs = lastMs != null ? lastMs : inception;
      const toMs = Math.min(nowMs, fromMs + CHUNK_DAYS * DAY_MS);
      const by = await loadM15Parallel(sb, PAIRS, { fromIso: iso(fromMs), toIso: iso(toMs) }, 8);
      const adv = advanceIndex({ prevState: state, candlesByPair: by, stepFor });
      if (!adv.ok) { log.push('advance failed: ' + adv.reason); break; }

      if (adv.nBars > 0) {
        await upsertBars(sb, adv.bars);
        await upsertBricks(sb, adv.bricks);
        state = adv.nextState;
        lastMs = adv.lastMs;
        await saveCursor(sb, lastMs, state);
        chunks++; totalBars += adv.nBars; totalBricks += adv.bricks.length;
        log.push(`chunk ${chunks}: +${adv.nBars} bars, +${adv.bricks.length} bricks → ${iso(lastMs)}`);
      }

      if (toMs >= nowMs) { caughtUp = adv.nBars === 0 || lastMs >= nowMs - M15_MS; break; }
      if (adv.nBars === 0) { lastMs = toMs; }   // scan past a data gap (rare); keep advancing the window
    }

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    return res.json({ ok: true, chunks, bars: totalBars, bricks: totalBricks, lastMs, lastIso: iso(lastMs), caughtUp, elapsed: `${elapsed}s`, details: log });
  } catch (e) {
    console.error('[FLOW-INDEX]', (e && e.message) || e);
    return res.status(500).json({ ok: false, error: String((e && e.message) || e), chunks, bars: totalBars, bricks: totalBricks, details: log });
  }
};

module.exports.maxDuration = 300;
