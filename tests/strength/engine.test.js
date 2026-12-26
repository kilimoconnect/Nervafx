'use strict';

/**
 * Price-Only Currency Strength — acceptance tests (spec §10, 1-12). Pure/offline: no DB,
 * no clock. These prove the invariance, replay and resume guarantees the whole system rests on.
 */

const test = require('node:test');
const assert = require('node:assert');

const {
  buildSnapshots, truncate, process, currencyDeltas,
  rankCurrencies, pairScores, CURRENCIES, PAIRS, M15_MS, LEGS,
} = require('../../research/strength/engine');

// ---- helpers ---------------------------------------------------------------------------
const flat = () => { const o = {}; for (const p of PAIRS) o[p] = 1.0; return o; };
const snap = (ms, prices) => ({ ms, prices: Object.assign({}, prices) });
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

// A deterministic random-walk snapshot series (independent small nudges per pair).
function series(nSteps, stepMs, seed) {
  const r = rng(seed);
  const px = flat();
  const out = [snap(0, px)];
  let t = 0;
  for (let i = 1; i < nSteps; i++) {
    for (const p of PAIRS) px[p] *= Math.exp((r() - 0.5) * 0.012);
    t += stepMs;
    out.push(snap(t, px));
  }
  return out;
}
const idxEq = (a, b, eps = 1e-9) => { for (const c of CURRENCIES) assert.ok(Math.abs(a[c] - b[c]) <= eps, `${c}: ${a[c]} vs ${b[c]}`); };
const sumIdx = (o) => CURRENCIES.reduce((s, c) => s + o[c], 0);

// ---- 1. time-gap invariance ------------------------------------------------------------
test('1. changing the time gaps (order preserved) does not change any numerical result', () => {
  const base = series(60, M15_MS, 7);
  const A = process(base, { h: 0.1, K: 5 });
  const r = rng(99);
  let t = 0;
  const gapped = base.map((s, i) => { if (i > 0) t += M15_MS * (1 + Math.floor(r() * 200)); return snap(t, s.prices); });
  const B = process(gapped, { h: 0.1, K: 5 });
  assert.strictEqual(A.m, B.m, 'same number of events');
  assert.strictEqual(A.history.length, B.history.length);
  for (let i = 0; i < A.history.length; i++) idxEq(A.history[i].idx, B.history[i].idx);
  for (let j = 0; j < A.events.length; j++) idxEq(A.events[j].idx, B.events[j].idx);
  if (A.scoresNow) idxEq(A.scoresNow, B.scoresNow);
});

// ---- 2. unchanged-price snapshots create no event and change no score ------------------
test('2. inserting unchanged-price snapshots changes neither scores nor events', () => {
  const base = series(50, M15_MS, 13);
  const A = process(base, { h: 0.1, K: 4 });
  // Interleave a repeat of the previous snapshot's prices (new timestamp) after each step.
  const withRepeats = [];
  let t = 0;
  for (let i = 0; i < base.length; i++) {
    withRepeats.push(snap(t, base[i].prices)); t += M15_MS;
    withRepeats.push(snap(t, base[i].prices)); t += M15_MS;   // identical prices → zero return
  }
  const B = process(withRepeats, { h: 0.1, K: 4 });
  assert.strictEqual(A.m, B.m, 'same event count despite the repeats');
  idxEq(A.finalState.indices, B.finalState.indices);
  if (A.scoresNow) idxEq(A.scoresNow, B.scoresNow);
});

// ---- 3. no midnight / session reset ----------------------------------------------------
test('3. crossing midnight / a session boundary has no special effect', () => {
  const prices = series(30, M15_MS, 21).map((s) => s.prices);
  // Series A: entirely before midnight. Series B: same prices shifted to straddle 00:00 UTC.
  const midnight = Date.UTC(2026, 0, 2, 0, 0, 0);
  const A = process(prices.map((p, i) => snap(i * M15_MS, p)), { h: 0.1, K: 4 });
  const B = process(prices.map((p, i) => snap(midnight - 15 * M15_MS + i * M15_MS, p)), { h: 0.1, K: 4 });
  assert.strictEqual(A.m, B.m);
  for (let i = 0; i < A.history.length; i++) idxEq(A.history[i].idx, B.history[i].idx);
  if (A.scoresNow) idxEq(A.scoresNow, B.scoresNow);
});

