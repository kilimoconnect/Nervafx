'use strict';

/**
 * Shared pair-ranking + alert-trigger logic for the Inverted Flow compare view.
 *
 * Single source of truth for which pairs have an active "opposing-currency" setup and its signed gap,
 * and for the alert set (an H4, or H4+H1, BoS in the lean direction — never H1 alone — AND both legs'
 * effective RELATIVE confirmation speed ≥ 1.0× their own norm). Both the frontend renderer and the
 * email-alert cron consume the rows produced here, so the logic lives in one place.
 *
 * DIRECTION comes from each currency's CURRENT confirmed Renko brick (continuous — no daily reset):
 * green/up = buy, red/down = sell. A pair has an active SETUP only while its two currencies' confirmed
 * bricks point OPPOSITE ways; the lean favours the green currency over the red. A setup begins at the
 * first synchronized observation where that lean became active and holds (across midnight/weekends)
 * until the currencies stop opposing or the lean flips directly. Pairs are ranked by the SIGNED GAP
 * since the setup began — the relative LOG return of the two continuous currency indices:
 *
 *     Gap = 10000 × [ ln(G_now / G_start) − ln(R_now / R_start) ]            [log basis points]
 *
 * G = the continuous index level of the currency whose confirmed Renko is UP (bought); R = the one
 * whose Renko is DOWN (sold); both legs use the SAME setup-start and current snapshots. The gap starts
 * at 0; positive = the bought currency has outperformed the sold one since setup start. Using the LOG
 * RATIO of index LEVELS makes the gap invariant to each index's scale and to the display baseline — a
 * daily chart reset cannot move it. (Each currency's pp series is 100·(level/baseline − 1) against ONE
 * window baseline, so 1 + pp/100 = level/baseline and the baseline cancels in the ratio: the gap is
 * computed directly from pp without needing the raw levels.) Gap sign and size affect ranking only.
 * No orders, no signal — relative-movement research only.
 */

const { PAIRS } = require('../comparison/config');

// --- Gap, in LOG BASIS POINTS. The signed relative log return of the two index legs since setup start.
// Computed from each currency's single-baseline pp series: ln(level_to/level_from) = ln(1+pp_to/100) −
// ln(1+pp_from/100) (the common baseline cancels). gBps(green_pp, red_pp, from, to).
const BPS = 10000;
function gapBps(gPp, rPp, from, to) {
  const gLn = Math.log(1 + gPp[to] / 100) - Math.log(1 + gPp[from] / 100);
  const rLn = Math.log(1 + rPp[to] / 100) - Math.log(1 + rPp[from] / 100);
  return BPS * (gLn - rLn);
}

// A pair is only listed / alertable once its setup has gained real ground: signed gap strictly above
// this many LOG BPS since the setup began. Keeps the table and the alert focused on movers.
const GAP_MIN_BPS = 20;

// Minimum gap for a setup to be SHOWN in the ranking and to be ELIGIBLE to alert: the gap since the
// setup formed must exceed this many LOG BPS. Excludes freshly-formed setups whose gap is still ~0 (the
// lean has not gained any ground yet) as well as negative-gap setups — so a brand-new opposing brick
// with a BoS but no gained ground does not fire. Both the 8-Index Compare list and the alert use it.
const GAP_FLOOR_BPS = 0.1;

// IMPROVEMENT / DETERIORATION — the gap's own recent momentum. `gapDelta` = how much the signed gap
// has WIDENED over the trailing IMPROVE_WINDOW_MS (default 1h), in LOG BPS. Because the gap is a
// per-snapshot value, its change over a window equals the change in the relative log return over that
// window, so it is independent of when the setup began. Positive = the lean is GAINING ground
// (improving); negative = LOSING ground (deteriorating). A setup alerts on improvement when gapDelta
// reaches IMPROVE_ALERT_MIN_BPS, so a fast-widening setup is flagged even before a BoS confirms.
const IMPROVE_WINDOW_MS = 60 * 60 * 1000;   // 1h trailing window for the momentum measure
const IMPROVE_ALERT_MIN_BPS = 15;           // gap must widen ≥ this many log bps over the window to trigger

