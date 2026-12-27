'use strict';

/**
 * GET /api/currency-strength — NervaFX Price-Only Currency Strength (research, UNVALIDATED).
 *
 * Relative strength of the 8 majors measured over recent PRICE EVENTS (not time). One shared
 * basket-wide event sequence; current strength references the event K events back. See
 * research/strength/{config,engine,checkpoint}.js. Deterministic: the same ordered M15 closes
 * always produce the same scores regardless of the time gaps between them.
 *
 *   ?asOf=<ms|ISO>   causal cutoff / replay (no look-ahead; defaults to the latest stored close)
 *   ?h=<pp>          movement threshold (default 0.10, clamped)
 *   ?k=<events>      reference depth in price events (default 20, clamped)
 *   ?events=<n>      max events to return for the chart (default 1500)
 *   ?tail=<n>        recent snapshots to return for fine stepping (default 300)
 *
 * NO execution, buy/sell signal, probability or profitability claim. "Latest completed M15
 * data" — midpoint closes only; no intrabar path is invented.
 */

const { getClient, cors } = require('./_db');
const { resumeToCutoff } = require('../research/strength/checkpoint');
const { rankCurrencies, pairScores, scoresAtEvent, CURRENCIES, PAIRS, M15_MS } = require('../research/strength/engine');
const { STRENGTH_VERSION, DEFAULT_H, DEFAULT_K, clampH, clampK, STALE_MS } = require('../research/strength/config');
const { loadM15Parallel, loadH1Parallel, loadH4Parallel } = require('../research/comparison/dbload');
const { bosDir, aggregateH4, H4_MS, H1_MS } = require('../research/strength/bos');
const { directionRunStart, candleStructure, structComponent } = require('../research/strength/structure');

