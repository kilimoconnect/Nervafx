'use strict';

/**
 * GET /api/performance-v2 — NervaFX Market Imbalance & Pair Performance V2 (RESEARCH / SHADOW / UNVALIDATED).
 *
 * A read-only research endpoint. It does NOT touch production alert state or email, and it does NOT modify
 * the legacy Pair Performance board — it only READS the existing engines and computes the V2 layer:
 *   • the whole-market Market Imbalance (src/marketImbalance.js), and
 *   • the Pair Performance V2 composite score (src/pairPerformanceScore.js) for each qualified pair,
 * via the pure assembly in src/performanceV2.js.
 *
 *   ?asOf=<ms|ISO>   causal cutoff / replay (no look-ahead; default = latest stored close)
 *   ?h=<pp>          market price-event threshold (default 0.15 per spec §5; clamped)
 *   ?k=<events>      reference depth (default from config)
 *   ?windowDays=<d>  history window loaded for causal normalization (default 60)
 *
 * Causal & reproducible: the strength event series is built fresh over the window (retaining ALL events so
 * normalization has causal samples), truncated at the cutoff. Observed pair direction (for breadth) is each
 * pair's OWN raw-price Renko lean — never the index difference (spec §7). NO execution/signal/claim.
 */

const { getClient, cors } = require('./_db');
const { buildSnapshots, truncate, process: strProcess, CURRENCIES, PAIRS, M15_MS } = require('../research/strength/engine');
const { DEFAULT_K, clampH, clampK } = require('../research/strength/config');
const { loadM15Parallel, loadH1Parallel } = require('../research/comparison/dbload');
const { aggregateH4, H4_MS } = require('../research/strength/bos');
const { h4StructureScore } = require('../research/flow/h4structure');
const { runBlocks } = require('../research/flow/blocks');
const { pairPip } = require('../research/flow/config');
const { computePerformanceV2 } = require('../src/performanceV2');
const invertedFlow = require('./inverted-flow');

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MARKET_H = 0.15;                              // spec §5 research default (configurable)
const WINDOW_DAYS = Number(process.env.NFX_V2_WINDOW_DAYS) || 60;
const RENKO_STEP_MULT = Number(process.env.NFX_V2_RENKO_MULT) || 3;

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
const parseMs = (v, dflt) => {
  if (v == null || v === '') return dflt;
  if (/^\d+$/.test(String(v))) return parseInt(v, 10);
  const t = Date.parse(v);
  return isFinite(t) ? t : dflt;
};

/** Per-pair raw-price Renko on M15 closes (self-scaling step). Returns observed lean + blocks. */
function pairRenko(closes, stepMult, jpy) {
  const obs = (closes || []).map((c) => ({ ms: c.ms, value: c.close }));
  if (obs.length < 3) return null;
  let s = 0, k = 0;
  for (let i = 1; i < obs.length; i++) { s += Math.abs(obs[i].value - obs[i - 1].value); k++; }
  const step = Math.max(1e-9, (s / Math.max(1, k)) * stepMult);
  const anchor = Math.round(obs[0].value / step) * step;
  const r = runBlocks(obs, { anchor, step, precision: jpy ? 3 : 6, intervalMs: M15_MS });
  if (!r || !r.ok || !r.blocks || !r.blocks.length) return null;
  const blocks = r.blocks.map((b) => ({ dir: b.dir === 'up' ? 1 : -1, ms: b.confirmMs }));
  const observedDir = blocks[blocks.length - 1].dir;
  let i = blocks.length - 1;
  while (i > 0 && blocks[i - 1].dir === observedDir) i--;
  return { blocks, observedDir, runStartMs: blocks[i].ms, step };
}

/**
 * computeV2Data — the research payload at one cutoff. Pure-ish: all DB access via the injected client.
 * Reuses the existing computePerformanceData for the qualified set (unchanged); builds the causal strength
 * event series fresh; derives observed pair direction + per-pair bricks from each pair's own raw M15 price.
 */
