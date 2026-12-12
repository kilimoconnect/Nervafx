'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { dirSeries, rankedSetups, participationSeries, movementSeries, movementByCurrency, isAligned, hasBos, bosSources, isImproving, alertable, gapBps, GAP_FLOOR_BPS } = require('../../research/flow/ranking');

// A per-currency series: index-aligned ms / pp / confirmed-brick-direction arrays (what
// computeCompareData builds from each index's continuous Renko). ms are 15 min apart (M15), so the
// 1-hour improvement window spans the last 4 bars.
function series(dirArr, ppArr, ms0) {
  const base = ms0 || 1000;
  return { ms: dirArr.map((_, i) => base + i * 900000), dir: dirArr.slice(), pp: ppArr.slice() };
}
// Expected gap in LOG BPS: 10000·[ln(G_to/G_from) − ln(R_to/R_from)], from the single-baseline pp
// series (1 + pp/100 = level/baseline). Independent re-derivation of the spec formula for assertions.
function expGap(gPp, rPp, from, to) {
  return 10000 * ((Math.log(1 + gPp[to] / 100) - Math.log(1 + gPp[from] / 100)) - (Math.log(1 + rPp[to] / 100) - Math.log(1 + rPp[from] / 100)));
}
// A 6-bar series that jumps to `level` pp by bar 1 and then stays FLAT → a positive gap that is NOT
// improving (unchanged over the last hour). Lets a test isolate the BoS trigger from the improvement
// trigger (a 2-bar series' gapDelta equals its whole gap, which would read as improving).
function flat(dir, level) {
  return series([dir, dir, dir, dir, dir, dir], [0, level, level, level, level, level]);
}
const rowFor = (rows, pair) => rows.find((r) => r.pair === pair);

// A speed-augmented alert row (what attachPairSpeed produces): the fields `alertable` reads. buyRel/
// sellRel are each leg's effective relative speed; speedRankable + pairSpeedScore (min) follow from them.
function augRow(o) {
  const d = Object.assign({ pair: 'EUR_USD', dir: 'up', strong: 'EUR', weak: 'USD', gap: 30, gapDelta: 0, bos: { h1: null, h4: 'up' }, buyRel: 1.5, sellRel: 1.2, daily: 'auto', entry: 'auto' }, o || {});
  const rankable = d.buyRel != null && d.sellRel != null;
  const leanUp = d.dir === 'up';
  // Daily-BoS gate (same as the compare list). 'auto' = a daily BoS in the trend direction (qualifies);
  // pass daily:'up'/'down' for a specific direction, or daily:null for no daily BoS.
  const dailyDir = (d.daily === 'auto') ? (leanUp ? 'up' : 'down') : d.daily;
  const dailyBos = dailyDir ? { dir: dailyDir, barsAgo: 0, forming: true } : null;
  // Entry-Renko gate. 'auto' = aligned with the lean (qualifies); pass entry:'up'/'down' for a specific
  // brick direction, or entry:null for no entry brick.
  const entryDir = (d.entry === 'auto') ? (leanUp ? 'up' : 'down') : d.entry;
  return {
    pair: d.pair, dir: d.dir, leanUp, strong: d.strong, weak: d.weak,
    gap: d.gap, gapDelta: d.gapDelta, bos: d.bos,
    buySpeed: { rankable: d.buyRel != null, effectiveRelative: d.buyRel },
    sellSpeed: { rankable: d.sellRel != null, effectiveRelative: d.sellRel },
    pairSpeedScore: rankable ? Math.min(d.buyRel, d.sellRel) : null,
    speedRankable: rankable,
    dailyBos, dailyBosQualifies: !!dailyBos && dailyBos.dir === (leanUp ? 'up' : 'down'),
    entryDir: entryDir || null, entryAligned: !!entryDir && entryDir === (leanUp ? 'up' : 'down'),
  };
}

test('an active setup forms when the two bricks oppose; gap = signed pp since it began', () => {
  // EUR green (up), USD red (down) throughout → EUR_USD setup active from i=0.
  const s = {
    EUR: series(['up', 'up', 'up', 'up'], [0, 0.1, 0.2, 0.3]),
    USD: series(['down', 'down', 'down', 'down'], [0, -0.1, -0.15, -0.2]),
  };
  const rows = rankedSetups(s, {}, {});
  const r = rowFor(rows, 'EUR_USD');
  assert.ok(r, 'EUR_USD has an active setup');
  assert.strictEqual(r.leanUp, true);
  assert.strictEqual(r.strong, 'EUR');       // green = buy
  assert.strictEqual(r.weak, 'USD');         // red = sell
  assert.strictEqual(r.setupStartMs, s.EUR.ms[0]);
  // gap = 10000·[ln(1.003/1) − ln(0.998/1)] ≈ +49.975 log bps (≈ the old +0.5 pp ×100).
  assert.ok(Math.abs(r.gap - expGap(s.EUR.pp, s.USD.pp, 0, 3)) < 1e-9, 'gap = log-bps relative return');
  assert.ok(Math.abs(r.gap - 49.975) < 0.01, 'gap ≈ +49.975 log bps');
});

