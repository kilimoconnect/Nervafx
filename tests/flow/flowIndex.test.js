'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { runBlocks } = require('../../research/flow/blocks');
const { advanceIndex } = require('../../research/flow/flowIndex');
const { PAIRS, M15_MS } = require('../../research/comparison/config');

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────

/** A deterministic wandering value series that forms plenty of bricks. */
function valueSeries(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ value: 2 * Math.sin(i / 5) + i * 0.05, ms: 1000 + i * 60000 });
  return out;
}

/** Synthetic M15 candles for ALL 28 pairs over `n` bars, deterministic, with enough index movement
 *  to confirm bricks at both small and large steps. A per-pair drift makes the currencies diverge
 *  (the zero-sum basket cancels a uniform drift), so the indices trend and keep crossing grid lines.
 *  Index math is on log returns, so the (unitless) 1.0 start is fine. */
function syntheticCandles(n, t0) {
  const T0 = t0 || Date.UTC(2025, 4, 19, 13, 0, 0);
  const by = {};
  PAIRS.forEach((p, pi) => {
    const rows = []; let close = 1.0;
    const drift = ((pi % 5) - 2) * 0.00010;   // −0.0002 … +0.0002, distinct per pair
    for (let k = 0; k < n; k++) {
      const ret = drift + 0.0003 * Math.sin(k * 0.3 + pi * 0.9);
      close = close * Math.exp(ret);
      rows.push({ openMs: T0 + k * M15_MS, close });
    }
    by[p] = rows;
  });
  return by;
}

const bySeq = (a, b) => (a.c === b.c ? a.seq - b.seq : (a.c < b.c ? -1 : 1));

function sliceCandles(by, from, to) {
  const out = {};
  for (const p of Object.keys(by)) out[p] = by[p].slice(from, to);
  return out;
}

const evKey = (e) => ({ ms: e.ms, activity: e.activity, levels: e.levels.map((l) => ({ dir: l.dir, kind: l.kind, open: l.open, close: l.close })), trigger: e.observedTrigger });
const brickKey = (b) => ({ c: b.currency, seq: b.seq, dir: b.dir, open: b.open_pp, close: b.close_pp, confirm: b.confirm_ms, step: b.step_pp });

// ── resume equivalence (blocks.js) ──────────────────────────────────────────────────────────────

test('runBlocks resume: prefix + resumed tail == one full run (events, blocks, forming)', () => {
  const obs = valueSeries(80);
  const anchor = obs[0].value, step = 0.5, precision = 6;
  const full = runBlocks(obs, { anchor, step, precision });
  assert.ok(full.ok && full.events.length > 2, 'full run forms several events');

  for (const k of [1, 7, 20, 41, 63]) {
    const p1 = runBlocks(obs.slice(0, k), { anchor, step, precision });
    const p2 = runBlocks(obs.slice(k), { anchor, step, precision, resume: p1.state });
    const mergedEvents = p1.events.concat(p2.events).map(evKey);
    assert.deepStrictEqual(mergedEvents, full.events.map(evKey), `events match for split k=${k}`);
    const mergedBlocks = p1.blocks.concat(p2.blocks).map((b) => ({ dir: b.dir, kind: b.kind, open: b.theoreticalOpen, close: b.theoreticalClose, activity: b.activity }));
    const fullBlocks = full.blocks.map((b) => ({ dir: b.dir, kind: b.kind, open: b.theoreticalOpen, close: b.theoreticalClose, activity: b.activity }));
    assert.deepStrictEqual(mergedBlocks, fullBlocks, `blocks match for split k=${k}`);
    assert.deepStrictEqual(
      p2.forming && { a: p2.forming.activity, u: p2.forming.unit, d: p2.forming.dir },
      full.forming && { a: full.forming.activity, u: full.forming.unit, d: full.forming.dir },
      `forming matches for split k=${k}`,
    );
  }
});

// ── advanceIndex determinism / append-only ────────────────────────────────────────────────────────

test('advanceIndex: one chunk == two chunks (bars and bricks byte-identical)', () => {
  const by = syntheticCandles(320);
  const stepFor = () => 0.05;

  const once = advanceIndex({ prevState: null, candlesByPair: by, stepFor });
  assert.ok(once.ok && once.bricks.length > 4, 'one-shot forms bricks');

  const a = advanceIndex({ prevState: null, candlesByPair: sliceCandles(by, 0, 160), stepFor });
  const b = advanceIndex({ prevState: a.nextState, candlesByPair: sliceCandles(by, 160, 320), stepFor });

  const mergedBars = a.bars.concat(b.bars).map((x) => ({ ms: x.ms, pp: x.pp }));
  assert.deepStrictEqual(mergedBars, once.bars.map((x) => ({ ms: x.ms, pp: x.pp })), 'bars identical across chunking');

  // the real invariant is the per-currency brick sequence (the global array interleaves currencies
  // differently across chunks, but each currency's seq order is identical).
  const mergedBricks = a.bricks.concat(b.bricks).map(brickKey).sort(bySeq);
  assert.deepStrictEqual(mergedBricks, once.bricks.map(brickKey).sort(bySeq), 'bricks identical across chunking');

  // append-only: a bar's pp never changes when recomputed from the carried state.
  assert.strictEqual(b.bars[0].ms, by['EUR_USD'][160].openMs + M15_MS, 'chunk B resumes at the right bar');
});

test('advanceIndex: forward-only step change freezes past bricks, applies new step forward', () => {
  const by = syntheticCandles(320);
  const boundaryMs = by['EUR_USD'][160].openMs + M15_MS;   // a close time
  const stepFor = (c, ms) => (ms < boundaryMs ? 0.05 : 0.08);

  const changed = advanceIndex({ prevState: null, candlesByPair: by, stepFor });
  assert.ok(changed.ok);

  // a run that only ever saw the pre-boundary bars, all at the old 0.05 step
  const early = advanceIndex({ prevState: null, candlesByPair: sliceCandles(by, 0, 160), stepFor: () => 0.05 });

  const pastChanged = changed.bricks.filter((b) => b.confirm_ms < boundaryMs).map(brickKey).sort(bySeq);
  const pastEarly = early.bricks.filter((b) => b.confirm_ms < boundaryMs).map(brickKey).sort(bySeq);
  assert.deepStrictEqual(pastChanged, pastEarly, 'bricks confirmed before the boundary are frozen under the old step');
  assert.ok(pastChanged.every((b) => b.step === 0.05), 'pre-boundary bricks keep step 0.05');

  const future = changed.bricks.filter((b) => b.confirm_ms >= boundaryMs);
  assert.ok(future.length > 0, 'bricks confirm after the boundary');
  assert.ok(future.every((b) => b.step_pp === 0.08), 'post-boundary bricks use the new step 0.08');

  // the new segment chains by value: the first post-boundary brick opens at (close ± newStep) of the
  // last pre-boundary confirmed close for that currency.
  for (const c of Array.from(new Set(future.map((b) => b.currency)))) {
    const last05 = changed.bricks.filter((b) => b.currency === c && b.confirm_ms < boundaryMs).pop();
    const first08 = future.find((b) => b.currency === c);
    if (last05 && first08) {
      // continuation opens AT the frozen close (diff ≈ 0); a reversal opens one new-step away (≈ 0.08).
      assert.ok(Math.abs(first08.open_pp - last05.close_pp) <= 0.08 + 1e-6, `${c}: new segment chains off the frozen close (no arbitrary jump)`);
    }
  }
});
