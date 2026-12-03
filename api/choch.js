'use strict';

/**
 * GET /api/choch — NervaFX CHoCH (Change of Character) dashboard data (research, UNVALIDATED).
 *
 * A SEPARATE system from the Inverted Flow BoS alert. It reads swing structure on completed candles and
 * reports, per pair and per timeframe (15M / H1 / H4), the working trend plus BoS (continuation) and
 * CHoCH (reversal) events. Engine: research/choch/structure.js. Close-based, deterministic, no repaint.
 *
 *   ?view=overview                 the multi-timeframe trend + latest-CHoCH table for all 28 pairs (default)
 *   ?instrument=EUR_USD&tf=M15|H1|H4   one pair's candles + swings + CHoCH/BoS markers + active levels
 *   ?asOf=<ms|ISO>                 causal cutoff / replay (no look-ahead; defaults to live)
 *
 * H4 has no stored candles; it is aggregated from H1 (4-hour UTC buckets). Relative-structure research
 * only — NO execution, buy/sell signal, probability, or profitability.
 */

const { getClient, cors } = require('./_db');
const { loadTf, loadM5Parallel, loadM15Parallel, loadH1Parallel } = require('../research/comparison/dbload');
const { PAIRS, CURRENCIES, M5_MS, M15_MS, H1_MS, H4_MS } = require('../research/comparison/config');
const { structure, aggregateH4, latestChoch } = require('../research/choch/structure');

const CHOCH_VERSION = 'choch-1.0.0';
const STRENGTH = { M15: 3, H1: 3, H4: 2 };  // fractal half-width per timeframe (bars each side of a pivot)
// Currency-strength driver: each pair votes its base/quote up or down ONLY when the H1 EMA20-vs-EMA50
// and the M5 EMA20-vs-EMA50 AGREE (confluence) — the higher-timeframe trend confirmed by the shorter
// one; a pair whose two timeframes disagree casts no vote. Each currency's score = Σ its votes over its
// 7 pairs (range −7..+7). A currency is "strong" at ≥ +STRONG_MIN, "weak" at ≤ WEAK_MAX. A pair is a
// driver setup when one currency is strong and the other weak.
const EMA_FAST = 20, EMA_SLOW = 50, STRONG_MIN = 3, WEAK_MAX = -3;
const M5_STRENGTH_DAYS = 4;  // M5 history loaded for the EMA (enough for EMA50 across a weekend gap)

// Final EMA value of a series (seeded on the first point). Returns null when there are fewer than `n`.
function emaLast(vals, n) {
  if (!vals || vals.length < n) return null;
  const k = 2 / (n + 1);
  let e = vals[0];
  for (let i = 1; i < vals.length; i++) e = vals[i] * k + e * (1 - k);
  return e;
}

// EMA20-vs-EMA50 direction of one close series: 1 (bull), -1 (bear), 0 (undetermined / too few bars).
function emaDir(closes) {
  const f = emaLast(closes, EMA_FAST), s = emaLast(closes, EMA_SLOW);
  if (f == null || s == null || f === s) return 0;
  return f > s ? 1 : -1;
}

