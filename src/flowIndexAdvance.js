'use strict';

/**
 * Incremental APPEND for the persisted continuous inverted-flow index (sql/037), designed to piggyback
 * the already-alive candle-sync heartbeat (api/cron-backtest-sync.js, driven by the external cron-job.org
 * trigger) — the project does NOT use Vercel native cron, so the dedicated api/cron-flow-index.js cron
 * never fires. This appends the handful of new synchronized M15 bars since the cursor each tick.
 *
 * Append-only + cheap: unlike the backfill (api/cron-flow-index.js), it does NOT reload 180 days of H1 to
 * rebuild the step table every tick. Steps are FORWARD-ONLY and constant within an EAT month, so a bar in
 * the SAME epoch as the cursor reuses the carried per-currency step from the cursor state (zero H1 loads);
 * only when a new bar crosses into a NEW EAT month is that one epoch's step calibrated (once per month).
 *
 * Requires a populated cursor (the inception backfill is the standalone cron's / a one-off job's concern);
 * if the cursor is empty it NO-OPS so a 5-min heartbeat never attempts an 18-month backfill. Always safe
 * to call repeatedly — bars/bricks upsert with ON CONFLICT DO NOTHING and the cursor is the resume point.
 */

const { loadM15Parallel, loadH1Parallel } = require('../research/comparison/dbload');
const { buildIndices } = require('../research/comparison/index-build');
const { advanceIndex } = require('../research/flow/flowIndex');
const { calibrateSteps } = require('../research/flow/calibration');
const { monthStart } = require('../research/comparison/periods');
const { DAY_MS, M15_MS, PAIRS, CURRENCIES } = require('../research/comparison/config');
const { INDEX_CALIBRATION, DEFAULT_INDEX_STEP_PP } = require('../research/flow/config');

const CAL_H1_MS = 3600000;
const CHUNK_DAYS = 45;
const UPSERT_BATCH = 500;
const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
const round6 = (x) => Math.round(x * 1e6) / 1e6;

async function readCursor(sb) {
  const { data, error } = await sb.from('flow_index_cursor').select('last_ms,state').eq('id', 1).limit(1);
  if (error) throw new Error('cursor read: ' + error.message);
  return (data && data[0]) || { last_ms: null, state: null };
}
async function upsertBars(sb, bars) {
  for (let i = 0; i < bars.length; i += UPSERT_BATCH) {
    const batch = bars.slice(i, i + UPSERT_BATCH).map((b) => { const pp = {}; for (const c of CURRENCIES) pp[c] = round6(b.pp[c]); return { ms: b.ms, pp }; });
    const { error } = await sb.from('flow_index_bars').upsert(batch, { onConflict: 'ms', ignoreDuplicates: true });
    if (error) throw new Error('bars upsert: ' + error.message);
  }
}
async function upsertBricks(sb, bricks) {
  for (let i = 0; i < bricks.length; i += UPSERT_BATCH) {
    const { error } = await sb.from('flow_index_bricks').upsert(bricks.slice(i, i + UPSERT_BATCH), { onConflict: 'currency,seq', ignoreDuplicates: true });
    if (error) throw new Error('bricks upsert: ' + error.message);
  }
}
async function saveCursor(sb, lastMs, state) {
  const { error } = await sb.from('flow_index_cursor').upsert({ id: 1, last_ms: lastMs, state, updated_at: new Date().toISOString() }, { onConflict: 'id' });
  if (error) throw new Error('cursor upsert: ' + error.message);
}

// Resolve the per-currency step for every EAT-month epoch the append range touches. The cursor's epoch
// reuses the carried step (no load); any newer epoch is calibrated once from its own trailing-180d H1.
async function resolveSteps(sb, carried, curEpoch, epochs) {
  const table = { [curEpoch]: carried };
  for (const e of epochs) {
    if (e === curEpoch || table[e]) continue;
    const by = await loadH1Parallel(sb, PAIRS, { fromIso: iso(e - INDEX_CALIBRATION.lookbackDays * DAY_MS), toIso: iso(e) }, 8);
    const built = buildIndices(by, { baseMs: CAL_H1_MS });
    const cal = (built && built.ok) ? calibrateSteps(built, Object.assign({}, INDEX_CALIBRATION, { fallbackStep: DEFAULT_INDEX_STEP_PP })) : null;
    const steps = {}; CURRENCIES.forEach((c) => { steps[c] = (cal && cal.steps && cal.steps[c]) || DEFAULT_INDEX_STEP_PP; });
    table[e] = steps;
  }
  return table;
}

async function runFlowIndexAdvance(sb, opts) {
  opts = opts || {};
  const t0 = Date.now();
  const guardMs = opts.guardMs || 60000;
  const nowMs = opts.nowMs || Date.now();

  const cursor = await readCursor(sb);
  let state = cursor.state || null;
  let lastMs = cursor.last_ms != null ? Number(cursor.last_ms) : null;
  if (lastMs == null) return { ok: true, skipped: 'empty cursor — backfill first (standalone cron)' };

  const carried = {}; CURRENCIES.forEach((c) => { carried[c] = (state && state.renko && state.renko[c] && state.renko[c].step) || DEFAULT_INDEX_STEP_PP; });
  const curEpoch = monthStart(lastMs);

  let chunks = 0, totalBars = 0, totalBricks = 0, caughtUp = false;
  while (Date.now() - t0 < guardMs) {
    const fromMs = lastMs;
    const toMs = Math.min(nowMs, fromMs + CHUNK_DAYS * DAY_MS);
    // epochs this chunk could touch (first new bar after fromMs .. toMs)
    const epochs = []; for (let e = monthStart(fromMs); e <= monthStart(toMs); e = monthStart(e + 32 * DAY_MS)) epochs.push(e);
    const stepTable = await resolveSteps(sb, carried, curEpoch, epochs);
    const stepFor = (ccy, barMs) => (stepTable[monthStart(barMs)] || carried)[ccy];

    const by = await loadM15Parallel(sb, PAIRS, { fromIso: iso(fromMs), toIso: iso(toMs) }, 8);
    const adv = advanceIndex({ prevState: state, candlesByPair: by, stepFor });
    if (!adv.ok) return { ok: false, error: 'advance failed: ' + adv.reason, bars: totalBars, bricks: totalBricks };

    if (adv.nBars > 0) {
      await upsertBars(sb, adv.bars);
      await upsertBricks(sb, adv.bricks);
      state = adv.nextState; lastMs = adv.lastMs;
      await saveCursor(sb, lastMs, state);
      chunks++; totalBars += adv.nBars; totalBricks += adv.bricks.length;
    }
    if (toMs >= nowMs) { caughtUp = adv.nBars === 0 || lastMs >= nowMs - M15_MS; break; }
    if (adv.nBars === 0) { lastMs = toMs; }
  }
  return { ok: true, chunks, bars: totalBars, bricks: totalBricks, lastMs, lastIso: iso(lastMs), caughtUp, elapsed: `${((Date.now() - t0) / 1000).toFixed(1)}s` };
}

module.exports = { runFlowIndexAdvance };
