'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { trackPerformance, businessDurationMs } = require('../../research/flow/performance');

const DAY = 86400000;
test('businessDurationMs excludes Saturday and Sunday', () => {
  // Fri 2026-12-04 12:00Z → Mon 2026-12-07 12:00Z = 3 calendar days, but Sat+Sun are skipped.
  const fri = Date.parse('2026-12-04T12:00:00Z'), mon = Date.parse('2026-12-07T12:00:00Z');
  assert.strictEqual(businessDurationMs(fri, mon, 0), DAY, 'Fri noon → Mon noon = 1 weekday-day');
  // A span wholly inside the weekend is zero.
  const sat = Date.parse('2026-12-05T00:00:00Z'), sun = Date.parse('2026-12-06T23:00:00Z');
  assert.strictEqual(businessDurationMs(sat, sun, 0), 0, 'Sat→Sun = 0');
  // A weekday-only span is unchanged.
  const tueA = Date.parse('2026-12-01T09:00:00Z'), tueB = Date.parse('2026-12-01T17:00:00Z');
  assert.strictEqual(businessDurationMs(tueA, tueB, 0), 8 * 3600000, 'Tue 8h unchanged');
  // tz shift: the weekend boundary follows the offset (EAT +3h).
  assert.ok(businessDurationMs(fri, mon, 3 * 3600000) === DAY, 'EAT offset still 1 weekday-day across this span');
});

const M15 = 15 * 60 * 1000;
// 10-bar synchronized timeline.
const N = 10;
const ms = Array.from({ length: N }, (_, i) => Date.parse('2026-12-01T00:00:00Z') + i * M15);

// EUR up throughout, USD down throughout → EUR_USD is a LONG setup from bar 0.
function baseSeries() {
  return {
    EUR: { ms, pp: ms.map((_, i) => +(i * 0.10).toFixed(4)), dir: ms.map(() => 'up'), formDir: ms.map(() => 'up') },
    USD: { ms, pp: ms.map((_, i) => +(-i * 0.10).toFixed(4)), dir: ms.map(() => 'down'), formDir: ms.map(() => 'down') },
  };
}
// price rises 10 pip/bar → favourable for a LONG.
const priceAt = (pair, atMs) => { const i = ms.indexOf(atMs); return i < 0 ? null : +(1.1000 + i * 0.0010).toFixed(5); };
const pipOf = () => 0.0001;

function maps(opts) {
  const daily = ms.map((_, i) => i >= (opts.dailyFrom) ? 'up' : null);
  const bos = ms.map((_, i) => i >= (opts.bosFrom) ? { h1: null, h4: 'up' } : null);
  const entry = ms.map((_, i) => i >= (opts.entryFrom) ? 'up' : null);
  return { dailyByBar: { EUR_USD: daily }, bosByBar: { EUR_USD: bos }, entryByBar: { EUR_USD: entry } };
}

test('trigger = first bar where daily + H4 + entry + form + gap all hold; perf signed by lean', () => {
  const m = maps({ dailyFrom: 2, bosFrom: 3, entryFrom: 4 });
  const rows = trackPerformance({ series: baseSeries(), pairs: ['EUR_USD'], priceAt, pipOf, ...m });
  assert.strictEqual(rows.length, 1);
  const r = rows[0];
  assert.strictEqual(r.triggerIdx, 4, 'entry (bar 4) is the last gate to come online → trigger at bar 4');
  assert.strictEqual(r.leanUp, true);
  // price at bar 4 = 1.1040, at bar 9 = 1.1090 → +50 pips favourable
  assert.ok(Math.abs(r.favPips - 50) < 1e-6, 'favourable pips: ' + r.favPips);
  assert.ok(r.favPct > 0, 'favourable %');
  assert.strictEqual(r.strong, 'EUR'); assert.strictEqual(r.weak, 'USD');
  assert.strictEqual(r.h4Now, 'up', 'H4 BoS direction at the cutoff');
  assert.strictEqual(r.h4NowAligned, true, 'H4 BoS at the cutoff agrees with the LONG lean');
});

