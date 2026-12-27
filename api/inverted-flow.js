'use strict';

/**
 * GET /api/inverted-flow — NervaFX Inverted Flow Chart data (research, UNVALIDATED).
 *
 * Height = fixed step; width = eligible observations (feed activity); a thin trace shows the observed
 * path inside each block. Same deterministic engine for history, live and replay.
 *
 * NervaFX stores completed midpoint OHLC candles only (M5/M15/H1) — no bid/ask, no tick feed. So the
 * 36 real instruments run in CLOSE-ONLY mode (width = received completed closes), and true quote-mode
 * behaviour is shown only via the labelled Simulated example (?mode=sim). No intrabar path, tick
 * count, spread or reversal time is fabricated from OHLCV.
 *
 *   ?instrument=EUR_USD | IDX:EUR    pair or currency index (default EUR_USD)
 *   ?mode=close|sim                  close-only (default) or the simulated A–D reference
 *   ?view=single|compare             single chart (default) or the 8-index comparison
 *   ?resolution=M5|M15|H1            pair close resolution (default M5)
 *   ?step=<price|pp>                 step override (pair price, or index percentage points)
 *   ?since=<ms|ISO>                  documented anchor start for pairs (default = asOf − window)
 *   ?date=<ms|ISO>                   index day (default = today's EAT day) — baseline at 00:00 EAT
 *   ?asOf=<ms|ISO>                   causal cutoff / replay (no look-ahead; defaults to live)
 *
 * Relative-movement research only — NO execution, buy/sell signal, probability, or profitability.
 */

const { getClient, cors } = require('./_db');
const { loadTf, loadM5Parallel, loadM15Parallel, loadH1Parallel, loadH4Parallel } = require('../research/comparison/dbload');
const { buildIndices } = require('../research/comparison/index-build');
const { dayStart, monthStart, EAT_OFFSET_MS } = require('../research/comparison/periods');
const { M5_MS, M15_MS, DAY_MS, PAIRS, CURRENCIES } = require('../research/comparison/config');
const { instrumentFor, RES_MS, PAIR_RESOLUTIONS, DEFAULT_PAIR_RESOLUTION, DEFAULT_INDEX_STEP_PP, INDEX_CALIBRATION, FLOW_VERSION, pairPrecision, pairPip } = require('../research/flow/config');
const { meanDailyRange: pairDailyRange, entryStep: pairEntryStep, entryBrick, ENTRY } = require('../research/flow/entryRenko');
const { dirSeries, rankedSetups, participationSeries, IMPROVE_WINDOW_MS, IMPROVE_ALERT_MIN_BPS, GAP_FLOOR_BPS } = require('../research/flow/ranking');
const { trackPerformance, currentLeanEpisode, currentPairLeanEpisode } = require('../research/flow/performance');
const { h4StructureScore } = require('../research/flow/h4structure');
const { runBlocks } = require('../research/flow/blocks');
const { runSegmented } = require('../research/flow/flowIndex');
const { closeObs, indexObs, simulatedEURUSD } = require('../research/flow/observations');
const { coverageForCandles, coverageForIndex } = require('../research/flow/coverage');
const { calibrateSteps, stepFromRange, pairDailyRangeFromBuilt } = require('../research/flow/calibration');
const { currencySpeed, speedView, attachPairSpeed } = require('../research/flow/speed');
const { flowRankScore } = require('../research/flow/flowRank');
const { directionShift, shiftAgreesWithPp } = require('../research/flow/directionShift');
const { dailyBos, dailyCandles, currentDayBreakH1, currentWeekBreakH4, dailyBosBars } = require('../research/flow/dailyBos');

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
const parseMs = (v, dflt) => { if (v == null || v === '') return dflt; const t = /^\d+$/.test('' + v) ? parseInt(v, 10) : Date.parse(v); return isNaN(t) ? dflt : t; };

// Current candlestick structure of a pair at the selected cutoff, from an EMA read on its
// recent M5 closes — an INDEPENDENT signal from the Renko/index strength, used to flag agreement:
//   up (buy)   = EMA20 > EMA50
//   down (sell)= EMA20 < EMA50
//   mixed      = EMA20 == EMA50 (no separation)
// Returns 'up' | 'down' | 'mixed' | null (insufficient data).
function ema(vals, period) { const k = 2 / (period + 1); let e = vals[0]; for (let i = 1; i < vals.length; i++) e = vals[i] * k + e * (1 - k); return e; }
function structureDir(candles) {
  if (!candles || candles.length < 55) return null;
  const sorted = candles.slice().sort((a, b) => ((a.openMs != null ? a.openMs : Date.parse(a.time)) - (b.openMs != null ? b.openMs : Date.parse(b.time))));
  const closes = sorted.map((c) => +c.close).filter((x) => isFinite(x));
  if (closes.length < 55) return null;
  const e20 = ema(closes, 20), e50 = ema(closes, 50);
  if (e20 > e50) return 'up';
  if (e20 < e50) return 'down';
  return 'mixed';
}

// H1 break of structure over the PRIOR 6 H1 candles: the latest completed H1 close breaks above the
// max high / below the min low of the six preceding H1 candles. Returns 'up' | 'down' | null. (The
// H4 BoS uses its own prior-2 rule on full H4 bars — see h4BosFullContig.) For the pair badge/alert
// H4 is still required to qualify; H1 only rides along with H4 (ranking.js bosSources), so an H1-only
// break never counts there — but the H1 range rule itself now matches the prior-6 rule used by the
// Price Strength / Side-by-Side / Pair Performance views.
const BOS_H1_PRIOR = 6;
function bosDirH1(candles) {
  if (!candles || candles.length < BOS_H1_PRIOR + 1) return null;
  const sorted = candles.slice().sort((a, b) => ((a.openMs != null ? a.openMs : Date.parse(a.time)) - (b.openMs != null ? b.openMs : Date.parse(b.time))));
  const n = sorted.length;
  const close = +sorted[n - 1].close;
  if (!isFinite(close)) return null;
  const prior = sorted.slice(n - 1 - BOS_H1_PRIOR, n - 1);
  const hi = Math.max(...prior.map((c) => +c.high)), lo = Math.min(...prior.map((c) => +c.low));
  if (!isFinite(hi) || !isFinite(lo)) return null;
  if (close > hi) return 'up';
  if (close < lo) return 'down';
  return null;
}

// Aggregate H1 candles into H4 bars (the store only keeps M5/M15/H1). Bars are bucketed to fixed
// 4-hour boundaries by open time (00:00, 04:00, 08:00, 12:00, 16:00, 20:00 UTC): a bucket's open is
// its first H1 open, close its last H1 close, high/low the extremes. Returns bars ascending, each
// { openMs, time, open, high, low, close, count }. A bar completes at openMs + H4_MS (see doneBy).
const H4_MS = 4 * 3600000;
function aggregateH4(candles) {
  if (!candles || !candles.length) return [];
  const sorted = candles.slice().sort((a, b) => ((a.openMs != null ? a.openMs : Date.parse(a.time)) - (b.openMs != null ? b.openMs : Date.parse(b.time))));
  const buckets = new Map();
  for (const c of sorted) {
    const om = (c.openMs != null ? c.openMs : Date.parse(c.time));
    if (!isFinite(om)) continue;
    const bs = Math.floor(om / H4_MS) * H4_MS;
    let b = buckets.get(bs);
    if (!b) { b = { openMs: bs, time: iso(bs), open: +c.open, high: +c.high, low: +c.low, close: +c.close, count: 0 }; buckets.set(bs, b); }
    else { b.high = Math.max(b.high, +c.high); b.low = Math.min(b.low, +c.low); b.close = +c.close; }
    b.count += 1;
  }
  return Array.from(buckets.values()).sort((a, b) => a.openMs - b.openMs);
}

// A complete H4 bar is either a REAL OANDA H4 candle (loaded from the store — no `count` field, already a
// finished 4-hour candle) or an H1→H4 aggregate of 4 H1 candles. Aggregated PARTIAL buckets (the ~2-hour
// Friday-close / Sunday-reopen fragments, or a mid-week data gap) have count < 4 and are NOT real H4
// candles — they must not seed a Break of Structure. Real OANDA candles (count == null) are always full.
const H4_FULL_H1 = 4;
const isFullH4 = (b) => b && (b.count == null || b.count >= H4_FULL_H1);
// H4 BoS on FULL, CONTIGUOUS candles only (current value). The latest completed full H4 candle must close
// beyond the range of the 2 full H4 candles IMMEDIATELY before it, with all three consecutive (openMs
// exactly H4_MS apart). So a break never forms against a weekend fragment nor across the weekend gap — it
// waits until there are 2+ fresh full H4 candles after the Sunday reopen, matching what a real chart shows.
// Returns 'up' | 'down' | null.
function h4BosFullContig(bars) {
  const full = (bars || []).filter(isFullH4).slice().sort((a, b) => a.openMs - b.openMs);
  const n = full.length;
  if (n < 3) return null;
  const c = full[n - 1], p1 = full[n - 2], p2 = full[n - 3];
  if (c.openMs - p1.openMs !== H4_MS || p1.openMs - p2.openMs !== H4_MS) return null;
  const hi = Math.max(+p1.high, +p2.high), lo = Math.min(+p1.low, +p2.low), cl = +c.close;
  if (!isFinite(cl) || !isFinite(hi) || !isFinite(lo)) return null;
  return cl > hi ? 'up' : cl < lo ? 'down' : null;
}
// BoS confluence tier (H4-anchored, from the ALIGNED per-timeframe BoS flags):
//   best   = H4 + H1 + 15M (all three aligned)            → gold, "the best"
//   good   = H4 + one of (H1 | 15M)                        → green
//   medium = any other combo with ≥1 aligned BoS           → blue  (H4 only, 15M only, H1 only, H1+15M)
//   null   = no aligned BoS                                → no highlight
function bosTierOf(h4, h1, m15) {
  h4 = !!h4; h1 = !!h1; m15 = !!m15;
  if (h4 && h1 && m15) return 'best';
  if (h4 && (h1 || m15)) return 'good';
  if (h4 || h1 || m15) return 'medium';
  return null;
}

// Per-full-bar version for the history walk: a dir array aligned to the FULL-bar array (same rule at each).
function h4BreaksFullContig(fullBars) {
  return fullBars.map((c, i, arr) => {
    if (i < 2) return null;
    const p1 = arr[i - 1], p2 = arr[i - 2];
    if (c.openMs - p1.openMs !== H4_MS || p1.openMs - p2.openMs !== H4_MS) return null;
    const hi = Math.max(+p1.high, +p2.high), lo = Math.min(+p1.low, +p2.low), cl = +c.close;
    if (!isFinite(cl) || !isFinite(hi) || !isFinite(lo)) return null;
    return cl > hi ? 'up' : cl < lo ? 'down' : null;
  });
}

// Per-timeline-bar BoS direction for one pair, aligned to the synchronized index timeline (ms =
// M15 completion times). For each bar it reports { h1, h4 } — the H1 BoS (the latest H1 completed by
// that bar breaking its prior-6 range) and the H4 BoS (its own prior-2 rule on H4 bars aggregated
// from H1). Used to BoS-boost the participation series across history.
const BAR_BOS_H1_PRIOR = 6;
function bosBarsForPair(h1, h4, timelineMs) {
  const N = timelineMs.length, out = new Array(N).fill(null);
  const H1_MS = 3600000;
  // per-candle break dir over the previous `n` candles for a sorted candle array.
  const priorBreaks = (a, n) => a.map((c, i, arr) => {
    if (i < n) return null;
    const pr = arr.slice(i - n, i), hi = Math.max(...pr.map((x) => +x.high)), lo = Math.min(...pr.map((x) => +x.low)), cl = +c.close;
    if (!isFinite(cl) || !isFinite(hi) || !isFinite(lo)) return null;
    return cl > hi ? 'up' : cl < lo ? 'down' : null;
  });
  // H1: per-candle prior-6 break dir, walked forward by completion time.
  const s1 = (h1 || []).slice().sort((a, b) => a.openMs - b.openMs);
  const brkH1 = priorBreaks(s1, BAR_BOS_H1_PRIOR);
  // H4: only FULL, CONTIGUOUS candles count — drop the weekend fragments and never break across the
  // weekend gap (walked forward by completion time over the full bars only).
  const s4 = (h4 || []).filter(isFullH4).slice().sort((a, b) => a.openMs - b.openMs);
  const brkH4 = h4BreaksFullContig(s4);
  let hp = -1, fp = -1;
  for (let i = 0; i < N; i++) {
    const t = timelineMs[i];
    while (hp + 1 < s1.length && (s1[hp + 1].openMs + H1_MS) <= t) hp++;
    const h1d = (hp >= 0 && (s1[hp].openMs + H1_MS) <= t) ? brkH1[hp] : null;
    while (fp + 1 < s4.length && (s4[fp + 1].openMs + H4_MS) <= t) fp++;
    const h4d = (fp >= 0 && (s4[fp].openMs + H4_MS) <= t) ? brkH4[fp] : null;
    if (h1d || h4d) out[i] = { h1: h1d || null, h4: h4d || null };
  }
  return out;
}

