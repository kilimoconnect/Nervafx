'use strict';
const test = require('node:test');
const assert = require('node:assert');

// Stub the module-level deps BEFORE requiring strengthTopAlerts (it destructures them at load).
const cs = require('../../api/currency-strength');
const dbload = require('../../research/comparison/dbload');
const email = require('../../src/emailService');
let FAKE_STR = null;
let PRICES = {};           // price "now" per pair the stubbed M15 loader returns
let sentCount = 0;
let lastTemplate = null;
cs.computeStrengthData = async () => FAKE_STR;
dbload.loadM15Parallel = async (sb, pairs) => {
  const out = {};
  pairs.forEach((p) => { if (PRICES[p] != null) out[p] = [{ openMs: 1000, close: PRICES[p] }]; });
  return out;
};
email.sendBulk = async (recips, template) => { sentCount += 1; lastTemplate = template; return recips; }; // non-empty ⇒ "sent"
const { runStrengthTopAlerts } = require('../../src/strengthTopAlerts');

// Price Strength board. `pairs` is the ordered ranking (first 3 = top-3, first 10 = gate pool). Each entry
// may set {pair, score, gapChgPct, bos}. Defaults fill out to 10 widening non-top pairs.
const strBoard = (pairs) => {
  const list = pairs.slice();
  for (let i = list.length; i < 10; i++) list.push({ pair: 'F' + i + '_Q', score: 0.3 - i * 0.02, gapChgPct: 5 });
  return {
    ok: true, available: true, asOfUtc: '2026-12-29T06:00:00.000Z', dataMs: Date.now(),
    pairScores: list.map((p, i) => ({
      pair: p.pair, score: p.score != null ? p.score : (0.5 - i * 0.03),
      rankScore: 1 - i * 0.05, gapChgPct: p.gapChgPct != null ? p.gapChgPct : 5,
      structComp: 0.6, bos: p.bos || {},
    })),
  };
};
// A top-3 pair with a full BoS in its (up) direction, so the BoS gate is satisfied by default.
const up = (pair, score = 0.5, gap = 5) => ({ pair, score, gapChgPct: gap, bos: { m15: 'up', h4: 'up', h1: 'up' } });
const plain = (pair, score = 0.4, gap = 5) => ({ pair, score, gapChgPct: gap, bos: {} });

test.beforeEach(() => {
  FAKE_STR = strBoard([up('EUR_USD'), plain('GBP_USD', 0.45), plain('AUD_USD', 0.42)]);
  PRICES = { EUR_USD: 1.1000, GBP_USD: 1.2500, AUD_USD: 0.6500 };
  sentCount = 0; lastTemplate = null;
});

// Minimal chainable Supabase mock. `state` = the flow_strength_top_state row (or null). Recipients fixed.
function makeSb(state) {
  const captured = { upserts: [] };
  const builder = (table) => {
    const b = {
      select() { return b; },
      eq() { return b; },
      order() { return b; },
      maybeSingle: async () => ({ data: table === 'flow_strength_top_state' ? state : null, error: null }),
      upsert: async (row) => { captured.upserts.push(row); return { error: null }; },
      insert: async () => ({ error: null }),
      then: (resolve) => resolve({ data: table === 'bos_alert_recipients' ? [{ email: 'a@b.com' }] : null, error: null }),
    };
    return b;
  };
  return { from: (t) => builder(t), _captured: captured };
}
const snap = (arr) => arr.map((s) => ({ pair: s.pair, dir: s.dir || 'up', entryPrice: s.entryPrice, entryUtc: '2026-12-28T00:00:00Z', maxFavPips: s.maxFavPips || 0 }));

test('first run (no state) → seeds the current top-3 silently, no email', async () => {
  const sb = makeSb(null);
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, false);
  assert.match(out.reason, /seeded baseline/);
  assert.strictEqual(sentCount, 0);
  assert.strictEqual(sb._captured.upserts.length, 1);
  assert.deepStrictEqual(sb._captured.upserts[0].top_pairs, ['EUR_USD', 'GBP_USD', 'AUD_USD']);
});

