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

test('alertable keeps in-direction-BoS setups regardless of candle alignment, gap-desc order', () => {
  const s = {
    EUR: series(['up', 'up'], [0, 0.5]),
    USD: series(['down', 'down'], [0, -0.5]),   // EUR_USD lean up, gap 1.0
    AUD: series(['up', 'up'], [0, 0.1]),        // AUD_USD lean up, gap 0.6
  };
  const structures = { EUR_USD: 'up', AUD_USD: 'down' };  // EUR_USD aligned; AUD_USD diverging — no longer gates
  const bos = { EUR_USD: 'up', AUD_USD: 'up' };           // both have an up BoS
  const rows = rankedSetups(s, structures, bos);
  const al = alertable(rows);
  const pairs = al.map((a) => a.pair);
  assert.ok(pairs.includes('EUR_USD'), 'EUR_USD alerts (up BoS, gap > 0.2)');
  assert.ok(pairs.includes('AUD_USD'), 'AUD_USD alerts too — candle alignment is no longer required');
  assert.strictEqual(al[0].pair, 'EUR_USD', 'ordered by gap desc');
  assert.ok('gap' in al[0] && al[0].direction === 'up');
});

test('BoS against the lean direction does not alert', () => {
  // flat gap → positive but NOT improving, so the BoS path is the only possible trigger.
  const s = { EUR: flat('up', 0.25), USD: flat('down', -0.25) };
  const rows = rankedSetups(s, { EUR_USD: 'up' }, { EUR_USD: 'down' });  // down BoS, up lean
  assert.ok(!isImproving(rowFor(rows, 'EUR_USD')), 'flat gap is not improving');
  assert.strictEqual(alertable(rows).length, 0);
});

test('combined {up,down} BoS object qualifies when the lean direction is present (legacy shape)', () => {
  const s = { EUR: flat('up', 0.25), USD: flat('down', -0.25) };   // positive but flat (not improving)
  // H1-only up BoS (H4 absent) → object has up:true → alerts for the up lean.
  const upOnly = rankedSetups(s, { EUR_USD: 'up' }, { EUR_USD: { up: true, down: false } });
  assert.strictEqual(alertable(upOnly).length, 1);
  assert.strictEqual(alertable(upOnly)[0].pair, 'EUR_USD');
  // object with only down present, up lean, flat gap → no BoS match and not improving → no alert.
  const downOnly = rankedSetups(s, { EUR_USD: 'up' }, { EUR_USD: { up: false, down: true } });
  assert.strictEqual(alertable(downOnly).length, 0);
});

test('{h1,h4} BoS: H1 is required — H1 alone or H1+H4 qualify, H4 alone does NOT', () => {
  const s = { EUR: flat('up', 0.25), USD: flat('down', -0.25) };   // lean up, positive but flat (not improving)
  const h1Only = alertable(rankedSetups(s, { EUR_USD: 'up' }, { EUR_USD: { h1: 'up', h4: null } }));
  assert.strictEqual(h1Only.length, 1);
  assert.deepStrictEqual(h1Only[0].sources, ['H1']);
  // H4 alone (H1 not broken) → NOT a BoS → no alert.
  const h4Only = alertable(rankedSetups(s, { EUR_USD: 'up' }, { EUR_USD: { h1: null, h4: 'up' } }));
  assert.strictEqual(h4Only.length, 0, 'H4-only break does not qualify');
  // BOTH fire → still ONE row, sources names both.
  const both = alertable(rankedSetups(s, { EUR_USD: 'up' }, { EUR_USD: { h1: 'up', h4: 'up' } }));
  assert.strictEqual(both.length, 1, 'two BoS still produce a single alert');
  assert.deepStrictEqual(both[0].sources, ['H1', 'H4']);
  // both present but only H1 matches the lean (H4 broke the other way) → H1 only.
  const split = alertable(rankedSetups(s, { EUR_USD: 'up' }, { EUR_USD: { h1: 'up', h4: 'down' } }));
  assert.deepStrictEqual(split[0].sources, ['H1']);
  // neither matches the up lean → no alert.
  assert.strictEqual(alertable(rankedSetups(s, { EUR_USD: 'up' }, { EUR_USD: { h1: 'down', h4: 'down' } })).length, 0);
});