test('h4NowAligned is false when the H4 BoS has lapsed by the cutoff, but the pair still shows', () => {
  // daily + entry hold throughout; H4 BoS present only bars 3..7, then gone at the cutoff (bars 8,9).
  const daily = ms.map(() => 'up');
  const bos = ms.map((_, i) => (i >= 3 && i <= 7) ? { h1: null, h4: 'up' } : null);
  const entry = ms.map((_, i) => i >= 4 ? 'up' : null);
  const rows = trackPerformance({ series: baseSeries(), pairs: ['EUR_USD'], priceAt, pipOf,
    dailyByBar: { EUR_USD: daily }, bosByBar: { EUR_USD: bos }, entryByBar: { EUR_USD: entry } });
  assert.strictEqual(rows.length, 1, 'triggered at bar 4 → still tracked');
  assert.strictEqual(rows[0].h4Now, null, 'no H4 BoS at the cutoff');
  assert.strictEqual(rows[0].h4NowAligned, false, 'not highlighted — H4 BoS lapsed');
});

test('minDurationMs hides setups whose weekday elapsed time is under the threshold', () => {
  // trigger at bar 8 (entry only aligns then) → elapsed = 1 bar = 15 min.
  const m = maps({ dailyFrom: 0, bosFrom: 0, entryFrom: 8 });
  const base = { series: baseSeries(), pairs: ['EUR_USD'], priceAt, pipOf, ...m };
  const shown = trackPerformance(base);
  assert.strictEqual(shown.length, 1, 'shown with no minimum');
  assert.ok(shown[0].durationMs < 3600000, 'under an hour of elapsed time');
  const hidden = trackPerformance({ ...base, minDurationMs: 3600000 });
  assert.strictEqual(hidden.length, 0, 'hidden when younger than 1 hour');
});

test('entry Renko never aligns → the pair is NOT tracked', () => {
  const daily = ms.map(() => 'up'), bos = ms.map(() => ({ h1: null, h4: 'up' })), entry = ms.map(() => 'down');
  const rows = trackPerformance({ series: baseSeries(), pairs: ['EUR_USD'], priceAt, pipOf,
    dailyByBar: { EUR_USD: daily }, bosByBar: { EUR_USD: bos }, entryByBar: { EUR_USD: entry } });
  assert.strictEqual(rows.length, 0, 'no entry alignment → no trigger → not shown');
});

test('H4 missing (only H1) → not tracked', () => {
  const daily = ms.map(() => 'up'), bos = ms.map(() => ({ h1: 'up', h4: null })), entry = ms.map(() => 'up');
  const rows = trackPerformance({ series: baseSeries(), pairs: ['EUR_USD'], priceAt, pipOf,
    dailyByBar: { EUR_USD: daily }, bosByBar: { EUR_USD: bos }, entryByBar: { EUR_USD: entry } });
  assert.strictEqual(rows.length, 0, 'H1-only BoS does not qualify');
});

test('a lean flip resets the episode; the trigger is found only in the CURRENT episode', () => {
  // USD turns up and EUR turns down from bar 5 → EUR_USD flips to SHORT; the LONG episode is over.
  const s = baseSeries();
  for (let i = 5; i < N; i++) {
    s.EUR.dir[i] = 'down'; s.EUR.formDir[i] = 'down'; s.USD.dir[i] = 'up'; s.USD.formDir[i] = 'up';
    // pp also reverses with the flip so the new SHORT episode's gap (USD now green) is positive
    s.EUR.pp[i] = +(0.5 - (i - 5) * 0.10).toFixed(4);
    s.USD.pp[i] = +(-0.5 + (i - 5) * 0.10).toFixed(4);
  }
  // Make the SHORT episode gate hold from bar 6, with falling price (favourable for a short).
  const daily = ms.map((_, i) => i >= 5 ? 'down' : 'up');
  const bos = ms.map((_, i) => i >= 6 ? { h1: null, h4: 'down' } : { h1: null, h4: 'up' });
  const entry = ms.map((_, i) => i >= 6 ? 'down' : 'up');
  // price falls after the flip so the short is favourable
  const priceFall = (pair, atMs) => { const i = ms.indexOf(atMs); return i < 0 ? null : +(1.1050 - i * 0.0010).toFixed(5); };
  const rows = trackPerformance({ series: s, pairs: ['EUR_USD'], priceAt: priceFall, pipOf,
    dailyByBar: { EUR_USD: daily }, bosByBar: { EUR_USD: bos }, entryByBar: { EUR_USD: entry } });
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].leanUp, false, 'now a SHORT');
  assert.strictEqual(rows[0].triggerIdx, 6, 'trigger is in the new SHORT episode, not the old LONG one');
  assert.ok(rows[0].favPips > 0, 'a falling price is favourable for the short');
});