test('same-direction bricks produce no setup', () => {
  const s = {
    EUR: series(['up', 'up', 'up'], [0, 0.1, 0.2]),
    GBP: series(['up', 'up', 'up'], [0, 0.05, 0.1]),
  };
  assert.ok(!rowFor(rankedSetups(s, {}, {}), 'EUR_GBP'), 'EUR_GBP (both green) has no setup');
});

test('lean follows the brick when the base is red (sell the pair)', () => {
  // USD_CHF: USD red (base), CHF green (quote) → sell the pair; strong=CHF, weak=USD.
  const s = {
    USD: series(['down', 'down', 'down'], [0, -0.1, -0.2]),
    CHF: series(['up', 'up', 'up'], [0, 0.1, 0.25]),
  };
  const r = rowFor(rankedSetups(s, {}, {}), 'USD_CHF');
  assert.ok(r, 'USD_CHF active');
  assert.strictEqual(r.leanUp, false);
  assert.strictEqual(r.dir, 'down');
  assert.strictEqual(r.strong, 'CHF');
  assert.strictEqual(r.weak, 'USD');
  // gap = 10000·[ln(1.0025) − ln(0.998)] log bps (green CHF, red USD).
  assert.ok(Math.abs(r.gap - expGap(s.CHF.pp, s.USD.pp, 0, 2)) < 1e-9, 'gap = log-bps relative return');
  assert.ok(r.gap > 0, 'positive gap');
});

test('a setup survives midnight (the walk never resets on a day boundary)', () => {
  // ms straddle an EAT midnight; the setup begins before it and the gap spans it.
  const mid = Date.UTC(2026, 0, 2, 0, 0, 0);           // some UTC instant used as a "day boundary"
  const s = {
    EUR: series(['up', 'up', 'up', 'up'], [0, 0.1, 0.2, 0.4], mid - 2 * 900000),
    USD: series(['down', 'down', 'down', 'down'], [0, -0.1, -0.2, -0.3], mid - 2 * 900000),
  };
  const r = rowFor(rankedSetups(s, {}, {}), 'EUR_USD');
  assert.ok(r, 'setup still active across the boundary');
  assert.strictEqual(r.setupStartMs, s.EUR.ms[0], 'setup start held across midnight');
  assert.ok(Math.abs(r.gap - expGap(s.EUR.pp, s.USD.pp, 0, 3)) < 1e-9, 'gap spans the boundary (log bps)');
  assert.ok(r.gap > 0, 'positive across the boundary');
});

test('an ended setup that later reforms restarts the reference', () => {
  // USD loses its brick at i=2 (setup ends), reopposes at i=3 → new setup start at i=3.
  const s = {
    EUR: series(['up', 'up', 'up', 'up', 'up'], [0, 0.1, 0.2, 0.3, 0.5]),
    USD: series(['down', 'down', null, 'down', 'down'], [0, -0.1, -0.2, -0.25, -0.35]),
  };
  const r = rowFor(rankedSetups(s, {}, {}), 'EUR_USD');
  assert.ok(r, 'setup reformed');
  assert.strictEqual(r.setupStartMs, s.EUR.ms[3], 'reference restarted at reformation (i=3)');
  // gap measured from the reformation index (i=3), in log bps.
  assert.ok(Math.abs(r.gap - expGap(s.EUR.pp, s.USD.pp, 3, 4)) < 1e-9, 'gap measured from the reformation');
  assert.ok(r.gap > 0, 'positive since reformation');
});

test('a direct lean reversal starts a new setup at the flip', () => {
  // i0,i1: EUR up / USD down (lean up). i2: EUR down / USD up (opposite but flipped) → new setup, sell.
  const s = {
    EUR: series(['up', 'up', 'down'], [0, 0.1, 0.05]),
    USD: series(['down', 'down', 'up'], [0, -0.1, 0.2]),
  };
  const r = rowFor(rankedSetups(s, {}, {}), 'EUR_USD');
  assert.ok(r, 'reversed setup active');
  assert.strictEqual(r.leanUp, false, 'lean flipped to down');
  assert.strictEqual(r.setupStartMs, s.EUR.ms[2], 'new setup at the flip');
  assert.strictEqual(r.strong, 'USD');   // USD now green
  assert.strictEqual(r.weak, 'EUR');     // EUR now red
  // gap = (USD 0.2−0.2) − (EUR 0.05−0.05) = 0  (started at the flip)
  assert.ok(Math.abs(r.gap - 0) < 1e-9, 'gap = 0 at the flip observation');
});