// Currency strength from H1 + M5 EMA20/50 confluence across all 28 pairs at the cutoff. A pair votes
// only when its H1 and M5 EMA directions agree. Returns per-currency scores (ranked strong→weak, with
// agreeing up/down counts and the number of mixed-timeframe pairs) and the driver pairs (one strong vs
// one weak, direction toward the strong currency).
function currencyStrength(h1by, m5by, cutoffMs) {
  const score = {}, up = {}, down = {}, mixed = {};
  CURRENCIES.forEach((c) => { score[c] = 0; up[c] = 0; down[c] = 0; mixed[c] = 0; });
  PAIRS.forEach((p) => {
    const h1dir = emaDir(completedBy(h1by[p], H1_MS, cutoffMs).map((c) => c.close));
    const m5dir = emaDir(completedBy(m5by[p], M5_MS, cutoffMs).map((c) => c.close));
    const [b, qc] = p.split('_');
    if (h1dir > 0 && m5dir > 0) { score[b]++; score[qc]--; up[b]++; down[qc]++; }       // both bullish → base strong
    else if (h1dir < 0 && m5dir < 0) { score[b]--; score[qc]++; down[b]++; up[qc]++; }  // both bearish → base weak
    else if (h1dir !== 0 && m5dir !== 0) { mixed[b]++; mixed[qc]++; }                    // timeframes disagree → no vote
  });
  const label = (sc) => (sc >= STRONG_MIN ? 'strong' : sc <= WEAK_MAX ? 'weak' : 'neutral');
  const scores = CURRENCIES.map((c) => ({ ccy: c, score: score[c], up: up[c], down: down[c], mixed: mixed[c], label: label(score[c]) }))
    .sort((a, b) => b.score - a.score || (a.ccy < b.ccy ? -1 : 1));
  const drivers = [];
  PAIRS.forEach((p) => {
    const [b, qc] = p.split('_');
    const lb = label(score[b]), lq = label(score[qc]);
    let strongCcy = null, weakCcy = null, dir = null;
    if (lb === 'strong' && lq === 'weak') { strongCcy = b; weakCcy = qc; dir = 'up'; }
    else if (lb === 'weak' && lq === 'strong') { strongCcy = qc; weakCcy = b; dir = 'down'; }
    if (!strongCcy) return;
    drivers.push({ pair: p, disp: disp(p), strongCcy, weakCcy, dir, scoreStrong: score[strongCcy], scoreWeak: score[weakCcy], spread: score[strongCcy] - score[weakCcy] });
  });
  drivers.sort((a, b) => b.spread - a.spread || (a.pair < b.pair ? -1 : 1));
  return { scores, drivers, fast: EMA_FAST, slow: EMA_SLOW, strongMin: STRONG_MIN, weakMax: WEAK_MAX, timeframes: ['H1', 'M5'] };
}
const TF = {
  M15: { ms: M15_MS, lookbackDays: 10, show: 260 },
  H1:  { ms: H1_MS,  lookbackDays: 45, show: 320 },
  H4:  { ms: H4_MS,  lookbackDays: 90, show: 220 },  // derived from H1 over this many days
};

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
const parseMs = (v, dflt) => { if (v == null || v === '') return dflt; const t = /^\d+$/.test('' + v) ? parseInt(v, 10) : Date.parse(v); return isNaN(t) ? dflt : t; };
const disp = (p) => String(p).replace('_', '/');