// Build a per-observation CONFIRMED-direction array aligned to `observations` from the Renko `events`.
// dir[i] = direction of the last brick confirmed at or before observations[i].ms ('up'|'down'|null).
// A confirming observation carries its own new direction from that index onward (no look-ahead).
// `dir0` (optional) seeds the direction carried BEFORE the first event — used when `events` are only
// the NEW bricks of a resumed/windowed run, so the lead-in bars inherit the prior confirmed direction
// instead of reading null. Omitted = null (the original behaviour).
function dirSeries(observations, events, dir0) {
  const n = (observations || []).length;
  const dir = new Array(n).fill(null);
  const ev = events || [];
  let ei = 0, cur = dir0 || null;
  for (let i = 0; i < n; i++) {
    const t = observations[i].ms;
    while (ei < ev.length && ev[ei].ms <= t) {
      const lv = ev[ei].levels || [];
      if (lv.length) cur = lv[lv.length - 1].dir;   // net direction after this (possibly multi-level) event
      ei++;
    }
    dir[i] = cur;
  }
  return dir;
}

// Rank pairs by the signed gap since each active setup began.
//   series: { CCY: { ms:[...], pp:[...], dir:[...] } }  — all index-aligned to the SAME synchronized
//           timeline (same ms sequence), pp in percentage points, dir the confirmed brick direction.
//   structures: { PAIR: 'up'|'down'|'mixed' }  M5 EMA20/EMA50 candle structure.
//   bos: { PAIR: {h1:'up'|'down'|null, h4:'up'|'down'|null} }  break of structure per timeframe — H1
//        (prior-2) and/or H4 (prior-2, aggregated from H1), kept separate so a badge/alert names which.
//        (Legacy shapes {up,down} and a scalar direction are still accepted.)
//   formingDirs: { CCY: 'up'|'down'|null }  each currency's CURRENT forming-brick direction (which way
//        the in-progress brick is heading from the last confirmed close). When supplied, a pair only
//        qualifies if BOTH currencies' forming brick is the SAME colour as their closed brick — the
//        green (bought) currency must still be forming UP and the red (sold) currency still forming
//        DOWN. This drops setups where a currency has already started pulling back. Omitted = no gate.
// Returns rows [{ pair, strong, weak, leanUp, dir, gap, gapDelta, setupStartMs, struct, bos }] for
// pairs with an ACTIVE setup at the cutoff (last index), sorted by gap desc then pair name
// (deterministic). gapDelta = the gap's change over the trailing IMPROVE_WINDOW_MS (improving if > 0).
function rankedSetups(series, structures, bos, formingDirs) {
  structures = structures || {};
  bos = bos || {};
  series = series || {};
  const rows = [];
  PAIRS.forEach((pair) => {
    const pq = pair.split('_'), b = pq[0], q = pq[1];
    const sb = series[b], sq = series[q];
    if (!sb || !sq || !sb.dir || !sq.dir) return;
    const N = Math.min(sb.dir.length, sq.dir.length);
    if (N < 2) return;
    // Walk the shared timeline, tracking the CURRENT setup. A setup starts when the lean (which green,
    // which red) first becomes active, and is kept while that same lean holds; it ends when the two
    // currencies stop opposing, and a direct flip starts a new setup at that observation.
    let lean = null, startIdx = -1;
    for (let i = 0; i < N; i++) {
      const db = sb.dir[i], dq = sq.dir[i];
      const opposite = !!db && !!dq && db !== dq;
      if (!opposite) { lean = null; startIdx = -1; continue; }
      const curLean = (db === 'up') ? 'up' : 'down';   // base brick green → buy the pair (up)
      if (lean !== curLean) { lean = curLean; startIdx = i; }
    }
    if (lean == null || startIdx < 0) return;           // no active setup at the cutoff
    const last = N - 1;
    const baseUp = (lean === 'up');
    const green = baseUp ? b : q, red = baseUp ? q : b;
    // Forming-brick gate: the in-progress brick of each currency must match its last closed brick —
    // the green (bought) currency still forming UP and the red (sold) currency still forming DOWN.
    // A currency that has begun pulling back (forming the opposite colour) disqualifies the pair.
    if (formingDirs) {
      if (formingDirs[green] !== 'up' || formingDirs[red] !== 'down') return;
    }
    const gs = series[green], rs = series[red];
    const gap = gapBps(gs.pp, rs.pp, startIdx, last);   // log-bps relative return since setup start
    // Momentum: compare the gap now with the gap ~IMPROVE_WINDOW_MS ago (clamped to the setup start, so
    // a young setup's momentum is its whole gain so far). ms-based lookback so weekend/session gaps
    // don't distort the "last hour".
    const msArr = gs.ms || sb.ms;
    let earlierIdx = last;
    if (msArr && msArr.length) {
      const target = msArr[last] - IMPROVE_WINDOW_MS;
      while (earlierIdx > startIdx && msArr[earlierIdx - 1] >= target) earlierIdx--;
    } else {
      earlierIdx = Math.max(startIdx, last - 4);
    }
    const gapEarlier = gapBps(gs.pp, rs.pp, startIdx, earlierIdx);
    const gapDelta = gap - gapEarlier;
    rows.push({
      pair, strong: green, weak: red, leanUp: baseUp, dir: lean,
      gap, gapDelta, setupStartMs: sb.ms[startIdx],
      struct: structures[pair] || null, bos: bos[pair] || null,
    });
  });
  rows.sort((a, b) => (b.gap - a.gap) || (a.pair < b.pair ? -1 : a.pair > b.pair ? 1 : 0));
  return rows;
}