test('hold-through-brief-dips: a lapse within tolerance keeps the episode; strict resets it', () => {
  // EUR_USD LONG from bar 0, but the opposition lapses (USD neutral/up) at bars 4–5 (30 min) then resumes.
  const s = baseSeries(); s.USD.dir[4] = 'up'; s.USD.dir[5] = 'up';
  const daily = ms.map(() => 'up'), bos = ms.map(() => ({ h1: null, h4: 'up' })), entry = ms.map(() => 'up');
  const m = { dailyByBar: { EUR_USD: daily }, bosByBar: { EUR_USD: bos }, entryByBar: { EUR_USD: entry } };

  const strict = trackPerformance({ series: s, pairs: ['EUR_USD'], priceAt, pipOf, ...m });   // flipTol 0
  assert.strictEqual(strict.length, 1);
  assert.strictEqual(strict[0].triggerIdx, 7, 'strict: the lapse ends the episode; it restarts at bar 6, trigger at 7');

  const bridged = trackPerformance({ series: s, pairs: ['EUR_USD'], priceAt, pipOf, flipToleranceMs: 3600000, ...m });
  assert.strictEqual(bridged.length, 1);
  assert.strictEqual(bridged[0].triggerIdx, 1, 'bridged: the 30-min lapse is held through; episode runs from bar 0, trigger at 1');
  assert.strictEqual(bridged[0].leanUp, true);
});

test('hold-through-brief-dips: a lapse LONGER than tolerance is NOT bridged (sustained break resets)', () => {
  // opposition lapses at bars 4–7 (60 min) then resumes at 8–9.
  const s = baseSeries(); [4, 5, 6, 7].forEach((i) => { s.USD.dir[i] = 'up'; });
  const daily = ms.map(() => 'up'), bos = ms.map(() => ({ h1: null, h4: 'up' })), entry = ms.map(() => 'up');
  const m = { dailyByBar: { EUR_USD: daily }, bosByBar: { EUR_USD: bos }, entryByBar: { EUR_USD: entry } };

  const tooShort = trackPerformance({ series: s, pairs: ['EUR_USD'], priceAt, pipOf, flipToleranceMs: 2700000, ...m }); // 45 min < 60 min lapse
  assert.strictEqual(tooShort.length, 1);
  assert.strictEqual(tooShort[0].triggerIdx, 9, '45-min tolerance cannot bridge a 60-min break → episode restarts at 8, trigger at 9');

  const long = trackPerformance({ series: s, pairs: ['EUR_USD'], priceAt, pipOf, flipToleranceMs: 2 * 3600000, ...m }); // 2h > 60 min
  assert.strictEqual(long[0].triggerIdx, 1, '2h tolerance bridges the 60-min break → episode from bar 0');
});

test('no active setup at the cutoff → not tracked', () => {
  const s = baseSeries();
  s.USD.dir[N - 1] = 'up';   // both up at the cutoff → no opposing setup
  const m = maps({ dailyFrom: 0, bosFrom: 0, entryFrom: 0 });
  const rows = trackPerformance({ series: s, pairs: ['EUR_USD'], priceAt, pipOf, ...m });
  assert.strictEqual(rows.length, 0);
});

// ── time-adjusted momentum: velocity, volatility-normalized velocity, acceleration, status ──────────
const M15b = 15 * 60 * 1000, Nb = 40;
const msB = Array.from({ length: Nb }, (_, i) => Date.parse('2026-12-01T00:00:00Z') + i * M15b);  // 40 bars = 9.75h, all weekday
// EUR up / USD down throughout → EUR_USD is a LONG setup from bar 0 (same shape for GBP/JPY when added).
function upDownSeries() {
  return {
    EUR: { ms: msB, pp: msB.map((_, i) => +(i * 0.10).toFixed(4)), dir: msB.map(() => 'up'), formDir: msB.map(() => 'up') },
    USD: { ms: msB, pp: msB.map((_, i) => +(-i * 0.10).toFixed(4)), dir: msB.map(() => 'down'), formDir: msB.map(() => 'down') },
  };
}
const gatesAllOn = (pair) => ({
  dailyByBar: { [pair]: msB.map(() => 'up') },
  bosByBar: { [pair]: msB.map(() => ({ h1: null, h4: 'up' })) },
  entryByBar: { [pair]: msB.map(() => 'up') },
});