// Generic RANGE-BREAKOUT BoS: the most recent COMPLETED candle (bar length `intervalMs`) CLOSES above the
// highest HIGH of the previous `lookback` candles ('up'), or below the lowest LOW of them ('down'); else
// null. Pure + directional; informational only — it NEVER gates membership, triggering or ranking.
function rangeBosLast(candles, cutoffMs, lookback, intervalMs) {
  const cs = (candles || []).map((c) => ({ openMs: (c.openMs != null ? c.openMs : Date.parse(c.time)), high: +c.high, low: +c.low, close: +c.close }))
    .filter((x) => isFinite(x.openMs) && isFinite(x.close) && isFinite(x.high) && isFinite(x.low) && (x.openMs + intervalMs) <= cutoffMs)
    .sort((a, b) => a.openMs - b.openMs);
  if (cs.length < lookback + 1) return null;
  const last = cs[cs.length - 1];
  const prior = cs.slice(cs.length - 1 - lookback, cs.length - 1); // the `lookback` candles BEFORE the latest
  const hi = Math.max(...prior.map((x) => x.high)), lo = Math.min(...prior.map((x) => x.low));
  if (!isFinite(hi) || !isFinite(lo)) return null;
  if (last.close > hi) return 'up';
  if (last.close < lo) return 'down';
  return null;
}
// INFORMATIONAL 15-minute BoS = a 24-candle M15 range breakout (badge only).
function m15BosLast24(candles, cutoffMs, lookback) {
  return rangeBosLast(candles, cutoffMs, lookback || 24, M15_MS);
}

// Break-of-structure on a currency index using the SAME H1 prior-6 rule the pairs and the email alert
// use, so a currency's ⚡ BoS badge means exactly what a pair's does. The index has no native OHLC, so
// H1 "candles" are built from the M15 basket snapshots bucketed to fixed UTC hour boundaries (OHLC from
// the snapshot values in the hour); only hours fully completed by the cutoff count. The latest completed
// H1 close then breaks (or not) its prior-6 H1 range via bosDirH1.
const IDX_H1_MS = 3600000;
function indexH1Bars(observations, cutoffMs) {
  const buckets = new Map();
  for (const o of (observations || [])) {
    const v = +o.value; if (!isFinite(v)) continue;
    const bs = Math.floor(o.ms / IDX_H1_MS) * IDX_H1_MS;
    let b = buckets.get(bs);
    if (!b) { b = { openMs: bs, time: iso(bs), open: v, high: v, low: v, close: v }; buckets.set(bs, b); }
    else { b.high = Math.max(b.high, v); b.low = Math.min(b.low, v); b.close = v; }
  }
  return Array.from(buckets.values())
    .filter((b) => (b.openMs + IDX_H1_MS) <= cutoffMs)
    .sort((a, b) => a.openMs - b.openMs);
}
function bosDirIndexH1(observations, cutoffMs) {
  return bosDirH1(indexH1Bars(observations, cutoffMs));
}

// Per-currency 1-hour trend extension, in LOG BPS (same unit and threshold as the pair gap momentum):
// how far the currency's index LEVEL moved in its confirmed trend direction over the trailing hour.
//   ext = 10000 · ln(level_now / level_1h_ago),  signed + when the trend extended (up-trend rising /
//   down-trend falling). Derived from the pp series since level/baseline = 1 + pp/100 (baseline cancels).
// Drives the "↑ extending" badge — the single-currency analogue of a pair setup "improving". Null when
// the currency has no confirmed direction yet.
function trendExtensionBps(observations, cutoffMs, finalDir) {
  if (!finalDir || !observations || observations.length < 2) return null;
  const n = observations.length, last = observations[n - 1], tgt = last.ms - IMPROVE_WINDOW_MS;
  let from = 0;
  for (let i = n - 1; i >= 0; i--) { if (observations[i].ms <= tgt) { from = i; break; } }
  const ppFrom = +observations[from].value, ppNow = +last.value;
  if (!isFinite(ppFrom) || !isFinite(ppNow)) return null;
  const bps = 10000 * (Math.log(1 + ppNow / 100) - Math.log(1 + ppFrom / 100));
  return finalDir === 'up' ? bps : -bps;   // + = extended in the trend direction
}

// Default close window per resolution (bounded for the serverless budget; ≈1k observations each).
const WINDOW_DAYS = { M5: { def: 3, cap: 10 }, M15: { def: 10, cap: 30 }, H1: { def: 45, cap: 120 } };
// Index history window (M15 basket snapshots) — a rolling multi-day window like the pair charts.
const INDEX_WINDOW = { def: 12, cap: 45 };

// ── Normal-candlestick view (?view=candles) ──────────────────────────────────────────────────
// Real OHLC per selectable timeframe, served from the stored candle sync (backtest_candles, which
// holds M5/M15/H1) — no direct OANDA call. Pairs read the finest stored base and aggregate when the
// requested TF isn't native; indices have no OHLC, so the index-value (pp) series is aggregated into
// TF buckets (native resolution is M15, so 5m falls back to 15m).
const TF_GRAN  = { '5m': 'M5', '15m': 'M15', '30m': 'M30', '1H': 'H1', '4H': 'H4', '1D': 'D', '1W': 'W', '1M': 'M' };
const TF_MS    = { '5m': 3e5, '15m': 9e5, '30m': 18e5, '1H': 36e5, '4H': 144e5, '1D': 864e5, '1W': 6048e5 };
const TF_COUNT = { '5m': 576, '15m': 672, '30m': 672, '1H': 480, '4H': 360, '1D': 365, '1W': 200, '1M': 120 };
const TF_INDEX_DAYS = { '15m': 20, '30m': 30, '1H': 45, '4H': 45, '1D': 45, '1W': 45, '1M': 45 };

function tfBucketKey(ms, tf) {
  const e = ms + EAT_OFFSET_MS;                       // bucket on the EAT calendar
  if (tf === '1M') { const d = new Date(e); return 'm' + (d.getUTCFullYear() * 12 + d.getUTCMonth()); }
  return 'p' + Math.floor(e / TF_MS[tf]);
}
function aggregateIndexCandles(obs, tf) {
  const map = new Map();
  for (const o of obs) {
    const k = tfBucketKey(o.ms, tf);
    let b = map.get(k);
    if (!b) { b = { t: o.ms, o: o.value, h: o.value, l: o.value, c: o.value, v: 0 }; map.set(k, b); }
    b.h = Math.max(b.h, o.value); b.l = Math.min(b.l, o.value); b.c = o.value; b.v++;
  }
  return [...map.values()].sort((a, b) => a.t - b.t);
}

// Candle view is served entirely from the stored candle sync (backtest_candles holds M5/M15/H1).
// Non-native timeframes are aggregated from the finest stored base; no OANDA call.
const CANDLE_BASE_TF = { '5m': 'M5', '15m': 'M15', '30m': 'M15', '1H': 'H1', '4H': 'H1', '1D': 'H1', '1W': 'H1', '1M': 'H1' };
const CANDLE_BASE_RES = { 'M5': 'M5', 'M15': 'M15', 'H1': '1H' };   // base timeframe → TF_* key for its ms span
const NATIVE_CANDLE_TF = { '5m': true, '15m': true, '1H': true };   // stored directly, no aggregation
const MAX_CANDLE_LOOKBACK_MS = 2 * 365 * 864e5;                     // cap the base scan for 1D/1W/1M

// OHLC roll-up of stored base candles into target-TF buckets (EAT-aligned, matching the index side).
// Rows arrive ascending, so the first row in a bucket sets the open and the last sets the close.
function aggregateCandles(rows, tf) {
  const map = new Map();
  for (const r of rows) {
    const k = tfBucketKey(r.openMs, tf);
    const vol = r.volume == null ? 0 : r.volume;
    let b = map.get(k);
    if (!b) { b = { t: r.openMs, o: r.open, h: r.high, l: r.low, c: r.close, v: vol }; map.set(k, b); }
    else { b.h = Math.max(b.h, r.high); b.l = Math.min(b.l, r.low); b.c = r.close; b.v += vol; }
  }
  return [...map.values()].sort((a, b) => a.t - b.t);
}

async function instrumentRange(sb, instrument, tf) {
  const lo = await sb.from('backtest_candles').select('time').eq('instrument', instrument).eq('timeframe', tf).eq('complete', true).order('time', { ascending: true }).limit(1);
  const hi = await sb.from('backtest_candles').select('time').eq('instrument', instrument).eq('timeframe', tf).eq('complete', true).order('time', { ascending: false }).limit(1);
  return {
    earliestMs: lo.data && lo.data[0] ? Date.parse(lo.data[0].time) : null,
    latestMs: hi.data && hi.data[0] ? Date.parse(hi.data[0].time) : null,
  };
}

function runPairFlow(candles, resolution, step, precision, cutoffMs) {
  const resMs = RES_MS[resolution];
  let obs = closeObs(candles, resMs, resolution);
  if (cutoffMs != null) obs = obs.filter((o) => o.ms <= cutoffMs);
  if (obs.length < 2) return { ok: false, reason: 'insufficient closes in window', nObs: obs.length };
  const anchor = obs[0].value;   // first close at/after the documented `since` → stable under zoom
  const r = runBlocks(obs, { anchor, step, precision, intervalMs: resMs });
  return r;
}

// Load the index over a ROLLING MULTI-DAY window (like the pair charts), build the zero-sum index and
// rebase to the value at the window start — so the chart shows days of history, not just today. A
// user-supplied ?date still pins a single documented day (baseline 00:00 EAT). ?days / ?since override
// the window. Returns { built, baselineMs, cutoffMs, sinceMs, daily }.
async function loadIndexWindow(sb, q, asOfMs) {
  const dateGiven = q.date != null && q.date !== '';
  if (dateGiven) {
    const target = dayStart(parseMs(q.date, asOfMs));
    const cutoffReq = Math.min(asOfMs, target + DAY_MS);
    const by = await loadM15Parallel(sb, PAIRS, { fromIso: iso(target - 4 * DAY_MS), toIso: iso(cutoffReq) }, 8);
    const built = buildIndices(by, { baseMs: M15_MS });
    if (!built.ok) return { built };
    return { built, byPair: by, baselineMs: target, cutoffMs: Math.min(cutoffReq, built.lastMs), sinceMs: target, daily: true };
  }
  const days = Math.min(INDEX_WINDOW.cap, Math.max(1, parseFloat(q.days) || INDEX_WINDOW.def));
  const sinceMs = parseMs(q.since, asOfMs - days * DAY_MS);
  const by = await loadM15Parallel(sb, PAIRS, { fromIso: iso(sinceMs - 2 * M15_MS), toIso: iso(asOfMs) }, 8);
  const built = buildIndices(by, { baseMs: M15_MS });
  if (!built.ok) return { built };
  const cutoffMs = Math.min(asOfMs, built.lastMs);
  const baselineMs = Math.max(sinceMs, built.firstMs);
  return { built, byPair: by, baselineMs, cutoffMs, sinceMs, daily: false };
}

function runIndexFlow(built, ccy, baselineMs, cutoffMs, step) {
  const io = indexObs(built, ccy, baselineMs, cutoffMs);
  if (!io.ok) return { ok: false, reason: io.reason };
  if (io.observations.length < 2) return { ok: false, reason: 'insufficient basket snapshots for the day', nObs: io.observations.length, baselineValue: io.baselineValue };
  const r = runBlocks(io.observations, { anchor: 0, step, precision: 3 });
  r.baselineValue = io.baselineValue;
  r.lastIndexValue = io.observations[io.observations.length - 1].raw;
  r.lastPp = io.observations[io.observations.length - 1].value;
  r.bosDir = bosDirIndexH1(io.observations, cutoffMs);
  return r;
}

// Fixed compute lookback for the CONTINUOUS index Renko (decoupled from chart zoom/pan). A given
// cutoff always loads the same window, so the bricks are stable per cutoff and carry across midnight
// & weekends. 45 days / 0.15 pp is far more than enough history to re-establish the current direction
// by real crossings, so the window edge does not affect the bricks at the cutoff in practice.
const COMPARE_LOOKBACK_DAYS = 45;

