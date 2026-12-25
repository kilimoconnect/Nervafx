'use strict';

/**
 * NervaFX Inverted Flow — tracked-pair PERFORMANCE (pure, deterministic).
 *
 * The 8-Index Compare list / email flag a pair when it "qualifies for the alert": an active opposing
 * setup + a recent trend-direction DAILY BoS + a trend-direction H4 BoS + an aligned small M5 ENTRY
 * Renko (and a positive gap). This view tracks each such pair FROM the moment it first qualified in its
 * current lean episode UNTIL the lean (the big per-currency Renko direction for the pair) flips, and
 * reports how the pair's own price has moved in the trade direction since that first trigger.
 *
 * It is CALCULATION-based, not email-history based: everything is derived from the per-bar series at the
 * selected cutoff, so moving the date selector into the past reproduces exactly the pairs that were being
 * tracked then. For each pair:
 *   - the lean episode = the current contiguous run where the two currencies' confirmed bricks oppose the
 *     same way (identical to the setup logic in rankedSetups); its start is the setup/gap baseline.
 *   - the TRIGGER = the FIRST bar in that episode where the full gate holds: daily BoS == lean, H4 BoS ==
 *     lean, entry brick == lean, both forming bricks aligned, and gap-since-start > the floor.
 *   - PERFORMANCE = the pair's close move from the trigger bar to the cutoff, signed by the lean (positive
 *     = favourable), in pips and %. Removed once the lean flips (a new episode has no carried trigger).
 *
 * Research only — a record of how flagged setups travelled, not an order, fill or profitability claim.
 */

const { gapBps, GAP_FLOOR_BPS } = require('./ranking');

const DAY_MS = 86400000;
// Day-of-week for a local day index (days since the Unix epoch in the given tz). 1970-01-01 was a
// Thursday, so dow 0=Sunday … 6=Saturday = ((dayIndex % 7) + 4) mod 7.
function _isWeekendDay(dayIndex) { const dow = ((((dayIndex % 7) + 7) % 7) + 4) % 7; return dow === 0 || dow === 6; }
/**
 * Elapsed time between two instants EXCLUDING Saturday and Sunday (in the given tz — EAT here). The FX
 * market is shut over the weekend, so a setup opened Friday and read Monday should show ~0 weekend time,
 * not two extra days. Walks midnight-aligned local-day segments and sums only the weekday ones.
 */
function businessDurationMs(fromMs, toMs, tz) {
  tz = tz || 0;
  if (!(toMs > fromMs)) return 0;
  let total = 0, t = fromMs;
  while (t < toMs) {
    const dayIndex = Math.floor((t + tz) / DAY_MS);
    const nextMidnight = (dayIndex + 1) * DAY_MS - tz;
    const segEnd = Math.min(nextMidnight, toMs);
    if (!_isWeekendDay(dayIndex)) total += (segEnd - t);
    t = segEnd;
  }
  return total;
}

/**
 * Current lean EPISODE for a pair at the last bar, with HOLD-THROUGH-BRIEF-DIPS hysteresis. Walks the two
 * currencies' confirmed-direction series and returns the contiguous opposing run in force at the cutoff:
 * the opposition may lapse (go neutral or briefly counter-flip) for up to `flipTolMs` of TRADING time
 * (weekends excluded) without ending the episode — only a SUSTAINED break resets it. flipTolMs=0 = strict
 * (any lapse ends it, the original behaviour). Returns { lean:'up'|'down'|null, startIdx, lastLeanIdx, n };
 * lean=null (startIdx<0) means no active opposing setup at the cutoff. Used for BOTH the performance list
 * MEMBERSHIP and its TRIGGER, so a pair no longer blinks out of the list during the very dip the trigger
 * bridges (the two were inconsistent before: membership was instantaneous, the trigger hysteretic).
 */