test('bosSources maps every supported bos shape to timeframe labels', () => {
  const up = { leanUp: true }, down = { leanUp: false };
  assert.deepStrictEqual(bosSources({ ...up, bos: { h1: 'up', h4: 'up' } }), ['H1', 'H4']);
  assert.deepStrictEqual(bosSources({ ...up, bos: { h1: 'up', h4: null } }), ['H1']);
  assert.deepStrictEqual(bosSources({ ...down, bos: { h1: 'down', h4: null } }), ['H1']);
  // H4 alone never qualifies — H1 is required.
  assert.deepStrictEqual(bosSources({ ...up, bos: { h1: null, h4: 'up' } }), []);
  assert.deepStrictEqual(bosSources({ ...up, bos: { h1: 'down', h4: 'up' } }), []);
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

test('participationSeries weights a qualifying pair ×bosBoost when its BoS matches the lean', () => {
  // At i=2 both EUR_USD and GBP_USD qualify. Give EUR_USD an up-BoS at i=2 only.
  const bosByBar = { EUR_USD: [null, null, { h1: 'up', h4: null }] };
  const ser = participationSeries(PART_S, PMIN, { bosByBar, bosBoost: 2 });
  assert.ok(Math.abs(ser[2].sum - (2 * GAP_EUR2 + GAP_GBP2)) < 1e-9, 'boosted sum = gEUR×2 + gGBP');
  assert.strictEqual(ser[2].count, 2);
  assert.strictEqual(ser[2].bos, 1, 'one pair in BoS at this bar');
  // A BoS pointing the WRONG way (against the up lean) does not boost and is not counted.
  const wrong = participationSeries(PART_S, PMIN, { bosByBar: { EUR_USD: [null, null, { h1: 'down', h4: null }] }, bosBoost: 2 });
  assert.ok(Math.abs(wrong[2].sum - (GAP_EUR2 + GAP_GBP2)) < 1e-9, 'opposing BoS → no boost');
  assert.strictEqual(wrong[2].bos, 0);
  // H4 alone (H1 absent) is NOT a BoS → no boost, not counted.
  const h4only = participationSeries(PART_S, PMIN, { bosByBar: { EUR_USD: [null, null, { h1: null, h4: 'up' }] }, bosBoost: 2 });
  assert.ok(Math.abs(h4only[2].sum - (GAP_EUR2 + GAP_GBP2)) < 1e-9, 'H4-only → no boost');
  assert.strictEqual(h4only[2].bos, 0);
  // Default boost is ×2 when opts omitted entirely → same as the explicit case with no bosByBar: no boost.
  const plain = participationSeries(PART_S, PMIN);
  assert.ok(Math.abs(plain[2].sum - (GAP_EUR2 + GAP_GBP2)) < 1e-9);
  assert.strictEqual(plain[2].bos, 0);
});

test('participationSeries requireBos: only pairs with a lean-direction BoS add to the sum', () => {
  // Only EUR_USD has an up BoS at i=2. GBP_USD qualifies on gap but has NO BoS.
  const bosByBar = { EUR_USD: [null, null, { h1: 'up', h4: null }] };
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
  const bosByBar = { EUR_USD: [null, null, { h1: 'up', h4: null }], GBP_USD: [null, null, { h1: 'up', h4: null }] };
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

test('a pair is alertable on any POSITIVE gap with a BoS; a non-positive gap never alerts', () => {
  // gap < 0 (lean has lost ground): BoS present but negative gap → no alert.
  const neg = { EUR: series(['up', 'up'], [0, 0.0]), USD: series(['down', 'down'], [0, 0.05]) };
  const rNeg = rankedSetups(neg, { EUR_USD: 'up' }, { EUR_USD: { up: true, down: false } });
  assert.ok(rowFor(rNeg, 'EUR_USD').gap < 0, 'gap is negative');
  assert.strictEqual(alertable(rNeg).length, 0, 'negative gap does not alert');
  // small but positive gap (~18 log bps) with a BoS → alerts (above the 0.1-bps floor, no +20 floor).
  const small = { EUR: series(['up', 'up'], [0, 0.15]), USD: series(['down', 'down'], [0, -0.03]) };
  const rSmall = rankedSetups(small, { EUR_USD: 'up' }, { EUR_USD: { up: true, down: false } });
  assert.ok(Math.abs(rowFor(rSmall, 'EUR_USD').gap - expGap(small.EUR.pp, small.USD.pp, 0, 1)) < 1e-9);
  assert.ok(rowFor(rSmall, 'EUR_USD').gap > 0.1, 'above the floor');
  assert.strictEqual(alertable(rSmall).length, 1, 'small positive gap alerts');
});

test('a gap at or below the 0.1-log-bps floor never alerts, even with a BoS or improvement', () => {
  assert.ok(Math.abs(GAP_FLOOR_BPS - 0.1) < 1e-12, 'floor is 0.1 log bps');
  // A freshly-formed setup: opposing bricks appear at the last bar, gap === 0 (and gapDelta === 0).
  const fresh = {
    EUR: series(['up', 'up', 'up'], [0, 0.1, 0.1]),   // EUR not moving at the flip bar
    USD: series([null, null, 'down'], [0, 0, 0]),       // USD brick confirms down only at the last bar
  };
  const rFresh = rankedSetups(fresh, { EUR_USD: 'up' }, { EUR_USD: { h1: 'up', h4: 'up' } });
  const r = rowFor(rFresh, 'EUR_USD');
  assert.ok(r && Math.abs(r.gap) < 1e-9, 'gap is ~0 at a just-formed setup');
  assert.strictEqual(alertable(rFresh).length, 0, 'BoS on a 0-gap setup does not alert');
  // A tiny positive gap (~0.05 log bps, ≤ floor) with a BoS → still no alert.
  const tiny = { EUR: series(['up', 'up'], [0, 0.0003]), USD: series(['down', 'down'], [0, -0.0002]) };
  const rTiny = rankedSetups(tiny, { EUR_USD: 'up' }, { EUR_USD: { h1: 'up', h4: null } });
  const gTiny = rowFor(rTiny, 'EUR_USD').gap;
  assert.ok(gTiny > 0 && gTiny <= 0.1, 'gap ~0.05 bps (≤ floor)');
  assert.strictEqual(alertable(rTiny).length, 0, 'gap ≤ 0.1 bps is below the floor');
  // ~0.15 log bps (> floor) with a BoS → alerts.
  const over = { EUR: series(['up', 'up'], [0, 0.001]), USD: series(['down', 'down'], [0, -0.0005]) };
  const rOver = rankedSetups(over, { EUR_USD: 'up' }, { EUR_USD: { h1: 'up', h4: null } });
  assert.ok(rowFor(rOver, 'EUR_USD').gap > 0.1, 'gap ~0.15 bps (> floor)');
  assert.strictEqual(alertable(rOver).length, 1, 'gap above the floor alerts');
});

// ===================== improvement / deterioration (gap momentum) =====================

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
  assert.strictEqual(alertable(rows).length, 0, 'deteriorating + no BoS → no alert');
});

test('improvement alone triggers an alert — no BoS required', () => {
  const s = {
    EUR: series(['up', 'up', 'up', 'up', 'up', 'up'], [0, 0.1, 0.2, 0.3, 0.4, 0.9]),
    USD: series(['down', 'down', 'down', 'down', 'down', 'down'], [0, -0.1, -0.2, -0.3, -0.4, -0.9]),
  };
  const al = alertable(rankedSetups(s, {}, {}));   // no bos map at all
  assert.strictEqual(al.length, 1);
  assert.strictEqual(al[0].pair, 'EUR_USD');
  assert.strictEqual(al[0].improving, true);
  assert.strictEqual(al[0].hasBos, false);
  assert.deepStrictEqual(al[0].sources, [], 'no BoS badge when only improvement fired');
  assert.ok(al[0].gapDelta > 15, 'gapDelta (log bps) carried through for the email');
});

test('a positive but flat gap with no BoS does not alert (needs a BoS or improvement)', () => {
  const s = { EUR: flat('up', 0.25), USD: flat('down', -0.25) };
  const rows = rankedSetups(s, {}, {});
  const r = rowFor(rows, 'EUR_USD');
  assert.ok(r.gap > 0 && r.gapDelta < 15, 'ahead but not improving (gapDelta < 15 log bps)');
  assert.strictEqual(alertable(rows).length, 0);
});

test('a setup with both a BoS and improvement reports both triggers in one row', () => {
  const s = {
    EUR: series(['up', 'up', 'up', 'up', 'up', 'up'], [0, 0.1, 0.2, 0.3, 0.4, 0.9]),
    USD: series(['down', 'down', 'down', 'down', 'down', 'down'], [0, -0.1, -0.2, -0.3, -0.4, -0.9]),
  };
  const al = alertable(rankedSetups(s, { EUR_USD: 'up' }, { EUR_USD: { h1: 'up', h4: 'up' } }));
  assert.strictEqual(al.length, 1, 'still one row');
  assert.deepStrictEqual(al[0].sources, ['H1', 'H4']);
  assert.strictEqual(al[0].improving, true);
  assert.strictEqual(al[0].hasBos, true);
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