// ---- 4. quote-inversion + orientation-flip equivalence ---------------------------------
test('4. inverting a pair quote and its orientation yields the identical currency return', () => {
  const prev = flat(); const now = flat();
  now['USD_CHF'] = 1.05;                         // USD strengthens vs CHF
  // USD has a +1 leg on USD_CHF. Alternative world: quote the pair inverted (CHF_USD = 1/P)
  // with the orientation sign flipped (−1). The USD contribution must be identical.
  const canonical = currencyDeltas(prev, now);
  const legAlt = {}; for (const c of CURRENCIES) legAlt[c] = LEGS[c].map((l) => ({ ...l }));
  const usdLeg = legAlt['USD'].find((l) => l.pair === 'USD_CHF');
  usdLeg.pair = 'CHF_USD'; usdLeg.sign = -1;     // inverted quote, flipped orientation
  const prevAlt = Object.assign({}, prev, { CHF_USD: 1 / prev['USD_CHF'] });
  const nowAlt = Object.assign({}, now, { CHF_USD: 1 / now['USD_CHF'] });
  const alt = currencyDeltas(prevAlt, nowAlt, legAlt);
  assert.ok(Math.abs(canonical.USD - alt.USD) < 1e-12, `${canonical.USD} vs ${alt.USD}`);
  assert.ok(canonical.USD > 0, 'USD appreciated');
});

// ---- 5. zero-sum construction ----------------------------------------------------------
test('5. index changes and strength scores sum to ~zero across the basket', () => {
  const s = series(120, M15_MS, 31);
  const R = process(s, { h: 0.08, K: 6 });
  for (const hstep of R.history) assert.ok(Math.abs(sumIdx(hstep.idx)) < 1e-9, 'indices sum to ~0');
  assert.ok(!R.warmup && R.scoresNow, 'enough events to score');
  assert.ok(Math.abs(sumIdx(R.scoresNow)) < 1e-9, 'scores sum to ~0');
});

// ---- 6. one shared reference event for all currencies ----------------------------------
test('6. every currency scores against the same single reference event', () => {
  const s = series(200, M15_MS, 41);
  const R = process(s, { h: 0.06, K: 5 });
  assert.ok(R.referenceEvent, 'scored');
  // Reconstruct scores from that one event number and confirm they equal scoresNow.
  const ref = R.events.find((e) => e.n === R.referenceEvent.n);
  assert.ok(ref, 'reference event is present');
  const now = R.history[R.history.length - 1].idx;
  for (const c of CURRENCIES) assert.ok(Math.abs((now[c] - ref.idx[c]) - R.scoresNow[c]) < 1e-12, c);
});

// ---- 7. a big jump records exactly one event (overshoot kept) --------------------------
test('7. a single price jump creates one event with the real overshoot, not fabricated steps', () => {
  const prev = flat();
  const big = Object.assign({}, prev, { USD_CHF: Math.exp(0.048) });  // ΔI_USD = (100/8)*0.048 = 0.6 pp
  const R = process([snap(0, prev), snap(M15_MS, big)], { h: 0.1, K: 50 });
  assert.strictEqual(R.events.length, 2, 'E0 + exactly one jump event');
  const ev = R.events[1];
  assert.ok(Math.abs(ev.idx.USD - 0.6) < 1e-6, `overshoot kept: ${ev.idx.USD}`);
  assert.ok(ev.idx.USD > 0.1, 'not clamped to the threshold');
});

// ---- 8. replay == processing a dataset truncated at that point -------------------------
test('8. replay at a point matches processing the dataset truncated there', () => {
  const s = series(150, M15_MS, 53);
  const full = process(s, { h: 0.07, K: 5 });
  for (const k of [10, 37, 88, 149]) {
    const trunc = process(s.slice(0, k + 1), { h: 0.07, K: 5 });
    idxEq(trunc.history[trunc.history.length - 1].idx, full.history[k].idx);
    assert.strictEqual(trunc.m, full.history[k].eventNo, `event count at k=${k}`);
  }
});

// ---- 9. appending future prices never changes past results -----------------------------
test('9. appending later snapshots does not change any previously-computed value', () => {
  const s = series(80, M15_MS, 61);
  const short = process(s.slice(0, 50), { h: 0.07, K: 4 });
  const long = process(s, { h: 0.07, K: 4 });
  for (let i = 0; i < 50; i++) idxEq(short.history[i].idx, long.history[i].idx);
  assert.strictEqual(short.history[49].eventNo, long.history[49].eventNo);
});