function currentLeanEpisode(sbDir, sqDir, ms, flipTolMs, tz) {
  const n = Math.min((sbDir || []).length, (sqDir || []).length, (ms || []).length);
  const tol = flipTolMs || 0;
  let lean = null, startIdx = -1, lastLeanIdx = -1;
  for (let i = 0; i < n; i++) {
    const db = sbDir[i], dq = sqDir[i];
    const opposite = !!db && !!dq && db !== dq;
    const cur = opposite ? ((db === 'up') ? 'up' : 'down') : null;
    if (cur && cur === lean) { lastLeanIdx = i; continue; }               // continuing the current lean
    if (lean != null && lastLeanIdx >= 0 && businessDurationMs(ms[lastLeanIdx], ms[i], tz) <= tol) continue;  // brief lapse — bridge
    if (cur) { lean = cur; startIdx = i; lastLeanIdx = i; }               // genuine new episode
    else { lean = null; startIdx = -1; lastLeanIdx = -1; }               // sustained break → no setup
  }
  return { lean, startIdx, lastLeanIdx, n };
}

/**
 * Current lean EPISODE for a pair from the PAIR'S OWN colour — a single per-bar direction series that is the
 * Renko on the pair's relative index (base ÷ quote, per-pair calibrated step). Same HOLD-THROUGH-BRIEF-DIPS
 * hysteresis as currentLeanEpisode, but the lean is the PAIR'S direction, so a single constituent currency
 * wobbling (which can break the two-currency opposition) no longer resets the setup — only the pair's own
 * colour flipping, sustained beyond `flipTolMs` of TRADING time, does. leanDir[i] = 'up'|'down'|null (null =
 * no confirmed brick yet). Returns { lean:'up'|'down'|null, startIdx, lastLeanIdx, n }.
 */
function currentPairLeanEpisode(leanDir, ms, flipTolMs, tz) {
  const n = Math.min((leanDir || []).length, (ms || []).length);
  const tol = flipTolMs || 0;
  let lean = null, startIdx = -1, lastLeanIdx = -1;
  for (let i = 0; i < n; i++) {
    const cur = (leanDir[i] === 'up' || leanDir[i] === 'down') ? leanDir[i] : null;
    if (cur && cur === lean) { lastLeanIdx = i; continue; }                // continuing the current lean
    if (lean != null && lastLeanIdx >= 0 && businessDurationMs(ms[lastLeanIdx], ms[i], tz) <= tol) continue;  // brief opposite/neutral lapse — bridge
    if (cur) { lean = cur; startIdx = i; lastLeanIdx = i; }                // genuine new episode (sustained)
    else { lean = null; startIdx = -1; lastLeanIdx = -1; }                 // sustained break → no setup
  }
  return { lean, startIdx, lastLeanIdx, n };
}

/**
 * opts:
 *   series      { CCY: { ms:[], pp:[], dir:[], formDir:[] } } — index-aligned to one synchronized grid
 *   pairs       array of pair ids to consider (e.g. the pairs with an active setup at the cutoff)
 *   bosByBar    { PAIR: [ {h1,h4}|null, ... ] }   per-bar intraday BoS direction
 *   dailyByBar  { PAIR: [ 'up'|'down'|null, ... ] } per-bar daily BoS direction
 *   entryByBar  { PAIR: [ 'up'|'down'|null, ... ] } per-bar small-entry-Renko brick direction
 *   priceAt     function(pair, ms) -> close price at/just before ms, or null
 *   pricePath   function(pair, fromMs, toMs) -> ordered array of the pair's own closes in [fromMs,toMs]
 *               (for the trend-cleanliness / efficiency factor); optional
 *   pipOf       function(pair) -> pip size
 *   gapFloor    minimum gap (log bps) for the trigger (defaults to GAP_FLOOR_BPS)
 *   windowMs    RANKING WINDOW: measure velocity + cleanliness over the trailing windowMs ending at the
 *               cutoff (e.g. 12h), capped at the episode start; 0 = the whole since-trigger span. The
 *               shown trade move (favPips/favPct) is always since the trigger regardless.
 *   flipToleranceMs  HOLD-THROUGH-BRIEF-DIPS: the opposition may lapse (go neutral, or briefly flip)
 *                    for up to this much TRADING time (weekends excluded) without ending the lean
 *                    episode — only a SUSTAINED break resets it. 0 (default) = strict (any lapse ends
 *                    the episode, the original behaviour). A single counter-brick that re-reverses is
 *                    bridged; a multi-day index reversal still correctly starts a new episode.
 * Returns rows [{ pair, dir, leanUp, strong, weak, triggerMs, triggerIdx, entryPrice, nowPrice,
 *   favPips, favPct, gap, durationMs, rawVelPct, normVel, typHourlyPct, accelPctPerHr, status,
 *   efficiency, qualityScore, overallNormVel, combinedScore, renkoStepPct, renkoUp, renkoDn, netBricks,
 *   curRun, windowMovePct, windowHours }]. When renkoWindowMs>0 rows are ranked by netBricks (net in-trend
 *   Renko bricks over the trailing window, per-pair-calibrated step) desc, ties by curRun then combinedScore;
 *   otherwise by combinedScore (signed geometric mean of overallNormVel × qualityScore). rawVelPct/normVel/
 *   efficiency/qualityScore are measured over windowMs when set; windowMovePct/windowHours describe it.
 */
