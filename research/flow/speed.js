'use strict';

/**
 * NervaFX Inverted Flow — confirmation-SPEED analysis (pure, deterministic, Node-testable).
 *
 * Speed is an OBSERVED FEATURE of how fast confirmed Renko bricks have been forming. Its trading
 * performance is UNVALIDATED — this is relative-movement research only, no orders, no signal.
 *
 * ── What "speed" means here ──────────────────────────────────────────────────────────────────────
 * The block engine (blocks.js) confirms bricks at discrete observation instants. One observation can
 * confirm several bodies at once (a multi-brick jump) — those share ONE timestamp, so they are ONE
 * confirmation event with ONE duration. For each event the engine records:
 *   durationMs   = this confirmation's ms − the previous confirmation's ms
 *   distUnits    = |toUnit − fromUnit| = the net threshold distance crossed, in step-units
 *                  (1×S for a continuation, 2×S for a reversal, N×S for a jump)
 *   eventKind    = 'opening' | 'continuation' | 'reversal' | 'multi'
 *   maxStepMs    = the largest gap between consecutive observations inside the interval
 *
 * Confirmation speed, in pp/hour (the index step is in pp):
 *     speed = (distUnits × step) / (durationMs / 3_600_000)
 *
 * It is labelled "confirmation speed", not "formation speed": the path BETWEEN M15 observations is
 * unknown, so this is the average rate implied by the confirming observation, not a measured tick path.
 *
 * ── Duration convention (no trading calendar) ────────────────────────────────────────────────────
 * The repo has NO continuous FX trading calendar (periods.js has named sessions only). Per the brief's
 * fallback, durations are RAW ELAPSED CLOCK TIME. An interval that spans a weekend or a missing-data
 * hole is therefore wall-clock-long and its clock-time speed UNDERSTATES the true market-open speed, so
 * such events are FLAGGED (spanClosure, when maxStepMs exceeds closureGapMs) and EXCLUDED from ranking
 * and from speed baselines — never silently removed; the confirmed speed is still shown, flagged.
 *
 * ── Relative speed ───────────────────────────────────────────────────────────────────────────────
 *   relativeSpeed = latest eligible event's speed ÷ median speed of the previous N comparable events
 * "Comparable" = the SAME event type (continuations with continuations, reversals with reversals,
 * multi-jumps with multi-jumps) at the same step and resolution; the current event is excluded from its
 * own baseline; at least `minPrior` valid prior comparable events are required (else insufficient).
 *
 * ── Time-adjusted (effective) speed ──────────────────────────────────────────────────────────────
 * A fast brick that confirmed long ago, with nothing confirmed since (a stalled forming brick), must
 * not look fast forever. For RANKING we recompute with an inflated duration:
 *   effectiveDuration = max(latestEventDuration, elapsed since the latest confirmation at the cutoff)
 *   effectiveSpeed    = latestEventThresholdDistance ÷ effectiveDuration
 *   effectiveRelative = effectiveSpeed ÷ the same prior-comparable median
 * This is a proposed RANKING HEURISTIC, not a measured speed of the still-forming brick.
 */

const HOUR_MS = 3600000;

function median(xs) {
  const a = xs.filter((x) => isFinite(x)).slice().sort((p, q) => p - q);
  if (!a.length) return null;
  const m = a.length >> 1;
  return (a.length % 2) ? a[m] : (a[m - 1] + a[m]) / 2;
}

/**
 * Per-event confirmation-speed records for a runBlocks result, aligned to flow.events (ascending).
 *   opts.step          the brick step S (pp for indices). Falls back to flow.step.
 *   opts.closureGapMs  a gap between consecutive observations larger than this marks the interval as
 *                      spanning a closed market / missing data (spanClosure). Default = no flag.
 * Each record: { seq, ms, startMs, kind, durationMs, durationHours, distUnits, distPp,
 *                speedPpPerHour|null, spanClosure, available, rankable, reason }.
 *   available = a real inter-confirmation speed exists (not the opening block, finite positive duration).
 *   rankable  = available (safe to rank / to use as a baseline sample). Closure-spanning bricks ARE
 *               rankable now: their speed is measured over closure-adjusted TRADING time, flagged ⚑.
 */
