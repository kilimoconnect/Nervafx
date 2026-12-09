'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { runBlocks } = require('../../research/flow/blocks');
const { eventSpeeds, currencySpeed, pairSpeedScore, attachPairSpeed, median } = require('../../research/flow/speed');

const H = 3600000;        // one hour in ms
const S = 0.15;           // step (pp), matching the brief's worked example

// Build a runBlocks result from [value, hoursFromStart] points. obs[0] is the anchor seed (value 0).
function flow(points, opts) {
  const obs = points.map(([v, h]) => ({ value: v, ms: Math.round(h * H) }));
  return runBlocks(obs, Object.assign({ anchor: 0, step: S, precision: 6 }, opts || {}));
}
// A stream of up-continuations: the opening break at hour 1, then continuations whose DURATIONS (hours)
// are given. Returns the flow. Value after k confirmed up bricks = k*S.
function upStream(durationsH) {
  const pts = [[0, 0], [S, 1]];           // seed + opening up (confirms brick 1 at hour 1)
  let h = 1, lvl = 1;
  for (const d of durationsH) { h += d; lvl += 1; pts.push([lvl * S, h]); }
  return flow(pts);
}

test('single-brick continuation speed = step / durationHours (10h vs 1h → 10×)', () => {
  // opening up @1h, then a 10h continuation, then a 1h continuation.
  const f = upStream([10, 1]);
  const sp = eventSpeeds(f, { step: S });
  assert.strictEqual(sp.length, 3);
  assert.strictEqual(sp[0].kind, 'opening');
  assert.strictEqual(sp[0].available, false, 'opening block has no prior confirmation → unavailable');
  assert.strictEqual(sp[0].speedPpPerHour, null);
  // 10-hour continuation
  assert.strictEqual(sp[1].kind, 'continuation');
  assert.strictEqual(sp[1].distUnits, 1);
  assert.ok(Math.abs(sp[1].distPp - 0.15) < 1e-9);
  assert.ok(Math.abs(sp[1].speedPpPerHour - 0.015) < 1e-9, '0.15 / 10h = 0.015 pp/h');
  // 1-hour continuation
  assert.ok(Math.abs(sp[2].speedPpPerHour - 0.15) < 1e-9, '0.15 / 1h = 0.15 pp/h');
  assert.ok(Math.abs(sp[2].speedPpPerHour / sp[1].speedPpPerHour - 10) < 1e-9, 'latest is 10× the previous');
});

test('reversal covers 2×S; multi-brick jump shares one observation (one duration, full distance)', () => {
  // up to brick 2 (value 0.30), then a single obs at 0.00 → DOWN reversal (2×S), 3h later.
  const rev = flow([[0, 0], [S, 1], [2 * S, 2], [0, 5]]);
  const rs = eventSpeeds(rev, { step: S });
  const last = rs[rs.length - 1];
  assert.strictEqual(last.kind, 'reversal');
  assert.strictEqual(last.distUnits, 2, 'reversal threshold distance = 2 units');
  assert.ok(Math.abs(last.distPp - 0.30) < 1e-9);
  assert.ok(Math.abs(last.speedPpPerHour - 0.30 / 3) < 1e-9, '2×S over 3h');

  // up to brick 1 (0.15), then ONE obs at 0.60 (4 units) → three up continuations in one multi event.
  const jump = flow([[0, 0], [S, 1], [4 * S, 3]]);
  const ev = jump.events[jump.events.length - 1];
  assert.strictEqual(ev.levels.length, 3, 'three bodies confirmed by one observation');
  assert.strictEqual(ev.eventKind, 'multi');
  assert.strictEqual(ev.distUnits, 3, 'full crossed distance = 3 units');
  const js = eventSpeeds(jump, { step: S });
  const jl = js[js.length - 1];
  assert.strictEqual(jl.kind, 'multi');
  assert.ok(Math.abs(jl.speedPpPerHour - (3 * S) / 2) < 1e-9, '3×S over one 2h interval, counted once');
});

test('relativeSpeed = latest speed ÷ median of previous comparable same-type events', () => {
  // five 10h continuations (median 0.015 pp/h), then a 1h continuation (0.15 pp/h) → 10× typical.
  const f = upStream([10, 10, 10, 10, 10, 1]);
  const s = currencySpeed(f, { step: S, cutoffMs: f.lastMs, minPrior: 5, baselineN: 10 });
  assert.strictEqual(s.latestKind, 'continuation');
  assert.strictEqual(s.baselineCount, 5, 'five prior continuations in the baseline');
  assert.ok(Math.abs(s.baselineMedian - 0.015) < 1e-9);
  assert.ok(Math.abs(s.confirmedRelative - 10) < 1e-9, 'latest 0.15 / median 0.015 = 10× typical');
  assert.strictEqual(s.insufficientHistory, false);
  assert.strictEqual(s.rankable, true);
});