test('velocity = move% ÷ elapsed hours; normalized = raw ÷ typical; null vol baseline keeps the row', () => {
  const price = (pair, atMs) => { const i = msB.indexOf(atMs); return i < 0 ? null : +(1.1000 + i * 0.0010).toFixed(5); };
  const base = { series: upDownSeries(), pairs: ['EUR_USD'], priceAt: price, pipOf: () => 0.0001, ...gatesAllOn('EUR_USD') };
  const r = trackPerformance({ ...base, hourlyVolPct: () => 0.10 })[0];
  const hours = r.durationMs / 3600000;
  assert.ok(Math.abs(r.rawVelPct - r.favPct / hours) < 1e-9, 'rawVelPct = favPct / elapsed hours');
  assert.ok(Math.abs(r.normVel - r.rawVelPct / 0.10) < 1e-9, 'normVel = rawVel ÷ typical hourly movement');
  assert.strictEqual(r.typHourlyPct, 0.10);
  const r2 = trackPerformance({ ...base, hourlyVolPct: () => null })[0];   // insufficient history
  assert.strictEqual(r2.normVel, null, 'no vol baseline → normVel null');
  assert.ok(r2.rawVelPct > 0, 'but the row is still produced with a raw velocity');
});

test('ranking is by normalized velocity: equal raw velocity, the lower-volatility pair ranks first', () => {
  const s = upDownSeries();
  s.GBP = { ms: msB, pp: msB.map((_, i) => +(i * 0.10).toFixed(4)), dir: msB.map(() => 'up'), formDir: msB.map(() => 'up') };
  s.JPY = { ms: msB, pp: msB.map((_, i) => +(-i * 0.10).toFixed(4)), dir: msB.map(() => 'down'), formDir: msB.map(() => 'down') };
  const price = (pair, atMs) => { const i = msB.indexOf(atMs); return i < 0 ? null : +(1.1000 + i * 0.0010).toFixed(5); };
  const gates = {
    dailyByBar: { EUR_USD: msB.map(() => 'up'), GBP_JPY: msB.map(() => 'up') },
    bosByBar: { EUR_USD: msB.map(() => ({ h1: null, h4: 'up' })), GBP_JPY: msB.map(() => ({ h1: null, h4: 'up' })) },
    entryByBar: { EUR_USD: msB.map(() => 'up'), GBP_JPY: msB.map(() => 'up') },
  };
  const rows = trackPerformance({ series: s, pairs: ['EUR_USD', 'GBP_JPY'], priceAt: price, pipOf: () => 0.0001,
    hourlyVolPct: (p) => (p === 'GBP_JPY' ? 0.10 : 0.20), ...gates });
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].pair, 'GBP_JPY', 'half the volatility → double the normalized velocity → ranks first');
  assert.ok(rows[0].normVel > rows[1].normVel);
  assert.ok(Math.abs(rows[0].rawVelPct - rows[1].rawVelPct) < 1e-9, 'identical raw velocity — only the vol baseline differs');
});

test('status: price moving against the trade → negative, and the velocity sign is preserved', () => {
  const fall = (pair, atMs) => { const i = msB.indexOf(atMs); return i < 0 ? null : +(1.1400 - i * 0.0010).toFixed(5); };
  const r = trackPerformance({ series: upDownSeries(), pairs: ['EUR_USD'], priceAt: fall, pipOf: () => 0.0001,
    hourlyVolPct: () => 0.10, ...gatesAllOn('EUR_USD') })[0];
  assert.ok(r.favPct < 0, 'a falling price is adverse for the LONG');
  assert.strictEqual(r.status, 'negative');
  assert.ok(r.normVel < 0, 'negative normalized velocity (ranks last)');
});

test('status: accelerating price → strong; decelerating → slowing (acceleration from the price path)', () => {
  const conv = (pair, atMs) => { const i = msB.indexOf(atMs); return i < 0 ? null : +(1.1000 + 0.00001 * i * i).toFixed(6); };     // convex ↑
  const conc = (pair, atMs) => { const i = msB.indexOf(atMs); return i < 0 ? null : +(1.1000 + 0.01 * Math.sqrt(i)).toFixed(6); }; // concave ↑
  const vol = { hourlyVolPct: () => 0.10 }, g = gatesAllOn('EUR_USD');
  const strong = trackPerformance({ series: upDownSeries(), pairs: ['EUR_USD'], priceAt: conv, pipOf: () => 0.0001, ...vol, ...g })[0];
  assert.ok(strong.favPct > 0 && strong.accelPctPerHr > 0, 'gaining momentum');
  assert.strictEqual(strong.status, 'strong');
  const slow = trackPerformance({ series: upDownSeries(), pairs: ['EUR_USD'], priceAt: conc, pipOf: () => 0.0001, ...vol, ...g })[0];
  assert.ok(slow.favPct > 0 && slow.accelPctPerHr < 0, 'losing momentum');
  assert.strictEqual(slow.status, 'slowing');
});