test('a negative-gap setup still qualifies (lean lost ground)', () => {
  // opposite bricks throughout, but pp moved AGAINST the lean → gap negative, row still present.
  const s = {
    EUR: series(['up', 'up', 'up'], [0, -0.05, -0.1]),
    USD: series(['down', 'down', 'down'], [0, 0.05, 0.1]),
  };
  const r = rowFor(rankedSetups(s, {}, {}), 'EUR_USD');
  assert.ok(r, 'negative-gap setup is still listed');
  // green EUR fell and red USD rose → gap negative (log bps).
  assert.ok(Math.abs(r.gap - expGap(s.EUR.pp, s.USD.pp, 0, 2)) < 1e-9, 'gap = log-bps relative return');
  assert.ok(r.gap < 0, 'gap is negative');
});

test('forming-brick gate: a pair qualifies only when BOTH currencies form the same colour as their close', () => {
  // EUR up / USD down → active up-lean setup (buy EUR_USD), gap 0.6.
  const s = {
    EUR: series(['up', 'up'], [0, 0.3]),
    USD: series(['down', 'down'], [0, -0.3]),
  };
  // Both forming the same way as their closed brick → qualifies.
  assert.ok(rowFor(rankedSetups(s, {}, {}, { EUR: 'up', USD: 'down' }), 'EUR_USD'), 'both forming aligned → listed');
  // EUR has started pulling back (forming down though closed up) → dropped.
  assert.strictEqual(rowFor(rankedSetups(s, {}, {}, { EUR: 'down', USD: 'down' }), 'EUR_USD'), undefined, 'green currency forming the wrong colour → excluded');
  // USD forming up (not continuing down) → dropped.
  assert.strictEqual(rowFor(rankedSetups(s, {}, {}, { EUR: 'up', USD: 'up' }), 'EUR_USD'), undefined, 'red currency forming the wrong colour → excluded');
  // A null forming direction (undeclared) also fails the gate.
  assert.strictEqual(rowFor(rankedSetups(s, {}, {}, { EUR: 'up', USD: null }), 'EUR_USD'), undefined, 'missing forming direction → excluded');
  // Omitting formingDirs entirely leaves the pair listed (gate not applied — back-compatible).
  assert.ok(rowFor(rankedSetups(s, {}, {}), 'EUR_USD'), 'no formingDirs → gate skipped');
});

test('rows sort by gap descending, then pair name', () => {
  const s = {
    EUR: series(['up', 'up'], [0, 0.4]),
    GBP: series(['up', 'up'], [0, 0.4]),   // ties EUR for the gap vs USD
    AUD: series(['up', 'up'], [0, 0.1]),
    USD: series(['down', 'down'], [0, -0.2]),
  };
  const rows = rankedSetups(s, {}, {});
  const gaps = rows.map((r) => r.gap);
  for (let i = 1; i < gaps.length; i++) assert.ok(gaps[i - 1] >= gaps[i], 'gap desc');
  // EUR_USD and GBP_USD tie (both 0.6); tie-break by pair name → EUR_USD before GBP_USD
  const iEUR = rows.findIndex((r) => r.pair === 'EUR_USD');
  const iGBP = rows.findIndex((r) => r.pair === 'GBP_USD');
  assert.ok(iEUR >= 0 && iGBP >= 0 && iEUR < iGBP, 'EUR_USD before GBP_USD on the tie');
});

test('replay uses only data through the cutoff (prefix is deterministic)', () => {
  const full = {
    EUR: series(['up', 'up', 'up', 'up', 'up'], [0, 0.1, 0.2, 0.3, 0.9]),
    USD: series(['down', 'down', 'down', 'down', 'down'], [0, -0.1, -0.2, -0.3, -0.9]),
  };
  const cut = 3; // through index 2
  const prefix = {
    EUR: { ms: full.EUR.ms.slice(0, cut), dir: full.EUR.dir.slice(0, cut), pp: full.EUR.pp.slice(0, cut) },
    USD: { ms: full.USD.ms.slice(0, cut), dir: full.USD.dir.slice(0, cut), pp: full.USD.pp.slice(0, cut) },
  };
  const a = rankedSetups(prefix, {}, {});
  const b = rankedSetups(prefix, {}, {});
  assert.deepStrictEqual(a, b, 'same input → identical output');
  const r = rowFor(a, 'EUR_USD');
  // gap computed only through the cutoff (index 2), in log bps — NOT the full-series value.
  assert.ok(Math.abs(r.gap - expGap(prefix.EUR.pp, prefix.USD.pp, 0, 2)) < 1e-9, 'gap computed only through the cutoff');
  assert.ok(r.gap < expGap(full.EUR.pp, full.USD.pp, 0, 4), 'cutoff gap is below the full-series gap');
});

test('dirSeries carries the confirmed direction forward from each event', () => {
  const obs = [{ ms: 100 }, { ms: 200 }, { ms: 300 }, { ms: 400 }];
  // up brick confirmed at ms 200; down reversal confirmed at ms 400.
  const events = [
    { ms: 200, levels: [{ dir: 'up', kind: 'opening' }] },
    { ms: 400, levels: [{ dir: 'down', kind: 'reversal' }] },
  ];
  assert.deepStrictEqual(dirSeries(obs, events), [null, 'up', 'up', 'down']);
});