test('stale #1-era row (no top_pairs) → treated as first run, re-seeds silently', async () => {
  const sb = makeSb({ top_pairs: null, snapshot: null });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.match(out.reason, /seeded baseline/);
  assert.strictEqual(sentCount, 0);
});

test('top-3 SET CHANGE with gates open → sends a change email', async () => {
  const sb = makeSb({ top_pairs: ['ZZZ_Q', 'YYY_Q', 'XXX_Q'], snapshot: [] });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, true);
  assert.strictEqual(out.event, 'change');
  assert.strictEqual(out.sent, true);
  assert.strictEqual(sentCount, 1);
  assert.strictEqual(sb._captured.upserts.length, 1);
});

test('reorder within the same top-3 → NOT a change (no send)', async () => {
  // Same three pairs, different order in state → setKey equal → not changed.
  const sb = makeSb({ top_pairs: ['AUD_USD', 'EUR_USD', 'GBP_USD'], snapshot: snap([
    { pair: 'EUR_USD', entryPrice: 1.1000 }, { pair: 'GBP_USD', entryPrice: 1.2500 }, { pair: 'AUD_USD', entryPrice: 0.6500 },
  ]) });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, false);
  assert.strictEqual(out.newMax, false);
  assert.match(out.reason, /unchanged, no new max/);
  assert.strictEqual(sentCount, 0);
});

test('gap-widening gate: ≤69% widening → suppressed (no send, no persist)', async () => {
  // Make only 5 of the top-10 widen (the 3 top + 2 fillers), rest narrow.
  FAKE_STR = strBoard([up('EUR_USD', 0.5, 5), plain('GBP_USD', 0.45, 5), plain('AUD_USD', 0.42, 5),
    plain('F3_Q', 0.3, 5), plain('F4_Q', 0.28, 5), plain('F5_Q', 0.26, -5), plain('F6_Q', 0.24, -5),
    plain('F7_Q', 0.22, -5), plain('F8_Q', 0.2, -5), plain('F9_Q', 0.18, -5)]);
  const sb = makeSb({ top_pairs: ['ZZZ_Q', 'YYY_Q', 'XXX_Q'], snapshot: [] });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, true);
  assert.strictEqual(out.sent, false);
  assert.match(out.reason, /gap widening 50% ≤ 69%/);
  assert.strictEqual(sentCount, 0);
  assert.strictEqual(sb._captured.upserts.length, 0);
});

test('BoS gate: no top-3 pair has ≥2 of H4/H1/M15 → suppressed', async () => {
  // Each pair has at most ONE BoS aligned (EUR none, GBP M15 only, AUD H4 only) → gate not met.
  FAKE_STR = strBoard([plain('EUR_USD', 0.5), { pair: 'GBP_USD', score: 0.45, gapChgPct: 5, bos: { m15: 'up' } }, { pair: 'AUD_USD', score: 0.42, gapChgPct: 5, bos: { h4: 'up' } }]);
  const sb = makeSb({ top_pairs: ['ZZZ_Q', 'YYY_Q', 'XXX_Q'], snapshot: [] });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.sent, false);
  assert.match(out.reason, /no ≥2-of-3 \(H4\/H1\/M15\) BoS/);
  assert.strictEqual(sentCount, 0);
});

test('BoS gate: one top-3 pair with H1+M15 only (no H4) → sends', async () => {
  FAKE_STR = strBoard([plain('EUR_USD', 0.5), { pair: 'GBP_USD', score: 0.45, gapChgPct: 5, bos: { m15: 'up', h1: 'up' } }, plain('AUD_USD', 0.42)]);
  const sb = makeSb({ top_pairs: ['ZZZ_Q', 'YYY_Q', 'XXX_Q'], snapshot: [] });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.sent, true);
  assert.strictEqual(sentCount, 1);
});