test('ranking is by QUALITY = normVel × cleanliness: same velocity, the CLEANER move ranks first', () => {
  const s = upDownSeries();
  s.GBP = { ms: msB, pp: msB.map((_, i) => +(i * 0.10).toFixed(4)), dir: msB.map(() => 'up'), formDir: msB.map(() => 'up') };
  s.JPY = { ms: msB, pp: msB.map((_, i) => +(-i * 0.10).toFixed(4)), dir: msB.map(() => 'down'), formDir: msB.map(() => 'down') };
  // Identical favourable ENDPOINTS and vol baseline for both pairs → identical normalized velocity;
  // only the PATH SHAPE differs, so Quality is decided purely by trend cleanliness.
  const price = (pair, atMs) => { const i = msB.indexOf(atMs); return i < 0 ? null : +(1.1000 + i * 0.0010).toFixed(5); };
  const gates = {
    dailyByBar: { EUR_USD: msB.map(() => 'up'), GBP_JPY: msB.map(() => 'up') },
    bosByBar: { EUR_USD: msB.map(() => ({ h1: null, h4: 'up' })), GBP_JPY: msB.map(() => ({ h1: null, h4: 'up' })) },
    entryByBar: { EUR_USD: msB.map(() => 'up'), GBP_JPY: msB.map(() => 'up') },
  };
  // EUR_USD walks a straight line (clean); GBP_JPY reaches the SAME endpoints but zig-zags hard (choppy).
  const pricePath = (pair, from, to) => {
    const idx = msB.map((m, i) => ({ m, i })).filter((x) => x.m >= from && x.m <= to).map((x) => x.i);
    if (pair === 'EUR_USD') return idx.map((i) => 1.1000 + i * 0.0010);
    return idx.map((i, k) => (k === 0 || k === idx.length - 1) ? (1.1000 + i * 0.0010) : (1.1000 + i * 0.0010 + (k % 2 ? 0.02 : -0.02)));
  };
  const rows = trackPerformance({ series: s, pairs: ['EUR_USD', 'GBP_JPY'], priceAt: price, pipOf: () => 0.0001,
    hourlyVolPct: () => 0.10, pricePath, ...gates });
  assert.strictEqual(rows.length, 2);
  assert.ok(Math.abs(rows[0].normVel - rows[1].normVel) < 1e-9, 'identical normalized velocity — only the path shape differs');
  assert.strictEqual(rows[0].pair, 'EUR_USD', 'the cleaner (straighter) move wins on quality');
  assert.ok(rows[0].efficiency > rows[1].efficiency, 'cleaner path → higher efficiency');
  assert.ok(rows[0].efficiency <= 1 && rows[1].efficiency >= 0, 'efficiency bounded 0..1');
  assert.ok(rows[0].qualityScore > rows[1].qualityScore, 'quality = normVel × efficiency orders the cleaner move first');
});