// Market-participation series: at every point on the shared synchronized timeline, over all pairs
// whose opposing-currency setup is active AND whose gap is above `gapMin` (the same pairs the compare
// list shows), the SUM of the (optionally BoS-boosted) signed gap, the COUNT of such pairs, and the
// number with a trend-direction BoS. Participation rises with more pairs, deeper gaps, and — when a
// per-bar BoS map is supplied — a BoS in the lean direction, which multiplies that pair's gap by
// `bosBoost` (default 2). So a confirmed break of structure lifts participation.
//   series: { CCY: { ms:[...], pp:[...], dir:[...], formDir:[...] } }  index-aligned (same ms grid).
//   opts.bosByBar: { PAIR: [ {h1,h4}|null, ... ] }  per-timeline-bar BoS direction (optional).
//   opts.bosBoost: multiplier applied to a pair's gap on a lean-direction BoS bar (default 2).
//   opts.requireForming: when true, a pair only counts at a bar where BOTH currencies' FORMING brick
//        matches their closed brick (green forming up, red forming down) — the same gate the 8-Index
//        Compare list uses. Needs series[ccy].formDir. Off by default (back-compatible).
//   opts.requireBos: when true, a pair contributes ONLY when it has a trend-direction BoS at that bar
//        (no BoS → no contribution to the sum); the ×bosBoost weight is NOT applied (every counted pair
//        is a BoS pair, so a uniform boost would be meaningless). Off by default (back-compatible).
//   opts.dailyByBar: { PAIR: [ 'up'|'down'|null, ... ] }  per-timeline-bar DAILY-BoS direction (optional).
//   opts.requireDaily: when true, a pair contributes ONLY at a bar where its daily-BoS direction matches
//        the lean (the 8-Index Compare daily-BoS gate, applied historically). Needs dailyByBar. Off by
//        default (back-compatible).
//   opts.collectPairs: when true, each returned point also carries `pairs`: the contributing pairs at
//        that bar, gap-desc, as [{ pair, leanUp, gap, bos }] — so the UI can list them on hover.
// Returns one point per snapshot: [{ ms, sum, count, bos, score (, pairs) }] (score = sum ÷ count, avg).
function participationSeries(series, gapMin, opts) {
  series = series || {};
  gapMin = (gapMin == null) ? GAP_MIN_BPS : gapMin;
  opts = opts || {};
  const bosByBar = opts.bosByBar || null;
  const bosBoost = (opts.bosBoost != null) ? opts.bosBoost : 2;
  const requireForming = !!opts.requireForming;
  const requireBos = !!opts.requireBos;
  const dailyByBar = opts.dailyByBar || null;
  const requireDaily = !!opts.requireDaily;
  const collectPairs = !!opts.collectPairs;
  // Canonical timeline = the longest available currency's ms (all share the synchronized grid).
  let ms = null;
  Object.keys(series).forEach((c) => { const s = series[c]; if (s && s.ms && (!ms || s.ms.length > ms.length)) ms = s.ms; });
  if (!ms || ms.length < 2) return [];
  const N = ms.length;
  const sum = new Array(N).fill(0), count = new Array(N).fill(0), bos = new Array(N).fill(0);
  const pairsAt = collectPairs ? Array.from({ length: N }, () => []) : null;
  PAIRS.forEach((pair) => {
    const pq = pair.split('_'), b = pq[0], q = pq[1];
    const sb = series[b], sq = series[q];
    if (!sb || !sq || !sb.dir || !sq.dir) return;
    const n = Math.min(sb.dir.length, sq.dir.length, N);
    const pairBos = bosByBar ? bosByBar[pair] : null;
    const pairDaily = dailyByBar ? dailyByBar[pair] : null;
    let lean = null, startIdx = -1;
    for (let i = 0; i < n; i++) {
      const db = sb.dir[i], dq = sq.dir[i];
      const opposite = !!db && !!dq && db !== dq;
      if (!opposite) { lean = null; startIdx = -1; continue; }
      const curLean = (db === 'up') ? 'up' : 'down';
      if (lean !== curLean) { lean = curLean; startIdx = i; }
      const baseUp = (lean === 'up');
      const gs = baseUp ? sb : sq, rs = baseUp ? sq : sb;
      // Forming gate (same concept as the 8-Index Compare list): the green currency must still be
      // forming up and the red currency still forming down at this bar, else the pair does not count.
      if (requireForming && !(gs.formDir && rs.formDir && gs.formDir[i] === 'up' && rs.formDir[i] === 'down')) continue;
      // Daily-BoS gate (the 8-Index Compare listing gate, applied per bar): a recent trend-direction daily
      // BoS must be in effect, else the pair does not count at this bar.
      if (requireDaily && !(pairDaily && pairDaily[i] === curLean)) continue;
      const gap = gapBps(gs.pp, rs.pp, startIdx, i);   // log-bps relative return since setup start
      if (gap > gapMin) {
        const bb = pairBos ? pairBos[i] : null;
        // BoS requires H4 (H4 alone, or H4+H1) — an H1-only break does not count.
        const hasB = !!(bb && bb.h4 === curLean);
        // requireBos: no trend-direction BoS → this pair adds NOTHING to participation at this bar.
        if (!(requireBos && !hasB)) {
          let w = 1;
          if (hasB) { if (!requireBos) w = bosBoost; bos[i] += 1; }
          sum[i] += gap * w; count[i] += 1;
          if (collectPairs) pairsAt[i].push({ pair, leanUp: (curLean === 'up'), gap, bos: hasB });
        }
      }
    }
  });
  return ms.map((m, i) => {
    const o = { ms: m, sum: sum[i], count: count[i], bos: bos[i], score: count[i] ? sum[i] / count[i] : 0 };
    if (collectPairs) o.pairs = pairsAt[i].slice().sort((a, b) => b.gap - a.gap);
    return o;
  });
}