function eventSpeeds(flow, opts) {
  const o = opts || {};
  const step = (o.step != null) ? o.step : (flow && flow.step);
  const closureGapMs = (o.closureGapMs != null) ? o.closureGapMs : Infinity;
  const events = (flow && flow.events) || [];
  return events.map((ev) => {
    const kind = ev.eventKind || (ev.levels && ev.levels.length > 1 ? 'multi' : (ev.levels && ev.levels[0] && ev.levels[0].kind) || null);
    const durationMs = (ev.durationMs != null) ? ev.durationMs : (ev.ms - ev.startMs);
    const distUnits = (ev.distUnits != null) ? ev.distUnits : 0;
    const distPp = distUnits * (step || 0);
    const spanClosure = (ev.maxStepMs != null) && (ev.maxStepMs > closureGapMs);
    // Weekend / closure adjustment. A confirmation interval that straddles a market closure (one gap
    // between consecutive observations far wider than a normal step) spends most of its WALL-CLOCK time in
    // a closed market, so its clock-time speed badly understates the real pace. We strip that single
    // largest closure gap down to a normal step, leaving the TRADING TIME the brick actually took, and
    // rank on that — the spanClosure flag stays visible (⚑) so the adjustment is disclosed. Only the one
    // largest gap is removed: enough for the common single-weekend brick, and a rare multi-closure brick
    // keeps the remaining gaps, erring toward the conservative (slower) reading. For a clean intra-week
    // brick there is no excess, so activeDuration == wall-clock duration and nothing changes.
    const closureExcessMs = spanClosure ? Math.max(0, ev.maxStepMs - closureGapMs) : 0;
    let activeDurationMs = durationMs - closureExcessMs;
    if (!(activeDurationMs > 0)) activeDurationMs = durationMs;   // guard: never strip to ≤ 0
    // The opening block has no preceding confirmation, so its interval is anchor→first-break, not a
    // brick-to-brick duration: speed is unavailable. Zero/negative duration is unavailable too.
    let reason = null;
    if (kind === 'opening') reason = 'opening';
    else if (!(durationMs > 0)) reason = 'zero-duration';
    const available = reason == null;
    // Speed is measured over trading time (closure-adjusted). Closure-spanning bricks are now rankable;
    // only opening/zero-duration bricks are unavailable.
    const speedPpPerHour = available ? distPp / (activeDurationMs / HOUR_MS) : null;
    return {
      seq: ev.seq, ms: ev.ms, startMs: ev.startMs, kind,
      durationMs, durationHours: durationMs / HOUR_MS,
      activeDurationMs, activeDurationHours: activeDurationMs / HOUR_MS, closureExcessMs,
      distUnits, distPp, speedPpPerHour,
      spanClosure, available, rankable: available, reason,
    };
  });
}

/**
 * Collapse a currency's event-speed history into the ranking summary at the cutoff.
 *   flow                 a runBlocks result (its events end at/under the cutoff — no look-ahead).
 *   opts.step            brick step S (pp). Falls back to flow.step.
 *   opts.cutoffMs        the live/replay cutoff; the forming-brick age is measured to here.
 *   opts.closureGapMs    closure/missing-data gap threshold (see eventSpeeds).
 *   opts.baselineN       how many previous comparable events form the baseline (default 10).
 *   opts.minPrior        minimum valid prior comparable events required (default 5).
 * Returns a flat, display-ready summary (see the fields assembled below). `rankable` is true when a valid
 * latest confirmed speed AND a sufficient comparable baseline exist — i.e. the currency may enter the
 * speed-ranked table. A closure-spanning latest brick is still rankable (measured over closure-adjusted
 * trading time, flagged ⚑); only opening/zero-duration or a thin baseline hold it out.
 */