function trackPerformance(opts) {
  opts = opts || {};
  const series = opts.series || {};
  const pairs = opts.pairs || [];
  const bosByBar = opts.bosByBar || {};
  const dailyByBar = opts.dailyByBar || {};
  const entryByBar = opts.entryByBar || {};
  const priceAt = opts.priceAt || (() => null);
  const pipOf = opts.pipOf || (() => 0.0001);
  const gapFloor = (opts.gapFloor != null) ? opts.gapFloor : GAP_FLOOR_BPS;
  const tz = opts.tzOffsetMs || 0;   // local tz (EAT) for the weekend-excluded duration
  const minDurationMs = opts.minDurationMs || 0;   // hide setups younger than this (weekend-excluded)
  const flipTolMs = opts.flipToleranceMs || 0;     // hold through brief opposition lapses (trading time)
  // TIME-ADJUSTED MOMENTUM: rank by how fast a pair moves in the trade direction RELATIVE to its own
  // normal movement, not by accumulated pips. hourlyVolPct(pair) = that pair's typical |hourly %| move
  // (avg absolute H1 return over a trailing window) — the volatility baseline that stops naturally
  // volatile pairs from always topping the list. accelHours = the window (each side) for acceleration.
  const hourlyVolPct = (typeof opts.hourlyVolPct === 'function') ? opts.hourlyVolPct : null;
  const accelHours = opts.accelHours || 3;
  // TREND CLEANLINESS: pricePath(pair, fromMs, toMs) -> ordered array of the pair's own closes in the
  // window. Efficiency = |net move| ÷ total path travelled (0..1): ~1 = a straight one-direction move,
  // near 0 = lots of back-and-forth for little net progress. Lets the rank reward CLEAN strong moves.
  const pricePath = (typeof opts.pricePath === 'function') ? opts.pricePath : null;
  // MFE PRICE PATH: ordered H1 COMPLETED closes in [fromMs, toMs] for the maximum-favourable-excursion
  // (peak pips) — measured on H1 closed prices, not the finer/noisier M15 path. Falls back to pricePath.
  const mfePricePath = (typeof opts.mfePricePath === 'function') ? opts.mfePricePath : null;
  // RANKING WINDOW: measure the ranking factors (velocity + cleanliness) over a TRAILING window of this
  // many ms ending at the cutoff (e.g. 12h), capped at the episode start so a young setup never reaches
  // before its lean began. 0 (default) = the whole since-trigger span (the original behaviour). This makes
  // every pair comparable over the same recent horizon instead of its own variable since-trigger age.
  const windowMs = opts.windowMs || 0;
  // RENKO RANKING: when renkoWindowMs>0, the PRIMARY rank is net in-trend Renko bricks over the pair's own
  // closes in a trailing window, with the brick step calibrated per-pair from its own recent movement
  // (renkoStepMult × mean |per-bar % move| in the window). 0 (default) = Renko off → rank by combinedScore.
  const renkoWindowMs = opts.renkoWindowMs || 0;
  const renkoStepMult = opts.renkoStepMult || 3;
  // PAIR-COLOUR LEAN: { PAIR: ['up'|'down'|null, ...] } — the pair's own relative-index Renko direction per
  // bar. When present for a pair, the lean episode (trigger/elapsed/max) is driven by the PAIR'S colour
  // flipping, not by the two constituent currency indices opposing. Absent → fall back to currency opposition.
  const leanByBar = opts.leanByBar || {};

  // Canonical timeline (longest currency ms — all share the grid).
  let ms = null;
  Object.keys(series).forEach((c) => { const s = series[c]; if (s && s.ms && (!ms || s.ms.length > ms.length)) ms = s.ms; });
  if (!ms || ms.length < 2) return [];
  const N = ms.length, last = N - 1;

  const out = [];
  pairs.forEach((pair) => {
    const pq = pair.split('_'), b = pq[0], q = pq[1];
    const sb = series[b], sq = series[q];
    if (!sb || !sq || !sb.dir || !sq.dir) return;
    const n = Math.min(sb.dir.length, sq.dir.length, N);
    if (n < 2) return;
    // Current lean episode (hold-through-brief-dips). SAME walk the API uses to decide list membership,
    // so a pair that is bridging a brief counter-brick is both kept in the list AND tracked here. The lean
    // is driven by the PAIR'S OWN colour when leanByBar is supplied (a single constituent currency wobble no
    // longer resets the setup), else by the two currencies' opposition (back-compat / calibration fallback).
    const ld = leanByBar[pair];
    const ep = ld ? currentPairLeanEpisode(ld, ms, flipTolMs, tz) : currentLeanEpisode(sb.dir, sq.dir, ms, flipTolMs, tz);
    if (ep.lean == null || ep.startIdx < 0) return;   // no active setup at the cutoff → not tracked
    const L = ep.lean, L0 = ep.startIdx, baseUp = (L === 'up');
    const green = baseUp ? b : q, red = baseUp ? q : b;
    const gs = series[green], rs = series[red];
    const pb = bosByBar[pair] || null, pd = dailyByBar[pair] || null, pe = entryByBar[pair] || null;
    // First bar in [L0, last] where the FULL gate holds.
    let trig = -1;
    for (let i = L0; i <= last && i < n; i++) {
      const dailyOK = !!pd && pd[i] === L;
      if (!dailyOK) continue;
      const bb = pb ? pb[i] : null;
      const h4OK = !!(bb && bb.h4 === L);     // H4 required (H1 only rides along) — never H1 alone
      if (!h4OK) continue;
      const entryOK = !!pe && pe[i] === L;    // small entry Renko aligned with the lean
      if (!entryOK) continue;
      const formOK = (gs.formDir && rs.formDir) ? (gs.formDir[i] === 'up' && rs.formDir[i] === 'down') : true;
      if (!formOK) continue;
      const gapi = gapBps(gs.pp, rs.pp, L0, i);
      if (!(gapi > gapFloor)) continue;
      trig = i; break;
    }
    if (trig < 0) return;   // never triggered in this episode → not shown
    const triggerMs = ms[trig];
    const entryPrice = priceAt(pair, triggerMs), nowPrice = priceAt(pair, ms[last]);
    if (entryPrice == null || nowPrice == null || !isFinite(entryPrice) || !isFinite(nowPrice) || entryPrice === 0) return;
    const raw = nowPrice - entryPrice;
    const fav = baseUp ? raw : -raw;           // positive = favourable to the trade direction
    const pip = pipOf(pair) || 0.0001;
    const favPips = fav / pip;
    const favPct = (fav / entryPrice) * 100;
    // MAXIMUM FAVOURABLE EXCURSION (MFE): the PEAK favourable pips reached at any H1 COMPLETED close from
    // the trigger to now (measured on H1 closed prices — not the noisier M15 path). pipsFromMax = how far
    // the current pips sit BELOW that peak (0 = at the peak). Shows whether the pair is making a NEW
    // maximum or pulling back. Falls back to the M15 pricePath only if no H1 path was provided.
    let maxFavPips = favPips, pipsFromMax = 0;
    const mfePath = mfePricePath || pricePath;
    if (mfePath) {
      const mp = mfePath(pair, triggerMs, ms[last]);
      if (mp && mp.length) {
        let mx = -Infinity;
        for (let i = 0; i < mp.length; i++) { const c = mp[i]; if (!(c > 0) || !isFinite(c)) continue; const f = (baseUp ? (c - entryPrice) : (entryPrice - c)) / pip; if (f > mx) mx = f; }
        if (isFinite(mx)) { maxFavPips = Math.max(mx, favPips); pipsFromMax = maxFavPips - favPips; }
      }
    }
    const atMax = pipsFromMax <= 0.1;   // within 0.1 pip of the peak → currently making a new maximum
    const gapNow = gapBps(gs.pp, rs.pp, L0, last);
    // H4 break-of-structure at the SELECTED time (the cutoff / last bar): its direction, and whether it
    // still agrees with the trade direction. Used to flag pairs that currently carry an H4 BoS in-lean.
    const bbNow = pb ? pb[last] : null;
    const h4Now = (bbNow && bbNow.h4) ? bbNow.h4 : null;
    const durationMs = businessDurationMs(triggerMs, ms[last], tz);   // weekend (Sat/Sun) time excluded
    if (durationMs < minDurationMs) return;   // too young — not shown yet

    // ── RANKING WINDOW ────────────────────────────────────────────────────────────────────────────
    // The ranking factors (velocity + cleanliness) are measured over the TRAILING `windowMs` ending at the
    // cutoff (e.g. last 12h), capped at the episode start (never before the lean began). windowMs=0 → the
    // whole since-trigger span. The displayed TRADE result (favPips/favPct/durationMs) is always since the
    // trigger; only the ranking factors use the recent window, so a pair that moved days ago but has gone
    // quiet ranks below one that is actually moving over the last 12h.
    const measStartMs = (windowMs > 0) ? Math.max(ms[last] - windowMs, ms[L0]) : triggerMs;
    const measStartPrice = priceAt(pair, measStartMs);
    const measHours = businessDurationMs(measStartMs, ms[last], tz) / 3600000;   // trading hours in the window
    let windowMovePct = null;
    if (measStartPrice != null && isFinite(measStartPrice) && measStartPrice !== 0 && nowPrice !== 0) {
      const rawW = nowPrice - measStartPrice;
      windowMovePct = (baseUp ? rawW : -rawW) / measStartPrice * 100;   // favourable move over the window (signed)
    }
    // velocity over the measurement window, normalized by the pair's typical hourly movement
    const basisPct = (windowMs > 0) ? windowMovePct : favPct;
    const rawVelPct = (measHours > 0 && basisPct != null) ? basisPct / measHours : null;
    const typV = hourlyVolPct ? hourlyVolPct(pair) : null;               // pair's typical |hourly %| (vol baseline)
    const normVel = (rawVelPct != null && typV && typV > 0) ? rawVelPct / typV : null;  // × typical (signed; neg kept)
    // ACCELERATION = recent velocity − prior velocity, from the pair's OWN price path over two equal
    // `accelHours` windows ending at the cutoff, signed by the trade direction (positive = gaining). Fully
    // reproducible from completed prices — no stored snapshots. null when the price history is too short.
    let accelPctPerHr = null;
    const H = accelHours * 3600000;
    const pH = priceAt(pair, ms[last] - H), p2H = priceAt(pair, ms[last] - 2 * H);
    if (pH != null && p2H != null && isFinite(pH) && isFinite(p2H) && pH !== 0 && p2H !== 0 && nowPrice !== 0) {
      const vCur = ((baseUp ? (nowPrice - pH) : (pH - nowPrice)) / pH * 100) / accelHours;
      const vPrev = ((baseUp ? (pH - p2H) : (p2H - pH)) / p2H * 100) / accelHours;
      accelPctPerHr = vCur - vPrev;
    }
    // ── trend cleanliness (efficiency) over the SAME measurement window ───────────────────────────
    // Efficiency = |net move| ÷ gross path over the pair's OWN closes across the window, in [0,1]: a
    // near-straight move ≈ 1, a choppy move that retraced a lot ≈ small. Net AND gross from the SAME close
    // array so the ratio is self-consistent and bounded. null when the path is too short.
    let efficiency = null;
    if (pricePath) {
      const path = pricePath(pair, measStartMs, ms[last]);
      if (path && path.length >= 3) {
        let gross = 0;
        for (let i = 1; i < path.length; i++) {
          if (path[i - 1] > 0 && isFinite(path[i]) && isFinite(path[i - 1])) gross += Math.abs(path[i] / path[i - 1] - 1);
        }
        const net = (path[0] > 0) ? Math.abs(path[path.length - 1] / path[0] - 1) : 0;
        if (gross > 0) efficiency = Math.min(1, net / gross);
      }
    }
    // QUALITY = normalized velocity × trend cleanliness. normVel carries the sign (favourable vs against),
    // efficiency (≥0) scales it down the choppier the move — so a fast CLEAN move outranks a fast choppy one
    // of the same speed, and against-moves (negative normVel) stay negative and sort last. null if either
    // factor is unavailable (falls back to normVel ordering below).
    const qualityScore = (normVel != null && efficiency != null) ? normVel * efficiency : null;
    // ── OVERALL pace (the "old way") + COMBINED score ────────────────────────────────────────────
    // Overall normalized velocity = the WHOLE-trade pace: favourable move ÷ weekend-excluded elapsed
    // hours since the trigger ÷ the pair's typical hourly movement. Answers "how good is the whole trade,
    // time-adjusted" (independent of the recent window).
    const overallHours = durationMs / 3600000;
    const overallVelPct = overallHours > 0 ? favPct / overallHours : null;
    const overallNormVel = (overallVelPct != null && typV && typV > 0) ? overallVelPct / typV : null;
    // COMBINED = a balanced blend (signed geometric mean) of the overall pace and the recent window
    // quality (qualityScore = recent velocity × directional consistency). A pair must score on BOTH to
    // rank high: a strong trade that has stalled is pulled down, and a recent spike on a weak trade too.
    // Sign-aware — moving against (overall OR recently) makes it negative and sorts last.
    let combinedScore = null;
    if (overallNormVel != null && qualityScore != null) {
      const sgn = (overallNormVel >= 0 && qualityScore >= 0) ? 1 : -1;
      combinedScore = sgn * Math.sqrt(Math.abs(overallNormVel * qualityScore));
    }
    // ── RENKO net bricks (PRIMARY rank when renkoWindowMs>0) ──────────────────────────────────────
    // Build a Renko brick series over the pair's OWN closes across the last `renkoWindowMs` (e.g. 48h),
    // with a step calibrated to the pair's own recent movement (renkoStepMult × mean |per-bar % move| in
    // the window) so one brick is a comparable "real move" for EVERY pair. netBricks = in-trend bricks −
    // counter bricks (signed by the trade direction) = noise-filtered directional progress; curRun =
    // consecutive in-trend bricks right now (0 if the latest brick was a counter-brick, i.e. pulling back).
    let renkoStepPct = null, renkoUp = null, renkoDn = null, netBricks = null, curRun = null;
    if (renkoWindowMs > 0 && pricePath) {
      const rp = pricePath(pair, ms[last] - renkoWindowMs, ms[last]);
      if (rp && rp.length >= 5) {
        let s = 0, nn = 0;
        for (let i = 1; i < rp.length; i++) { if (rp[i - 1] > 0 && isFinite(rp[i]) && isFinite(rp[i - 1])) { s += Math.abs(rp[i] / rp[i - 1] - 1); nn++; } }
        const stepPct = nn > 0 ? (s / nn) * 100 * renkoStepMult : 0;
        if (stepPct > 0) {
          let anchor = rp[0], up = 0, dn = 0, run = 0, lastDir = 0;
          for (let i = 1; i < rp.length; i++) {
            if (!(rp[i] > 0)) continue;
            for (;;) {
              const upLvl = anchor * (1 + stepPct / 100), dnLvl = anchor * (1 - stepPct / 100);
              if (rp[i] >= upLvl) { up++; anchor = upLvl; if (lastDir === 1) run++; else { run = 1; lastDir = 1; } }
              else if (rp[i] <= dnLvl) { dn++; anchor = dnLvl; if (lastDir === -1) run++; else { run = 1; lastDir = -1; } }
              else break;
            }
          }
          const sgn = baseUp ? 1 : -1;
          renkoStepPct = stepPct; renkoUp = baseUp ? up : dn; renkoDn = baseUp ? dn : up;
          netBricks = renkoUp - renkoDn;
          curRun = (lastDir === sgn) ? run : 0;
        }
      }
    }
    // Status reflects the ranking basis (the recent window when set, else the overall trade) + acceleration.
    const perfPct = (basisPct != null) ? basisPct : favPct;
    let status;
    if (perfPct < 0) status = 'negative';
    else if (accelPctPerHr == null) status = 'positive';
    else if (accelPctPerHr >= 0) status = 'strong';
    else status = 'slowing';

    // Did the LAST completed candle (the most recent bar on the view's grid) close in the trade direction?
    // = last close vs the prior close, signed by the lean. Display-only flag used to highlight pairs that do
    // NOT carry an H4 BoS now but whose latest candle is nonetheless closing in-trend (early momentum).
    let lastCloseInTrend = null;
    if (last >= 1) {
      const prevClose = priceAt(pair, ms[last - 1]);
      if (prevClose != null && isFinite(prevClose) && prevClose !== 0 && isFinite(nowPrice)) {
        lastCloseInTrend = baseUp ? (nowPrice > prevClose) : (nowPrice < prevClose);
      }
    }

    out.push({
      pair, dir: L, leanUp: baseUp, strong: green, weak: red,
      triggerMs, triggerIdx: trig, entryPrice, nowPrice,
      favPips, favPct, maxFavPips, pipsFromMax, atMax, gap: gapNow, durationMs,
      rawVelPct, normVel, typHourlyPct: typV, accelPctPerHr, status,
      efficiency, qualityScore, overallNormVel, combinedScore,
      renkoStepPct, renkoUp, renkoDn, netBricks, curRun,
      windowMovePct, windowHours: (windowMs > 0 ? measHours : null),
      h4Now, h4NowAligned: (h4Now === L), lastCloseInTrend,
    });
  });
  // PRIMARY RANK = COMBINED score desc = a balanced blend of the OVERALL (since-trigger) pace and the
  // RECENT (window) quality, so a pair must be both a good whole-trade AND still moving cleanly now to lead.
  // Pairs missing the combined score fall back to the recent quality, then normalized velocity, then raw
  // velocity, then wider gap, then pair name. Scored rows rank above unscored. Negative (moving against,
  // overall or recently) is kept and sorts last within the scored group.
  const cmp = (a, b) => (a.pair < b.pair ? -1 : a.pair > b.pair ? 1 : 0);
  const velFallback = (a, b) => {
    const an = a.normVel == null, bn = b.normVel == null;
    if (an && bn) return ((b.rawVelPct || 0) - (a.rawVelPct || 0)) || (b.gap - a.gap) || cmp(a, b);
    if (an) return 1;
    if (bn) return -1;
    return (b.normVel - a.normVel) || ((b.rawVelPct || 0) - (a.rawVelPct || 0)) || (b.gap - a.gap) || cmp(a, b);
  };
  const qualFallback = (a, b) => {
    const aq = a.qualityScore == null, bq = b.qualityScore == null;
    if (aq && bq) return velFallback(a, b);
    if (aq) return 1;
    if (bq) return -1;
    return (b.qualityScore - a.qualityScore) || velFallback(a, b);
  };
  const combinedFallback = (a, b) => {
    const ac = a.combinedScore == null, bc = b.combinedScore == null;
    if (ac && bc) return qualFallback(a, b);
    if (ac) return 1;
    if (bc) return -1;
    return (b.combinedScore - a.combinedScore) || qualFallback(a, b);
  };
  if (renkoWindowMs > 0) {
    // PRIMARY = net in-trend Renko bricks desc (ties broken by the current in-trend run, then the combined
    // score). Rows without a Renko score (path too short) fall back to the combined-score ordering below.
    out.sort((a, b) => {
      const an = a.netBricks == null, bn = b.netBricks == null;
      if (an && bn) return combinedFallback(a, b);
      if (an) return 1;
      if (bn) return -1;
      return (b.netBricks - a.netBricks) || ((b.curRun || 0) - (a.curRun || 0)) || combinedFallback(a, b);
    });
  } else {
    out.sort(combinedFallback);
  }
  return out;
}

module.exports = { trackPerformance, businessDurationMs, currentLeanEpisode, currentPairLeanEpisode };
