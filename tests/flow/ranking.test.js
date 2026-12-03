'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { dirSeries, rankedSetups, participationSeries, movementSeries, movementByCurrency, isAligned, hasBos, bosSources, isImproving, alertable, GAP_FLOOR_PP } = require('../../research/flow/ranking');

// A per-currency series: index-aligned ms / pp / confirmed-brick-direction arrays (what
// computeCompareData builds from each index's continuous Renko). ms are 15 min apart (M15), so the
// 1-hour improvement window spans the last 4 bars.
function series(dirArr, ppArr, ms0) {
  const base = ms0 || 1000;
  return { ms: dirArr.map((_, i) => base + i * 900000), dir: dirArr.slice(), pp: ppArr.slice() };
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
  // gap = (EUR 0.3−0) − (USD −0.2−0) = 0.3 + 0.2 = 0.5
  assert.ok(Math.abs(r.gap - 0.5) < 1e-9, 'gap = +0.5 pp');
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
  // gap = (CHF 0.25−0) − (USD −0.2−0) = 0.25 + 0.2 = 0.45
  assert.ok(Math.abs(r.gap - 0.45) < 1e-9, 'gap = +0.45 pp');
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
  assert.ok(Math.abs(r.gap - 0.7) < 1e-9, 'gap spans the boundary = 0.4 + 0.3');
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
  // gap = (EUR 0.5−0.3) − (USD −0.35−(−0.25)) = 0.2 − (−0.1) = 0.3
  assert.ok(Math.abs(r.gap - 0.3) < 1e-9, 'gap measured from the reformation');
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
  // gap = (EUR −0.1−0) − (USD 0.1−0) = −0.2
  assert.ok(Math.abs(r.gap + 0.2) < 1e-9, 'gap = −0.2 pp');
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
  // gap at cutoff index 2 = (0.2−0) − (−0.2−0) = 0.4 (NOT the full-series 1.8)
  assert.ok(Math.abs(r.gap - 0.4) < 1e-9, 'gap computed only through the cutoff');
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

test('participationSeries sums the gaps of only the pairs above +0.200 pp at each snapshot', () => {
  const s = {
    EUR: series(['up', 'up', 'up'], [0, 0.1, 0.3]),
    USD: series(['down', 'down', 'down'], [0, -0.1, -0.3]),   // EUR_USD & GBP_USD oppose USD
    GBP: series(['up', 'up', 'up'], [0, 0.05, 0.1]),
  };
  const ser = participationSeries(s, 0.2);
  assert.strictEqual(ser.length, 3, 'one point per timeline snapshot');
  // i=0: all gaps 0 → nothing qualifies; score 0.
  assert.strictEqual(ser[0].sum, 0);
  assert.strictEqual(ser[0].count, 0);
  assert.strictEqual(ser[0].score, 0);
  // i=1: EUR_USD gap exactly 0.2 (not > 0.2), GBP_USD 0.15 → still nothing.
  assert.strictEqual(ser[1].count, 0, '0.200 pp is below the strict threshold');
  assert.strictEqual(ser[1].score, 0);
  // i=2: EUR_USD 0.6 + GBP_USD 0.4 both qualify → sum 1.0 over 2 pairs; score = 1.0 ÷ 2 = 0.5 avg.
  assert.strictEqual(ser[2].count, 2);
  assert.ok(Math.abs(ser[2].sum - 1.0) < 1e-9, 'sum = 0.6 + 0.4');
  assert.ok(Math.abs(ser[2].score - 0.5) < 1e-9, 'score = sum ÷ count = 1.0 ÷ 2');
});

test('participationSeries returns [] when there is no usable timeline', () => {
  assert.deepStrictEqual(participationSeries({}, 0.2), []);
});

test('participationSeries requireForming: a pair counts only on bars where both forming bricks match', () => {
  // EUR up / USD down → active up-lean; EUR_USD gap at i=2 is 0.6 (> 0.2).
  const mk = (dir, pp, form) => { const s = series(dir, pp); s.formDir = form; return s; };
  const base = {
    EUR: mk(['up', 'up', 'up'], [0, 0.1, 0.3], ['up', 'up', 'up']),
    USD: mk(['down', 'down', 'down'], [0, -0.1, -0.3], ['down', 'down', 'down']),
  };
  // Both forming aligned at i=2 → the pair counts (sum 0.6, count 1).
  let ser = participationSeries(base, 0.2, { requireForming: true });
  assert.strictEqual(ser[2].count, 1);
  assert.ok(Math.abs(ser[2].sum - 0.6) < 1e-9);
  // EUR forming pulls back (down) at i=2 → the pair is skipped that bar (0, 0).
  const pulled = {
    EUR: mk(['up', 'up', 'up'], [0, 0.1, 0.3], ['up', 'up', 'down']),
    USD: mk(['down', 'down', 'down'], [0, -0.1, -0.3], ['down', 'down', 'down']),
  };
  ser = participationSeries(pulled, 0.2, { requireForming: true });
  assert.strictEqual(ser[2].count, 0, 'forming pullback drops the pair at that bar');
  assert.strictEqual(ser[2].sum, 0);
  // Without requireForming the same pulled-back series still counts it (gate off by default).
  ser = participationSeries(pulled, 0.2);
  assert.strictEqual(ser[2].count, 1, 'gate off → counted regardless of forming');
});

test('participationSeries weights a qualifying pair ×bosBoost when its BoS matches the lean', () => {
  const s = {
    EUR: series(['up', 'up', 'up'], [0, 0.1, 0.3]),
    USD: series(['down', 'down', 'down'], [0, -0.1, -0.3]),   // EUR_USD & GBP_USD lean up vs USD
    GBP: series(['up', 'up', 'up'], [0, 0.05, 0.1]),
  };
  // At i=2 both EUR_USD (gap 0.6) and GBP_USD (gap 0.4) qualify. Give EUR_USD an up-BoS at i=2 only.
  const bosByBar = { EUR_USD: [null, null, { h1: 'up', h4: null }] };
  const ser = participationSeries(s, 0.2, { bosByBar, bosBoost: 2 });
  // EUR_USD 0.6×2 + GBP_USD 0.4×1 = 1.6; two qualifying pairs; one boosted.
  assert.ok(Math.abs(ser[2].sum - 1.6) < 1e-9, 'boosted sum = 0.6×2 + 0.4');
  assert.strictEqual(ser[2].count, 2);
  assert.strictEqual(ser[2].bos, 1, 'one pair in BoS at this bar');
  // A BoS pointing the WRONG way (against the up lean) does not boost and is not counted.
  const wrong = participationSeries(s, 0.2, { bosByBar: { EUR_USD: [null, null, { h1: 'down', h4: null }] }, bosBoost: 2 });
  assert.ok(Math.abs(wrong[2].sum - 1.0) < 1e-9, 'opposing BoS → no boost (0.6 + 0.4)');
  assert.strictEqual(wrong[2].bos, 0);
  // H4 alone (H1 absent) is NOT a BoS → no boost, not counted.
  const h4only = participationSeries(s, 0.2, { bosByBar: { EUR_USD: [null, null, { h1: null, h4: 'up' }] }, bosBoost: 2 });
  assert.ok(Math.abs(h4only[2].sum - 1.0) < 1e-9, 'H4-only → no boost (0.6 + 0.4)');
  assert.strictEqual(h4only[2].bos, 0);
  // Default boost is ×2 when opts omitted entirely → same as the explicit case with no bosByBar: no boost.
  const plain = participationSeries(s, 0.2);
  assert.ok(Math.abs(plain[2].sum - 1.0) < 1e-9);
  assert.strictEqual(plain[2].bos, 0);
});

test('participationSeries requireBos: only pairs with a lean-direction BoS add to the sum', () => {
  const s = {
    EUR: series(['up', 'up', 'up'], [0, 0.1, 0.3]),
    USD: series(['down', 'down', 'down'], [0, -0.1, -0.3]),   // EUR_USD (gap 0.6) & GBP_USD (gap 0.4) lean up
    GBP: series(['up', 'up', 'up'], [0, 0.05, 0.1]),
  };
  // Only EUR_USD has an up BoS at i=2. GBP_USD qualifies on gap but has NO BoS.
  const bosByBar = { EUR_USD: [null, null, { h1: 'up', h4: null }] };
  const ser = participationSeries(s, 0.2, { bosByBar, requireBos: true });
  // requireBos → GBP_USD excluded; sum = EUR_USD gap 0.6 only (NO ×boost), count 1, bos 1.
  assert.ok(Math.abs(ser[2].sum - 0.6) < 1e-9, 'only the BoS pair contributes, un-boosted');
  assert.strictEqual(ser[2].count, 1, 'the no-BoS pair is not counted');
  assert.strictEqual(ser[2].bos, 1);
  // Without requireBos, both pairs count — the default still ×2-boosts the BoS pair → 0.6×2 + 0.4 = 1.6.
  const open = participationSeries(s, 0.2, { bosByBar });
  assert.ok(Math.abs(open[2].sum - 1.6) < 1e-9, 'default counts the no-BoS pair too (BoS pair boosted)');
  assert.strictEqual(open[2].count, 2);
  // No BoS anywhere + requireBos → nothing contributes → 0.
  const none = participationSeries(s, 0.2, { requireBos: true });
  assert.strictEqual(none[2].sum, 0);
  assert.strictEqual(none[2].count, 0);
});

test('participationSeries collectPairs: each point lists its contributing pairs gap-desc', () => {
  const s = {
    EUR: series(['up', 'up', 'up'], [0, 0.1, 0.3]),
    USD: series(['down', 'down', 'down'], [0, -0.1, -0.3]),
    GBP: series(['up', 'up', 'up'], [0, 0.05, 0.1]),
  };
  const bosByBar = { EUR_USD: [null, null, { h1: 'up', h4: null }], GBP_USD: [null, null, { h1: 'up', h4: null }] };
  const ser = participationSeries(s, 0.2, { bosByBar, requireBos: true, collectPairs: true });
  assert.ok(Array.isArray(ser[2].pairs), 'pairs array attached');
  assert.deepStrictEqual(ser[2].pairs.map((x) => x.pair), ['EUR_USD', 'GBP_USD'], 'gap-desc order');
  assert.strictEqual(ser[2].pairs[0].leanUp, true);
  assert.strictEqual(ser[2].pairs[0].bos, true);
  assert.ok(Math.abs(ser[2].pairs[0].gap - 0.6) < 1e-9);
  // earlier bar (i=1): gaps are 0.2 / 0.1 (≤ 0.2 floor) → no contributors.
  assert.deepStrictEqual(ser[1].pairs, []);
  // Without collectPairs there is no `pairs` key (back-compatible).
  assert.strictEqual('pairs' in participationSeries(s, 0.2, { bosByBar, requireBos: true })[2], false);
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
  // gap = 0.18 (small but positive) with a BoS → alerts (above the 0.001 floor, no +0.200 floor).
  const small = { EUR: series(['up', 'up'], [0, 0.15]), USD: series(['down', 'down'], [0, -0.03]) };
  const rSmall = rankedSetups(small, { EUR_USD: 'up' }, { EUR_USD: { up: true, down: false } });
  assert.ok(Math.abs(rowFor(rSmall, 'EUR_USD').gap - 0.18) < 1e-9);
  assert.strictEqual(alertable(rSmall).length, 1, 'small positive gap alerts');
});

test('a gap at or below the 0.001 floor never alerts, even with a BoS or improvement', () => {
  assert.ok(Math.abs(GAP_FLOOR_PP - 0.001) < 1e-12, 'floor is 0.001 pp');
  // A freshly-formed setup: opposing bricks appear at the last bar, gap === 0 (and gapDelta === 0).
  const fresh = {
    EUR: series(['up', 'up', 'up'], [0, 0.1, 0.1]),   // EUR not moving at the flip bar
    USD: series([null, null, 'down'], [0, 0, 0]),       // USD brick confirms down only at the last bar
  };
  const rFresh = rankedSetups(fresh, { EUR_USD: 'up' }, { EUR_USD: { h1: 'up', h4: 'up' } });
  const r = rowFor(rFresh, 'EUR_USD');
  assert.ok(r && Math.abs(r.gap) < 1e-9, 'gap is ~0 at a just-formed setup');
  assert.strictEqual(alertable(rFresh).length, 0, 'BoS on a 0-gap setup does not alert');
  // A tiny positive gap of 0.0005 (≤ floor) with a BoS → still no alert.
  const tiny = { EUR: series(['up', 'up'], [0, 0.0003]), USD: series(['down', 'down'], [0, -0.0002]) };
  const rTiny = rankedSetups(tiny, { EUR_USD: 'up' }, { EUR_USD: { h1: 'up', h4: null } });
  assert.ok(Math.abs(rowFor(rTiny, 'EUR_USD').gap - 0.0005) < 1e-9, 'gap = 0.0005 (≤ floor)');
  assert.strictEqual(alertable(rTiny).length, 0, 'gap ≤ 0.001 is below the floor');
  // 0.0015 (> floor) with a BoS → alerts.
  const over = { EUR: series(['up', 'up'], [0, 0.001]), USD: series(['down', 'down'], [0, -0.0005]) };
  const rOver = rankedSetups(over, { EUR_USD: 'up' }, { EUR_USD: { h1: 'up', h4: null } });
  assert.ok(Math.abs(rowFor(rOver, 'EUR_USD').gap - 0.0015) < 1e-9, 'gap = 0.0015 (> floor)');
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
  assert.ok(Math.abs(r.gap - 1.8) < 1e-9, 'gap now = 0.9 + 0.9');          // (0.9) − (−0.9)
  // gap 1h ago (bar 1) = 0.1 + 0.1 = 0.2 → delta = 1.8 − 0.2 = 1.6
  assert.ok(Math.abs(r.gapDelta - 1.6) < 1e-9, 'gapDelta = gap_now − gap_1h_ago');
});

test('a young setup (< 1h old) reports its whole gain as gapDelta (clamped to setup start)', () => {
  // only 2 bars → the "1h ago" lookback clamps to the setup start, so momentum = the whole gap.
  const s = { EUR: series(['up', 'up'], [0, 0.3]), USD: series(['down', 'down'], [0, -0.3]) };
  const r = rowFor(rankedSetups(s, {}, {}), 'EUR_USD');
  assert.ok(Math.abs(r.gap - 0.6) < 1e-9);
  assert.ok(Math.abs(r.gapDelta - 0.6) < 1e-9, 'gapDelta clamps to start for a young setup');
});

test('a deteriorating setup (gap narrowing over the last hour) is not improving', () => {
  const s = {
    EUR: series(['up', 'up', 'up', 'up', 'up', 'up'], [0, 0.5, 0.5, 0.4, 0.3, 0.2]),
    USD: series(['down', 'down', 'down', 'down', 'down', 'down'], [0, -0.5, -0.5, -0.4, -0.3, -0.2]),
  };
  const rows = rankedSetups(s, {}, {});
  const r = rowFor(rows, 'EUR_USD');
  assert.ok(r.gap > 0, 'still ahead overall');
  // gap now = 0.4; gap 1h ago (bar 1) = 1.0 → delta = −0.6
  assert.ok(Math.abs(r.gapDelta + 0.6) < 1e-9, 'gap narrowing → negative delta');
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
  assert.ok(al[0].gapDelta > 0.15, 'gapDelta carried through for the email');
});

test('a positive but flat gap with no BoS does not alert (needs a BoS or improvement)', () => {
  const s = { EUR: flat('up', 0.25), USD: flat('down', -0.25) };
  const rows = rankedSetups(s, {}, {});
  const r = rowFor(rows, 'EUR_USD');
  assert.ok(r.gap > 0 && r.gapDelta < 0.15, 'ahead but not improving');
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

test('isImproving respects the pp threshold (default 0.15, ≥) and a custom minimum', () => {
  assert.strictEqual(isImproving({ gapDelta: 0.2 }), true);
  assert.strictEqual(isImproving({ gapDelta: 0.15 }), true);        // boundary is inclusive
  assert.strictEqual(isImproving({ gapDelta: 0.1499 }), false);
  assert.strictEqual(isImproving({ gapDelta: -0.3 }), false);
  assert.strictEqual(isImproving({ gapDelta: null }), false);
  assert.strictEqual(isImproving(null), false);
  assert.strictEqual(isImproving({ gapDelta: 0.05 }, 0.04), true);  // custom minimum
});