function currencySpeed(flow, opts) {
  const o = opts || {};
  const baselineN = o.baselineN || 10;
  const minPrior = (o.minPrior != null) ? o.minPrior : 5;
  const cutoffMs = o.cutoffMs;
  const recs = eventSpeeds(flow, o);
  const base = {
    available: false, latestKind: null, latestDurationMs: null, latestDurationHours: null,
    latestActiveDurationMs: null,
    latestDistPp: null, latestConfirmMs: null, ageMs: null,
    speedPpPerHour: null, spanClosure: false,
    baselineMedian: null, baselineCount: 0, baselineN, minPrior,
    insufficientHistory: true, confirmedRelative: null,
    effectiveSpeedPpPerHour: null, effectiveRelative: null, effectiveDurationMs: null,
    rankable: false, reason: 'no-confirmation',
  };
  if (!recs.length) return base;
  const latest = recs[recs.length - 1];
  const latestConfirmMs = latest.ms;
  const ageMs = (cutoffMs != null) ? Math.max(0, cutoffMs - latestConfirmMs) : null;
  // Prior COMPARABLE, rankable samples of the SAME event type, most recent first, capped at baselineN.
  const prior = [];
  for (let i = recs.length - 2; i >= 0 && prior.length < baselineN; i--) {
    const r = recs[i];
    if (r.rankable && r.kind === latest.kind) prior.push(r.speedPpPerHour);
  }
  const baselineMedian = median(prior);
  const baselineCount = prior.length;
  const insufficientHistory = baselineCount < minPrior;

  const out = {
    ...base,
    available: true,
    latestKind: latest.kind,
    latestDurationMs: latest.durationMs,
    latestDurationHours: latest.durationHours,
    latestActiveDurationMs: latest.activeDurationMs,
    latestDistPp: latest.distPp,
    latestConfirmMs, ageMs,
    speedPpPerHour: latest.speedPpPerHour,
    spanClosure: latest.spanClosure,
    baselineMedian, baselineCount, insufficientHistory,
  };

  // Confirmed relative speed (what actually happened on the latest event).
  if (latest.speedPpPerHour != null && baselineMedian != null && baselineMedian > 0) {
    out.confirmedRelative = latest.speedPpPerHour / baselineMedian;
  }
  // Effective (time-adjusted) speed for ranking: penalise a stalled forming brick. Uses the closure-
  // adjusted (trading-time) duration, so a weekend-spanning brick is judged on real trading hours, not on
  // the ~48h it sat through a closed market.
  if (latest.distPp != null && ageMs != null) {
    const effDurMs = Math.max(latest.activeDurationMs, ageMs);
    out.effectiveDurationMs = effDurMs;
    if (effDurMs > 0) {
      out.effectiveSpeedPpPerHour = latest.distPp / (effDurMs / HOUR_MS);
      if (baselineMedian != null && baselineMedian > 0) out.effectiveRelative = out.effectiveSpeedPpPerHour / baselineMedian;
    }
  }
  // Rankable: a valid latest speed, a sufficient same-type baseline, and a finite effective speed. A
  // closure span no longer disqualifies — it is ranked on closure-adjusted trading time and flagged ⚑.
  if (!latest.available) out.reason = latest.reason || 'no-confirmation';
  else if (insufficientHistory) out.reason = 'insufficient-history';
  else if (!(out.effectiveRelative != null && isFinite(out.effectiveRelative))) out.reason = 'no-effective-speed';
  else out.reason = null;
  out.rankable = out.reason == null;
  return out;
}

// A compact, serialisable slice of a currency summary for attaching to a pair row / card.
function speedView(s) {
  if (!s) return null;
  return {
    available: s.available, rankable: s.rankable, reason: s.reason,
    kind: s.latestKind, durationMs: s.latestDurationMs, activeDurationMs: s.latestActiveDurationMs, ageMs: s.ageMs,
    speedPpPerHour: s.speedPpPerHour, confirmedRelative: s.confirmedRelative,
    effectiveRelative: s.effectiveRelative, effectiveSpeedPpPerHour: s.effectiveSpeedPpPerHour,
    baselineCount: s.baselineCount, baselineMedian: s.baselineMedian,
    insufficientHistory: s.insufficientHistory, spanClosure: s.spanClosure,
  };
}