test('insufficient baseline history → not rankable, reason insufficient-history', () => {
  const f = upStream([10, 1]);            // only one prior continuation
  const s = currencySpeed(f, { step: S, cutoffMs: f.lastMs, minPrior: 5, baselineN: 10 });
  assert.strictEqual(s.baselineCount, 1);
  assert.strictEqual(s.insufficientHistory, true);
  assert.strictEqual(s.rankable, false);
  assert.strictEqual(s.reason, 'insufficient-history');
});

test('a fast event followed by a long stall → effective relative speed collapses below confirmed', () => {
  const f = upStream([10, 10, 10, 10, 10, 1]);   // latest = a fast 1h continuation
  const confirmMs = f.lastMs;
  // Cutoff 20 hours after that confirmation with nothing new confirmed (a stalled forming brick).
  const s = currencySpeed(f, { step: S, cutoffMs: confirmMs + 20 * H, minPrior: 5 });
  assert.ok(s.confirmedRelative > 5, 'confirmed speed still records the fast brick');
  assert.ok(s.effectiveRelative < s.confirmedRelative, 'effective speed is penalised by the elapsed stall');
  // effectiveDuration = max(1h, 20h) = 20h → effectiveSpeed = 0.15/20, relative = that / 0.015 = 0.5
  assert.ok(Math.abs(s.effectiveRelative - 0.5) < 1e-9);
});

test('closure/missing-data span is flagged but RANKED on closure-adjusted trading time', () => {
  // opening @1h, five 10h continuations, then a continuation whose interval contains a 48h (weekend) gap.
  const base = [[0, 0], [S, 1]];
  let h = 1, lvl = 1;
  for (let k = 0; k < 5; k++) { h += 10; lvl += 1; base.push([lvl * S, h]); }
  // Final continuation: a mid-interval 48h jump in observation time (weekend-like) before it confirms.
  const preGap = [lvl * S + S * 0.4, h + 48];    // a non-confirming observation 48h later (still forming)
  lvl += 1; const confirm = [lvl * S, h + 48 + 1];
  const f = flow(base.concat([preGap, confirm]));
  // Threshold set above the 10h brick spacing of this sparse synthetic stream: in the real index each
  // brick carries dense M15 samples (maxStep ~15min), so only a genuine weekend gap exceeds 22.5min. Here
  // the 10h baseline bricks stay un-flagged and only the 48h gap counts as a closure.
  const CGAP = 20 * H;
  const sp = eventSpeeds(f, { step: S, closureGapMs: CGAP });
  const last = sp[sp.length - 1];
  assert.strictEqual(sp[1].spanClosure, false, 'a clean 10h baseline brick is not a closure');
  assert.strictEqual(last.spanClosure, true, '48h inter-obs gap flags the interval');
  assert.strictEqual(last.available, true, 'speed is still computed (not silently dropped)');
  assert.strictEqual(last.rankable, true, 'a closure-spanning event is now rankable (weekend-adjusted)');
  // Wall-clock interval ≈ 49h; the single 48h closure gap is stripped down to one normal step (CGAP),
  // leaving ≈ 21h of TRADING time. Speed is measured over the active time, not the 49h.
  assert.ok(Math.abs(last.durationMs - 49 * H) < 1e-6, 'wall-clock duration ~49h');
  assert.ok(Math.abs(last.activeDurationMs - (49 * H - (48 * H - CGAP))) < 1e-6, 'active duration strips the weekend');
  assert.ok(Math.abs(last.speedPpPerHour - S / (last.activeDurationMs / H)) < 1e-12, 'speed uses the active duration');
  assert.ok(last.speedPpPerHour > S / (last.durationMs / H), 'adjusted speed exceeds the raw clock-time speed');
  const s = currencySpeed(f, { step: S, cutoffMs: f.lastMs, closureGapMs: CGAP, minPrior: 5 });
  assert.strictEqual(s.rankable, true, 'currency enters the ranking');
  assert.strictEqual(s.reason, null);
  assert.strictEqual(s.spanClosure, true, 'the ⚑ closure flag is preserved for disclosure');
  assert.ok(s.effectiveRelative != null && isFinite(s.effectiveRelative), 'a finite relative speed is produced');
});

test('cutoff drives the forming-brick age (replay excludes future state)', () => {
  const f = upStream([10, 1]);
  const atConfirm = currencySpeed(f, { step: S, cutoffMs: f.lastMs, minPrior: 1 });
  const laterCut = currencySpeed(f, { step: S, cutoffMs: f.lastMs + 5 * H, minPrior: 1 });
  assert.strictEqual(atConfirm.ageMs, 0);
  assert.strictEqual(laterCut.ageMs, 5 * H);
  assert.ok(laterCut.effectiveRelative < atConfirm.effectiveRelative, 'a later cutoff ages the brick');
});