// Candles completed by the cutoff (a candle opening at t completes at t + interval).
const completedBy = (candles, intMs, cutoffMs) => (candles || []).filter((c) => (c.openMs + intMs) <= cutoffMs);

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET only' });
  try {
    const q = req.query || {};
    const asOfMs = Math.min(parseMs(q.asOf, Date.now()), Date.now());
    const view = (q.instrument && q.view !== 'overview') ? 'single' : (q.view || 'overview');
    const sb = getClient();

    // ---- Multi-timeframe overview table (all 28 pairs) ----------------------------------------
    if (view === 'overview') {
      const now = asOfMs;
      const m15by = await loadM15Parallel(sb, PAIRS, { fromIso: iso(now - TF.M15.lookbackDays * 86400000), toIso: iso(now) }, 8);
      const h1by = await loadH1Parallel(sb, PAIRS, { fromIso: iso(now - TF.H1.lookbackDays * 86400000), toIso: iso(now) }, 8);
      const m5by = await loadM5Parallel(sb, PAIRS, { fromIso: iso(now - M5_STRENGTH_DAYS * 86400000), toIso: iso(now) }, 8);
      const counts = { M15: { choch: 0, bos: 0 }, H1: { choch: 0, bos: 0 }, H4: { choch: 0, bos: 0 } };
      const rows = PAIRS.map((p) => {
        const m15 = completedBy(m15by[p], M15_MS, now);
        const h1 = completedBy(h1by[p], H1_MS, now);
        const h4 = completedBy(aggregateH4(h1), H4_MS, now);
        const cells = { M15: summarizeCount(m15, 'M15', counts), H1: summarizeCount(h1, 'H1', counts), H4: summarizeCount(h4, 'H4', counts) };
        return { pair: p, disp: disp(p), ...cells };
      });
      const ccyStrength = currencyStrength(h1by, m5by, now);
      return res.json({
        ok: true, version: CHOCH_VERSION, view: 'overview', asOfUtc: iso(asOfMs),
        strength: STRENGTH, counts, pairs: rows, ccyStrength, drivers: ccyStrength.drivers,
        disclaimer: 'Swing-structure CHoCH over completed candles (M15/H1 stored; H4 aggregated from H1 at fixed 4h UTC buckets), UNVALIDATED. Trend = the direction of the last decisive swing break; CHoCH = a close beyond the last opposing swing (a reversal that flips the trend); BoS = a close beyond the last swing in the trend direction (continuation). Fractal strength ' + JSON.stringify(STRENGTH) + ' bars. Currency strength = per-currency Σ of votes across its 7 pairs (−7..+7), a pair voting only when its H1 and M5 EMA' + EMA_FAST + '-vs-EMA' + EMA_SLOW + ' AGREE (mixed timeframes cast no vote); strong ≥ +' + STRONG_MIN + ', weak ≤ ' + WEAK_MAX + '; a driver pair is one strong currency vs one weak. No orders.',
      });
    }

    // ---- Single pair: candles + swings + CHoCH/BoS events + active levels ----------------------
    const inst = PAIRS.includes(q.instrument) ? q.instrument : 'EUR_USD';
    const tf = TF[q.tf] ? q.tf : 'H1';
    const cfg = TF[tf];
    const fromIso = iso(asOfMs - cfg.lookbackDays * 86400000), toIso = iso(asOfMs);
    let candles;
    if (tf === 'H4') {
      const h1 = await loadTf(sb, inst, 'H1', { fromIso, toIso });
      candles = completedBy(aggregateH4(h1), H4_MS, asOfMs);
    } else {
      const native = await loadTf(sb, inst, tf === 'M15' ? 'M15' : 'H1', { fromIso, toIso });
      candles = completedBy(native, cfg.ms, asOfMs);
    }
    const r = structure(candles, { strength: STRENGTH[tf], tfMs: cfg.ms });
    const n = candles.length, start = Math.max(0, n - cfg.show);
    const sec = (ms) => Math.round(ms / 1000);
    const vis = candles.slice(start).map((c) => ({ t: sec(c.openMs), o: c.open, h: c.high, l: c.low, c: c.close }));
    const swings = r.swings.filter((s) => s.idx >= start).map((s) => ({ t: sec(candles[s.idx].openMs), type: s.type, price: s.price }));
    const events = r.events.filter((e) => e.barIdx >= start).map((e) => ({
      t: sec(candles[e.barIdx].openMs), type: e.type, dir: e.dir, price: e.price, level: e.level, levelT: sec(e.levelMs),
    }));
    const levels = {
      high: r.lastHigh ? { price: r.lastHigh.price, t: sec(r.lastHigh.ms), broken: !!r.lastHigh.broken } : null,
      low: r.lastLow ? { price: r.lastLow.price, t: sec(r.lastLow.ms), broken: !!r.lastLow.broken } : null,
    };
    const lastEvent = r.events.length ? r.events[r.events.length - 1] : null;
    return res.json({
      ok: true, version: CHOCH_VERSION, view: 'single', instrument: inst, disp: disp(inst), tf,
      asOfUtc: iso(asOfMs), strength: STRENGTH[tf], trend: r.trend,
      meta: { resolution: tf, aggregatedFromH1: tf === 'H4', bars: n, shown: vis.length, precision: /_JPY$/.test(inst) ? 3 : 5, pip: /_JPY$/.test(inst) ? 0.01 : 0.0001 },
      candles: vis, swings, events, levels,
      lastBroken: lastEvent ? { price: lastEvent.level, t: sec(lastEvent.levelMs), type: lastEvent.type, dir: lastEvent.dir } : null,
      disclaimer: 'Swing-structure CHoCH/BoS on completed ' + tf + (tf === 'H4' ? ' bars (aggregated from H1)' : ' candles') + ', UNVALIDATED. Orange lines = the current unbroken swing high/low (structure); ▲/▼ markers = CHoCH (reversal) and BoS (continuation) breaks on their closing candle. No orders.',
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: String((e && e.message) || e) });
  }
};

// summarize + fold the event counts into the shared tally in one pass.
function summarizeCount(candles, tf, counts) {
  const r = structure(candles, { strength: STRENGTH[tf], tfMs: TF[tf].ms });
  r.events.forEach((e) => { if (e.type === 'CHoCH') counts[tf].choch++; else counts[tf].bos++; });
  const lc = latestChoch(r.events);
  let lb = null; for (let i = r.events.length - 1; i >= 0; i--) { if (r.events[i].type === 'BoS') { lb = r.events[i]; break; } }
  return {
    trend: r.trend,
    choch: lc ? { dir: lc.dir, price: lc.price, ms: lc.ms, level: lc.level } : null,
    bos: lb ? { dir: lb.dir, price: lb.price, ms: lb.ms } : null,
    bars: candles.length,
  };
}

module.exports.maxDuration = 120;
