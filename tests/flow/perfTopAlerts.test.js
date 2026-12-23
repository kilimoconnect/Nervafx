'use strict';
const test = require('node:test');
const assert = require('node:assert');

// Stub the two module-level deps BEFORE requiring perfTopAlerts (it destructures them at load).
const inv = require('../../api/inverted-flow');
const email = require('../../src/emailService');
let FAKE = null;
let sentCount = 0;
inv.computePerformanceData = async () => FAKE;
email.sendBulk = async (recips) => { sentCount += 1; return recips; }; // non-empty array ⇒ "sent"
const { runPerfTopAlerts } = require('../../src/perfTopAlerts');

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