test('alertable fires on H4 BoS + both legs fast-for-themselves (relative ≥ 1.0×), relative-desc order', () => {
  const rows = [
    augRow({ pair: 'EUR_USD', gap: 50, buyRel: 1.4, sellRel: 1.1 }),   // min 1.1×
    augRow({ pair: 'AUD_USD', dir: 'up', strong: 'AUD', weak: 'USD', gap: 90, buyRel: 2.0, sellRel: 1.8 }), // min 1.8×
  ];
  const al = alertable(rows);
  assert.strictEqual(al.length, 2, 'both pairs qualify (BoS + both legs ≥ 1.0×)');
  assert.strictEqual(al[0].pair, 'AUD_USD', 'ordered by relative speed desc, not gap');
  assert.ok(Math.abs(al[0].relative - 1.8) < 1e-9 && al[0].buyRel === 2.0 && al[0].sellRel === 1.8);
  assert.strictEqual(al[0].direction, 'up');
  assert.deepStrictEqual(al[0].sources, ['H4']);
});

test('speed no longer gates the alert — a slow leg still alerts (on list + H4 BoS)', () => {
  // Speed is context only now: a sub-1.0× (even very slow) leg still alerts, given list + H4 BoS.
  assert.strictEqual(alertable([augRow({ buyRel: 3.0, sellRel: 0.8 })]).length, 1, 'a slow leg no longer blocks the alert');
  assert.strictEqual(alertable([augRow({ buyRel: 0.1, sellRel: 0.1 })]).length, 1, 'very slow still alerts');
  // The legacy minRelative override can still re-apply a speed floor when explicitly passed.
  assert.strictEqual(alertable([augRow({ buyRel: 3.0, sellRel: 0.8 })], { minRelative: 1.0 }).length, 0, 'explicit minRelative re-gates on speed');
});

test('a fast pair with no qualifying BoS does not alert', () => {
  // Fast both legs but no H4 BoS → no alert (BoS still required).
  assert.strictEqual(alertable([augRow({ bos: null, buyRel: 2, sellRel: 2 })]).length, 0, 'no BoS → no alert');
  // H1 alone (H4 not broken) → not a BoS → no alert even when fast.
  assert.strictEqual(alertable([augRow({ bos: { h1: 'up', h4: null }, buyRel: 2, sellRel: 2 })]).length, 0, 'H1-only break does not qualify');
  // BoS pointing against the lean → no alert.
  assert.strictEqual(alertable([augRow({ dir: 'up', bos: { h1: null, h4: 'down' }, buyRel: 2, sellRel: 2 })]).length, 0, 'opposing BoS does not qualify');
});

test('a pair without a complete speed measurement still alerts (speed is context, not a gate)', () => {
  // A leg with no relative speed → speedRankable false; previously excluded, now alerts on list + H4 BoS.
  assert.strictEqual(alertable([augRow({ sellRel: null })]).length, 1, 'unrankable leg still alerts');
});

test('the daily-BoS gate also applies to the alert', () => {
  // Fast + H4 BoS but NO daily BoS → no alert (same gate as the compare list).
  assert.strictEqual(alertable([augRow({ daily: null, buyRel: 2, sellRel: 2 })]).length, 0, 'no daily BoS → no alert');
  // Daily BoS pointing AGAINST the lean (up lean, daily broke down) → no alert.
  assert.strictEqual(alertable([augRow({ dir: 'up', daily: 'down', buyRel: 2, sellRel: 2 })]).length, 0, 'daily BoS against the trend → no alert');
  // Daily BoS in the trend direction → alerts, and the direction is carried through.
  const ok = alertable([augRow({ dir: 'up', daily: 'up', buyRel: 2, sellRel: 2 })]);
  assert.strictEqual(ok.length, 1, 'daily BoS in the trend direction → alerts');
  assert.strictEqual(ok[0].daily, 'up', 'daily BoS direction carried into the alert row');
  // A SHORT setup needs a daily BoS DOWN.
  assert.strictEqual(alertable([augRow({ dir: 'down', strong: 'USD', weak: 'EUR', bos: { h1: null, h4: 'down' }, daily: 'up', buyRel: 2, sellRel: 2 })]).length, 0, 'short setup + daily up → no alert');
  assert.strictEqual(alertable([augRow({ dir: 'down', strong: 'USD', weak: 'EUR', bos: { h1: null, h4: 'down' }, daily: 'down', buyRel: 2, sellRel: 2 })]).length, 1, 'short setup + daily down → alerts');
});