test('windowMs: ranking uses the trailing window — a recent mover beats one that moved early then went quiet', () => {
  const M15c = 15 * 60 * 1000, Nc = 100;                                   // 25h, Tue→Wed, all weekday
  const msC = Array.from({ length: Nc }, (_, i) => Date.parse('2026-12-01T00:00:00Z') + i * M15c);
  const up = () => 'up', dn = () => 'down';
  const series = {
    EUR: { ms: msC, pp: msC.map((_, i) => +(i * 0.10).toFixed(4)), dir: msC.map(up), formDir: msC.map(up) },
    USD: { ms: msC, pp: msC.map((_, i) => +(-i * 0.10).toFixed(4)), dir: msC.map(dn), formDir: msC.map(dn) },
    GBP: { ms: msC, pp: msC.map((_, i) => +(i * 0.10).toFixed(4)), dir: msC.map(up), formDir: msC.map(up) },
    JPY: { ms: msC, pp: msC.map((_, i) => +(-i * 0.10).toFixed(4)), dir: msC.map(dn), formDir: msC.map(dn) },
  };
  // EUR_USD rises over bars 0..40 then FLAT; GBP_JPY flat until bar 52 then rises — so over the LAST 12h
  // (bars 51..99) EUR_USD is quiet and GBP_JPY is the mover. Both are net-positive since the trigger.
  const priceFn = (pair, atMs) => {
    const i = msC.indexOf(atMs); if (i < 0) return null;
    if (pair === 'EUR_USD') return +(1.1000 + Math.min(i, 40) * 0.0010).toFixed(5);
    if (pair === 'GBP_JPY') return +(1.1000 + Math.max(0, i - 52) * 0.0010).toFixed(5);
    return null;
  };
  const pricePath = (pair, from, to) => msC.filter((m) => m >= from && m <= to).map((m) => priceFn(pair, m));
  const gates = {
    dailyByBar: { EUR_USD: msC.map(up), GBP_JPY: msC.map(up) },
    bosByBar: { EUR_USD: msC.map(() => ({ h1: null, h4: 'up' })), GBP_JPY: msC.map(() => ({ h1: null, h4: 'up' })) },
    entryByBar: { EUR_USD: msC.map(up), GBP_JPY: msC.map(up) },
  };
  const rows = trackPerformance({ series, pairs: ['EUR_USD', 'GBP_JPY'], priceAt: priceFn, pipOf: () => 0.0001,
    hourlyVolPct: () => 0.10, pricePath, windowMs: 12 * 3600000, ...gates });
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].pair, 'GBP_JPY', 'the pair moving in the last 12h ranks first');
  assert.ok(Math.abs(rows[0].windowHours - 12) < 1e-6, 'window is 12 trading hours');
  assert.ok(rows[0].windowMovePct > 0.3, 'GBP_JPY moved favourably over the last 12h');
  const eur = rows.find((r) => r.pair === 'EUR_USD');
  assert.ok(Math.abs(eur.windowMovePct) < 1e-6, 'EUR_USD was flat over the last 12h');
  assert.ok(eur.favPct > 0, 'but EUR_USD is still net-positive since the trigger (full trade shown)');
  assert.strictEqual(eur.qualityScore, null, 'a flat recent window → no velocity/cleanliness → no quality → sorts last');
});

test('combinedScore blends overall pace × recent quality; a pair strong on BOTH outranks one strong on only one', () => {
  const M15c = 15 * 60 * 1000, Nc = 100;
  const msC = Array.from({ length: Nc }, (_, i) => Date.parse('2026-12-01T00:00:00Z') + i * M15c);
  const up = () => 'up', dn = () => 'down';
  const mk = () => ({
    EUR: { ms: msC, pp: msC.map((_, i) => +(i * 0.10).toFixed(4)), dir: msC.map(up), formDir: msC.map(up) },
    USD: { ms: msC, pp: msC.map((_, i) => +(-i * 0.10).toFixed(4)), dir: msC.map(dn), formDir: msC.map(dn) },
    GBP: { ms: msC, pp: msC.map((_, i) => +(i * 0.10).toFixed(4)), dir: msC.map(up), formDir: msC.map(up) },
    JPY: { ms: msC, pp: msC.map((_, i) => +(-i * 0.10).toFixed(4)), dir: msC.map(dn), formDir: msC.map(dn) },
  });
  // EUR_USD: steady straight climb the WHOLE trade (good overall AND cleanly moving recently).
  // GBP_JPY: big early climb then DEAD FLAT for the last 24h (good overall pace, but quiet/none now).
  const cut = msC[Nc - 1];
  const priceFn = (pair, atMs) => {
    const i = msC.indexOf(atMs); if (i < 0) return null;
    if (pair === 'EUR_USD') return +(1.1000 + i * 0.0010).toFixed(5);
    if (pair === 'GBP_JPY') return +(1.1000 + Math.min(i, Nc - 1 - 96) * 0.0010 * 25).toFixed(5); // all the move in the first 4 bars, then flat
    return null;
  };
  const pricePath = (pair, from, to) => msC.filter((m) => m >= from && m <= to).map((m) => priceFn(pair, m));
  const gates = {
    dailyByBar: { EUR_USD: msC.map(up), GBP_JPY: msC.map(up) },
    bosByBar: { EUR_USD: msC.map(() => ({ h1: null, h4: 'up' })), GBP_JPY: msC.map(() => ({ h1: null, h4: 'up' })) },
    entryByBar: { EUR_USD: msC.map(up), GBP_JPY: msC.map(up) },
  };
  const rows = trackPerformance({ series: mk(), pairs: ['EUR_USD', 'GBP_JPY'], priceAt: priceFn, pipOf: () => 0.0001,
    hourlyVolPct: () => 0.10, pricePath, windowMs: 24 * 3600000, ...gates });
  assert.strictEqual(rows.length, 2);
  const eur = rows.find((r) => r.pair === 'EUR_USD'), gj = rows.find((r) => r.pair === 'GBP_JPY');
  assert.ok(eur.overallNormVel > 0 && gj.overallNormVel > 0, 'both are good overall trades');
  assert.strictEqual(rows[0].pair, 'EUR_USD', 'strong on BOTH factors ranks first');
  assert.strictEqual(gj.qualityScore, null, 'GBP_JPY stalled over the last 24h → no recent quality');
  assert.strictEqual(gj.combinedScore, null, 'so its combined score is null → pulled to the bottom despite a strong overall trade');
  // combined is the signed geometric mean of the two factors
  assert.ok(eur.combinedScore > 0 && Math.abs(eur.combinedScore - Math.sqrt(eur.overallNormVel * eur.qualityScore)) < 1e-9,
    'combined = √(overall × recent) when both positive');
});