// ── Dynamic per-currency step calibration ──────────────────────────────────────────────────────────
// Each currency's index step is scaled by its OWN trailing volatility (research/flow/calibration.js),
// so every currency confirms ~INDEX_CALIBRATION.targetBricksPerDay bricks/day instead of a loud
// currency flipping far more often than a quiet one under a flat step. Recomputed once per EAT day
// (the calibration window ends at 00:00 EAT of the cutoff day, so it uses only completed days — no
// look-ahead — and is stable within the day). Cached in module scope keyed by that day, so repeated
// requests and the alert cron in one warm instance don't reload the 180-day window.
const CAL_H1_MS = 3600000;
let _calCache = { key: null, data: null };
function flatSteps(v) { const o = {}; CURRENCIES.forEach((c) => { o[c] = v; }); return o; }
async function calibratedIndexSteps(sb, calBaseMs) {
  const key = 'd' + calBaseMs;
  if (_calCache.key === key && _calCache.data) return _calCache.data;
  const lb = INDEX_CALIBRATION.lookbackDays, tf = INDEX_CALIBRATION.calibratedTf;
  let data;
  try {
    const fromMs = calBaseMs - lb * DAY_MS;
    // H1 is enough for a daily-range estimate and ~4× lighter to load than M15.
    const by = tf === 'H1'
      ? await loadH1Parallel(sb, PAIRS, { fromIso: iso(fromMs), toIso: iso(calBaseMs) }, 8)
      : await loadM15Parallel(sb, PAIRS, { fromIso: iso(fromMs), toIso: iso(calBaseMs) }, 8);
    const built = buildIndices(by, { baseMs: tf === 'H1' ? CAL_H1_MS : M15_MS });
    const cal = built.ok ? calibrateSteps(built, { ...INDEX_CALIBRATION, fallbackStep: DEFAULT_INDEX_STEP_PP }) : null;
    // PER-PAIR lean step: the pair's "colour" is a Renko on its relative index (base ÷ quote), so each
    // pair gets its OWN step from its own trailing-180d relative volatility (same cadence target as the
    // currencies) — never a flat/fixed brick point. Derived from the SAME 180-day build (no extra load).
    const pairLeanSteps = {}, pairLeanMeta = {};
    if (built.ok) {
      PAIRS.forEach((p) => {
        const pq = p.split('_');
        const r = pairDailyRangeFromBuilt(built, pq[0], pq[1], INDEX_CALIBRATION.minPointsPerDay);
        pairLeanSteps[p] = stepFromRange(r, { ...INDEX_CALIBRATION, fallbackStep: DEFAULT_INDEX_STEP_PP });
        pairLeanMeta[p] = { dailyRangePp: (r != null && isFinite(r)) ? Math.round(r * 1e4) / 1e4 : null, floored: !!(r > 0 && r / INDEX_CALIBRATION.targetBricksPerDay < INDEX_CALIBRATION.floorPp) };
      });
    }
    data = (cal && cal.steps)
      ? { ok: true, steps: cal.steps, ranges: cal.ranges, meta: cal.meta, params: cal.params, pairLeanSteps, pairLeanMeta, calBaseMs }
      : { ok: false, steps: flatSteps(DEFAULT_INDEX_STEP_PP), meta: {}, params: { fallback: true, reason: built && built.reason }, pairLeanSteps: {}, pairLeanMeta: {}, calBaseMs };
  } catch (e) {
    data = { ok: false, steps: flatSteps(DEFAULT_INDEX_STEP_PP), meta: {}, params: { fallback: true, error: String((e && e.message) || e) }, pairLeanSteps: {}, pairLeanMeta: {}, calBaseMs };
  }
  _calCache = { key, data };
  return data;
}

// ── Per-pair ENTRY Renko step calibration (small entry Renko; trailing 90-day, cached once per EAT day) ──
// Each pair's entry step is calibrated from its OWN last-90-day mean daily price range: base = range /
// targetBricksPerDay (the big cadence), entry = base / 3. H1 high/low gives a faithful daily range and is
// light; computed once per EAT day. A failure leaves steps empty → the entry gate stays inert (fail open,
// so a data hiccup never empties the list). Returns { PAIR: entryStep|null }.
let _entryCalCache = { key: null, steps: null };
async function calibratedEntrySteps(sb, calBaseMs) {
  const key = 'e' + calBaseMs;
  if (_entryCalCache.key === key && _entryCalCache.steps) return _entryCalCache.steps;
  let steps = {};
  try {
    const fromMs = calBaseMs - ENTRY.lookbackDays * DAY_MS;
    const by = await loadH1Parallel(sb, PAIRS, { fromIso: iso(fromMs), toIso: iso(calBaseMs) }, 8);
    PAIRS.forEach((p) => { const r = pairDailyRange(by[p], ENTRY.minPointsPerDay); steps[p] = pairEntryStep(p, r, ENTRY) || null; });
  } catch (e) {
    steps = {};
  }
  _entryCalCache = { key, steps };
  return steps;
}
// ?step, when supplied, is a FLAT absolute override applied to EVERY currency (for experimentation /
// the UI step box); absent, each currency uses its dynamic volatility-calibrated step. Clamped sane.
function stepOverrideOf(q) { const m = parseFloat(q && q.step); return (isFinite(m) && m > 0) ? Math.min(5, Math.max(0.001, m)) : null; }

// ── PERSISTED continuous index reader (sql/037) ──────────────────────────────────────────────────
// Rebuild the per-currency strength bundle (steps/series/panels/ranking/formingDirs/speedByCcy) from the
// append-only store instead of the rolling live index, so every as-of reads the SAME immutable bricks
// (fully reproducible; Compare == Performance). It loads the stored pp over a FIXED lookback from the
// cutoff (+ a lead-in), resumes the Renko from the last stored brick before the lead-in, and RE-RUNS the
// SAME engine (runSegmented) so the window bricks are reproduced exactly and all downstream code
// (rankedSetups, currencySpeed, directionShift, trackPerformance) works unchanged. Returns { ok:false }
// — so computeCompareData falls back to the proven live path — when the store is empty, stale (the cron
// has not caught up to the cutoff), or a ?step flat override is in force (which the store cannot honour).
const STORE_LEADIN_DAYS = 25;     // internal history before the exposed window so resumed bricks are exact in-window
async function loadStoreBars(sb, fromMs, toMs) {
  const rows = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await sb.from('flow_index_bars').select('ms,pp').gte('ms', fromMs).lte('ms', toMs).order('ms', { ascending: true }).range(off, off + 999);
    if (error) throw new Error('flow_index_bars: ' + error.message);
    if (!data || !data.length) break;
    for (const r of data) rows.push({ ms: Number(r.ms), pp: r.pp });
    if (data.length < 1000) break;
  }
  return rows;
}
async function loadStoreBricksWindow(sb, fromMs, toMs) {
  const rows = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await sb.from('flow_index_bricks').select('currency,confirm_ms,step_pp').gte('confirm_ms', fromMs).lte('confirm_ms', toMs).order('confirm_ms', { ascending: true }).range(off, off + 999);
    if (error) throw new Error('flow_index_bricks: ' + error.message);
    if (!data || !data.length) break;
    for (const r of data) rows.push({ currency: r.currency, confirm_ms: Number(r.confirm_ms), step_pp: +r.step_pp });
    if (data.length < 1000) break;
  }
  return rows;
}
async function indexBundleFromStore(sb, cutoffMs, speedOpts) {
  // cursor freshness: the store must reach (≈) the cutoff, else the lean at the cutoff would be stale.
  const { data: cur, error: ce } = await sb.from('flow_index_cursor').select('last_ms,state').eq('id', 1).limit(1);
  if (ce) throw new Error('flow_index_cursor: ' + ce.message);
  const lastStored = (cur && cur[0] && cur[0].last_ms != null) ? Number(cur[0].last_ms) : null;
  const state = (cur && cur[0]) ? cur[0].state : null;
  if (lastStored == null || lastStored < cutoffMs - 2 * M15_MS) return { ok: false, reason: 'store empty or behind cutoff' };

  // Exposed window = the SAME fixed lookback the live Compare uses (so the cards/ranking/gap match), but
  // here anchored to the cutoff (not the EAT month) so it is as-of independent. The lead-in before it is
  // internal: the Renko resumes across it so every brick inside the exposed window is reproduced exactly.
  const windowFrom = cutoffMs - COMPARE_LOOKBACK_DAYS * DAY_MS;
  const leadFrom = windowFrom - STORE_LEADIN_DAYS * DAY_MS;
  const bars = await loadStoreBars(sb, leadFrom, cutoffMs);
  if (bars.length < 2) return { ok: false, reason: 'insufficient stored bars' };

  // step table per currency = the step_pp stamped on stored bricks, keyed by EAT month epoch (forward-only,
  // so a month with no brick inherits the latest earlier known step; final fallback = the cursor's current
  // step, else the default). This reproduces exactly the steps the writer used.
  const wBricks = await loadStoreBricksWindow(sb, leadFrom, cutoffMs);
  const epochStep = {}; CURRENCIES.forEach((c) => { epochStep[c] = new Map(); });
  wBricks.forEach((b) => { if (epochStep[b.currency]) epochStep[b.currency].set(monthStart(b.confirm_ms), b.step_pp); });
  const epochKeys = {}; CURRENCIES.forEach((c) => { epochKeys[c] = Array.from(epochStep[c].keys()).sort((a, z) => a - z); });
  const curStepOf = (c) => (state && state.renko && state.renko[c] && state.renko[c].step) || DEFAULT_INDEX_STEP_PP;
  const stepFor = (c, ms) => {
    const e = monthStart(ms), keys = epochKeys[c] || [];
    let pick = null; for (let i = 0; i < keys.length; i++) { if (keys[i] <= e) pick = keys[i]; else break; }
    if (pick != null) return epochStep[c].get(pick);
    return keys.length ? epochStep[c].get(keys[0]) : curStepOf(c);
  };

  // resume each currency from its last stored brick before the lead-in (a brick confirm is an exact engine
  // boundary: pending empty, Cu at the close). Bricks within the window are then reproduced exactly.
  const bundle = { ok: true, steps: {}, series: {}, panels: [], ranking: [], formingDirs: {}, speedByCcy: {}, baselineMs: windowFrom, source: 'store', calibration: { ok: true, params: { source: 'store', lookbackDays: COMPARE_LOOKBACK_DAYS }, meta: {}, calBaseMs: null } };
  const so = speedOpts || {};
  let baselineSet = false;
  for (const c of CURRENCIES) {
    const { data: rb } = await sb.from('flow_index_bricks').select('close_pp,step_pp,dir,confirm_ms').eq('currency', c).lt('confirm_ms', leadFrom).order('confirm_ms', { ascending: false }).limit(1);
    const prior = rb && rb[0] ? rb[0] : null;
    const seed = prior ? { anchor: +prior.close_pp, step: +prior.step_pp, resume: { Cu: 0, dir: prior.dir, startValue: +prior.close_pp, startMs: Number(prior.confirm_ms), eventSeq: 0, prevMs: Number(prior.confirm_ms), pending: [] } } : null;

    const obs = [];
    for (const b of bars) { const v = b.pp ? Number(b.pp[c]) : NaN; if (isFinite(v)) obs.push({ value: v, ms: b.ms }); }
    if (obs.length < 2) { bundle.panels.push({ currency: c, available: false, reason: 'insufficient stored pp', lastPp: null, lastIndexValue: null, finalDir: null, lastConfirmMs: null, bosDir: null, flow: null, step: stepFor(c, cutoffMs) }); continue; }

    const r = runSegmented(obs, stepFor, seed, c, 3);
    const seedDir = seed ? seed.resume.dir : null;
    const dir = dirSeries(obs, r.events, seedDir);
    // Slice the EXPOSED series to the window (the lead-in is internal only). Rebase pp to the window start
    // for a readable axis — the gap/lean are baseline-invariant, so gating/ranking are unaffected.
    let w0 = obs.findIndex((o) => o.ms >= windowFrom); if (w0 < 0) w0 = obs.length - 1;
    const wObs = obs.slice(w0), wDir = dir.slice(w0), base0 = wObs[0].value;
    const formDir = wDir.slice();                          // forming follows the confirmed direction
    if (!baselineSet) { bundle.baselineMs = wObs[0].ms; baselineSet = true; }
    // pp         = rebased to the window start (base0) → readable DISPLAY axis (sliding baseline).
    // ppIncep    = the raw INCEPTION-anchored pp (immutable per ms). The pair-colour lean must build its
    //              anchor:0 Renko on THIS so the episode start / trigger is identical for every as-of; the
    //              rebased display pp slides with the window and would re-sequence the lean bricks.
    bundle.series[c] = { ms: wObs.map((o) => o.ms), pp: wObs.map((o) => +(o.value - base0).toFixed(6)), ppIncep: wObs.map((o) => +(+o.value).toFixed(6)), dir: wDir, formDir };

    const step = r.step || stepFor(c, cutoffMs);
    const flow = { events: r.events, blocks: r.blocks, forming: r.forming, step, finalDir: r.finalDir };
    const bosDir = bosDirIndexH1(obs, cutoffMs);
    const extBps = trendExtensionBps(obs, cutoffMs, r.finalDir);
    const sp = currencySpeed(flow, { step, cutoffMs, closureGapMs: so.closureGapMs, baselineN: so.baselineN, minPrior: so.minPrior });
    bundle.speedByCcy[c] = sp;
    const lastRaw = wObs[wObs.length - 1].value;
    bundle.panels.push({
      currency: c, available: true, reason: null, step,
      lastPp: +(lastRaw - base0).toFixed(6), lastIndexValue: 100 + lastRaw,
      finalDir: r.finalDir, lastConfirmMs: r.events.length ? r.events[r.events.length - 1].ms : null,
      bosDir: bosDir || null,
      improving: extBps != null && extBps >= IMPROVE_ALERT_MIN_BPS, strengthDelta: extBps != null ? Math.round(extBps * 10) / 10 : null,
      speed: speedView(sp), flow,
    });
    bundle.steps[c] = step;
    bundle.formingDirs[c] = formDir.length ? formDir[formDir.length - 1] : null;
  }
  bundle.ranking = bundle.panels.filter((p) => p.available).sort((a, b) => b.lastPp - a.lastPp).map((p, i) => ({ currency: p.currency, rank: i + 1, lastPp: p.lastPp }));
  return bundle;
}