test('the small ENTRY-Renko gate must also be aligned for an alert', () => {
  // Default augRow entry is aligned → alerts, and the entry direction is carried through.
  const ok = alertable([augRow({ buyRel: 2, sellRel: 2 })]);
  assert.strictEqual(ok.length, 1, 'aligned entry brick → alerts');
  assert.strictEqual(ok[0].entryDir, 'up', 'entry direction carried into the alert row');
  // Entry brick against the lean (up lean, entry red) → no alert.
  assert.strictEqual(alertable([augRow({ dir: 'up', entry: 'down', buyRel: 2, sellRel: 2 })]).length, 0, 'entry brick against the trend → no alert');
  // No entry brick at all → no alert (must be confirmed-aligned to show).
  assert.strictEqual(alertable([augRow({ entry: null, buyRel: 2, sellRel: 2 })]).length, 0, 'no entry brick → no alert');
  // A SHORT setup needs a DOWN entry brick.
  assert.strictEqual(alertable([augRow({ dir: 'down', strong: 'USD', weak: 'EUR', bos: { h1: null, h4: 'down' }, daily: 'down', entry: 'up', buyRel: 2, sellRel: 2 })]).length, 0, 'short setup + entry up → no alert');
  assert.strictEqual(alertable([augRow({ dir: 'down', strong: 'USD', weak: 'EUR', bos: { h1: null, h4: 'down' }, daily: 'down', entry: 'down', buyRel: 2, sellRel: 2 })]).length, 1, 'short setup + entry down → alerts');
});

test('H4 alone and H4+H1 both qualify; sources names the timeframes', () => {
  const h4 = alertable([augRow({ bos: { h1: null, h4: 'up' }, buyRel: 2, sellRel: 2 })]);
  assert.deepStrictEqual(h4[0].sources, ['H4']);
  const both = alertable([augRow({ bos: { h1: 'up', h4: 'up' }, buyRel: 2, sellRel: 2 })]);
  assert.strictEqual(both.length, 1, 'two BoS still produce a single alert');
  assert.deepStrictEqual(both[0].sources, ['H4', 'H1']);
  // legacy {up,down} shape with the lean direction present still satisfies the H4 requirement.
  const legacy = alertable([augRow({ bos: { up: true, down: false }, buyRel: 2, sellRel: 2 })]);
  assert.deepStrictEqual(legacy[0].sources, ['BoS']);
});

test('gap no longer gates the alert — a fast BoS pair with a negative gap still fires', () => {
  const al = alertable([augRow({ gap: -12, buyRel: 1.6, sellRel: 1.3 })]);
  assert.strictEqual(al.length, 1, 'negative gap does not block when the speed gate passes');
  assert.ok(al[0].gap < 0, 'gap carried through (for context) even though it is negative');
});

test('a custom minRelative overrides the 1.0× gate', () => {
  assert.strictEqual(alertable([augRow({ buyRel: 1.2, sellRel: 1.1 })], { minRelative: 1.5 }).length, 0, '1.1× below a 1.5 gate');
  assert.strictEqual(alertable([augRow({ buyRel: 1.6, sellRel: 1.5 })], { minRelative: 1.5 }).length, 1, '≥ 1.5 passes the custom gate');
});

test('bosSources maps every supported bos shape to timeframe labels', () => {
  const up = { leanUp: true }, down = { leanUp: false };
  assert.deepStrictEqual(bosSources({ ...up, bos: { h1: 'up', h4: 'up' } }), ['H4', 'H1']);
  assert.deepStrictEqual(bosSources({ ...up, bos: { h1: null, h4: 'up' } }), ['H4']);
  assert.deepStrictEqual(bosSources({ ...down, bos: { h1: null, h4: 'down' } }), ['H4']);
  // H1 alone never qualifies — H4 is required.
  assert.deepStrictEqual(bosSources({ ...up, bos: { h1: 'up', h4: null } }), []);
  assert.deepStrictEqual(bosSources({ ...up, bos: { h1: 'up', h4: 'down' } }), []);
  assert.deepStrictEqual(bosSources({ ...up, bos: 'up' }), ['BoS']);        // legacy scalar
  assert.deepStrictEqual(bosSources({ ...up, bos: { up: true, down: false } }), ['BoS']); // legacy {up,down}
  assert.deepStrictEqual(bosSources({ ...up, bos: null }), []);
});

// Shared setup for the participation tests. At i=2 EUR_USD gap ≈ 60 bps and GBP_USD ≈ 40 bps; at i=1
// they are ≈ 20 and ≈ 15 bps. A gapMin of 30 log bps therefore admits both at i=2 and neither at i=1.
const PART_S = {
  EUR: series(['up', 'up', 'up'], [0, 0.1, 0.3]),
  USD: series(['down', 'down', 'down'], [0, -0.1, -0.3]),   // EUR_USD & GBP_USD oppose USD
  GBP: series(['up', 'up', 'up'], [0, 0.05, 0.1]),
};
const GAP_EUR2 = expGap(PART_S.EUR.pp, PART_S.USD.pp, 0, 2);   // ≈ 60.0 log bps
const GAP_GBP2 = expGap(PART_S.GBP.pp, PART_S.USD.pp, 0, 2);   // ≈ 40.0 log bps
const PMIN = 30;   // log-bps gapMin between the i=1 (~20/15) and i=2 (~60/40) gaps