// Market-MOVEMENT participation: the metric that empirically best explains (and best anticipates)
// how much the FX market is actually moving. On 90 days of real M15 data it beat every gap/breadth
// alternative — concurrent r≈0.69, next-hour-forward r≈0.49 (ρ≈0.56), vs ~0.08–0.13 for sum/avg gap.
//
//   velocity(i) = Σ over the 8 currencies of | pp_i − pp_(i−1) |   (total currency movement this bar)
//   part(i)     = mean of velocity over the last `winBars` bars    (a 1-hour trailing mean, winBars=4)
//
// Velocity is skipped across a session/weekend gap (ms step > `maxGapMs`), so a Monday-open jump is
// not counted as intraday movement. Returns one point per timeline snapshot: [{ ms, velocity, part }].
function movementSeries(series, winBars, maxGapMs) {
  series = series || {};
  winBars = winBars || 4;
  maxGapMs = maxGapMs || 1800000;   // ~2× M15 — a larger step is a closed-market gap, not a bar
  let ms = null;
  Object.keys(series).forEach((c) => { const s = series[c]; if (s && s.ms && (!ms || s.ms.length > ms.length)) ms = s.ms; });
  if (!ms || ms.length < 2) return [];
  const N = ms.length;
  const ccys = Object.keys(series).filter((c) => series[c] && series[c].pp && series[c].pp.length >= N);
  const vel = new Array(N).fill(null);
  for (let i = 1; i < N; i++) {
    if (ms[i] - ms[i - 1] > maxGapMs) continue;   // gap/weekend reopen → not intraday movement
    let s = 0; ccys.forEach((c) => { s += Math.abs(series[c].pp[i] - series[c].pp[i - 1]); });
    vel[i] = s;
  }
  const out = new Array(N);
  for (let i = 0; i < N; i++) {
    let s = 0, m = 0;
    for (let k = 0; k < winBars && i - k >= 0; k++) { const v = vel[i - k]; if (v != null) { s += v; m++; } }
    out[i] = { ms: ms[i], velocity: (vel[i] == null ? 0 : vel[i]), part: (m ? s / m : 0) };
  }
  return out;
}