// Start of the EAT MONTH (the 1st at 00:00 EAT) containing `ms`. Anchoring the lookback window's start
// to a monthly boundary keeps the index pp baseline — hence every Renko brick level and the derived
// trigger times — IDENTICAL for every as-of whose (as-of − lookback) falls in the same calendar month,
// so scrubbing consecutive days no longer re-sequences the bricks. A baseline jump then remains only
// when (as-of − lookback) crosses a month boundary (≈ once a month) instead of every day/week.
function eatMonthStart(ms) {
  const d = new Date(ms + EAT_OFFSET_MS);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - EAT_OFFSET_MS;
}

// The CANONICAL continuous index build: the SAME fixed COMPARE_LOOKBACK_DAYS window that the 8-Index
// Compare / strength engine / alert use. The single-index chart loads this (not a rolling window) so
// its Renko bricks and confirmed direction are IDENTICAL to the engine's — a Renko grid is anchored at
// pp=0 at the baseline, so a different baseline shifts every brick level and the direction can diverge;
// using one baseline everywhere means the chart you look at is exactly the bricks that drive setups.
async function loadContinuousIndexBuilt(sb, asOfMs) {
  // Window START is anchored to the EAT MONTH boundary (the 1st, 00:00 EAT), not the exact as-of minute,
  // so the pp baseline — and therefore every Renko brick level — is IDENTICAL for every as-of whose
  // (as-of − lookback) falls in the same calendar month. Without this, sliding the as-of even one day
  // shifts the whole pp curve by a small constant and re-sequences borderline bricks, so a continuously
  // -trending pair blinks in and out (and its trigger time moves) from one day to the next. The END
  // still tracks the real as-of. (A residual jump remains only at a month boundary of as-of − lookback.)
  const fromMs = eatMonthStart(asOfMs - COMPARE_LOOKBACK_DAYS * DAY_MS);
  const by = await loadM15Parallel(sb, PAIRS, { fromIso: iso(fromMs - 2 * M15_MS), toIso: iso(asOfMs) }, 8);
  return buildIndices(by, { baseMs: M15_MS });
}

// Compute the full 8-index comparison payload (panels + per-pair candle structure + H1/H4 BoS + the
// signed gap-since-setup pair ranking) at a cutoff. Shared by the GET handler and the BoS email-alert
// cron so both see exactly the same set. Returns { available:false, reason } or { available:true,
// built, baselineMs, cutoffMs, step, structures, bos, panels, ranking, pairRows }.
// Net directional price move of a pair over a trailing window, as a SIGNED % (close now vs close
// ~windowMs earlier), from its own real candles. Causal: only candles that have COMPLETED at/before the
// cutoff (a candle's stored time is its OPEN, so it closes at openMs + intMs). If the window predates the
// earliest available candle, the span is measured from the earliest one (a partial window, flagged
// full:false). Returns null when fewer than two usable candles exist or the reference close is invalid.
function netMovePct(candles, cutoffMs, windowMs, intMs) {
  const done = (candles || []).filter((c) => (c.openMs + intMs) <= cutoffMs && isFinite(c.close));
  if (done.length < 2) return null;
  const last = done[done.length - 1];
  const refTime = last.openMs - windowMs;
  let ref = null;
  for (let i = done.length - 1; i >= 0; i--) { if (done[i].openMs <= refTime) { ref = done[i]; break; } }
  if (!ref) ref = done[0];
  if (!(ref.close > 0) || ref.openMs === last.openMs) return null;
  const spanMs = last.openMs - ref.openMs;
  return { pct: (last.close - ref.close) / ref.close * 100, lastMs: last.openMs + intMs, refMs: ref.openMs, spanMs, full: spanMs >= (windowMs - intMs) };
}

