'use strict';
const test = require('node:test');
const assert = require('node:assert');

// Stub the module-level deps BEFORE requiring strengthTopAlerts (it destructures them at load).
const cs = require('../../api/currency-strength');
const dbload = require('../../research/comparison/dbload');
const email = require('../../src/emailService');
let FAKE_STR = null;
let PRICE = null;          // price "now" the stubbed M15 loader returns for the #1 pair
let sentCount = 0;
let lastTemplate = null;
cs.computeStrengthData = async () => FAKE_STR;
dbload.loadM15Parallel = async (sb, pairs) => {
  const p = pairs[0];
  return { [p]: (PRICE == null ? [] : [{ openMs: 1000, close: PRICE }]) };
};
email.sendBulk = async (recips, template) => { sentCount += 1; lastTemplate = template; return recips; }; // non-empty ⇒ "sent"
const { runStrengthTopAlerts } = require('../../src/strengthTopAlerts');

// Price Strength board. #1 = pairScores[0] (highest rankScore). nWiden of the 10 have a widening Gap Δ1h.
// bos sets the #1 pair's BoS directions; others carry no BoS. Default: all widening + full BoS → gates open.
const strBoard = ({ top1 = 'EUR_USD', dir = 'up', nWiden = 10, bos, score = 0.5 } = {}) => ({
  ok: true, available: true, asOfUtc: '2026-12-25T06:00:00.000Z', dataMs: Date.now(),
  pairScores: Array.from({ length: 10 }, (_, i) => ({
    pair: i === 0 ? top1 : ('P' + i + '_Q'),
    score: i === 0 ? score : (0.4 - i * 0.03),
    rankScore: 1 - i * 0.05,
    gapChgPct: i < nWiden ? 5 : -5,
    structComp: 0.6,
    bos: i === 0 ? (bos || { m15: dir, h4: dir, h1: dir }) : {},
  })),
});
test.beforeEach(() => { FAKE_STR = strBoard(); PRICE = 1.1000; sentCount = 0; lastTemplate = null; });

// Minimal chainable Supabase mock. `state` = the flow_strength_top_state row (or null). Recipients fixed.
function makeSb(state) {
  const captured = { upserts: [], inserts: [] };
  const builder = (table) => {
    const b = {
      select() { return b; },
      eq() { return b; },
      order() { return b; },
      maybeSingle: async () => ({ data: table === 'flow_strength_top_state' ? state : null, error: null }),
      upsert: async (row) => { captured.upserts.push(row); return { error: null }; },
      insert: async (row) => { captured.inserts.push(row); return { error: null }; },
      then: (resolve) => resolve({ data: table === 'bos_alert_recipients' ? [{ email: 'a@b.com' }] : null, error: null }),
    };
    return b;
  };
  return { from: (t) => builder(t), _captured: captured };
}

test('first run (no state) → seeds the current #1 silently, no email', async () => {
  const sb = makeSb(null);
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, false);
  assert.match(out.reason, /seeded baseline/);
  assert.strictEqual(sentCount, 0);
  assert.strictEqual(sb._captured.upserts.length, 1, 'baseline seeded');
  assert.strictEqual(sb._captured.upserts[0].top1, 'EUR_USD');
});

test('#1 CHANGE with gates open → sends a change email', async () => {
  const sb = makeSb({ top1: 'GBP_USD', dir: 'up', entry_price: 1.2, max_fav_pips: 0 });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, true);
  assert.strictEqual(out.event, 'change');
  assert.strictEqual(out.sent, true);
  assert.strictEqual(sentCount, 1);
  assert.strictEqual(sb._captured.upserts.length, 1, 'state persisted after send');
  assert.strictEqual(sb._captured.upserts[0].max_fav_pips, 0, 'monitoring restarts for the new #1');
});

test('gap-widening gate: ≤69% widening → suppressed (no send, no persist)', async () => {
  FAKE_STR = strBoard({ nWiden: 5 }); // 50% ≤ 69%
  const sb = makeSb({ top1: 'GBP_USD', dir: 'up', entry_price: 1.2, max_fav_pips: 0 });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, true);
  assert.strictEqual(out.sent, false);
  assert.match(out.reason, /gap widening 50% ≤ 69%/);
  assert.strictEqual(sentCount, 0);
  assert.strictEqual(sb._captured.upserts.length, 0, 'state not persisted while suppressed');
});