// Per-currency contribution to the current participation value: each currency's mean | Δpp | over the
// last `winBars` bars (gap-aware). They sum to the latest `part`, so this explains the headline number.
function movementByCurrency(series, winBars, maxGapMs) {
  series = series || {};
  winBars = winBars || 4;
  maxGapMs = maxGapMs || 1800000;
  let ms = null;
  Object.keys(series).forEach((c) => { const s = series[c]; if (s && s.ms && (!ms || s.ms.length > ms.length)) ms = s.ms; });
  if (!ms || ms.length < 2) return [];
  const N = ms.length;
  return Object.keys(series).filter((c) => series[c] && series[c].pp && series[c].pp.length >= N).map((c) => {
    const pp = series[c].pp; let s = 0, m = 0;
    for (let k = 0; k < winBars && N - 1 - k >= 1; k++) { const i = N - 1 - k; if (ms[i] - ms[i - 1] <= maxGapMs) { s += Math.abs(pp[i] - pp[i - 1]); m++; } }
    return { currency: c, move: m ? s / m : 0 };
  }).sort((a, b) => b.move - a.move);
}

// Candle structure agrees with the brick lean.
function isAligned(r) {
  return (r.struct === 'up' || r.struct === 'down') && ((r.struct === 'up') === r.leanUp);
}