// Break-of-structure lookbacks per timeframe (candles before the latest completed one).
const BOS_H4 = 2, BOS_H1 = 6, BOS_M15 = 24;
const DAY_MS = 24 * 60 * 60 * 1000;
// Pair ranking = 50% currency gap + 50% 15M candle structure in the trade direction, measured
// from the point the pair's strength direction (buy/sell) last flipped. Structure is capped to a
// bounded recent M15 window (older direction runs are measured over at most this many days).
const STRUCT_DAYS = 21;         // M15 window loaded for structure (also covers the M15 BoS lookback)
const STRUCT_BOS_N = 6;         // prior-candle lookback for the structure's BoS-continuation term
const GAP_WEIGHT = 0.5, STRUCT_WEIGHT = 0.5;

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
const parseMs = (v, dflt) => { if (v == null || v === '') return dflt; const t = /^\d+$/.test('' + v) ? parseInt(v, 10) : Date.parse(v); return isNaN(t) ? dflt : t; };
const clampInt = (v, dflt, lo, hi) => { const n = parseInt(v, 10); return isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET only' });
  try {
    const q = req.query || {};
    const sb = getClient();

    // Anchor the LIVE cutoff to the latest stored M15 close (not the wall clock), so a replay
    // pinned to "latest" computes an identical result to live — same trick as api/inverted-flow.
    let liveCutoff = Date.now();
    if (q.asOf == null || q.asOf === '') {
      try {
        const { data } = await sb.from('backtest_candles').select('time').eq('timeframe', 'M15').order('time', { ascending: false }).limit(1);
        const t = data && data[0] && Date.parse(data[0].time);
        if (isFinite(t)) liveCutoff = t + M15_MS;   // completion time of the latest stored M15 candle
      } catch (_) { /* unreachable DB → wall clock */ }
    }
    const requestedAsOf = parseMs(q.asOf, liveCutoff);
    const cutoffMs = Math.min(requestedAsOf, Date.now());
    const h = clampH(q.h != null ? q.h : DEFAULT_H);
    const K = clampK(q.k != null ? q.k : DEFAULT_K);
    const maxEvents = clampInt(q.events, 1500, 50, 5000);
    const tailLen = clampInt(q.tail, 300, 20, 2000);

    const { res: r, built, loadedFromCheckpoint } = await resumeToCutoff(sb, { h, K, cutoffMs });

    if (!r || !r.history.length) {
      return res.json({ ok: true, view: 'strength', available: false, reason: built && built.nRejected ? 'no synchronized M15 snapshots at or before this time' : 'no M15 data at or before this time', version: STRENGTH_VERSION, asOfUtc: iso(cutoffMs) });
    }

    const dataMs = r.lastMs;                                  // actual latest completed snapshot used
    const nowIdx = r.history[r.history.length - 1].idx;
    const scored = r.scoresNow;                              // null during warm-up
    const ranked = scored ? rankCurrencies(scored).map((x, i) => ({ ccy: x.ccy, score: x.score, rank: i + 1 })) : null;
    const pairs = scored ? pairScores(scored) : null;

    // Per-pair break of structure at the cutoff on three timeframes (H4 prior-2, H1 prior-6,
    // M15 prior-24). Raw direction only — the view shows a badge only when it agrees with the
    // pair's strength trend. Small recent windows loaded just for this; failures degrade to null.
    if (pairs) {
      const engineEvents = r.events || [];                       // retained event tail (with per-event idx)
      const structFromMs = cutoffMs - STRUCT_DAYS * DAY_MS;      // oldest M15 we load for structure
      const [m15r, h1r, h4r] = await Promise.all([
        loadM15Parallel(sb, PAIRS, { fromIso: iso(structFromMs), toIso: iso(cutoffMs) }, 8).catch(() => ({})),
        loadH1Parallel(sb, PAIRS, { fromIso: iso(cutoffMs - 8 * DAY_MS), toIso: iso(cutoffMs) }, 8).catch(() => ({})),
        loadH4Parallel(sb, PAIRS, { fromIso: iso(cutoffMs - 18 * DAY_MS), toIso: iso(cutoffMs) }, 8).catch(() => ({})),
      ]);
      const bosByPair = {};
      for (const p of PAIRS) {
        const h4 = (h4r[p] && h4r[p].length >= 3) ? h4r[p] : aggregateH4(h1r[p] || []);
        bosByPair[p] = {
          h4: bosDir(h4, BOS_H4, H4_MS, cutoffMs, { fullH4: true }),
          h1: bosDir(h1r[p] || [], BOS_H1, H1_MS, cutoffMs),
          m15: bosDir(m15r[p] || [], BOS_M15, M15_MS, cutoffMs),
        };
      }
      pairs.forEach((r) => { r.bos = bosByPair[r.pair] || { h4: null, h1: null, m15: null }; });

      // ---- 15M candle structure in the trade direction, since the direction last flipped ----
      // The "trade direction" is the sign of the current pair gap; the anchor is the first event of
      // that direction's run (directionRunStart), capped to the loaded M15 window.
      const maxAbsGap = pairs.reduce((mx, r) => Math.max(mx, Math.abs(r.score)), 0) || 1;
      pairs.forEach((r) => {
        const dir = r.score >= 0 ? 1 : -1;
        const run = directionRunStart(engineEvents, K, r.base, r.quote);
        const anchorMs = Math.max(run ? run.startMs : structFromMs, structFromMs);
        const cs = (m15r[r.pair] || []).filter((c) => {
          const o = (c.openMs != null ? c.openMs : Date.parse(c.time));
          return o >= anchorMs && (o + M15_MS) <= cutoffMs;        // in-window AND completed (causal)
        });
        const st = candleStructure(cs, dir, { bosN: STRUCT_BOS_N });
        const gapComp = Math.abs(r.score) / maxAbsGap;             // 0..1 (relative magnitude, as now)
        const structComp = structComponent(st.raw);               // 0..1 (−1..+1 favourability mapped)
        r.structScore = st.raw;
        r.structParts = st.parts;
        r.structN = st.n;
        r.structBos = st.bos;
        r.dirStartMs = run ? run.startMs : null;
        r.dirStartUtc = run ? iso(run.startMs) : null;
        r.gapComp = gapComp;
        r.structComp = structComp;
        r.rankScore = GAP_WEIGHT * gapComp + STRUCT_WEIGHT * structComp;
      });
    }

    // Event series for the chart (event-number axis). Capped to the most recent `maxEvents`.
    const evAll = r.events || [];
    const evStart = Math.max(0, evAll.length - maxEvents);
    const events = evAll.slice(evStart).map((e) => ({ n: e.n, ms: e.ms, idx: e.idx }));

    // Recent snapshot tail for fine prev/next-snapshot stepping + "movement since latest event".
    const tail = r.history.slice(Math.max(0, r.history.length - tailLen)).map((hstep) => ({ ms: hstep.ms, eventNo: hstep.eventNo, idx: hstep.idx }));

    // Staleness: how far the newest completed snapshot sits behind the requested moment.
    const behind = Math.max(0, cutoffMs - dataMs);
    const stale = behind > STALE_MS;

    return res.json({
      ok: true, view: 'strength', available: true, version: STRENGTH_VERSION,
      requestedAsOf, requestedAsOfUtc: iso(requestedAsOf),
      asOfUtc: iso(cutoffMs), dataMs, dataUtc: iso(dataMs),
      live: (q.asOf == null || q.asOf === ''),
      h, K, m: r.m, nEvents: evAll.length, firstMs: r.firstMs, firstUtc: iso(r.firstMs),
      warmup: r.warmup, need: r.warmup ? Math.max(0, K - r.m) : 0,
      referenceEvent: r.referenceEvent ? { n: r.referenceEvent.n, ms: r.referenceEvent.ms, utc: iso(r.referenceEvent.ms) } : null,
      stale, staleMs: behind,
      scores: ranked, pairScores: pairs,
      events, tail,
      gaps: (built.gaps || []).slice(-8),
      meta: {
        currencies: CURRENCIES, pairsN: PAIRS.length,
        nSnapshots: built.nSnapshots, nIncomplete: built.nIncomplete,
        loadedFromCheckpoint, resolution: 'M15', unit: 'price events',
        indexUnit: 'log-percentage points (pp)', eventWindow: K,
        bos: { h4: BOS_H4, h1: BOS_H1, m15: BOS_M15 },
        rank: { gapWeight: GAP_WEIGHT, structWeight: STRUCT_WEIGHT, structWindowDays: STRUCT_DAYS, structBosN: STRUCT_BOS_N },
      },
      disclaimer:
        'Price-only relative currency strength over the most recent ' + K + ' PRICE EVENTS (not a fixed time period). An event is recorded whenever the largest currency-index move since the last event reaches ' + h + ' log-pp; strength = each index now minus its value ' + K + ' events ago. Indices are additive, zero-sum 1/8 log-pp from the earliest common M15 snapshot and accumulate across midnight/weekends with no reset. Elapsed time never affects a score — timestamps only order, synchronize and select the replay moment. "Latest completed M15 data": midpoint closes only, no intrabar path invented. Per-pair break-of-structure badges (H4 over the prior ' + BOS_H4 + ', H1 over the prior ' + BOS_H1 + ', 15M over the prior ' + BOS_M15 + ' completed candles) show ONLY when the break direction matches the pair\'s strength trend. Pairs are RANKED by ' + Math.round(GAP_WEIGHT * 100) + '% currency gap (relative magnitude) + ' + Math.round(STRUCT_WEIGHT * 100) + '% 15M candle structure in the trade direction — body, wicks, candle direction, break-of-structure and net momentum — measured from the point the pair\'s strength direction (buy/sell) last flipped (capped to the last ' + STRUCT_DAYS + ' days). Research / relative-strength only — NO execution, buy/sell signal, probability or profitability claim. UNVALIDATED.',
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String((e && e.message) || e) });
  }
};

module.exports.maxDuration = 120;
