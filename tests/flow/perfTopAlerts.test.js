'use strict';
const test = require('node:test');
const assert = require('node:assert');

// Stub the module-level deps BEFORE requiring perfTopAlerts (it destructures them at load).
const inv = require('../../api/inverted-flow');
const cs = require('../../api/currency-strength');
const email = require('../../src/emailService');
let FAKE = null;
let FAKE_STR = null;
let sentCount = 0;
let lastTemplate = null;
inv.computePerformanceData = async () => FAKE;
cs.computeStrengthData = async () => FAKE_STR;
email.sendBulk = async (recips, template) => { sentCount += 1; lastTemplate = template; return recips; }; // non-empty array ⇒ "sent"
const { runPerfTopAlerts } = require('../../src/perfTopAlerts');

// Price-Strength board with `nWiden` of its 10 top pairs showing a widening (positive) Gap Δ1h.
// Default: all 10 widening (100% > 69%) → the gap-widening gate is OPEN so the other gates are tested.
const strBoard = (nWiden = 10) => ({
  ok: true, available: true,
  pairScores: Array.from({ length: 10 }, (_, i) => ({
    pair: 'P' + i + '_Q', score: 1 - i * 0.05, rankScore: 1 - i * 0.05,
    gapChgPct: i < nWiden ? 5 : -5, structComp: 0.6,
  })),
});
test.beforeEach(() => { FAKE_STR = strBoard(10); });

// Minimal chainable Supabase mock. `state` = the flow_perf_top_state row (or null). Recipients fixed.
function makeSb(state) {
  const captured = { upserts: [] };
  const builder = (table) => {
    const b = {
      select() { return b; },
      eq() { return b; },
      order() { return b; },
      maybeSingle: async () => ({ data: table === 'flow_perf_top_state' ? state : null, error: null }),
      upsert: async (row) => { captured.upserts.push(row); return { error: null }; },
      insert: async () => ({ error: null }),
      then: (resolve) => resolve({ data: table === 'bos_alert_recipients' ? [{ email: 'a@b.com' }] : null, error: null }),
    };
    return b;
  };
  return { from: (t) => builder(t), _captured: captured };
}

const mkRow = (pair, status, extra = {}) => ({
  pair, dir: 'down', leanUp: false, strong: 'USD', weak: pair.split('_')[0],
  netBricks: 10, renkoUp: 15, renkoDn: 5, status, favPips: 30, maxFavPips: 30, pipsFromMax: 0, atMax: false,
  h4NowAligned: true, lastCloseInTrend: true, triggerUtc: '2026-12-18T00:00:00Z', ...extra,
});
const board = (rows) => ({ ok: true, available: true, asOfUtc: '2026-12-21T06:00:00.000Z', rows });

test('strong gate: top-3 CHANGE with NO strong pair in top 3 → suppressed (no send)', async () => {
  sentCount = 0;
  FAKE = board([mkRow('EUR_AUD', 'slowing'), mkRow('EUR_NZD', 'negative'), mkRow('GBP_USD', 'slowing')]);
  const sb = makeSb({ top_pairs: ['AAA', 'BBB', 'CCC'], snapshot: [] }); // different set ⇒ changed
  const out = await runPerfTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, true);
  assert.strictEqual(out.sent, false, 'no send happened');
  assert.match(out.reason, /no Strong pair/);
  assert.strictEqual(sentCount, 0);
  assert.strictEqual(sb._captured.upserts.length, 0, 'state not persisted while suppressed');
});

test('BoS gate: top-3 CHANGE with a Strong pair but NO H4/H1 BoS in top 3 → suppressed', async () => {
  sentCount = 0;
  FAKE = board([
    mkRow('EUR_AUD', 'strong', { h4NowAligned: false, h1BosAligned: false }),
    mkRow('EUR_NZD', 'slowing', { h4NowAligned: false, h1BosAligned: false }),
    mkRow('GBP_USD', 'slowing', { h4NowAligned: false, h1BosAligned: false }),
  ]);
  const sb = makeSb({ top_pairs: ['AAA', 'BBB', 'CCC'], snapshot: [] });
  const out = await runPerfTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, true);
  assert.strictEqual(out.sent, false);
  assert.match(out.reason, /no H4\/H1 BoS/);
  assert.strictEqual(sentCount, 0);
  assert.strictEqual(sb._captured.upserts.length, 0, 'state not persisted while suppressed');
});

test('BoS gate: top-3 CHANGE with a Strong pair + only an H1 BoS (no H4 BoS) → sends', async () => {
  sentCount = 0;
  FAKE = board([
    mkRow('EUR_AUD', 'strong', { h4NowAligned: false, h1Bos: 'down', h1BosAligned: true }),
    mkRow('EUR_NZD', 'slowing', { h4NowAligned: false, h1BosAligned: false }),
    mkRow('GBP_USD', 'slowing', { h4NowAligned: false, h1BosAligned: false }),
  ]);
  const sb = makeSb({ top_pairs: ['AAA', 'BBB', 'CCC'], snapshot: [] });
  const out = await runPerfTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, true);
  assert.strictEqual(out.sent, true, 'H1 BoS satisfies the structure gate');
  assert.strictEqual(sentCount, 1);
  assert.strictEqual(sb._captured.upserts.length, 1, 'state persisted after send');
});