async function computeCompareData(sb, q, asOfMs) {
  // Continuous engine: a FIXED lookback whose START is anchored to the EAT MONTH boundary (the 1st, 00:00
  // EAT), so the pp baseline (built.firstMs) and every Renko brick level are stable for all as-of whose
  // (as-of − lookback) falls in the same calendar month — the same historical bar reads the same
  // direction (and the same trigger time) across different as-of DAYS, so a continuously-trending pair no
  // longer appears on one day and vanishes the next (e.g. EUR/AUD on 9 Oct but not 8 Oct, or EUR/CAD's
  // trigger moving between 7 and 8 Oct). The cutoff still tracks the real as-of; a residual jump remains
  // only at a month boundary of as-of − lookback. ?date/?days/?since no longer reshape it.
  const fromMs = eatMonthStart(asOfMs - COMPARE_LOOKBACK_DAYS * DAY_MS);
  const by = await loadM15Parallel(sb, PAIRS, { fromIso: iso(fromMs - 2 * M15_MS), toIso: iso(asOfMs) }, 8);
  const built = buildIndices(by, { baseMs: M15_MS });
  if (!built.ok) return { available: false, reason: built.reason };
  const cutoffMs = Math.min(asOfMs, built.lastMs);
  // Fixed grid reference. Live path: the first synchronized observation of the window (pp 0, anchor 0).
  // Store path: reassigned to the stored window start below. (Display reference only; the gap is baseline-
  // invariant and the store's bricks are inception-anchored.)
  let baselineMs = built.firstMs;
  const H1_MS = 3600000, M5_MS = 300000;
  // current candlestick structure per pair from recent M5 closes up to the cutoff (EMA20 vs EMA50)
  const m5by = await loadM5Parallel(sb, PAIRS, { fromIso: iso(cutoffMs - 2 * DAY_MS), toIso: iso(cutoffMs) }, 8);
  // H1 candles for the H1/prior-6 BoS AND for deriving H4 bars (the store has no H4). Loaded across the
  // full lookback (not just the last few days) so the participation BoS-boost is consistent for every
  // bar in the display window, not only recent ones. The current-value BoS still reads the latest
  // completed candles, unchanged by the extra history.
  const h1by = await loadH1Parallel(sb, PAIRS, { fromIso: iso(fromMs - 7 * H1_MS), toIso: iso(cutoffMs) }, 8);
  // H4: prefer REAL OANDA H4 candles (timeframe='H4', aligned to the 5pm NY close — what OANDA charts show).
  // Fall back to aggregating H4 from H1 per pair when none are stored yet (before/during backfill). Real H4
  // bars carry no `count` (they are already complete 4-hour candles) and are treated as full by the BoS.
  const h4stored = await loadH4Parallel(sb, PAIRS, { fromIso: iso(fromMs - 3 * H4_MS), toIso: iso(cutoffMs) }, 8).catch(() => ({}));
  const h4by = {}; PAIRS.forEach((p) => { h4by[p] = (h4stored[p] && h4stored[p].length >= 3) ? h4stored[p] : aggregateH4(h1by[p]); });
  const structures = {}, bos = {};
  // Use only candles that have COMPLETED at/before the cutoff: a candle's stored time is its OPEN, so
  // the latest usable one opens at cutoff − interval (e.g. at 17:00 the H1 is 16:00→17:00 and the M15
  // is 16:45→17:00). Without this, replay would pull in the candle that OPENS at the selected time
  // (ending in the future) — a look-ahead that reads the wrong, not-yet-closed candle.
  const doneBy = (arr, intMs) => (arr || []).filter((c) => (c.openMs + intMs) <= cutoffMs);
  // BoS from the pair's own candles: H1 on the prior-6 range rule (latest closed H1 close breaks the
  // high/low range of the previous 6 H1 candles) and H4 on its own prior-2 full-bar rule (on H4 bars
  // aggregated from H1). Either source counts; kept SEPARATE per timeframe so the badge/alert can name
  // which fired.
  PAIRS.forEach((p) => {
    const d = structureDir(doneBy(m5by[p], M5_MS)); if (d) structures[p] = d;
    const h1Bos = bosDirH1(doneBy(h1by[p], H1_MS));
    const h4Bos = h4BosFullContig(doneBy(h4by[p], H4_MS));
    if (h1Bos || h4Bos) bos[p] = { h1: h1Bos || null, h4: h4Bos || null };
  });
  // Confirmation-SPEED overlay config (research only, UNVALIDATED). Duration between confirmations is
  // RAW elapsed clock time — there is no trading calendar — so an inter-confirmation gap wider than
  // SPEED_CLOSURE_GAP_MS marks a closed-market / missing-data span: such events are FLAGGED and excluded
  // from ranking and from speed baselines (never silently dropped; the confirmed speed is still shown).
  // Baseline = the previous `speedBaselineN` comparable same-type events, at least `speedMinPrior` valid.
  const SPEED_CLOSURE_GAP_MS = 1.5 * M15_MS;   // > ~22.5 min between M15 snapshots = a gap, not a bar
  const speedBaselineN = Math.max(3, Math.min(50, parseInt(q && q.speedN, 10) || 10));
  const speedMinPrior = Math.max(1, Math.min(speedBaselineN, parseInt(q && q.speedMinPrior, 10) || 5));
  const override = stepOverrideOf(q);
  // Per-currency strength bundle: steps + aligned pp/direction series + 8 cards + speed. Prefer the
  // PERSISTED continuous store (sql/037) — inception-anchored, immutable bricks → the same as-of always
  // reads the same bricks and trigger times, and Compare == Performance. Fall back to the live rolling
  // rebuild when the store is empty/behind, a ?step override is in force, or ?src=live is requested.
  let steps, series, panels, ranking, formingDirs, speedByCcy, calibration, indexSource;
  const bundle = (override == null && (q && q.src) !== 'live')
    ? await indexBundleFromStore(sb, cutoffMs, { closureGapMs: SPEED_CLOSURE_GAP_MS, baselineN: speedBaselineN, minPrior: speedMinPrior }).catch((e) => { console.error('[FLOW] store read failed, using live:', (e && e.message) || e); return null; })
    : null;
  if (bundle && bundle.ok) {
    steps = bundle.steps; series = bundle.series; panels = bundle.panels;
    ranking = bundle.ranking; formingDirs = bundle.formingDirs; speedByCcy = bundle.speedByCcy;
    baselineMs = bundle.baselineMs; calibration = bundle.calibration; indexSource = 'store';
  } else {
    indexSource = 'live';
    // Dynamic per-currency step: calibrated once per EAT day from each currency's trailing volatility.
    const cal = await calibratedIndexSteps(sb, dayStart(cutoffMs));
    calibration = { ok: cal.ok, params: cal.params, meta: cal.meta, calBaseMs: cal.calBaseMs };
    steps = {}; CURRENCIES.forEach((c) => { steps[c] = override != null ? override : Math.round((cal.steps[c] || DEFAULT_INDEX_STEP_PP) * 1e6) / 1e6; });
    speedByCcy = {};
    // One continuous Renko per currency; keep each currency's aligned pp + confirmed-direction series
    // (all share the same synchronized timeline) so the setup/gap ranking can walk them together.
    series = {};
    panels = CURRENCIES.map((ccy) => {
      const io = indexObs(built, ccy, baselineMs, cutoffMs);
      if (!io.ok || io.observations.length < 2) {
        return { currency: ccy, available: false, reason: io.ok ? 'insufficient basket snapshots' : io.reason, lastPp: null, lastIndexValue: null, finalDir: null, lastConfirmMs: null, bosDir: null, flow: null, step: steps[ccy] };
      }
      const r = runBlocks(io.observations, { anchor: 0, step: steps[ccy], precision: 3 });
      r.baselineValue = io.baselineValue;
      r.lastIndexValue = io.observations[io.observations.length - 1].raw;
      r.lastPp = io.observations[io.observations.length - 1].value;
      r.bosDir = bosDirIndexH1(io.observations, cutoffMs);
      // 1h trend extension (log bps) → "↑ extending" badge when the currency gained ≥ the pair improvement
      // threshold in its confirmed direction over the last hour.
      const extBps = trendExtensionBps(io.observations, cutoffMs, r.finalDir);
      const improving = extBps != null && extBps >= IMPROVE_ALERT_MIN_BPS;
      // Confirmation-speed summary for this currency (latest event + effective/relative speed vs its own
      // same-type history). Feeds the 8 cards and the colour+speed pair ranking.
      const sp = currencySpeed(r, { step: steps[ccy], cutoffMs, closureGapMs: SPEED_CLOSURE_GAP_MS, baselineN: speedBaselineN, minPrior: speedMinPrior });
      speedByCcy[ccy] = sp;
      const dir = dirSeries(io.observations, r.events);
      // FORMING direction follows the CONFIRMED Renko direction. A pullback that has not reached the
      // 2-step reversal does NOT flip it — the forming brick stays the trend colour until a real reversal
      // confirms (which is itself a new confirmed brick). So a sub-reversal wobble no longer drops a setup
      // from the 8-Index Compare list, the participation gate, or the email alert.
      const formDir = dir.slice();
      series[ccy] = {
        ms: io.observations.map((o) => o.ms),
        pp: io.observations.map((o) => o.value),
        dir, formDir,
      };
      return {
        currency: ccy, available: true, reason: null, step: steps[ccy],
        lastPp: r.lastPp, lastIndexValue: r.lastIndexValue,
        finalDir: r.finalDir, lastConfirmMs: r.events.length ? r.events[r.events.length - 1].ms : null,
        bosDir: r.bosDir || null,
        improving, strengthDelta: extBps != null ? Math.round(extBps * 10) / 10 : null,
        speed: speedView(sp),
        flow: r,
      };
    });
    // currency cards ranked by index value at the cutoff (partial moves count).
    ranking = panels.filter((p) => p.available).sort((a, b) => b.lastPp - a.lastPp).map((p, i) => ({ currency: p.currency, rank: i + 1, lastPp: p.lastPp }));
    // Each currency's CURRENT forming direction = the last bar of its per-bar forming series.
    formingDirs = {};
    CURRENCIES.forEach((ccy) => {
      const s = series[ccy];
      formingDirs[ccy] = (s && s.formDir && s.formDir.length) ? s.formDir[s.formDir.length - 1] : null;
    });
  }
  // pairs ranked by the signed gap since each active opposing-currency setup began. Two sets:
  //   pairRows       — the raw opposing-currency setups. Used by the Participation breadth metric.
  //   pairRowsGated  — the 8-Index Compare list and the alert set. With forming = confirmed direction
  //                    this matches the opposing-brick setups until a real reversal confirms.
  const pairRows = rankedSetups(series, structures, bos);
  const pairRowsGated = rankedSetups(series, structures, bos, formingDirs);
  // Recent price MOVEMENT per pair: the pair's own net close-to-close move over the trailing 6 hours,
  // from its real M15 candles (causal — only candles completed at/before the cutoff). Signed by actual
  // quote direction. Feeds the combined colour + speed + movement ranking (a favourable move lifts a
  // pair above a fast-but-stuck one).
  const SIXH_MS = 6 * H1_MS;
  const move6hByPair = {};
  PAIRS.forEach((p) => { const m = netMovePct(by[p], cutoffMs, SIXH_MS, M15_MS); if (m) move6hByPair[p] = m; });
  // Daily break-of-structure GATE per pair: the most recent BoS within the last 7 EAT WEEKDAY candles
  // (00:00–24:00 EAT; BoS up = a day closed above the previous weekday's high, down = closed below its low).
  // Built from the pair's own M15 candles, COMPLETED DAYS ONLY (today's still-forming EAT day is excluded —
  // a break is counted only once the day has closed, so an intraday spike does not flip the gate).
  // Weekends are excluded. A pair is listed on the 8-Index Compare only if this BoS is in its trend direction
  // (enforced in attachPairSpeed): up for a buy, down for a sell — no daily BoS, no listing.
  const dailyBosByPair = {};
  PAIRS.forEach((p) => { const db = dailyBos(by[p], cutoffMs, { lookback: 7, intMs: M15_MS }); if (db) dailyBosByPair[p] = db; });
  // BADGE ONLY (does not gate): has TODAY's forming daily candle broken the PREVIOUS weekday's high/low on
  // an H1 close? Computed from the pair's H1 candles. Surfaced per row as `h1DayBreak`.
  const h1BreakByPair = {};
  PAIRS.forEach((p) => { const hb = currentDayBreakH1(h1by[p], cutoffMs, H1_MS); if (hb) h1BreakByPair[p] = hb; });
  // BADGE ONLY (does not gate): has THIS EAT week broken the PREVIOUS week's high/low on an H4 close?
  // Computed from the pair's H4 bars. Surfaced per row as `weekBreak`.
  const weekBreakByPair = {};
  PAIRS.forEach((p) => { const wb = currentWeekBreakH4(h4by[p], cutoffMs, H4_MS); if (wb) weekBreakByPair[p] = wb; });
  // Small per-pair ENTRY Renko (entry timing): build a FINER Renko on each pair's own M5 closes using its
  // per-pair 90-day-calibrated entry step (base ÷ 3), and read the latest confirmed brick direction. A pair
  // is listed/alerted only if this entry brick's colour agrees with its lean (LONG→up, SHORT→down). On any
  // failure entryByPair stays null → the gate is inert (fail open; never empties the list on a data hiccup).
  let entryByPair = null;
  try {
    const entrySteps = await calibratedEntrySteps(sb, dayStart(cutoffMs));
    const m5entry = await loadM5Parallel(sb, PAIRS, { fromIso: iso(cutoffMs - ENTRY.buildDays * DAY_MS), toIso: iso(cutoffMs) }, 8);
    entryByPair = {};
    PAIRS.forEach((p) => { const st = entrySteps[p]; const eb = st ? entryBrick(m5entry[p], st, pairPrecision(p), cutoffMs, M5_MS) : null; if (eb) entryByPair[p] = eb; });
  } catch (e) { entryByPair = null; }
  // Colour + SPEED + MOVEMENT pair ranking, then the daily-BoS gate + the small-entry-Renko alignment gate:
  // augment the gated gap rows with each leg's effective relative speed, the pair speed score (the slower
  // leg), the 6h move and the combined ranking score; keep only pairs with a recent trend-direction daily
  // BoS AND an aligned entry brick; split ranked/unranked.
  const pairSpeed = attachPairSpeed(pairRowsGated, speedByCcy, move6hByPair, dailyBosByPair, h1BreakByPair, weekBreakByPair, entryByPair);
  // ALIGNED flag (⭐): a pair whose BOTH currencies agree in direction AND in evolution sign — the buy
  // (green) currency is up WITH a positive pp, and the sell (red) currency is down WITH a negative pp.
  // Direction alone is the listing condition; alignment adds the pp-sign agreement (a currency can be
  // trending up yet still below its baseline, pp<0 — that is NOT aligned, e.g. NZD up but −1.828pp).
  // Read from the SAME per-currency cards the user sees (panels: finalDir + lastPp). Mutates the shared
  // row objects, so rankedRel/unranked and the alert path (alertable) all see r.aligned.
  const byCcyCard = {};
  (panels || []).forEach((p) => { byCcyCard[p.currency] = { dir: p.finalDir, pp: p.lastPp }; });
  const legAligned = (ccy, want) => {
    const x = byCcyCard[ccy];
    if (!x || x.pp == null || !isFinite(x.pp)) return false;
    return x.dir === want && (want === 'up' ? x.pp > 0 : x.pp < 0);
  };
  ((pairSpeed && pairSpeed.rows) || []).forEach((r) => {
    const b = byCcyCard[r.strong] || {}, s = byCcyCard[r.weak] || {};
    r.buyPp = (b.pp != null && isFinite(b.pp)) ? b.pp : null;     // buy (green) currency evolution pp
    r.sellPp = (s.pp != null && isFinite(s.pp)) ? s.pp : null;    // sell (red) currency evolution pp
    r.aligned = legAligned(r.strong, 'up') && legAligned(r.weak, 'down');
  });
  // RANKING — composite 12h M15 score (movement × buyer/seller × structure × smooth), the SAME order used
  // for both the 8-Index Compare table and the email alert. Everything else (gates, columns, badges, star)
  // is unchanged — only the sort key and the strength bar follow this score now. Computed from the pair's
  // own M15 candles and the two currencies' M15 index series; attached to the shared row objects so the
  // email path (alertable) sees r.flowScore too.
  const FLOW_WIN_MS = 12 * H1_MS;
  ((pairSpeed && pairSpeed.rows) || []).forEach((r) => {
    const fr = flowRankScore(by[r.pair], series[r.strong], series[r.weak], r.leanUp, cutoffMs, FLOW_WIN_MS, M15_MS);
    r.flowScore = fr ? fr.score : 0;
    r.flowParts = fr || null;
  });
  // Re-sort the ranked and unranked groups by the composite score (desc), then structure, movement, gap, pair.
  const fpart = (r, k) => (r && r.flowParts && r.flowParts[k] != null ? r.flowParts[k] : 0);
  const byFlow = (a, b) => (b.flowScore - a.flowScore)
    || (fpart(b, 'structure') - fpart(a, 'structure'))
    || (fpart(b, 'movement') - fpart(a, 'movement'))
    || (b.gap - a.gap) || (a.pair < b.pair ? -1 : a.pair > b.pair ? 1 : 0);
  if (pairSpeed && pairSpeed.rankedRel) pairSpeed.rankedRel.sort(byFlow);
  if (pairSpeed && pairSpeed.unranked) pairSpeed.unranked.sort(byFlow);
  // DIRECTION-SHIFT read (standalone, independent of the pair gates/ranking): for each currency, do its last
  // three CONFIRMED Renko bricks show a turn — down,up,up (shift up) or up,down,down (shift down)? Built from
  // the same per-currency index bricks the cards draw. A shift only counts when it AGREES with the currency's
  // pp sign on the card: shift up needs pp > 0, shift down needs pp < 0 (so a down-turn while pp is still
  // positive, or vice-versa, is dropped as a contradiction). Shift-up currencies first, then shift-down, by |pp|.
  const directionShifts = [];
  (panels || []).forEach((p) => {
    if (!p || !p.available || !p.flow || !p.flow.blocks) return;
    const sh = directionShift(p.flow.blocks);
    if (!sh) return;
    const pp = p.lastPp;
    if (!shiftAgreesWithPp(sh.dir, pp)) return;
    directionShifts.push({ currency: p.currency, dir: sh.dir, lastPp: pp, step: p.step, lastConfirmMs: p.lastConfirmMs || null });
  });
  directionShifts.sort((a, b) => (a.dir === b.dir ? (Math.abs(b.lastPp || 0) - Math.abs(a.lastPp || 0)) : (a.dir === 'up' ? -1 : 1)));
  return { available: true, directionShifts, built, byPair: by, h1ByPair: h1by, h4ByPair: h4by, baselineMs, cutoffMs, sinceMs: built.firstMs, daily: false, steps, stepOverride: override, indexSource, calibration, structures, bos, formingDirs, panels, ranking, pairRows, pairRowsGated, pairSpeed, speedByCcy, speedParams: { baselineN: speedBaselineN, minPrior: speedMinPrior, closureGapMs: SPEED_CLOSURE_GAP_MS, durationConvention: 'elapsed-clock' }, series };
}