test('participationSeries sums the gaps (log bps) of only the pairs above the gapMin at each snapshot', () => {
  const ser = participationSeries(PART_S, PMIN);
  assert.strictEqual(ser.length, 3, 'one point per timeline snapshot');
  assert.strictEqual(ser[0].sum, 0);       // i=0: all gaps 0 → nothing qualifies
  assert.strictEqual(ser[0].count, 0);
  assert.strictEqual(ser[1].count, 0, 'i=1 gaps (~20/15 bps) are below the 30-bps gapMin');
  assert.strictEqual(ser[1].score, 0);
  // i=2: both qualify → sum = gEUR + gGBP; score = sum ÷ 2.
  assert.strictEqual(ser[2].count, 2);
  assert.ok(Math.abs(ser[2].sum - (GAP_EUR2 + GAP_GBP2)) < 1e-9, 'sum = gEUR + gGBP');
  assert.ok(Math.abs(ser[2].score - (GAP_EUR2 + GAP_GBP2) / 2) < 1e-9, 'score = sum ÷ count');
});

test('participationSeries returns [] when there is no usable timeline', () => {
  assert.deepStrictEqual(participationSeries({}, PMIN), []);
});

test('participationSeries requireForming: a pair counts only on bars where both forming bricks match', () => {
  const mk = (dir, pp, form) => { const s = series(dir, pp); s.formDir = form; return s; };
  const base = {
    EUR: mk(['up', 'up', 'up'], [0, 0.1, 0.3], ['up', 'up', 'up']),
    USD: mk(['down', 'down', 'down'], [0, -0.1, -0.3], ['down', 'down', 'down']),
  };
  // Both forming aligned at i=2 → the pair counts (sum = gEUR, count 1).
  let ser = participationSeries(base, PMIN, { requireForming: true });
  assert.strictEqual(ser[2].count, 1);
  assert.ok(Math.abs(ser[2].sum - GAP_EUR2) < 1e-9);
  // EUR forming pulls back (down) at i=2 → the pair is skipped that bar (0, 0).
  const pulled = {
    EUR: mk(['up', 'up', 'up'], [0, 0.1, 0.3], ['up', 'up', 'down']),
    USD: mk(['down', 'down', 'down'], [0, -0.1, -0.3], ['down', 'down', 'down']),
  };
  ser = participationSeries(pulled, PMIN, { requireForming: true });
  assert.strictEqual(ser[2].count, 0, 'forming pullback drops the pair at that bar');
  assert.strictEqual(ser[2].sum, 0);
  // Without requireForming the same pulled-back series still counts it (gate off by default).
  ser = participationSeries(pulled, PMIN);
  assert.strictEqual(ser[2].count, 1, 'gate off → counted regardless of forming');
});

test('participationSeries requireDaily: a pair counts only on bars where its daily-BoS matches the lean', () => {
  // Both EUR_USD and GBP_USD lean up at i=2. Give EUR_USD a daily BoS up (matches) and GBP_USD down (wrong).
  const dailyByBar = { EUR_USD: [null, null, 'up'], GBP_USD: [null, null, 'down'] };
  const ser = participationSeries(PART_S, PMIN, { dailyByBar, requireDaily: true });
  assert.strictEqual(ser[2].count, 1, 'only the daily-qualifying pair counts');
  assert.ok(Math.abs(ser[2].sum - GAP_EUR2) < 1e-9, 'sum = gEUR only (GBP_USD daily is against the lean)');
  // No daily map for a pair → it never qualifies under requireDaily.
  const none = participationSeries(PART_S, PMIN, { dailyByBar: {}, requireDaily: true });
  assert.strictEqual(none[2].count, 0, 'no daily direction → excluded');
  // Gate off (default) → both count regardless of daily direction.
  const off = participationSeries(PART_S, PMIN);
  assert.strictEqual(off[2].count, 2);
});