/**
 * Pair speed score = the SLOWER of the supporting legs that HAVE a measurable effective RELATIVE speed, so
 * one very fast currency cannot mask a measurably-slow opposite leg. "Relative" = each leg's latest confirmed
 * brick speed ÷ that currency's own median comparable-event speed (effective, i.e. stall-adjusted): which
 * pair's legs are moving unusually fast for themselves.
 *   both legs measurable → min (the slower leg, unchanged)
 *   one leg measurable   → that leg's speed (the other leg's brick has not confirmed yet, so it has no speed
 *                          to compare — the pair is ranked by the leg that does, rather than being dropped)
 *   neither measurable   → null (still unrankable)
 */
function pairScore(buyRec, sellRec, field) {
  const vals = [buyRec, sellRec]
    .filter((rec) => rec && rec.rankable && rec[field] != null && isFinite(rec[field]))
    .map((rec) => rec[field]);
  return vals.length ? Math.min(...vals) : null;
}
function pairSpeedScore(buyRec, sellRec) { return pairScore(buyRec, sellRec, 'effectiveRelative'); }

// A single pair's favourable-move boost is clamped here so a data glitch (a stray huge % move) cannot
// run away with the ranking. 2.0 = a 2-percentage-point favourable 6h move already caps the lift at ×3.
const MOVE_BOOST_CAP_PCT = 2.0;

/**
 * Augment gap-ranked setup rows (from rankedSetups) with per-leg speed, the pair RELATIVE speed score,
 * the pair's recent price MOVEMENT, and a combined ranking score; then split into the ranked and unranked
 * groups, pre-sorting the ranked group.
 *   rows        [{ pair, strong(=buy/green), weak(=sell/red), leanUp, gap, gapDelta, ... }]
 *   speedByCcy  { CCY: currencySpeed summary }
 *   moveByPair  { 'EUR_USD': { pct, lastMs, refMs, spanMs, full } }  signed net 6h price move % of the
 *               pair (close vs close 6h earlier, by actual quote direction). Optional.
 * Each row gains: buySpeed, sellSpeed (speedView slices), pairSpeedScore (min effective relative),
 *                 meanEffectiveRelative, speedRankable, move6hPct (signed), moveAlignedPct (+ = with the
 *                 setup), move6h (the raw slice), combinedScore.
 *
 * combinedScore = pairSpeedScore × (1 + clamp(max(0, favourable 6h move %), 0, CAP)). Relative speed is
 * the backbone; FAVOURABLE recent travel lifts it, so a fast pair that is also moving ranks above a
 * fast-but-stuck one. Movement AGAINST the setup gives no lift (never below the speed-only score).
 *
 * Returns { rows, rankedRel, unranked }:
 *   rankedRel — ranked group (AT LEAST one leg has a measurable speed): combinedScore ↓ → pairSpeedScore ↓
 *               → meanEffectiveRelative ↓ → gap ↓ → pair. A pair with one not-yet-confirmed leg is ranked
 *               by its measured leg (see pairScore), so a fresh setup is no longer demoted below slow pairs.
 *   unranked  — NEITHER leg has a measurable speed; gap ↓ → pair (so the group is still sensible).
 */