// The timeframes whose BoS counts in the lean direction. H4 is REQUIRED: a BoS is either H4 alone
// (['H4']) or H4 together with H1 (['H4','H1']) — H1 on its own never qualifies. So an H1-only break
// (H4 not broken, or broken the other way) yields []. `r.bos` is normally {h1,h4}; legacy {up,down}
// and a scalar direction map to ['BoS'] (timeframe unknown, treated as satisfying the H4 requirement).
function bosSources(r) {
  const want = r.leanUp ? 'up' : 'down';
  const b = r.bos, out = [];
  if (!b) return out;
  if (typeof b === 'string') { if (b === want) out.push('BoS'); return out; }
  if ('h1' in b || 'h4' in b) {
    if (b.h4 === want) { out.push('H4'); if (b.h1 === want) out.push('H1'); }   // H1 only rides along with H4
    return out;
  }
  if (b[want]) out.push('BoS');   // legacy {up,down} — timeframe unknown
  return out;
}

// A break of structure fired in the lean direction. H4 is required — H4 alone, or H4+H1 together;
// an H1-only break does not count. Both timeframes together is still one qualifying BoS, not two.
function hasBos(r) {
  return bosSources(r).length > 0;
}

// A setup is IMPROVING when its gap has widened by at least `minBps` log bps over the momentum window —
// the lean is actively gaining ground (vs merely being ahead). `minBps` defaults to IMPROVE_ALERT_MIN_BPS.
function isImproving(r, minBps) {
  const m = (minBps == null) ? IMPROVE_ALERT_MIN_BPS : minBps;
  return !!r && r.gapDelta != null && r.gapDelta >= m;
}

// Minimum effective RELATIVE confirmation speed (×typical) each leg must reach for a pair to alert. 1.0 =
// at or above that currency's own median comparable-event speed. Both legs must clear it — equivalently
// the pair speed score (min of the two) ≥ this. Speed is an observed feature; performance is unvalidated.
const ALERT_MIN_RELATIVE = 1.0;

// A pair's confirmation speed qualifies for an alert when BOTH supporting legs are moving at least as
// fast as their own norm — i.e. the pair RELATIVE speed score (the slower leg) ≥ `minRel`. Needs the
// speed-augmented row (from attachPairSpeed): `speedRankable` + `pairSpeedScore` (both legs have a valid
// effective relative speed). A leg without a complete speed measurement can never qualify (conservative).
function speedQualifies(r, minRel) {
  const m = (minRel == null) ? ALERT_MIN_RELATIVE : minRel;
  return !!r && r.speedRankable === true && r.pairSpeedScore != null && isFinite(r.pairSpeedScore) && r.pairSpeedScore >= m;
}

// The DAILY break-of-structure gate (same gate as the 8-Index Compare list): the pair's most recent daily
// BoS, within the last 7 EAT daily candles, must be in the trend direction (up for a buy, down for a sell)
// — a day that CLOSED above the previous day's high (buy) or below its low (sell). attachPairSpeed attaches
// `dailyBosQualifies`; a row without it (never set, e.g. an un-augmented fallback row) does NOT qualify.
function dailyBosQualifies(r) {
  return !!r && r.dailyBosQualifies === true;
}

// The small per-pair ENTRY Renko gate (same gate as the 8-Index Compare list): the pair's finer M5 entry
// Renko must have its latest confirmed brick colour agreeing with the lean (LONG→up, SHORT→down).
// attachPairSpeed attaches `entryAligned`; a row without it (un-augmented) does NOT qualify.
function entryQualifies(r) {
  return !!r && r.entryAligned === true;
}