test('participationSeries weights a qualifying pair ×bosBoost when its BoS matches the lean', () => {
  // At i=2 both EUR_USD and GBP_USD qualify. Give EUR_USD an up-BoS at i=2 only.
  const bosByBar = { EUR_USD: [null, null, { h1: null, h4: 'up' }] };
  const ser = participationSeries(PART_S, PMIN, { bosByBar, bosBoost: 2 });
  assert.ok(Math.abs(ser[2].sum - (2 * GAP_EUR2 + GAP_GBP2)) < 1e-9, 'boosted sum = gEUR×2 + gGBP');
  assert.strictEqual(ser[2].count, 2);
  assert.strictEqual(ser[2].bos, 1, 'one pair in BoS at this bar');
  // A BoS pointing the WRONG way (against the up lean) does not boost and is not counted.
  const wrong = participationSeries(PART_S, PMIN, { bosByBar: { EUR_USD: [null, null, { h1: null, h4: 'down' }] }, bosBoost: 2 });
  assert.ok(Math.abs(wrong[2].sum - (GAP_EUR2 + GAP_GBP2)) < 1e-9, 'opposing BoS → no boost');
  assert.strictEqual(wrong[2].bos, 0);
  // H1 alone (H4 absent) is NOT a BoS → no boost, not counted.
  const h1only = participationSeries(PART_S, PMIN, { bosByBar: { EUR_USD: [null, null, { h1: 'up', h4: null }] }, bosBoost: 2 });
  assert.ok(Math.abs(h1only[2].sum - (GAP_EUR2 + GAP_GBP2)) < 1e-9, 'H1-only → no boost');
  assert.strictEqual(h1only[2].bos, 0);
  // Default boost is ×2 when opts omitted entirely → same as the explicit case with no bosByBar: no boost.
  const plain = participationSeries(PART_S, PMIN);
  assert.ok(Math.abs(plain[2].sum - (GAP_EUR2 + GAP_GBP2)) < 1e-9);
  assert.strictEqual(plain[2].bos, 0);
});

test('participationSeries requireBos: only pairs with a lean-direction BoS add to the sum', () => {
  // Only EUR_USD has an up BoS at i=2. GBP_USD qualifies on gap but has NO BoS.
  const bosByBar = { EUR_USD: [null, null, { h1: null, h4: 'up' }] };
  const ser = participationSeries(PART_S, PMIN, { bosByBar, requireBos: true });
  // requireBos → GBP_USD excluded; sum = gEUR only (NO ×boost), count 1, bos 1.
  assert.ok(Math.abs(ser[2].sum - GAP_EUR2) < 1e-9, 'only the BoS pair contributes, un-boosted');
  assert.strictEqual(ser[2].count, 1, 'the no-BoS pair is not counted');
  assert.strictEqual(ser[2].bos, 1);
  // Without requireBos, both pairs count — the default still ×2-boosts the BoS pair → gEUR×2 + gGBP.
  const open = participationSeries(PART_S, PMIN, { bosByBar });
  assert.ok(Math.abs(open[2].sum - (2 * GAP_EUR2 + GAP_GBP2)) < 1e-9, 'default counts the no-BoS pair too (BoS pair boosted)');
  assert.strictEqual(open[2].count, 2);
  // No BoS anywhere + requireBos → nothing contributes → 0.
  const none = participationSeries(PART_S, PMIN, { requireBos: true });
  assert.strictEqual(none[2].sum, 0);
  assert.strictEqual(none[2].count, 0);
});

test('participationSeries collectPairs: each point lists its contributing pairs gap-desc', () => {
  const bosByBar = { EUR_USD: [null, null, { h1: null, h4: 'up' }], GBP_USD: [null, null, { h1: null, h4: 'up' }] };
  const ser = participationSeries(PART_S, PMIN, { bosByBar, requireBos: true, collectPairs: true });
  assert.ok(Array.isArray(ser[2].pairs), 'pairs array attached');
  assert.deepStrictEqual(ser[2].pairs.map((x) => x.pair), ['EUR_USD', 'GBP_USD'], 'gap-desc order');
  assert.strictEqual(ser[2].pairs[0].leanUp, true);
  assert.strictEqual(ser[2].pairs[0].bos, true);
  assert.ok(Math.abs(ser[2].pairs[0].gap - GAP_EUR2) < 1e-9);
  // earlier bar (i=1): gaps are ~20 / ~15 bps (below the 30-bps gapMin) → no contributors.
  assert.deepStrictEqual(ser[1].pairs, []);
  // Without collectPairs there is no `pairs` key (back-compatible).
  assert.strictEqual('pairs' in participationSeries(PART_S, PMIN, { bosByBar, requireBos: true })[2], false);
});

test('movementSeries = 1h trailing mean of total currency velocity (Σ|ΔPP|)', () => {
  const s = {
    EUR: series(['up', 'up', 'up'], [0, 0.1, 0.3]),
    USD: series(['down', 'down', 'down'], [0, -0.1, -0.2]),
  };
  const m = movementSeries(s, 4, 1800000);   // ms are 900000 apart (consecutive M15)
  assert.strictEqual(m.length, 3);
  assert.strictEqual(m[0].velocity, 0);                       // first bar: no prior → 0
  assert.ok(Math.abs(m[1].velocity - 0.2) < 1e-9, '|0.1|+|-0.1|');
  assert.ok(Math.abs(m[2].velocity - 0.3) < 1e-9, '|0.2|+|0.1|');
  assert.ok(Math.abs(m[2].part - 0.25) < 1e-9, 'mean(0.2, 0.3)');
});