function attachPairSpeed(rows, speedByCcy, moveByPair, dailyBosByPair, h1BreakByPair, weekBreakByPair, entryByPair) {
  speedByCcy = speedByCcy || {};
  moveByPair = moveByPair || {};
  const dailyGateOn = dailyBosByPair != null;   // when a map is supplied, the daily-BoS gate is enforced
  dailyBosByPair = dailyBosByPair || {};
  h1BreakByPair = h1BreakByPair || {};          // BADGE ONLY (today broke prev weekday on an H1 close); no gate
  weekBreakByPair = weekBreakByPair || {};      // BADGE ONLY (this week broke prev week high/low on an H4 close); no gate
  const entryGateOn = entryByPair != null;      // when a map is supplied, the small-entry-Renko gate is enforced
  entryByPair = entryByPair || {};
  const out = (rows || []).map((r) => {
    const buyRec = speedByCcy[r.strong], sellRec = speedByCcy[r.weak];
    const relScore = pairScore(buyRec, sellRec, 'effectiveRelative');
    const speedRankable = relScore != null;   // rankable when AT LEAST one leg has a measurable speed
    // Mean over the legs that have a measurable speed (one leg → that leg's value); a tiebreaker only.
    const relLegs = [buyRec, sellRec]
      .filter((rec) => rec && rec.rankable && rec.effectiveRelative != null && isFinite(rec.effectiveRelative))
      .map((rec) => rec.effectiveRelative);
    const meanRel = relLegs.length ? relLegs.reduce((s, x) => s + x, 0) / relLegs.length : null;
    const mv = moveByPair[r.pair] || null;
    const movePct = (mv && isFinite(mv.pct)) ? mv.pct : null;                       // signed, quote direction
    const moveAlignedPct = (movePct == null) ? null : (r.leanUp ? movePct : -movePct); // + = with the setup
    let combinedScore = null;
    if (speedRankable) {
      const boost = (moveAlignedPct == null) ? 0 : Math.min(MOVE_BOOST_CAP_PCT, Math.max(0, moveAlignedPct));
      combinedScore = relScore * (1 + boost);
    }
    // Daily break-of-structure gate: the most recent daily BoS (last 7 EAT daily candles) must be in the
    // pair's trend direction — up for a buy (leanUp), down for a sell. No BoS, or a BoS the wrong way, and
    // the pair is NOT listed. When no daily-BoS map is supplied the gate is inert (qualifies = true).
    const dbos = dailyBosByPair[r.pair] || null;
    const dailyBosQualifies = !dailyGateOn || (!!dbos && dbos.dir === (r.leanUp ? 'up' : 'down'));
    // Small per-pair ENTRY Renko gate: its latest confirmed brick colour must agree with the lean
    // (LONG → up, SHORT → down). When no entry map is supplied the gate is inert (qualifies = true).
    const entry = entryByPair[r.pair] || null;
    const entryDir = entry ? entry.dir : null;
    const entryStep = entry ? entry.step : null;
    const entryAligned = !entryGateOn || (!!entry && entry.dir === (r.leanUp ? 'up' : 'down'));
    return {
      ...r,
      buySpeed: speedView(buyRec), sellSpeed: speedView(sellRec),
      pairSpeedScore: relScore,
      meanEffectiveRelative: meanRel, speedRankable,
      move6hPct: movePct, moveAlignedPct, move6h: mv, combinedScore,
      dailyBos: dbos, dailyBosQualifies,
      entryDir, entryStep, entryAligned,
      h1DayBreak: h1BreakByPair[r.pair] || null,   // badge only — does not affect ranking or the gate
      weekBreak: weekBreakByPair[r.pair] || null,  // badge only — this week vs prev-week high/low on an H4 close
    };
  });
  const byGap = (a, b) => (b.gap - a.gap) || (a.pair < b.pair ? -1 : a.pair > b.pair ? 1 : 0);
  // Both gates must pass to be listed: the daily-BoS direction gate AND the small-entry-Renko alignment.
  const gated = out.filter((r) => r.dailyBosQualifies && r.entryAligned);
  const rankedRel = gated.filter((r) => r.speedRankable).sort((a, b) =>
    (b.combinedScore - a.combinedScore) || (b.pairSpeedScore - a.pairSpeedScore)
    || (b.meanEffectiveRelative - a.meanEffectiveRelative) || byGap(a, b));
  const unranked = gated.filter((r) => !r.speedRankable).sort(byGap);
  // How many active-setup pairs each gate removed from the list (for the UI notes).
  const dailyBosHidden = dailyGateOn ? out.filter((r) => !r.dailyBosQualifies).length : 0;
  // Pairs that pass the daily gate but are dropped only because the entry Renko is not yet aligned.
  const entryHidden = entryGateOn ? out.filter((r) => r.dailyBosQualifies && !r.entryAligned).length : 0;
  return { rows: out, rankedRel, unranked, dailyBosHidden, dailyGateOn, entryHidden, entryGateOn };
}

module.exports = { eventSpeeds, currencySpeed, speedView, pairSpeedScore, attachPairSpeed, median, MOVE_BOOST_CAP_PCT };