// The alert trigger set: a pair alerts when it is ON THE 8-INDEX COMPARE LIST (active opposing setup with a
// recent trend-direction DAILY BoS — the list gate) AND has a trend-direction intraday BoS on the H4 (H4
// alone, or H4+H1 — never H1 alone). Confirmation SPEED no longer gates — it is reported for context only
// (the "relative speed" badge); likewise the gap. `rows` must be the SPEED-AUGMENTED rows (attachPairSpeed
// output) so each carries pairSpeedScore / buySpeed / sellSpeed / dailyBos(Qualifies). ONE row per pair;
// `sources` names the intraday BoS timeframes, `daily` the daily BoS direction, `relative` the pair speed
// score (slower leg), `buyRel`/`sellRel` the per-leg speeds. Ordered by relative speed desc (unranked last),
// then gap desc, then pair name (deterministic).
//   opts.minRelative  (legacy) if set, re-applies a speed floor; unset = no speed gate.
// Returns [{ pair, direction, strong, weak, gap, gapDelta, sources, hasBos, daily, dailyBarsAgo, h1Break, weekBreak, relative, buyRel, sellRel }].
function alertable(rows, opts) {
  opts = opts || {};
  const minRel = (opts.minRelative != null) ? opts.minRelative : null;   // null = speed does NOT gate
  return (rows || [])
    .filter((r) => hasBos(r) && dailyBosQualifies(r) && entryQualifies(r) && (minRel == null || speedQualifies(r, minRel)))
    .map((r) => ({
      pair: r.pair, direction: r.dir, strong: r.strong, weak: r.weak, gap: r.gap,
      gapDelta: (r.gapDelta != null ? r.gapDelta : null),
      sources: bosSources(r), hasBos: true,
      daily: (r.dailyBos && r.dailyBos.dir) ? r.dailyBos.dir : null,
      dailyBarsAgo: (r.dailyBos && r.dailyBos.barsAgo != null) ? r.dailyBos.barsAgo : null,
      // Badge only (no gate): has TODAY's forming daily candle broken the PREVIOUS weekday's high/low on
      // an H1 close? { up, down } (or null). Rendered in the email as an "H1 > PDH" / "H1 < PDL" pill.
      h1Break: r.h1DayBreak || null,
      // Badge only (no gate): has THIS EAT week broken the PREVIOUS week's high/low on an H4 close?
      // { up, down } (or null). Rendered in the email as an "H4 > PWH" / "H4 < PWL" pill.
      weekBreak: r.weekBreak || null,
      // Small entry Renko: its latest confirmed brick direction (always aligned here, since it's gated on).
      entryDir: r.entryDir || null, entryStep: (r.entryStep != null ? r.entryStep : null),
      // ⭐ Aligned: both currencies agree in direction AND evolution sign (buy up & pp>0, sell down & pp<0).
      aligned: r.aligned === true,
      buyPp: (r.buyPp != null ? r.buyPp : null), sellPp: (r.sellPp != null ? r.sellPp : null),
      // Composite 12h M15 rank score (movement × buyer/seller × structure × smooth) — the SAME order the
      // 8-Index Compare table uses. Drives the email row order too.
      flowScore: (r.flowScore != null ? r.flowScore : 0),
      flowParts: r.flowParts || null,
      relative: r.pairSpeedScore,
      buyRel: (r.buySpeed && r.buySpeed.effectiveRelative != null) ? r.buySpeed.effectiveRelative : null,
      sellRel: (r.sellSpeed && r.sellSpeed.effectiveRelative != null) ? r.sellSpeed.effectiveRelative : null,
    }))
    // Order by the composite 12h M15 score (desc), then structure, movement, gap, pair — the same order as
    // the 8-Index Compare table so the email mirrors the list.
    .sort((a, b) => (b.flowScore - a.flowScore)
      || (((b.flowParts && b.flowParts.structure) || 0) - ((a.flowParts && a.flowParts.structure) || 0))
      || (((b.flowParts && b.flowParts.movement) || 0) - ((a.flowParts && a.flowParts.movement) || 0))
      || (b.gap - a.gap) || (a.pair < b.pair ? -1 : a.pair > b.pair ? 1 : 0));
}

module.exports = { dirSeries, rankedSetups, participationSeries, movementSeries, movementByCurrency, isAligned, hasBos, bosSources, isImproving, speedQualifies, dailyBosQualifies, entryQualifies, alertable, gapBps, GAP_MIN_BPS, GAP_FLOOR_BPS, IMPROVE_WINDOW_MS, IMPROVE_ALERT_MIN_BPS, ALERT_MIN_RELATIVE };