test('BoS gate: no M15 BoS on the #1 → suppressed', async () => {
  FAKE_STR = strBoard({ bos: { h4: 'up', h1: 'up', m15: null } });
  const sb = makeSb({ top1: 'GBP_USD', dir: 'up', entry_price: 1.2, max_fav_pips: 0 });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.sent, false);
  assert.match(out.reason, /no M15 BoS/);
  assert.strictEqual(sentCount, 0);
  assert.strictEqual(sb._captured.upserts.length, 0);
});

test('BoS gate: M15 BoS but no H4/H1 on the #1 → suppressed', async () => {
  FAKE_STR = strBoard({ bos: { m15: 'up' } });
  const sb = makeSb({ top1: 'GBP_USD', dir: 'up', entry_price: 1.2, max_fav_pips: 0 });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.sent, false);
  assert.match(out.reason, /no H4\/H1 BoS/);
  assert.strictEqual(sentCount, 0);
});

test('BoS gate: H1 + M15 only (no H4) → sends (combo H1+M15)', async () => {
  FAKE_STR = strBoard({ bos: { m15: 'up', h1: 'up' } });
  const sb = makeSb({ top1: 'GBP_USD', dir: 'up', entry_price: 1.2, max_fav_pips: 0 });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.sent, true);
  assert.strictEqual(out.bosCombo, 'H1+M15');
  assert.strictEqual(sentCount, 1);
});

test('NEW MAX: same #1 makes a new favourable-pips high → sends as newmax', async () => {
  // entry 1.1000, now 1.1030 → +30 pips > stored peak 10 (+EPS) → new max.
  PRICE = 1.1030;
  const sb = makeSb({ top1: 'EUR_USD', dir: 'up', entry_price: 1.1000, entry_utc: '2026-12-24T00:00:00Z', max_fav_pips: 10 });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, false);
  assert.strictEqual(out.newMax, true);
  assert.strictEqual(out.event, 'newmax');
  assert.strictEqual(out.sent, true);
  assert.ok(Math.abs(out.favPips - 30) < 0.01, 'favPips ≈ +30');
  assert.strictEqual(sb._captured.upserts[0].max_fav_pips, out.favPips, 'peak raised to the new high');
  assert.strictEqual(sb._captured.upserts[0].entry_price, 1.1000, 'entry kept across a new max');
});

test('NEW MAX de-dup: favPips not above the stored peak + EPS → no send', async () => {
  PRICE = 1.1030; // +30 pips, but stored peak is already 30
  const sb = makeSb({ top1: 'EUR_USD', dir: 'up', entry_price: 1.1000, entry_utc: '2026-12-24T00:00:00Z', max_fav_pips: 30 });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.newMax, false);
  assert.match(out.reason, /unchanged, no new max/);
  assert.strictEqual(sentCount, 0);
  assert.strictEqual(sb._captured.upserts.length, 0);
});

test('SHORT #1: favourable pips count price falling (dir down)', async () => {
  // dir down, entry 1.1000, now 1.0970 → price fell 30 pips → +30 favourable.
  FAKE_STR = strBoard({ dir: 'down', score: -0.5 });
  PRICE = 1.0970;
  const sb = makeSb({ top1: 'EUR_USD', dir: 'down', entry_price: 1.1000, entry_utc: '2026-12-24T00:00:00Z', max_fav_pips: 10 });
  const out = await runStrengthTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.newMax, true);
  assert.ok(Math.abs(out.favPips - 30) < 0.01, 'short favPips ≈ +30 as price fell');
});

test('email: change renders the #1 card, the top-10 and the widening badge', () => {
  const { strengthTopEmail } = require('../../src/emailService');
  const strengthTop = Array.from({ length: 10 }, (_, i) => ({ pair: i === 0 ? 'EUR_USD' : 'P' + i + '_Q', score: 0.5 - i * 0.03, gapChgPct: 5, structComp: 0.6 }));
  const html = strengthTopEmail({
    asOfUtc: '2026-12-25T06:00:00Z', event: 'change', top1: 'EUR_USD', dir: 'up', score: 0.5,
    bos: { m15: 'up', h4: 'up' }, bosCombo: 'H4+M15', prevTop1: 'GBP_USD', favPips: null,
    widening: { inc: 8, n: 10, frac: 0.8, met: true }, strengthTop,
  }).html;
  assert.ok(html.includes('new #1 pair'), 'change heading present');
  assert.ok(html.includes('EUR/USD'), '#1 pair shown');
  assert.ok(html.includes('BoS H4+M15'), 'qualifying BoS combo shown');
  assert.ok(html.includes('Top 10 — Price Strength'), 'top-10 list present');
  assert.ok(html.includes('8/10 gaps widening'), 'widening badge present');
});