test('maxFavPips tracks the PEAK favourable pips (MFE); atMax/pipsFromMax reflect a pull-back from it', () => {
  const M15c = 15 * 60 * 1000, Nc = 60;
  const msC = Array.from({ length: Nc }, (_, i) => Date.parse('2026-12-01T00:00:00Z') + i * M15c);
  const up = () => 'up', dn = () => 'down';
  const mk = () => ({
    EUR: { ms: msC, pp: msC.map((_, i) => +(i * 0.10).toFixed(4)), dir: msC.map(up), formDir: msC.map(up) },
    USD: { ms: msC, pp: msC.map((_, i) => +(-i * 0.10).toFixed(4)), dir: msC.map(dn), formDir: msC.map(dn) },
  });
  // EUR_USD long: price climbs to a peak at bar 40 (+0.0050 → +50 pips) then pulls back to +0.0030 (+30 pips).
  const priceFn = (pair, atMs) => {
    const i = msC.indexOf(atMs); if (i < 0) return null;
    const up40 = Math.min(i, 40) * 0.0001;                 // climb 1 pip/bar to bar 40 → +40 ... scale below
    const peak = 1.1000 + Math.min(i, 40) * 0.000125;      // +0.0050 at bar 40 (50 pips)
    const back = (i > 40) ? (i - 40) * 0.0001 : 0;         // fall 1 pip/bar after the peak
    return +(peak - back).toFixed(5);
  };
  const pricePath = (pair, from, to) => msC.filter((m) => m >= from && m <= to).map((m) => priceFn(pair, m));
  const gates = {
    dailyByBar: { EUR_USD: msC.map(up) },
    bosByBar: { EUR_USD: msC.map(() => ({ h1: null, h4: 'up' })) },
    entryByBar: { EUR_USD: msC.map(up) },
  };
  const rows = trackPerformance({ series: mk(), pairs: ['EUR_USD'], priceAt: priceFn, pipOf: () => 0.0001,
    hourlyVolPct: () => 0.10, pricePath, ...gates });
  assert.strictEqual(rows.length, 1);
  const r = rows[0];
  assert.ok(r.maxFavPips > 40, `peak well above 40 pips, got ${r.maxFavPips}`);
  assert.ok(r.maxFavPips - r.favPips > 15, `current ~20 pips below the peak, gap ${r.maxFavPips - r.favPips}`);
  assert.strictEqual(r.atMax, false, 'pulled back from the peak → not at a new max');
  assert.ok(Math.abs(r.pipsFromMax - (r.maxFavPips - r.favPips)) < 1e-6, 'pipsFromMax = peak − current');

  // When an mfePricePath (H1 closes) is supplied, the MFE uses IT, not the finer pricePath. Here the H1
  // path tops out LOWER than the M15 peak, so maxFavPips must follow the H1 path (clearly below the M15 one).
  const h1Path = () => [1.1000, 1.1020, 1.1035, 1.1030];   // H1 closes top at 1.1035 (< the M15 peak ~1.1050)
  const rows2 = trackPerformance({ series: mk(), pairs: ['EUR_USD'], priceAt: priceFn, pipOf: () => 0.0001,
    hourlyVolPct: () => 0.10, pricePath, mfePricePath: h1Path, ...gates });
  assert.ok(rows2[0].maxFavPips > 0 && rows2[0].maxFavPips < r.maxFavPips - 10,
    `MFE follows the lower H1 path (${rows2[0].maxFavPips}) vs the M15 peak (${r.maxFavPips})`);
});