test('pair speed score = the slower of the two legs; a stalled leg caps a fast partner', () => {
  // BUY currency: fast and fresh (latest 1h continuation, cutoff at confirmation).
  const buy = upStream([10, 10, 10, 10, 10, 1]);
  const buyS = currencySpeed(buy, { step: S, cutoffMs: buy.lastMs, minPrior: 5 });
  // SELL currency: same history but stalled 20h since its last confirmation → low effective speed.
  const sell = upStream([10, 10, 10, 10, 10, 1]);
  const sellS = currencySpeed(sell, { step: S, cutoffMs: sell.lastMs + 20 * H, minPrior: 5 });
  assert.ok(buyS.effectiveRelative > sellS.effectiveRelative);
  const score = pairSpeedScore(buyS, sellS);
  assert.ok(Math.abs(score - sellS.effectiveRelative) < 1e-12, 'score follows the slower (stalled) leg');

  // attachPairSpeed splits rankable vs unranked and never mutates the gap fields.
  const rows = [{ pair: 'EUR_USD', strong: 'EUR', weak: 'USD', leanUp: true, dir: 'up', gap: 42, gapDelta: 3, bos: null }];
  const speedByCcy = { EUR: buyS, USD: sellS };
  const { rankedRel, unranked, rows: aug } = attachPairSpeed(rows, speedByCcy);
  assert.strictEqual(rankedRel.length, 1);
  assert.strictEqual(unranked.length, 0);
  assert.strictEqual(aug[0].gap, 42, 'gap preserved unchanged');
  assert.ok(Math.abs(aug[0].pairSpeedScore - sellS.effectiveRelative) < 1e-12);
});

test('a pair with ONE unmeasurable leg is ranked by its measured leg (not demoted to unranked)', () => {
  const buy = upStream([10, 10, 10, 10, 10, 1]);
  const buyS = currencySpeed(buy, { step: S, cutoffMs: buy.lastMs, minPrior: 5 });
  const thin = upStream([10, 1]);                           // too little history → not rankable
  const thinS = currencySpeed(thin, { step: S, cutoffMs: thin.lastMs, minPrior: 5 });
  assert.ok(buyS.rankable && !thinS.rankable, 'buy is measurable, the thin leg is not');
  const rows = [{ pair: 'EUR_USD', strong: 'EUR', weak: 'USD', leanUp: true, dir: 'up', gap: 10, bos: null }];
  const { rankedRel, unranked, rows: aug } = attachPairSpeed(rows, { EUR: buyS, USD: thinS });
  // One leg has a speed → the pair is now RANKED by that leg, rather than dropped into the unranked group.
  assert.strictEqual(rankedRel.length, 1, 'ranked by the one measurable leg');
  assert.strictEqual(unranked.length, 0);
  assert.strictEqual(aug[0].speedRankable, true);
  assert.ok(Math.abs(aug[0].pairSpeedScore - buyS.effectiveRelative) < 1e-12, 'score = the measured (buy) leg');
});

test('a pair with NEITHER leg measurable stays in the unranked group', () => {
  const thinA = upStream([10, 1]);                          // too little history → not rankable
  const thinAS = currencySpeed(thinA, { step: S, cutoffMs: thinA.lastMs, minPrior: 5 });
  const thinB = upStream([10, 1]);
  const thinBS = currencySpeed(thinB, { step: S, cutoffMs: thinB.lastMs, minPrior: 5 });
  assert.ok(!thinAS.rankable && !thinBS.rankable, 'neither leg is measurable');
  const rows = [{ pair: 'EUR_USD', strong: 'EUR', weak: 'USD', leanUp: true, dir: 'up', gap: 10, bos: null }];
  const { rankedRel, unranked } = attachPairSpeed(rows, { EUR: thinAS, USD: thinBS });
  assert.strictEqual(rankedRel.length, 0);
  assert.strictEqual(unranked.length, 1);
  assert.strictEqual(unranked[0].speedRankable, false);
  assert.strictEqual(unranked[0].pairSpeedScore, null);
});