test('movementSeries skips an across-gap step (weekend/reopen jump is not movement)', () => {
  const s = {
    EUR: { ms: [0, 900000, 900000 + 10 * 86400000], pp: [0, 0.1, 5.0], dir: [null, null, null] },
    USD: { ms: [0, 900000, 900000 + 10 * 86400000], pp: [0, -0.1, -5.0], dir: [null, null, null] },
  };
  const m = movementSeries(s, 4, 1800000);
  assert.strictEqual(m[2].velocity, 0, 'the big gap-jump bar is not counted');
  assert.ok(Math.abs(m[2].part - 0.2) < 1e-9, 'trailing mean uses only the in-session bar (0.2)');
});

test('movementByCurrency ranks currencies by 1h mean |ΔPP| and sums to the headline', () => {
  const s = {
    EUR: series(['up', 'up', 'up'], [0, 0.1, 0.3]),
    USD: series(['down', 'down', 'down'], [0, -0.1, -0.2]),
  };
  const bd = movementByCurrency(s, 4, 1800000);
  assert.strictEqual(bd[0].currency, 'EUR', 'EUR moved most');
  assert.ok(Math.abs(bd[0].move - 0.15) < 1e-9, 'mean(|0.1|,|0.2|)');
  assert.ok(Math.abs(bd[1].move - 0.10) < 1e-9, 'mean(|0.1|,|0.1|)');
  const sum = bd.reduce((a, c) => a + c.move, 0);
  assert.ok(Math.abs(sum - 0.25) < 1e-9, 'per-currency contributions sum to the participation value');
});

// ===================== improvement / deterioration (gap momentum — on-page badge only) =====================

test('gapDelta = the gap change over the trailing hour (improving when it widens)', () => {
  // 6 M15 bars: the gap climbs late. "1h ago" = 4 bars back (index 1).
  const s = {
    EUR: series(['up', 'up', 'up', 'up', 'up', 'up'], [0, 0.1, 0.2, 0.3, 0.4, 0.9]),
    USD: series(['down', 'down', 'down', 'down', 'down', 'down'], [0, -0.1, -0.2, -0.3, -0.4, -0.9]),
  };
  const r = rowFor(rankedSetups(s, {}, {}), 'EUR_USD');
  assert.ok(Math.abs(r.gap - expGap(s.EUR.pp, s.USD.pp, 0, 5)) < 1e-9, 'gap now = log bps through bar 5');
  // gapDelta = gap_now − gap_1h_ago, and "1h ago" is bar 1 (4 M15 bars back).
  assert.ok(Math.abs(r.gapDelta - (expGap(s.EUR.pp, s.USD.pp, 0, 5) - expGap(s.EUR.pp, s.USD.pp, 0, 1))) < 1e-9, 'gapDelta = gap_now − gap_1h_ago');
  assert.ok(r.gapDelta > 0, 'widening → improving');
});

test('a young setup (< 1h old) reports its whole gain as gapDelta (clamped to setup start)', () => {
  // only 2 bars → the "1h ago" lookback clamps to the setup start, so momentum = the whole gap.
  const s = { EUR: series(['up', 'up'], [0, 0.3]), USD: series(['down', 'down'], [0, -0.3]) };
  const r = rowFor(rankedSetups(s, {}, {}), 'EUR_USD');
  assert.ok(Math.abs(r.gap - expGap(s.EUR.pp, s.USD.pp, 0, 1)) < 1e-9);
  assert.ok(Math.abs(r.gapDelta - r.gap) < 1e-9, 'gapDelta clamps to start for a young setup');
});

test('a deteriorating setup (gap narrowing over the last hour) is not improving', () => {
  const s = {
    EUR: series(['up', 'up', 'up', 'up', 'up', 'up'], [0, 0.5, 0.5, 0.4, 0.3, 0.2]),
    USD: series(['down', 'down', 'down', 'down', 'down', 'down'], [0, -0.5, -0.5, -0.4, -0.3, -0.2]),
  };
  const rows = rankedSetups(s, {}, {});
  const r = rowFor(rows, 'EUR_USD');
  assert.ok(r.gap > 0, 'still ahead overall');
  // gap now < gap 1h ago (bar 1) → delta negative.
  assert.ok(Math.abs(r.gapDelta - (expGap(s.EUR.pp, s.USD.pp, 0, 5) - expGap(s.EUR.pp, s.USD.pp, 0, 1))) < 1e-9, 'gapDelta = now − 1h-ago');
  assert.ok(r.gapDelta < 0, 'gap narrowing → negative delta');
  assert.strictEqual(isImproving(r), false);
});

test('isImproving respects the log-bps threshold (default 15, ≥) and a custom minimum', () => {
  assert.strictEqual(isImproving({ gapDelta: 20 }), true);
  assert.strictEqual(isImproving({ gapDelta: 15 }), true);          // boundary is inclusive
  assert.strictEqual(isImproving({ gapDelta: 14.99 }), false);
  assert.strictEqual(isImproving({ gapDelta: -30 }), false);
  assert.strictEqual(isImproving({ gapDelta: null }), false);
  assert.strictEqual(isImproving(null), false);
  assert.strictEqual(isImproving({ gapDelta: 5 }, 4), true);        // custom minimum
});