async function computePerformanceData(sb, q, asOfMs, mode) {
  const view = 'performance';
      // Tracked-pair PERFORMANCE: every pair that has qualified for the alert (active opposing setup +
      // recent daily BoS + H4 BoS + aligned small M5 entry Renko + positive gap) is tracked FROM its first
      // trigger in the current lean episode UNTIL the lean (confirmed big-Renko direction) flips; the move
      // of the pair's own price in the trade direction is reported. Calculation-based and fully reproducible
      // at any ?asOf date. Reuses the compare engine (series, byPair, BoS, entry calibration).
      const cd = await computeCompareData(sb, { view: 'compare' }, asOfMs);
      if (!cd.available) return ({ ok: true, available: false, reason: cd.reason, mode, view });
      const timelineMs = (() => { let ms = null; CURRENCIES.forEach((c) => { const s = cd.series[c]; if (s && s.ms && (!ms || s.ms.length > ms.length)) ms = s.ms; }); return ms || []; })();
      // HOLD-THROUGH-BRIEF-DIPS tolerance (shared by membership + trigger): a brief, immediately-reversed
      // counter-brick in one index must not drop/retrigger a setup; only a sustained flip does. Default =
      // 1 trading day (bridges a one-day wobble, never a multi-day reversal). ?flipTolHours overrides (0=strict).
      const flipTolRaw = parseFloat(q.flipTolHours);
      const flipToleranceMs = isFinite(flipTolRaw) ? Math.max(0, Math.min(72, flipTolRaw)) * 3600000 : DAY_MS;
      // PAIR-COLOUR LEAN: the setup's lean (and so its trigger/elapsed/max) is the PAIR'S OWN colour — a Renko
      // on the pair's relative index (base.pp − quote.pp) with a per-pair calibrated step (same 180-day
      // cadence target as the currencies; never a flat step). A single constituent currency wobbling no longer
      // resets the setup — only the pair's own colour flipping (sustained past the hold-through tolerance) does.
      // leanDirByPair[p] feeds BOTH membership and trackPerformance; absent (calibration failed) → fall back to
      // the two-currency opposition walk so a data hiccup never empties the list.
      const cal = await calibratedIndexSteps(sb, dayStart(cd.cutoffMs));
      const pairLeanSteps = (cal && cal.pairLeanSteps) || {};
      const pseudoTl = timelineMs.map((m) => ({ ms: m }));
      const leanDirByPair = {};
      PAIRS.forEach((p) => {
        const pq = p.split('_'); const S = cd.series, A = S[pq[0]], B = S[pq[1]];
        if (!A || !B || !A.pp || !B.pp || !A.ms) return;
        const step = pairLeanSteps[p];
        if (!(step > 0)) return;   // no calibrated step → leave undefined → currency-opposition fallback
        // Build the lean Renko on INCEPTION-anchored pp (store path exposes ppIncep) so the anchor:0 bricks —
        // and hence the episode start / trigger — are IDENTICAL for every as-of. The display pp is rebased to
        // a SLIDING window start; using it shifted rel and re-sequenced the bricks, drifting the trigger when
        // scrubbing the replay even a few hours. Live fallback (no ppIncep) uses pp (month-anchored, stable).
        const Ap = A.ppIncep || A.pp, Bp = B.ppIncep || B.pp;
        const nrel = Math.min(Ap.length, Bp.length, A.ms.length);
        const rel = [];
        for (let i = 0; i < nrel; i++) { const v = Ap[i] - Bp[i]; if (isFinite(v)) rel.push({ ms: A.ms[i], value: v }); }
        if (rel.length < 2) return;
        const rb = runBlocks(rel, { anchor: 0, step, precision: 3, intervalMs: M15_MS });
        leanDirByPair[p] = (rb && rb.ok) ? dirSeries(pseudoTl, rb.events) : null;
      });
      // Pairs with an active lean at the cutoff — the SAME hysteresis-aware episode walk trackPerformance uses,
      // so a pair bridging a brief pair-colour dip stays listed (and keeps its original trigger).
      const leanEpisodeFor = (p) => {
        const ld = leanDirByPair[p];
        if (ld) return currentPairLeanEpisode(ld, timelineMs, flipToleranceMs, EAT_OFFSET_MS);
        const pq = p.split('_'); const sb2 = cd.series[pq[0]], sq2 = cd.series[pq[1]];
        if (!sb2 || !sq2 || !sb2.dir || !sq2.dir) return { lean: null, startIdx: -1 };
        return currentLeanEpisode(sb2.dir, sq2.dir, timelineMs, flipToleranceMs, EAT_OFFSET_MS);
      };
      const activePairs = PAIRS.filter((p) => leanEpisodeFor(p).lean != null);
      // Per-bar gate maps over the timeline (daily BoS, intraday H1/H4 BoS, and the small M5 entry Renko).
      const bosByBar = {}, dailyByBar = {}, entryByBar = {};
      const entrySteps = await calibratedEntrySteps(sb, dayStart(cd.cutoffMs));
      // M5 lookback for the per-bar entry Renko. The big-Renko lean episodes (180-day calibrated, ~2.5
      // bricks/day) typically last days, so 21d covers the current episode's trigger for almost all pairs
      // while keeping this heavier-than-usual view within the serverless budget. Env-overridable.
      const PERF_M5_DAYS = Number(process.env.NFX_PERF_M5_DAYS) || 21;
      const m5perf = activePairs.length ? await loadM5Parallel(sb, activePairs, { fromIso: iso(cd.cutoffMs - PERF_M5_DAYS * DAY_MS), toIso: iso(cd.cutoffMs) }, 8) : {};
      const pseudoObs = timelineMs.map((m) => ({ ms: m }));
      // Per-pair M15 close lookup for the pair's own price at any bar.
      const closeByPair = {};
      const h1CloseByPair = {};
      activePairs.forEach((p) => {
        bosByBar[p] = bosBarsForPair(cd.h1ByPair[p], cd.h4ByPair[p], timelineMs);
        dailyByBar[p] = dailyBosBars(cd.byPair[p], timelineMs, { lookback: 7, intMs: M15_MS });
        const st = entrySteps[p];
        if (st) {
          let obs = closeObs(m5perf[p], M5_MS).filter((o) => o.ms <= cd.cutoffMs);
          if (obs.length >= 2) {
            const anchor = Math.round(obs[0].value / st) * st;
            const r = runBlocks(obs, { anchor, step: st, precision: pairPrecision(p), intervalMs: M5_MS });
            entryByBar[p] = (r && r.ok) ? dirSeries(pseudoObs, r.events) : null;
          } else entryByBar[p] = null;
        } else entryByBar[p] = null;
        // close lookup: sorted [{ms, close}] of COMPLETED M15 candles; last ≤ target.
        const arr = (cd.byPair[p] || []).map((c) => ({ ms: (c.openMs != null ? c.openMs : Date.parse(c.time)) + M15_MS, close: +c.close }))
          .filter((x) => isFinite(x.ms) && isFinite(x.close)).sort((a, b) => a.ms - b.ms);
        closeByPair[p] = arr;
        // COMPLETED H1 closes (ms = H1 completion time ≤ cutoff) — used for the MFE (peak pips) on H1 closes.
        const h1arr = (cd.h1ByPair[p] || []).map((c) => ({ ms: (c.openMs != null ? c.openMs : Date.parse(c.time)) + 3600000, close: +c.close }))
          .filter((x) => isFinite(x.ms) && isFinite(x.close) && x.ms <= cd.cutoffMs).sort((a, b) => a.ms - b.ms);
        h1CloseByPair[p] = h1arr;
      });
      const priceAt = (pair, atMs) => {
        const arr = closeByPair[pair]; if (!arr || !arr.length) return null;
        let lo = 0, hi = arr.length - 1, ans = -1;
        while (lo <= hi) { const mid = (lo + hi) >> 1; if (arr[mid].ms <= atMs) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
        return ans >= 0 ? arr[ans].close : null;
      };
      // Ordered closes in [fromMs, toMs] for the trend-cleanliness (efficiency) factor.
      const pricePath = (pair, fromMs, toMs) => {
        const arr = closeByPair[pair]; if (!arr || !arr.length) return null;
        const out = [];
        for (let i = 0; i < arr.length; i++) { const m = arr[i].ms; if (m < fromMs) continue; if (m > toMs) break; out.push(arr[i].close); }
        return out;
      };
      // Ordered H1 COMPLETED closes in [fromMs, toMs] — the path used for the MFE (peak pips) on H1 closes.
      const h1PricePath = (pair, fromMs, toMs) => {
        const arr = h1CloseByPair[pair]; if (!arr || !arr.length) return null;
        const out = [];
        for (let i = 0; i < arr.length; i++) { const m = arr[i].ms; if (m < fromMs) continue; if (m > toMs) break; out.push(arr[i].close); }
        return out;
      };
      // Volatility baseline per pair = average ABSOLUTE hourly % return over the trailing ~20 trading days
      // of COMPLETED H1 candles (≈28 calendar days ⊇ 20 trading days), computed at the cutoff. Used to
      // volatility-normalize velocity so naturally volatile pairs (JPY crosses) don't dominate the rank.
      const VOL_LOOKBACK_MS = 28 * DAY_MS, VOL_MIN_RETURNS = 20;
      const hourlyVolPct = (p) => {
        const cs = (cd.h1ByPair[p] || []);
        let prev = null, s = 0, nR = 0;
        for (const c of cs) {
          const closeMs = (c.openMs != null ? c.openMs : Date.parse(c.time)) + 3600000;   // H1 completion time
          if (closeMs > cd.cutoffMs) break;                                                // causal — completed by cutoff
          if (closeMs < cd.cutoffMs - VOL_LOOKBACK_MS) { prev = +c.close; continue; }
          const px = +c.close;
          if (prev != null && prev > 0 && isFinite(px)) { s += Math.abs(px / prev - 1); nR++; }
          prev = px;
        }
        return nR >= VOL_MIN_RETURNS ? (s / nR) * 100 : null;                              // avg |hourly %|
      };
      // Ranking is measured over a TRAILING window (default last 12h) so pairs are compared over the same
      // recent horizon, not their own variable since-trigger age. Env-overridable.
      const PERF_WINDOW_MS = (Number(process.env.NFX_PERF_WINDOW_HOURS) || 24) * 3600000;
      const RENKO_WINDOW_MS = (Number(process.env.NFX_PERF_RENKO_HOURS) || 48) * 3600000;
      const RENKO_STEP_MULT = Number(process.env.NFX_PERF_RENKO_MULT) || 3;
      const rows = trackPerformance({ series: cd.series, pairs: activePairs, leanByBar: leanDirByPair, bosByBar, dailyByBar, entryByBar, priceAt, pricePath, mfePricePath: h1PricePath, pipOf: pairPip, gapFloor: GAP_FLOOR_BPS, tzOffsetMs: EAT_OFFSET_MS, minDurationMs: 3600000, flipToleranceMs, hourlyVolPct, accelHours: 3, windowMs: PERF_WINDOW_MS, renkoWindowMs: RENKO_WINDOW_MS, renkoStepMult: RENKO_STEP_MULT });
      const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
      const M15_BOS_LOOKBACK = Number(process.env.NFX_PERF_M15BOS_BARS) || 24;
      const H1_BOS_LOOKBACK = Number(process.env.NFX_PERF_H1BOS_BARS) || 6;
      const H1_MS = 3600000; // H1 bar length (local; the module-level constant is H4_MS only)
      // Minimum completed H4 candles since the trigger before a structure score is shown.
      const H4_STRUCT_MIN = Number(process.env.NFX_PERF_H4STRUCT_MIN) || 1;
      const list = rows.map((r) => {
        const m15d = m15BosLast24(cd.byPair[r.pair], cd.cutoffMs, M15_BOS_LOOKBACK);
        const h1d = rangeBosLast(cd.h1ByPair[r.pair], cd.cutoffMs, H1_BOS_LOOKBACK, H1_MS);
        // H4 STRUCTURE is scored over the completed H4 candles SINCE THIS PAIR'S TRIGGER (the candle the
        // trigger fell in, plus every H4 after it) — so the window length differs per pair by how long the
        // setup has been live, instead of a fixed last-5. Falls back to all completed H4 if there's no trigger.
        const h4all = (cd.h4ByPair[r.pair] || []).filter((b) => (b.openMs + H4_MS) <= cd.cutoffMs);
        const h4done = (r.triggerMs != null) ? h4all.filter((b) => (b.openMs + H4_MS) > r.triggerMs) : h4all;
        const h4s = h4StructureScore(h4done, r.leanUp, { minCandles: H4_STRUCT_MIN });
        // DAILY candle buy/sell: the direction of the CURRENT (forming) EAT-day candle (open at 00:00 EAT
        // today → latest close). up = BUY, down = SELL. Shown ONLY when it agrees with the pair's lean.
        const dcs = dailyCandles(cd.byPair[r.pair], cd.cutoffMs, M15_MS);
        const d1c = dcs.length ? dcs[dcs.length - 1] : null;       // latest EAT-day candle
        const d1Cur = (d1c && d1c.forming) ? d1c : null;           // current (forming) EAT day only
        const d1Dir = d1Cur ? (d1Cur.close > d1Cur.open ? 'up' : (d1Cur.close < d1Cur.open ? 'down' : null)) : null;
        return ({
        pair: r.pair, dir: r.dir, leanUp: r.leanUp, strong: r.strong, weak: r.weak,
        triggerUtc: iso(r.triggerMs), entryPrice: r.entryPrice, nowPrice: r.nowPrice,
        favPips: Math.round(r.favPips * 10) / 10, favPct: Math.round(r.favPct * 1000) / 1000,
        maxFavPips: Math.round(r.maxFavPips * 10) / 10, pipsFromMax: Math.round(r.pipsFromMax * 10) / 10, atMax: r.atMax,
        gap: Math.round(r.gap * 10) / 10, durationMs: r.durationMs,
        rawVelPct: r3(r.rawVelPct), normVel: r.normVel == null ? null : Math.round(r.normVel * 100) / 100,
        typHourlyPct: r3(r.typHourlyPct), accelPctPerHr: r3(r.accelPctPerHr), status: r.status,
        efficiency: r.efficiency == null ? null : Math.round(r.efficiency * 1000) / 1000,
        qualityScore: r.qualityScore == null ? null : Math.round(r.qualityScore * 1000) / 1000,
        overallNormVel: r.overallNormVel == null ? null : Math.round(r.overallNormVel * 1000) / 1000,
        combinedScore: r.combinedScore == null ? null : Math.round(r.combinedScore * 10000) / 10000,
        renkoStepPct: r.renkoStepPct == null ? null : Math.round(r.renkoStepPct * 1000) / 1000,
        renkoUp: r.renkoUp, renkoDn: r.renkoDn, netBricks: r.netBricks, curRun: r.curRun,
        windowMovePct: r.windowMovePct == null ? null : Math.round(r.windowMovePct * 1000) / 1000,
        windowHours: r.windowHours == null ? null : Math.round(r.windowHours * 10) / 10,
        entryStep: entrySteps[r.pair] || null,
        h4Now: r.h4Now, h4NowAligned: r.h4NowAligned, lastCloseInTrend: r.lastCloseInTrend,
        m15Bos: m15d, m15BosAligned: (m15d != null && m15d === r.dir),
        h1Bos: h1d, h1BosAligned: (h1d != null && h1d === r.dir),
        d1Dir, d1Aligned: (d1Dir != null && d1Dir === r.dir),
        tier: bosTierOf(r.h4NowAligned, (h1d != null && h1d === r.dir), (m15d != null && m15d === r.dir)),
        leanStep: (pairLeanSteps[r.pair] != null) ? Math.round(pairLeanSteps[r.pair] * 1e4) / 1e4 : null,
        h4Struct: h4s ? h4s.score : null, h4StructAligned: h4s ? h4s.aligned : null,
        h4StructCandles: h4s ? h4s.candles : 0, h4StructPer: h4s ? h4s.per : null,
      });
      });
      // PRIMARY RANK = H4 candle-structure score (desc); net Renko bricks breaks ties; nulls sort last.
      list.sort((a, b) => {
        const sa = a.h4Struct, sb = b.h4Struct;
        if (sa == null && sb == null) return (b.netBricks || 0) - (a.netBricks || 0);
        if (sa == null) return 1;
        if (sb == null) return -1;
        if (sb !== sa) return sb - sa;
        return (b.netBricks || 0) - (a.netBricks || 0);
      });
      // HIDE (not remove) pairs whose pips SINCE THE TRIGGER are negative. They stay tracked and reappear
      // if they turn positive; only the lean-flip path actually drops a pair. The list/email show only
      // pairs currently in profit since the trigger.
      const trackedCount = list.length;
      // Shown = still favourable AND the daily (D1) candle agrees with the trade. Pairs failing either are
      // HIDDEN, not untracked (they stay in trackedCount and reappear when they turn favourable / the daily
      // candle flips in-trend). Counts are disjoint: adverse first, then no-D1 among the non-adverse.
      const visible = list.filter((r) => !(r.favPips < 0) && r.d1Aligned === true);
      const hiddenAdverse = list.filter((r) => r.favPips < 0).length;
      const hiddenNoD1 = list.filter((r) => !(r.favPips < 0) && r.d1Aligned !== true).length;
      return ({
        ok: true, version: FLOW_VERSION, mode, view: 'performance', render: 'table',
        asOfUtc: iso(cd.cutoffMs), baselineUtc: iso(cd.baselineMs),
        rows: visible,
        meta: { kind: 'performance', resolution: 'M15', lookbackDays: COMPARE_LOOKBACK_DAYS, m5Days: PERF_M5_DAYS, unit: 'pair pips/%', valueLabel: 'move since trigger', rankBy: 'h4Structure', rankFactors: ['h4Structure', 'netBricks'], h4StructWindow: 'since-trigger', renkoWindowHours: RENKO_WINDOW_MS / 3600000, renkoStepMult: RENKO_STEP_MULT, rankWindowHours: PERF_WINDOW_MS / 3600000, volLookbackDays: 20, accelHours: 3, m15BosBars: M15_BOS_LOOKBACK, h1BosBars: H1_BOS_LOOKBACK, leanBy: 'pairColor', leanCadencePerDay: INDEX_CALIBRATION.targetBricksPerDay, trackedCount, hiddenAdverse, hiddenNoD1 },
        coverage: coverageForIndex(cd.built),
        disclaimer: 'Tracked-pair performance: each pair that QUALIFIED for the alert is tracked from its FIRST trigger in the current lean episode (active opposing setup + a recent trend-direction DAILY BoS + a trend-direction H4 BoS + an aligned small M5 ENTRY Renko + a positive gap) until the lean (the confirmed per-currency big-Renko direction for the pair) flips, when it drops off. Performance = the pair\'s OWN midpoint-close move from the trigger to the selected time, signed by the trade direction (pips and %). Pairs whose pips SINCE THE TRIGGER are negative are HIDDEN from the list and the email (still tracked — they reappear if they turn positive; a pair only drops off for good when its lean flips). RANKED by H4 CANDLE STRUCTURE — the completed 4-hour candles SINCE THE TRIGGER (the count differs per pair by how long the setup has been live) scored for how strongly their STRUCTURE agrees with the trade direction: body size and colour/direction (a candle closing in the trade way with a large body scores high), plus wicks (a wick rejecting the counter-trend side is supportive, a wick fading the trade side counts against). Newer candles and bigger candles weigh more; the score runs −1 (candles firmly against) to +1 (decisive candles firmly in the trade direction). NET RENKO BRICKS over the last 48 hours breaks ties — a noise-filtered measure of directional progress. Each pair\'s own midpoint closes over the trailing 48h are turned into a Renko brick series whose STEP (brick size) is calibrated to that pair\'s OWN recent movement (3× its mean per-bar % move in the window), so one brick is a comparable "real move" for EVERY pair regardless of its natural volatility. Net bricks = in-trend bricks − counter-trend bricks (signed by the trade direction) — noise-filtered directional progress, used here to BREAK TIES on equal H4 structure. The Move column shows the full favourable move since the trigger. Acceleration = recent vs prior 3h velocity from the pair\'s own price path (gaining vs losing momentum). Status: Strong (favourable over the window, not decelerating) · Slowing (favourable, decelerating) · Against (moving against the trade). Calculation-based (NOT email history) and reproducible at any ?asOf date. UNVALIDATED research — a high score is NOT a buy signal (a pair can be fast, clean yet overextended); not an order, fill, or profitability claim; no slippage, spread or costs modelled.',
      });
}


module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET only' });
  try {
    const q = req.query || {};
    // Anchor the LIVE cutoff to the latest STORED data, not the wall clock. The engine's rolling 45-day
    // window — and the Renko baseline anchored at its start — hangs off the cutoff. When the feed is
    // behind the clock (weekends, a stalled sync, or simply the minutes between M15 closes), using
    // Date.now() started the window days past the newest candle, so LIVE and a replay pinned to that
    // newest candle computed from DIFFERENT window starts → different baseline → different bricks,
    // directions and pp cards for the very same market state. Anchoring to the latest M15 close makes
    // LIVE identical to replay-at-latest while keeping the window fully dynamic (no fixed start date):
    // every date, live or replayed, rolls its own 45-day window off its own cutoff.
    let liveCutoff = Date.now();
    if (q.asOf == null || q.asOf === '') {
      try {
        const { data } = await getClient().from('backtest_candles').select('time').eq('timeframe', 'M15').order('time', { ascending: false }).limit(1);
        const t = data && data[0] && Date.parse(data[0].time);
        if (isFinite(t)) liveCutoff = t + M15_MS;   // completion time of the latest stored M15 candle
      } catch (_) { /* unreachable DB → fall back to the wall clock */ }
    }
    const asOfMs = Math.min(parseMs(q.asOf, liveCutoff), Date.now());
    const mode = (q.mode === 'sim') ? 'sim' : 'close';
    const view = (q.view === 'compare') ? 'compare' : (q.view === 'participation') ? 'participation' : (q.view === 'performance') ? 'performance' : (q.view === 'candles' ? 'candles' : 'single');

    // ---- Simulated reference (the A–D example) ------------------------------------------------
    if (mode === 'sim') {
      const sim = simulatedEURUSD();
      const r = runBlocks(sim.observations, { anchor: sim.anchor, step: sim.step, precision: sim.precision });
      return res.json({
        ok: true, version: FLOW_VERSION, mode: 'sim', labelled: 'Simulated example', instrument: 'EUR/USD',
        meta: { kind: 'pair', pip: sim.pip, step: sim.step, stepPips: sim.stepPips, precision: sim.precision, unit: 'received quote updates', valueLabel: 'midpoint price', resolution: 'simulated quotes', anchor: sim.anchor },
        flow: r, segments: sim.segments,
        disclaimer: 'Simulated illustrative quote sequence — NOT broker history. No orders. Width = quote updates (feed activity), not traded volume.',
      });
    }

    // ---- Normal candlesticks at a selectable timeframe ---------------------------------------
    if (view === 'candles') {
      const inst = instrumentFor(q.instrument) || instrumentFor('EUR_USD');
      const tfReq = TF_GRAN[q.tf] ? q.tf : '1H';

      if (inst.kind === 'pair') {
        // Served from the stored candle sync (backtest_candles, completed candles only) — no OANDA call.
        // Read the finest stored base timeframe, then aggregate to the requested TF when it isn't native.
        const sbC = getClient();
        const baseTf = CANDLE_BASE_TF[tfReq] || 'H1';
        const spanMs = TF_MS[tfReq] || 2.63e9;   // '1M' has no fixed span; fall back to ~1 calendar month
        const lookbackMs = Math.min(TF_COUNT[tfReq] * spanMs, MAX_CANDLE_LOOKBACK_MS);
        const fromMs = asOfMs - lookbackMs;
        const base = await loadTf(sbC, inst.id, baseTf, { fromIso: iso(fromMs), toIso: iso(asOfMs), withVolume: true });
        const aggregated = !NATIVE_CANDLE_TF[tfReq];
        // A bucket's t is its OPEN, so [t, t+span). On REPLAY (a past ?asOf) show only buckets that have
        // COMPLETED by the selected time (t+span ≤ asOf) — e.g. at 17:00 the last 1H candle is 16:00→17:00
        // and the last 15m is 16:45→17:00 — never the bucket that merely opens at the selected time
        // (which ends in the future). LIVE (no ?asOf) keeps t ≤ asOf so the current forming candle shows.
        const isReplay = q.asOf != null && q.asOf !== '';
        const candles = aggregateCandles(base, tfReq)
          .filter((c) => isFinite(c.t) && (isReplay ? (c.t + spanMs <= asOfMs) : (c.t <= asOfMs)))
          .map((c) => ({ t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v }));
        return res.json({
          ok: true, view: 'candles', instrument: inst.id, tf: tfReq, aggregatedFrom: aggregated ? baseTf : undefined,
          meta: { kind: 'pair', label: inst.label, precision: inst.precision, pip: inst.pip, resolution: tfReq, valueLabel: 'midpoint price' },
          candles,
          disclaimer: 'Midpoint OHLC from the stored ' + baseTf + ' candle sync' + (aggregated ? ' aggregated to ' + tfReq : '') + '. No orders.',
        });
      }

      // An index is ONE computed value per M15 basket snapshot — there is no intrabar OHLC or
      // volume at ANY timeframe. Aggregating it into candles therefore produces single-point "dot"
      // bricks at 5m/15m and paper-thin ones at 30m (exactly the dots reported). Render the index as
      // a continuous LINE of its value instead; the timeframe selector controls how much history
      // (lookback / zoom) is shown, not a fake candle granularity.
      const effTf = tfReq === '5m' ? '15m' : tfReq;  // only used to map the lookback window
      const sbI = getClient();
      const day = await loadIndexWindow(sbI, { days: TF_INDEX_DAYS[effTf] || 20 }, asOfMs);
      if (!day.built.ok) return res.json({ ok: true, view: 'candles', available: false, reason: day.built.reason, instrument: inst.id, tf: tfReq });
      const io = indexObs(day.built, inst.currency, day.baselineMs, day.cutoffMs);
      if (!io.ok) return res.json({ ok: true, view: 'candles', available: false, reason: io.reason, instrument: inst.id, tf: tfReq });
      const line = io.observations.map((o) => ({ t: o.ms, v: o.value }));
      return res.json({
        ok: true, view: 'candles', render: 'line', instrument: inst.id, tf: tfReq,
        meta: { kind: 'index', label: inst.label, currency: inst.currency, precision: 3, resolution: 'M15', valueLabel: '% from baseline (pp)' },
        line,
        disclaimer: 'Zero-sum 1/8 ' + inst.currency + ' index — one value per M15 basket snapshot, drawn as a continuous line (an index has no intrabar OHLC or volume at any timeframe). No orders.',
      });
    }

    const sb = getClient();

    // ---- 8-index comparison -------------------------------------------------------------------
    if (view === 'compare') {
      const cd = await computeCompareData(sb, q, asOfMs);
      if (!cd.available) return res.json({ ok: true, available: false, reason: cd.reason, mode, view });
      return res.json({
        ok: true, version: FLOW_VERSION, mode, view: 'compare',
        asOfUtc: iso(cd.cutoffMs), baselineMs: cd.baselineMs, baselineUtc: iso(cd.baselineMs), sinceMs: cd.sinceMs, sinceUtc: iso(cd.sinceMs), daily: cd.daily,
        meta: { kind: 'index', steps: cd.steps, stepMode: cd.stepOverride != null ? 'override' : 'dynamic', step: (cd.steps && cd.steps.USD) || null, calibration: cd.calibration, unit: 'constituent basket snapshots', valueLabel: '% from baseline (pp)', resolution: 'M15', lookbackDays: COMPARE_LOOKBACK_DAYS },
        coverage: coverageForIndex(cd.built), ranking: cd.ranking, panels: cd.panels, structures: cd.structures, bos: cd.bos, formingDirs: cd.formingDirs, pairRows: cd.pairRowsGated,
        pairSpeed: cd.pairSpeed, speedParams: cd.speedParams, directionShifts: cd.directionShifts,
        disclaimer: 'Zero-sum 1/8 currency indices on M15 basket snapshots, Renko continuous over a fixed ' + COMPARE_LOOKBACK_DAYS + '-day lookback (carries across midnight & weekends; same cutoff → same bricks), UNVALIDATED. Each currency\'s brick step is calibrated daily from its own trailing ' + INDEX_CALIBRATION.lookbackDays + '-day volatility (target ≈ ' + INDEX_CALIBRATION.targetBricksPerDay + ' bricks/day, floor ' + INDEX_CALIBRATION.floorPp + 'pp), so a volatile currency no longer flips bricks more often than a calm one. Pairs are ranked by the SIGNED GAP since each opposing-currency setup began: Gap = (green now − green at setup start) − (red now − red at setup start), pp. A setup is active while the two currencies\' current Renko bricks point opposite ways (green = buy, red = sell); the forming brick follows the confirmed Renko direction, so a sub-reversal pullback does not end a setup — only a real reversal (a new confirmed brick) does. Pair "candle structure" (EMA20 vs EMA50 on M5) and the "BoS" badge are overlays; a BoS counts in the lean direction from the H1 (latest H1 close beyond its prior-6 range), optionally confirmed on the H4 (latest H4 bar, aggregated from H1, beyond its prior-2 range) — H1 is required, an H4-only break does not count. The badge names which fired (H1, or H1+H4). Each panel keeps its own activity axis. No orders.',
      });
    }

    if (view === 'participation') {
      // Market participation = the SUM of the gap-since-setup across every currently-qualifying pair that
      // passes the SAME gate as the 8-Index Compare list / BoS alert: an active opposing-currency setup,
      // POSITIVE gap, a recent trend-direction DAILY BoS (the compare-list gate), AND a trend-direction
      // intraday BoS — H4 alone or H4+H1, never H1 alone. A pair that fails either BoS adds nothing. It is
      // ZERO when none qualify, and rises as more qualifying pairs set up and their gaps widen. Reuses the
      // compare engine; trailing display window (?days, cap 14).
      const cd = await computeCompareData(sb, { view: 'participation' }, asOfMs);
      if (!cd.available) return res.json({ ok: true, available: false, reason: cd.reason, mode, view });
      // Per-bar direction per pair across the series timeline, so the gate is applied consistently through
      // history, not just at "now": the intraday H1/H4 BoS (bosByBar) and the recent daily BoS (dailyByBar).
      const timelineMs = (() => { let ms = null; CURRENCIES.forEach((c) => { const s = cd.series[c]; if (s && s.ms && (!ms || s.ms.length > ms.length)) ms = s.ms; }); return ms || []; })();
      const bosByBar = {}, dailyByBar = {};
      PAIRS.forEach((p) => {
        bosByBar[p] = bosBarsForPair(cd.h1ByPair[p], cd.h4ByPair[p], timelineMs);
        dailyByBar[p] = dailyBosBars(cd.byPair[p], timelineMs, { lookback: 7, intMs: M15_MS });
      });
      // requireForming: a pair counts at a bar only when both currencies' forming direction (= confirmed
      // Renko direction) opposes — the SAME qualification concept the 8-Index Compare list uses.
      // requireDaily: a pair counts only while it has a recent trend-direction DAILY BoS (the compare-list
      //   gate). requireBos: and a trend-direction intraday BoS (H4, or H4+H1 — never H1 alone).
      // collectPairs: attach the contributing pairs per bar so the chart can list them on hover.
      const full = participationSeries(cd.series, 0, { bosByBar, dailyByBar, requireForming: true, requireDaily: true, requireBos: true, collectPairs: true });
      const windowDays = Math.min(14, Math.max(0.25, parseFloat(q.days) || 3));
      const fromMs = cd.cutoffMs - windowDays * DAY_MS;
      // Drop weekend snapshots (no FX market): a point's EAT (UTC+3) weekday of Sat(6) or Sun(0).
      const isWeekendEat = (ms) => { const wd = new Date(ms + 3 * 3600000).getUTCDay(); return wd === 0 || wd === 6; };
      const pts = full.filter((pt) => pt.ms >= fromMs && !isWeekendEat(pt.ms));
      const last = pts.length ? pts[pts.length - 1] : { sum: 0, count: 0, bos: 0 };
      // Draw the participation VALUE itself as a continuous line over time: at each M15 snapshot it is
      // the SUM of the signed gap-since-setup across the BoS pairs. It is 0 when no BoS pair qualifies —
      // shown as a flat 0, not hidden. Each point carries the contributing pairs for the hover list.
      const line = pts.map((pt) => ({
        t: pt.ms, v: pt.sum, count: pt.count, bos: pt.bos || 0,
        pairs: (pt.pairs || []).map((x) => ({ p: x.pair, u: x.leanUp, g: Math.round(x.gap * 10) / 10 })),
      }));
      // The qualifying pairs that make up the current value, gap-desc — the SAME gate as the 8-Index Compare
      // list / alert: a recent trend-direction DAILY BoS (dailyBosQualifies), POSITIVE gap, AND a trend-
      // direction intraday BoS (H4, or H4+H1 — never H1 alone). Sourced from the speed-augmented rows so the
      // daily-BoS gate is already attached.
      const contributors = ((cd.pairSpeed && cd.pairSpeed.rows) || []).filter((r) => r.dailyBosQualifies && r.gap > 0)
        .map((r) => {
          const leanDir = r.leanUp ? 'up' : 'down';
          const b = r.bos || {};
          // BoS requires H4: H4 alone, or H4+H1 — never H1 on its own.
          const sources = []; if (b.h4 === leanDir) { sources.push('H4'); if (b.h1 === leanDir) sources.push('H1'); }
          return { pair: r.pair, strong: r.strong, weak: r.weak, leanUp: r.leanUp, gap: r.gap, bos: sources.length > 0, bosSources: sources };
        })
        .filter((c) => c.bos)   // no intraday BoS → not part of the sum, so not a contributor
        .sort((a, b) => b.gap - a.gap);
      return res.json({
        ok: true, version: FLOW_VERSION, mode, view: 'participation', render: 'line',
        asOfUtc: iso(cd.cutoffMs), baselineUtc: iso(cd.baselineMs),
        line, current: { sum: last.sum, count: last.count, bos: last.bos || 0 }, contributors,
        meta: { kind: 'participation', resolution: 'M15', lookbackDays: COMPARE_LOOKBACK_DAYS, windowDays, gapMin: 0, unit: '15M snapshots', valueLabel: 'participation (log bps)', nPoints: pts.length },
        coverage: coverageForIndex(cd.built),
        disclaimer: 'Market participation: at each M15 snapshot, participation = the SUM of the signed gap-since-setup (log basis points) across every pair that passes the same gate as the 8-Index Compare list / alert — an active opposing-currency setup, a POSITIVE gap, a recent trend-direction DAILY BoS (a day closed beyond the previous weekday\'s high/low, last 7 EAT weekdays), AND a trend-direction intraday break-of-structure (H4, optionally with H1 — H4 required) in its setup direction. Gap = 10000·[ln(bought-index now/at setup start) − ln(sold-index now/at setup start)]. A pair failing either BoS contributes nothing. Drawn as a continuous line over time; it is 0 when no pair qualifies. Magnitude of participation breadth, NOT direction or a trade signal. Continuous over a fixed ' + COMPARE_LOOKBACK_DAYS + '-day lookback; same cutoff → same values. UNVALIDATED research.',
      });
    }

    if (view === 'performance') {
      return res.json(await computePerformanceData(sb, q, asOfMs, mode));
    }

    // ---- Single instrument --------------------------------------------------------------------
    const inst = instrumentFor(q.instrument) || instrumentFor('EUR_USD');

    if (inst.kind === 'pair') {
      const resolution = PAIR_RESOLUTIONS.indexOf(q.resolution) >= 0 ? q.resolution : DEFAULT_PAIR_RESOLUTION;
      const w = WINDOW_DAYS[resolution];
      const days = Math.min(w.cap, Math.max(1, parseFloat(q.days) || w.def));
      const sinceMs = parseMs(q.since, asOfMs - days * DAY_MS);
      const step = Math.max(inst.pip, parseFloat(q.step) || inst.step);   // step ≥ one pip
      const candles = await loadTf(sb, inst.id, resolution, { fromIso: iso(sinceMs), toIso: iso(asOfMs) });
      const r = runPairFlow(candles, resolution, step, inst.precision, asOfMs);
      const range = await instrumentRange(sb, inst.id, resolution);
      const cov = coverageForCandles(candles, RES_MS[resolution], resolution);
      return res.json({
        ok: true, version: FLOW_VERSION, mode: 'close', view: 'single', instrument: inst.id, available: !!r.ok, reason: r.ok ? null : r.reason,
        asOfUtc: iso(asOfMs), sinceMs, sinceUtc: iso(sinceMs),
        meta: {
          kind: 'pair', label: inst.label, pip: inst.pip, step, stepPips: Math.round(step / inst.pip * 10) / 10,
          precision: inst.precision, unit: 'received closes', valueLabel: 'midpoint price', resolution,
          anchor: r.ok ? r.anchor : null,
        },
        coverage: { window: cov, instrument: { earliestMs: range.earliestMs, latestMs: range.latestMs, resolution } },
        flow: r.ok ? r : null,
        disclaimer: 'Close-only: width = received completed ' + resolution + ' closes (feed activity), NOT ticks, traded volume, or quote count. No intrabar path/reversal time is claimed. Midpoint OHLC from the stored candle sync. No orders.',
      });
    }

    // index (single) — the CANONICAL continuous build (same fixed lookback + baseline the strength
    // engine uses), so the chart's bricks/direction are IDENTICAL to the 8-Index Compare and the alert.
    const built = await loadContinuousIndexBuilt(sb, asOfMs);
    if (!built.ok) return res.json({ ok: true, available: false, reason: built.reason, mode, view, instrument: inst.id });
    const baselineMs = built.firstMs, cutoffMs = Math.min(asOfMs, built.lastMs);
    // Dynamic step: this currency's volatility-calibrated step (daily, trailing 180d), unless ?step
    // supplies a flat absolute override.
    const calS = await calibratedIndexSteps(sb, dayStart(cutoffMs));
    const idxOverride = stepOverrideOf(q);
    const step = idxOverride != null ? idxOverride : Math.round((calS.steps[inst.currency] || DEFAULT_INDEX_STEP_PP) * 1e6) / 1e6;
    const r = runIndexFlow(built, inst.currency, baselineMs, cutoffMs, step);
    return res.json({
      ok: true, version: FLOW_VERSION, mode: 'close', view: 'single', instrument: inst.id, available: !!r.ok, reason: r.ok ? null : r.reason,
      asOfUtc: iso(cutoffMs), baselineMs, baselineUtc: iso(baselineMs), sinceMs: baselineMs, sinceUtc: iso(baselineMs), daily: false,
      meta: {
        kind: 'index', label: inst.label, currency: inst.currency, step, stepMode: idxOverride != null ? 'override' : 'dynamic', lookbackDays: COMPARE_LOOKBACK_DAYS,
        calibration: { ok: calS.ok, params: calS.params, meta: calS.meta[inst.currency] || null }, precision: 3,
        unit: 'constituent basket snapshots', valueLabel: '% from baseline (pp)', resolution: 'M15',
        baselineValue: r.ok ? r.baselineValue : null, anchor: 0,
      },
      coverage: coverageForIndex(built),
      flow: r.ok ? r : null,
      disclaimer: 'Zero-sum 1/8 ' + inst.currency + ' index on M15 basket snapshots, continuous Renko over the SAME fixed ' + COMPARE_LOOKBACK_DAYS + '-day lookback the 8-Index Compare/strength engine uses — so this chart\'s bricks and current direction match the engine exactly (reconciles with Evolution), UNVALIDATED. Brick step ' + step + 'pp is calibrated daily from this currency\'s trailing ' + INDEX_CALIBRATION.lookbackDays + '-day volatility (target ≈ ' + INDEX_CALIBRATION.targetBricksPerDay + ' bricks/day, floor ' + INDEX_CALIBRATION.floorPp + 'pp). Width = basket snapshots. No orders.',
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: String((e && e.message) || e) });
  }
};

module.exports.maxDuration = 120;
module.exports.computeCompareData = computeCompareData;
module.exports.computePerformanceData = computePerformanceData;
module.exports.m15BosLast24 = m15BosLast24;
module.exports.rangeBosLast = rangeBosLast;
module.exports.aggregateH4 = aggregateH4;
module.exports.h4BosFullContig = h4BosFullContig;
module.exports.h4BreaksFullContig = h4BreaksFullContig;
module.exports.bosTierOf = bosTierOf;
module.exports.bosDirH1 = bosDirH1;
module.exports.bosBarsForPair = bosBarsForPair;