test('rankedRel orders by pair relative speed score (slower leg), then mean, then gap', () => {
  // P: both legs fast-for-themselves (min 5×). Q: a slower min (2×). P should rank ahead of Q.
  const fast = upStream([10, 10, 10, 10, 10, 2]);                 // effectiveRelative 5×
  const fastS = currencySpeed(fast, { step: S, cutoffMs: fast.lastMs, minPrior: 5 });
  const mid = upStream([1, 1, 1, 1, 1, 0.5]);                     // effectiveRelative 2×
  const midS = currencySpeed(mid, { step: S, cutoffMs: mid.lastMs, minPrior: 5 });
  const X = upStream([10, 10, 10, 10, 10, 0.15]);                 // very fast common partner (high ×)
  const Xs = currencySpeed(X, { step: S, cutoffMs: X.lastMs, minPrior: 5 });
  const rows = [
    { pair: 'Q_X', strong: 'Q', weak: 'X', leanUp: true, dir: 'up', gap: 5, bos: null },
    { pair: 'P_X', strong: 'P', weak: 'X', leanUp: true, dir: 'up', gap: 5, bos: null },
  ];
  const { rankedRel } = attachPairSpeed(rows, { P: fastS, Q: midS, X: Xs });
  assert.strictEqual(rankedRel[0].pair, 'P_X', 'the pair whose slower leg is faster-for-itself ranks first');
  assert.ok(rankedRel[0].pairSpeedScore > rankedRel[1].pairSpeedScore);
});

test('favourable 6h movement lifts the ranking; a move against the setup gives no lift', () => {
  // Four currencies with IDENTICAL fast speed → equal pair speed score for every pair below.
  const mk = () => currencySpeed(upStream([10, 10, 10, 10, 10, 2]), { step: S, cutoffMs: upStream([10, 10, 10, 10, 10, 2]).lastMs, minPrior: 5 });
  const A = mk(), B = mk(), C = mk(), D = mk(), E = mk(), F = mk();
  const speedByCcy = { A, B, C, D, E, F };
  const rows = [
    { pair: 'A_B', strong: 'A', weak: 'B', leanUp: true, dir: 'up', gap: 5, bos: null },   // LONG, moves up (with)
    { pair: 'C_D', strong: 'C', weak: 'D', leanUp: true, dir: 'up', gap: 5, bos: null },   // LONG, stuck
    { pair: 'E_F', strong: 'E', weak: 'F', leanUp: true, dir: 'up', gap: 5, bos: null },   // LONG, moves down (against)
  ];
  const moveByPair = {
    A_B: { pct: 0.5 },     // +0.5% with the LONG setup → boost 0.5 → combined = score × 1.5
    C_D: { pct: 0.0 },     // no move → combined = score × 1
    E_F: { pct: -0.8 },    // price fell on a LONG setup → against → no lift
  };
  const { rankedRel, rows: aug } = attachPairSpeed(rows, speedByCcy, moveByPair);
  const base = aug.find((r) => r.pair === 'C_D').pairSpeedScore;
  // The favourable mover ranks first; the against-mover is NOT lifted (equal to the stuck one, tie-broken by pair).
  assert.strictEqual(rankedRel[0].pair, 'A_B', 'favourable 6h move ranks the pair first');
  const ab = aug.find((r) => r.pair === 'A_B');
  assert.ok(Math.abs(ab.combinedScore - base * 1.5) < 1e-9, 'combined = speed × (1 + favourable move %)');
  assert.strictEqual(ab.moveAlignedPct, 0.5);
  const ef = aug.find((r) => r.pair === 'E_F');
  assert.strictEqual(ef.moveAlignedPct, -0.8, 'alignment is leanUp ? pct : -pct');
  assert.ok(Math.abs(ef.combinedScore - base) < 1e-9, 'a move against the setup gives no lift (not a penalty)');
  // A SHORT setup: price FALLING is favourable, so the sign flips.
  const shortRows = [{ pair: 'A_B', strong: 'A', weak: 'B', leanUp: false, dir: 'down', gap: 5, bos: null }];
  const shortAug = attachPairSpeed(shortRows, speedByCcy, { A_B: { pct: -0.4 } }).rows[0];
  assert.ok(Math.abs(shortAug.moveAlignedPct - 0.4) < 1e-12, 'SHORT + price down → aligned positive');
  assert.ok(Math.abs(shortAug.combinedScore - base * 1.4) < 1e-9);
  // The boost is clamped so a glitch move cannot run away.
  const cap = attachPairSpeed([{ pair: 'A_B', strong: 'A', weak: 'B', leanUp: true, dir: 'up', gap: 5, bos: null }], speedByCcy, { A_B: { pct: 99 } }).rows[0];
  assert.ok(Math.abs(cap.combinedScore - base * (1 + 2.0)) < 1e-9, 'favourable-move boost capped at CAP');
});

test('median helper handles odd/even and ignores non-finite', () => {
  assert.strictEqual(median([3, 1, 2]), 2);
  assert.strictEqual(median([4, 1, 2, 3]), 2.5);
  assert.strictEqual(median([1, NaN, 3]), 2);
  assert.strictEqual(median([]), null);
});