// ---- 10. open/close timestamp handling prevents look-ahead -----------------------------
test('10. snapshots key on CLOSE time; a still-forming candle is excluded at its open', () => {
  const t0 = Date.UTC(2026, 0, 5, 12, 0, 0), t1 = t0 + M15_MS;
  const candlesByPair = {};
  for (const p of PAIRS) candlesByPair[p] = [{ openMs: t0, close: 1.0 }, { openMs: t1, close: 1.01 }];
  const built = buildSnapshots(candlesByPair);
  assert.strictEqual(built.snapshots.length, 2);
  assert.strictEqual(built.snapshots[0].ms, t0 + M15_MS, 'keyed by close, not open');
  // At cutoff = t1 (the second candle has only just OPENED, closes at t1+15m) → it must not appear.
  const elig = truncate(built.snapshots, t1);
  assert.strictEqual(elig.length, 1, 'forming candle excluded');
  assert.strictEqual(elig[0].ms, t0 + M15_MS);
});

// ---- 11. checkpoint resume == uninterrupted run ----------------------------------------
test('11. resuming from a saved state matches a full chronological run', () => {
  const s = series(140, M15_MS, 71);
  const full = process(s, { h: 0.07, K: 3 });
  const k = 67;
  const p1 = process(s.slice(0, k), { h: 0.07, K: 3 });
  const p2 = process(s.slice(k), { h: 0.07, K: 3, resumeState: p1.finalState });
  idxEq(p2.finalState.indices, full.finalState.indices);
  assert.strictEqual(p2.m, full.m, 'same final event number');
  assert.ok(!!p2.scoresNow === !!full.scoresNow);
  if (full.scoresNow) idxEq(p2.scoresNow, full.scoresNow);
  assert.strictEqual(p2.referenceEvent.n, full.referenceEvent.n, 'same reference event');
});

// ---- 12. warm-up and missing-data states are explicit ----------------------------------
test('12. warm-up before K events, and gaps/incomplete snapshots are reported', () => {
  // Warm-up: a flat series records only E0, so m=0 < K → warmup, no scores.
  const flatSeries = []; const p = flat(); for (let i = 0; i < 10; i++) flatSeries.push(snap(i * M15_MS, p));
  const w = process(flatSeries, { h: 0.1, K: 20 });
  assert.strictEqual(w.m, 0, 'only E0');
  assert.strictEqual(w.warmup, true);
  assert.strictEqual(w.scoresNow, null, 'no shorter-depth substitute');

  // Missing data: a time gap, plus one incomplete snapshot (a pair missing at one close).
  const candlesByPair = {};
  const t0 = Date.UTC(2026, 0, 6, 0, 0, 0);
  for (const pr of PAIRS) {
    candlesByPair[pr] = [
      { openMs: t0, close: 1.0 },
      // skip t0+M15 entirely for everyone → a gap
      { openMs: t0 + 2 * M15_MS, close: 1.0 },
      { openMs: t0 + 3 * M15_MS, close: 1.0 },
    ];
  }
  // Drop one pair at the LAST close → that snapshot is incomplete and excluded.
  candlesByPair['EUR_USD'] = candlesByPair['EUR_USD'].slice(0, 2);
  const built = buildSnapshots(candlesByPair);
  assert.ok(built.gaps.length >= 1, 'a gap is reported');
  assert.ok(built.nIncomplete >= 1, 'incomplete snapshot excluded & counted');
});

// ---- bonus: ranking & pair scores are coherent -----------------------------------------
test('ranking is descending and pair score = S_base − S_quote', () => {
  const s = series(160, M15_MS, 83);
  const R = process(s, { h: 0.06, K: 5 });
  const ranked = rankCurrencies(R.scoresNow);
  for (let i = 1; i < ranked.length; i++) assert.ok(ranked[i - 1].score >= ranked[i].score);
  const ps = pairScores(R.scoresNow);
  const eurusd = ps.find((x) => x.pair === 'EUR_USD');
  assert.ok(Math.abs(eurusd.score - (R.scoresNow.EUR - R.scoresNow.USD)) < 1e-12);
});