test('BoS gate: one top-3 pair with H4+H1 only (no M15) → sends', async () => {
  FAKE_STR = strBoard([plain('EUR_USD', 0.5), { pair: 'GBP_USD', score: 0.45, gapChgPct: 5, bos: { h4: 'up', h1: 'up' } }, plain('AUD_USD', 0.42)]);
  const sb = makeSb({ top_pairs: ['ZZZ_Q', 'YYY_Q', 'XXX_Q'], snapshot: [] });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.sent, true);
  assert.strictEqual(sentCount, 1);
});

test('NEW MAX: a top-3 pair makes a new favourable-pips high (set unchanged) → sends as newmax', async () => {
  PRICES = { EUR_USD: 1.1030, GBP_USD: 1.2500, AUD_USD: 0.6500 }; // EUR_USD +30 pips from entry 1.1000
  const sb = makeSb({ top_pairs: ['EUR_USD', 'GBP_USD', 'AUD_USD'], snapshot: snap([
    { pair: 'EUR_USD', entryPrice: 1.1000, maxFavPips: 10 },
    { pair: 'GBP_USD', entryPrice: 1.2500, maxFavPips: 0 },
    { pair: 'AUD_USD', entryPrice: 0.6500, maxFavPips: 0 },
  ]) });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, false);
  assert.strictEqual(out.newMax, true);
  assert.strictEqual(out.event, 'newmax');
  assert.strictEqual(out.sent, true);
  assert.strictEqual(out.newMaxPairs[0].pair, 'EUR_USD');
  assert.ok(Math.abs(out.newMaxPairs[0].favPips - 30) < 0.01);
});

test('NEW MAX de-dup: favPips not above the stored peak + EPS → no send', async () => {
  PRICES = { EUR_USD: 1.1030, GBP_USD: 1.2500, AUD_USD: 0.6500 }; // +30, but stored peak already 30
  const sb = makeSb({ top_pairs: ['EUR_USD', 'GBP_USD', 'AUD_USD'], snapshot: snap([
    { pair: 'EUR_USD', entryPrice: 1.1000, maxFavPips: 30 },
    { pair: 'GBP_USD', entryPrice: 1.2500, maxFavPips: 0 },
    { pair: 'AUD_USD', entryPrice: 0.6500, maxFavPips: 0 },
  ]) });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.newMax, false);
  assert.match(out.reason, /unchanged, no new max/);
  assert.strictEqual(sentCount, 0);
});

test('email: change renders the top-3 cards, the top-10 and the widening badge', () => {
  const { strengthTopEmail } = require('../../src/emailService');
  const strengthTop = Array.from({ length: 10 }, (_, i) => ({ pair: 'P' + i + '_Q', score: 0.5 - i * 0.03, gapChgPct: 5, structComp: 0.6 }));
  const html = strengthTopEmail({
    asOfUtc: '2026-12-29T06:00:00Z', event: 'change', prevTop: ['OLD_X', 'OLD_Y', 'OLD_Z'],
    top3: [
      { pair: 'EUR_USD', dir: 'up', score: 0.5, favPips: null, bosCombo: 'H4+M15', isNewMax: false },
      { pair: 'GBP_USD', dir: 'down', score: -0.4, favPips: 12, bosCombo: null, isNewMax: false },
      { pair: 'AUD_USD', dir: 'up', score: 0.3, favPips: 5, bosCombo: 'H1+M15', isNewMax: false },
    ],
    widening: { inc: 8, n: 10, frac: 0.8, met: true }, strengthTop,
  }).html;
  assert.ok(html.includes('top 3 changed'), 'change heading present');
  assert.ok(html.includes('EUR/USD') && html.includes('GBP/USD') && html.includes('AUD/USD'), 'all 3 pairs shown');
  assert.ok(html.includes('BoS H4+M15') && html.includes('BoS H1+M15'), 'qualifying BoS combos shown');
  assert.ok(html.includes('Top 10 — Price Strength'), 'top-10 list present');
  assert.ok(html.includes('8/10 gaps widening'), 'widening badge present');
});