test('renkoWindowMs>0 ranks by NET in-trend bricks (per-pair-calibrated step), curRun breaks ties', () => {
  const M15c = 15 * 60 * 1000, Nc = 100;
  const msC = Array.from({ length: Nc }, (_, i) => Date.parse('2026-12-01T00:00:00Z') + i * M15c);
  const up = () => 'up', dn = () => 'down';
  const mk = () => ({
    EUR: { ms: msC, pp: msC.map((_, i) => +(i * 0.10).toFixed(4)), dir: msC.map(up), formDir: msC.map(up) },
    USD: { ms: msC, pp: msC.map((_, i) => +(-i * 0.10).toFixed(4)), dir: msC.map(dn), formDir: msC.map(dn) },
    GBP: { ms: msC, pp: msC.map((_, i) => +(i * 0.10).toFixed(4)), dir: msC.map(up), formDir: msC.map(up) },
    JPY: { ms: msC, pp: msC.map((_, i) => +(-i * 0.10).toFixed(4)), dir: msC.map(dn), formDir: msC.map(dn) },
  });
  // EUR_USD: a long, steady one-direction climb → many net in-trend bricks.
  // GBP_JPY: climbs then chops back and forth → fewer NET bricks (counter-bricks cancel in-trend ones).
  const priceFn = (pair, atMs) => {
    const i = msC.indexOf(atMs); if (i < 0) return null;
    if (pair === 'EUR_USD') return +(1.1000 + i * 0.0010).toFixed(5);
    if (pair === 'GBP_JPY') return +(1.1000 + (i * 0.0010) + (i % 2 ? 0.0009 : -0.0009)).toFixed(5); // saw-tooth around the same drift
    return null;
  };
  const pricePath = (pair, from, to) => msC.filter((m) => m >= from && m <= to).map((m) => priceFn(pair, m));
  const gates = {
    dailyByBar: { EUR_USD: msC.map(up), GBP_JPY: msC.map(up) },
    bosByBar: { EUR_USD: msC.map(() => ({ h1: null, h4: 'up' })), GBP_JPY: msC.map(() => ({ h1: null, h4: 'up' })) },
    entryByBar: { EUR_USD: msC.map(up), GBP_JPY: msC.map(up) },
  };
  const rows = trackPerformance({ series: mk(), pairs: ['EUR_USD', 'GBP_JPY'], priceAt: priceFn, pipOf: () => 0.0001,
    hourlyVolPct: () => 0.10, pricePath, renkoWindowMs: 48 * 3600000, renkoStepMult: 3, ...gates });
  assert.strictEqual(rows.length, 2);
  const eur = rows.find((r) => r.pair === 'EUR_USD'), gj = rows.find((r) => r.pair === 'GBP_JPY');
  assert.ok(eur.netBricks != null && gj.netBricks != null, 'both have a Renko score');
  assert.ok(eur.renkoStepPct > 0, 'step is calibrated from the pair\'s own movement');
  assert.ok(eur.netBricks > gj.netBricks, 'the steady climber has more NET in-trend bricks than the chopper');
  assert.strictEqual(rows[0].pair, 'EUR_USD', 'ranked by net bricks');
});

test('efficiency null (no pricePath) → quality null → falls back to normalized-velocity ordering', () => {
  const price = (pair, atMs) => { const i = msB.indexOf(atMs); return i < 0 ? null : +(1.1000 + i * 0.0010).toFixed(5); };
  const r = trackPerformance({ series: upDownSeries(), pairs: ['EUR_USD'], priceAt: price, pipOf: () => 0.0001,
    hourlyVolPct: () => 0.10, ...gatesAllOn('EUR_USD') })[0];
  assert.strictEqual(r.efficiency, null, 'no price path → no cleanliness');
  assert.strictEqual(r.qualityScore, null, 'no quality score without cleanliness');
  assert.ok(r.normVel > 0, 'row still produced and still velocity-ranked via the fallback');
});