test('strong gate: top-3 CHANGE WITH a strong pair in top 3 → sends', async () => {
  sentCount = 0;
  FAKE = board([mkRow('EUR_AUD', 'strong'), mkRow('EUR_NZD', 'negative'), mkRow('GBP_USD', 'slowing')]);
  const sb = makeSb({ top_pairs: ['AAA', 'BBB', 'CCC'], snapshot: [] });
  const out = await runPerfTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, true);
  assert.strictEqual(out.sent, true);
  assert.strictEqual(out.event, 'change');
  assert.strictEqual(sentCount, 1);
});

test('strong gate: NEW MAX on a strong top-3 pair (set unchanged) → sends as newmax', async () => {
  sentCount = 0;
  const top = ['EUR_AUD', 'EUR_NZD', 'GBP_USD'];
  FAKE = board([
    mkRow('EUR_AUD', 'strong', { atMax: true, maxFavPips: 50 }), // new peak (was 30)
    mkRow('EUR_NZD', 'slowing'), mkRow('GBP_USD', 'slowing'),
  ]);
  const snapshot = top.map((p) => ({ pair: p, favPips: 20, maxFavPips: 30, triggerUtc: '2026-12-18T00:00:00Z' }));
  const sb = makeSb({ top_pairs: top, snapshot }); // same set ⇒ not changed
  const out = await runPerfTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, false);
  assert.strictEqual(out.newMax, true);
  assert.strictEqual(out.event, 'newmax');
  assert.strictEqual(out.sent, true);
  assert.strictEqual(sentCount, 1);
});

test('strong gate: NEW MAX but the at-max pair is NOT strong → suppressed', async () => {
  sentCount = 0;
  const top = ['EUR_AUD', 'EUR_NZD', 'GBP_USD'];
  FAKE = board([
    mkRow('EUR_AUD', 'slowing', { atMax: true, maxFavPips: 50 }), // new peak but slowing
    mkRow('EUR_NZD', 'negative'), mkRow('GBP_USD', 'slowing'),
  ]);
  const snapshot = top.map((p) => ({ pair: p, favPips: 20, maxFavPips: 30, triggerUtc: '2026-12-18T00:00:00Z' }));
  const sb = makeSb({ top_pairs: top, snapshot });
  const out = await runPerfTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.newMax, true);
  assert.match(out.reason, /no Strong pair/);
  assert.strictEqual(sentCount, 0);
});

test('gap-widening gate: ≤69% of top-10 widening → suppressed (no send, no persist)', async () => {
  sentCount = 0;
  FAKE_STR = strBoard(5); // 5/10 = 50% ≤ 69%
  FAKE = board([mkRow('EUR_AUD', 'strong'), mkRow('EUR_NZD', 'negative'), mkRow('GBP_USD', 'slowing')]);
  const sb = makeSb({ top_pairs: ['AAA', 'BBB', 'CCC'], snapshot: [] }); // changed set
  const out = await runPerfTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.changed, true);
  assert.strictEqual(out.sent, false, 'no send when the gap trend is not broad');
  assert.match(out.reason, /gap widening 50% ≤ 69%/);
  assert.strictEqual(sentCount, 0);
  assert.strictEqual(sb._captured.upserts.length, 0, 'state not persisted while suppressed');
});

test('email ★: a tracked pair in the strength top-10 with the SAME direction is starred', () => {
  const { perfTopEmail } = require('../../src/emailService');
  const rows = [
    mkRow('EUR_AUD', 'strong', { leanUp: false }),  // SHORT
    mkRow('GBP_USD', 'strong', { leanUp: true }),   // LONG
    mkRow('USD_CAD', 'strong', { leanUp: false }),  // SHORT
  ];
  const strengthTop = [
    { pair: 'EUR_AUD', score: -0.4 }, // down → matches EUR_AUD SHORT ⇒ ★
    { pair: 'GBP_USD', score: -0.3 }, // down → GBP_USD is LONG ⇒ NO ★ (opposite)
    { pair: 'NZD_USD', score: 0.2 },  // not tracked
  ];
  const html = perfTopEmail({ asOfUtc: '2026-12-25T01:00:00Z', rows, prevTop: [], prevByPair: {}, event: 'change', strengthTop, widening: { inc: 8, n: 10, frac: 0.8, met: true } }).html;
  const near = (pair) => { const i = html.indexOf(pair.replace('_', '/')); return html.slice(i, i + 220).includes('★'); };
  assert.ok(near('EUR_AUD'), 'EUR_AUD matches direction → starred');
  assert.ok(!near('GBP_USD'), 'GBP_USD is opposite direction → not starred');
  assert.ok(!near('USD_CAD'), 'USD_CAD not in strength top-10 → not starred');
  assert.ok(html.includes('also in the Price Strength top 10'), 'star legend present');
});

test('gap-widening gate: >69% widening → gate open, email sent with the top-10 strength list', async () => {
  sentCount = 0; lastTemplate = null;
  FAKE_STR = strBoard(8); // 8/10 = 80% > 69%
  FAKE = board([mkRow('EUR_AUD', 'strong'), mkRow('EUR_NZD', 'negative'), mkRow('GBP_USD', 'slowing')]);
  const sb = makeSb({ top_pairs: ['AAA', 'BBB', 'CCC'], snapshot: [] });
  const out = await runPerfTopAlerts(sb, { source: 'test' });
  assert.strictEqual(out.sent, true);
  assert.strictEqual(out.widening.met, true);
  assert.ok(lastTemplate && lastTemplate.html.includes('Top 10 — Price Strength'), 'email lists the top-10 strength pairs');
  assert.ok(lastTemplate.html.includes('8/10 gaps widening'), 'email shows the widening badge');
});