async function computeV2Data(sb, q = {}) {
  const requestedAsOf = parseMs(q.asOf, Date.now());
  const cutoffMs = Math.min(requestedAsOf, Date.now());
  const h = clampH(q.h != null ? q.h : DEFAULT_MARKET_H);
  const K = clampK(q.k != null ? q.k : DEFAULT_K);
  const windowDays = Math.max(20, Math.min(180, Number(q.windowDays) || WINDOW_DAYS));
  const fromMs = cutoffMs - windowDays * DAY_MS;

  // 1) Load M15 for all 28 pairs over the window, build the synchronized snapshot series, run the strength
  //    engine FRESH (retains the full event series for causal normalization), truncated at the cutoff.
  const H4_SPAN_DAYS = Math.min(windowDays, 30);             // H1→H4 span for current-leg H4 structure
  const [candlesByPair, h1ByPair] = await Promise.all([
    loadM15Parallel(sb, PAIRS, { fromIso: iso(fromMs), toIso: iso(cutoffMs) }, 8).catch(() => ({})),
    loadH1Parallel(sb, PAIRS, { fromIso: iso(cutoffMs - H4_SPAN_DAYS * DAY_MS), toIso: iso(cutoffMs) }, 8).catch(() => ({})),
  ]);
  const h4ByPair = {};
  for (const p of PAIRS) h4ByPair[p] = aggregateH4(h1ByPair[p] || []);
  const built = buildSnapshots(candlesByPair);
  const snaps = truncate(built.snapshots, cutoffMs);
  if (!snaps.length) return { ok: true, available: false, reason: 'no synchronized M15 snapshots at or before this time', asOfUtc: iso(cutoffMs) };
  const res = strProcess(snaps, { h, K });
  if (!res.events || res.events.length <= K) return { ok: true, available: false, reason: 'warmup — not enough price events', asOfUtc: iso(cutoffMs) };

  // 2) Observed pair direction for ALL 28 pairs = each pair's own raw-price M15 Renko lean (non-circular).
  const closesByPair = {}, renkoByPair = {}, observedPairDir = {};
  for (const p of PAIRS) {
    const arr = (candlesByPair[p] || [])
      .map((c) => ({ ms: (c.openMs != null ? c.openMs : Date.parse(c.time)) + M15_MS, close: +c.close }))
      .filter((x) => isFinite(x.ms) && isFinite(x.close) && x.ms <= cutoffMs)
      .sort((a, b) => a.ms - b.ms);
    closesByPair[p] = arr;
    const rk = pairRenko(arr, RENKO_STEP_MULT, p.endsWith('_JPY'));
    renkoByPair[p] = rk;
    observedPairDir[p] = rk ? rk.observedDir : 0;
  }

  // 3) Qualified set from the EXISTING perf engine (unchanged). Each visible row → V2 inputs.
  let perf = null;
  try { perf = await invertedFlow.computePerformanceData(sb, { view: 'performance' }, cutoffMs, 'close'); }
  catch (e) { perf = { ok: false, reason: 'perf engine error: ' + ((e && e.message) || e) }; }
  const qualified = [];
  if (perf && perf.ok && Array.isArray(perf.rows)) {
    for (const r of perf.rows) {
      const p = r.pair; const dir = r.leanUp ? 1 : -1;
      const triggerMs = r.triggerUtc ? Date.parse(r.triggerUtc) : null;
      if (triggerMs == null) continue;
      const rk = renkoByPair[p];
      const legAnchorMs = rk ? rk.runStartMs : triggerMs;
      const bricks = rk ? rk.blocks.filter((b) => b.ms >= triggerMs).map((b) => b.dir) : [];
      // Current-leg H4 structure: completed H4 candles since the leg anchor, scored in the trade direction.
      const h4Leg = (h4ByPair[p] || []).filter((b) => (b.openMs + H4_MS) <= cutoffMs && (b.openMs + H4_MS) > legAnchorMs);
      const h4LegScore = h4StructureScore(h4Leg, dir > 0, { minCandles: 1 });
      qualified.push({
        pair: p, dir, triggerMs, legAnchorMs,
        closes: closesByPair[p] || [], pip: pairPip(p),
        h4RawTrigger: (r.h4Struct != null ? r.h4Struct : null),   // existing since-trigger H4 structure (−1..1)
        h4RawLeg: h4LegScore ? h4LegScore.score : null,           // current-leg H4 (null when <1 completed H4 since leg)
        bricks,
      });
    }
  }

  // 4) Run the V2 layer (market once + per-pair PPS, ranked; market context attached, not folded in).
  const v2 = computePerformanceV2({
    events: res.events, K, cutoffMs, observedPairDir, qualified,
    marketConfig: q.marketConfig, pairConfig: q.pairConfig,
  });

  return {
    ok: true, available: v2.available !== false,
    asOfUtc: iso(cutoffMs), live: (q.asOf == null || q.asOf === ''),
    h, K, windowDays, sampleEvents: v2.sampleEvents,
    market: v2.market, pairs: v2.pairs,
    perfAvailable: !!(perf && perf.ok),
    meta: {
      kind: 'performance-v2', resolution: 'M15', shadow: true,
      marketEventThresholdPp: h, renkoStepMult: RENKO_STEP_MULT,
      note: 'Research/shadow. Reads existing engines; does not modify production ranking, alert state, or email. Current-leg H4 spans the last ' + H4_SPAN_DAYS + 'd of aggregated H4 (legs older than that are truncated).',
      qualifiedVisible: qualified.length, perfReason: perf && perf.reason,
    },
    disclaimer: 'NervaFX Market Imbalance & Pair Performance V2 — RESEARCH / SHADOW / UNVALIDATED. Market strength and pair strength are independent (the pair score is NOT multiplied by the market score). Current directional quality, not accumulated historical pips. Price-event driven, causal, reproducible at any ?asOf. No execution, no buy/sell signal, no probability or profitability claim.',
  };
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET only' });
  try {
    const sb = getClient();
    const data = await computeV2Data(sb, req.query || {});
    return res.status(200).json(data);
  } catch (e) {
    return res.status(500).json({ ok: false, error: String((e && e.message) || e) });
  }
};
module.exports.computeV2Data = computeV2Data;
module.exports.pairRenko = pairRenko;
module.exports.maxDuration = 120;
