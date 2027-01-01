'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { evaluateV2Gate, shadowDecision, DEFAULTS } = require('../../src/performanceV2Gate');

const strongMarket = {
  mis: 78, misClassification: 'strong', regime: 'strongExpansion', intensity: 'extreme',
  breadth: { marketBreadthPct: 72 }, efficiency: { normalized: 61 }, expansion: { direction: 'expanding' },
};
const strongPairs = [{ pair: 'USD_CAD', dir: 1, pps: 81, classification: 'strong', confidence: 'full' }, { pair: 'GBP_USD', dir: -1, pps: 70 }];
const retainedOk = { strong: true, bos: true };

test('evaluateV2Gate: all thresholds met → pass', () => {
  const g = evaluateV2Gate({ market: strongMarket, pairs: strongPairs, retained: retainedOk });
  assert.strictEqual(g.pass, true);
  assert.deepStrictEqual(g.failed, []);
  assert.strictEqual(g.topPps, 81);
  assert.strictEqual(g.checks.regime, true);
});

test('evaluateV2Gate: weak MIS fails just that check', () => {
  const g = evaluateV2Gate({ market: Object.assign({}, strongMarket, { mis: 50 }), pairs: strongPairs, retained: retainedOk });
  assert.strictEqual(g.pass, false);
  assert.deepStrictEqual(g.failed, ['mis']);
});

test('evaluateV2Gate: contracting market fails regime', () => {
  const g = evaluateV2Gate({ market: Object.assign({}, strongMarket, { expansion: { direction: 'contracting' } }), pairs: strongPairs, retained: retainedOk });
  assert.strictEqual(g.checks.regime, false);
  assert.ok(g.failed.includes('regime'));
});

test('evaluateV2Gate: null efficiency fails (undecidable → fail)', () => {
  const g = evaluateV2Gate({ market: Object.assign({}, strongMarket, { efficiency: { normalized: null } }), pairs: strongPairs, retained: retainedOk });
  assert.strictEqual(g.checks.efficiency, false);
});

test('evaluateV2Gate: top PPS below threshold fails', () => {
  const g = evaluateV2Gate({ market: strongMarket, pairs: [{ pair: 'X', dir: 1, pps: 60 }], retained: retainedOk });
  assert.strictEqual(g.checks.topPps, false);
  assert.strictEqual(g.topPps, 60);
});

test('evaluateV2Gate: retained Strong / BoS not met → fail', () => {
  const g = evaluateV2Gate({ market: strongMarket, pairs: strongPairs, retained: { strong: false, bos: true } });
  assert.ok(g.failed.includes('retainedStrong'));
  assert.ok(!g.failed.includes('retainedBos'));
});

test('evaluateV2Gate: no pairs → topPps null, topPps check fails', () => {
  const g = evaluateV2Gate({ market: strongMarket, pairs: [], retained: retainedOk });
  assert.strictEqual(g.topPps, null);
  assert.strictEqual(g.checks.topPps, false);
});

test('shadowDecision: bundles legacy + v2, agree flag, no mutation', () => {
  const v2 = evaluateV2Gate({ market: strongMarket, pairs: strongPairs, retained: retainedOk });
  const d = shadowDecision({ asOfUtc: '2027-01-01T00:00:00.000Z', legacy: true, v2, market: strongMarket, pairs: strongPairs, event: 'newmax' });
  assert.strictEqual(d.legacyGate, true);
  assert.strictEqual(d.v2Gate, true);
  assert.strictEqual(d.agree, true);
  assert.strictEqual(d.candidateEvent, 'newmax');
  assert.strictEqual(d.market.mis, 78);
  assert.strictEqual(d.top3.length, 2);
  assert.strictEqual(d.top3[0].pps, 81);
});

test('shadowDecision: legacy true but v2 false → agree false', () => {
  const v2 = evaluateV2Gate({ market: Object.assign({}, strongMarket, { mis: 40 }), pairs: strongPairs, retained: retainedOk });
  const d = shadowDecision({ legacy: { pass: true }, v2, market: strongMarket, pairs: strongPairs });
  assert.strictEqual(d.legacyGate, true);
  assert.strictEqual(d.v2Gate, false);
  assert.strictEqual(d.agree, false);
});

test('DEFAULTS shape is stable', () => {
  assert.strictEqual(DEFAULTS.misMin, 65);
  assert.strictEqual(DEFAULTS.breadthMin, 60);
  assert.strictEqual(DEFAULTS.topPpsMin, 75);
  assert.ok(DEFAULTS.regimeDirectionsOk.includes('expanding'));
});
