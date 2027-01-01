'use strict';

/**
 * NervaFX — Performance V2 SHADOW gate (Part E, spec §28). RESEARCH / UNVALIDATED.
 *
 * A pure decision function evaluated ALONGSIDE the existing gap-widening gate — it NEVER sends an email or
 * changes production behaviour. The caller records both the legacy and the V2 gate decisions so they can be
 * compared over history before anything is activated (Phase 6, explicit approval only).
 *
 * V2 gate (configurable research thresholds — NOT validated):
 *   Market Imbalance Score ≥ 65 · Market breadth ≥ 60% · Market efficiency ≥ 50% ·
 *   expansion direction ∈ {expanding, established} · top ranked PPS ≥ 75 ·
 *   existing 'Strong' status retained · existing H4/H1 BoS retained.
 */

const DEFAULTS = {
  version: 'v2gate-0.1.0',
  misMin: 65,
  breadthMin: 60,
  efficiencyMin: 50,
  topPpsMin: 75,
  regimeDirectionsOk: ['expanding', 'established'],
};

/**
 * evaluateV2Gate — compute the V2 gate from a market-imbalance result + ranked pairs.
 *   { market, pairs, retained:{ strong, bos }, config }
 * `retained` carries the EXISTING perf-setup checks (≥1 top pair with status 'strong'; ≥1 with H4/H1 BoS)
 * the legacy gate already computes — passed in so the V2 gate can AND them (spec §28 "retained").
 * Returns { pass, checks, failed:[…], topPps, config }. A missing/undecidable input fails its check.
 */
function evaluateV2Gate({ market, pairs, retained, config } = {}) {
  const cfg = Object.assign({}, DEFAULTS, config || {});
  const m = market || {};
  const ppsVals = (pairs || []).map((p) => p && p.pps).filter((x) => x != null && isFinite(x));
  const topPps = ppsVals.length ? Math.max(...ppsVals) : null;
  const dir = m.expansion && m.expansion.direction;
  const ret = retained || {};

  const checks = {
    mis: m.mis != null && m.mis >= cfg.misMin,
    breadth: m.breadth && m.breadth.marketBreadthPct != null && m.breadth.marketBreadthPct >= cfg.breadthMin,
    efficiency: m.efficiency && m.efficiency.normalized != null && m.efficiency.normalized >= cfg.efficiencyMin,
    regime: cfg.regimeDirectionsOk.includes(dir),
    topPps: topPps != null && topPps >= cfg.topPpsMin,
    retainedStrong: ret.strong === true,
    retainedBos: ret.bos === true,
  };
  const failed = Object.keys(checks).filter((k) => !checks[k]);
  return { version: cfg.version, pass: failed.length === 0, checks, failed, topPps, config: cfg };
}

/**
 * shadowDecision — bundle the legacy and V2 gate results + the context to LOG (spec §28). No side effects.
 *   { asOfUtc, legacy, v2, market, pairs, event, configVersion }
 * `legacy` is the existing gate's boolean/result; `event` is the candidate alert event ('change'|'newmax'|null).
 */
function shadowDecision({ asOfUtc, legacy, v2, market, pairs, event, configVersion } = {}) {
  const top3 = (pairs || []).slice(0, 3).map((p) => ({
    pair: p.pair, dir: p.dir, pps: p.pps == null ? null : Math.round(p.pps),
    classification: p.classification, confidence: p.confidence,
  }));
  return {
    asOfUtc: asOfUtc || null,
    legacyGate: legacy && legacy.pass != null ? !!legacy.pass : !!legacy,
    v2Gate: v2 ? !!v2.pass : null,
    v2Failed: v2 ? v2.failed : null,
    candidateEvent: event || null,
    market: market ? {
      mis: market.mis == null ? null : Math.round(market.mis),
      misClassification: market.misClassification,
      regime: market.regime, intensity: market.intensity,
      breadth: market.breadth ? Math.round(market.breadth.marketBreadthPct) : null,
      efficiency: market.efficiency && market.efficiency.normalized != null ? Math.round(market.efficiency.normalized) : null,
      expansionDirection: market.expansion ? market.expansion.direction : null,
    } : null,
    top3, topPps: v2 ? v2.topPps : null,
    configVersion: configVersion || (v2 && v2.version) || null,
    agree: (v2 && legacy != null) ? ((legacy.pass != null ? !!legacy.pass : !!legacy) === !!v2.pass) : null,
  };
}

module.exports = { evaluateV2Gate, shadowDecision, DEFAULTS };
