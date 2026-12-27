'use strict';

/**
 * Price-Only Currency Strength — configuration (versioned research defaults).
 *
 * A DISTINCT engine from research/comparison (which builds multiplicative zero-sum
 * indices from a base of 100 on a time grid). This one builds ADDITIVE, zero-based
 * log-percentage-point indices and measures strength over a window of PRICE EVENTS,
 * not time. Elapsed time never influences a score — timestamps only order, synchronize
 * and select replay moments.
 *
 *   ΔI_c,n = (100/8) · Σ_{j≠c} sign(c,j)·ln( P_pair(c,j),n / P_pair(c,j),n-1 )
 *   I_c,n  = I_c,n-1 + ΔI_c,n           (all eight indices start at 0 at E0)
 *
 * The event engine is shared across all eight currencies: an event is recorded when the
 * largest absolute index move since the last event reaches the movement threshold h.
 * Current strength references the event K events back (S_c = I_c,now − I_c,E_{m−K}).
 *
 * Research / relative-strength only — NO execution, buy/sell signal, probability,
 * profitability claim, or opaque composite score. UNVALIDATED.
 */

// Canonical basket — reuse the SAME currencies, pairs and leg orientation as the rest of
// the app so this system can never silently disagree about what a pair/currency is.
const { CURRENCIES, PAIRS, legsFor, pairFor, M15_MS } = require('../comparison/config');

// Algorithm version — part of a checkpoint's identity. Bump when the engine's numerical
// behaviour changes, or the checkpoint ladder's shape changes, so stale checkpoints are never
// resumed into a new engine.
//   1.0.1 — resume from stride rungs only (never the exact tip); seed the resumed history with
//           the checkpoint snapshot so live/replay always return a non-empty, rich chart tail.
const STRENGTH_VERSION = 'strength-1.0.1';

// Index normalization: 100/8 per the eight-currency zero-sum construction.
const INDEX_SCALE = 100 / 8;

// Research starting settings (NOT validated optima). Both are configurable per request
// (?h=, ?k=) and via env; out-of-range requests clamp to these documented bounds.
const DEFAULT_H = numEnv('NFX_STRENGTH_H', 0.10);   // movement threshold, log-pp
const DEFAULT_K = intEnv('NFX_STRENGTH_K', 20);     // reference depth, price events

const H_MIN = 0.01, H_MAX = 5.0;      // sane research bounds for the threshold (pp)
const K_MIN = 1, K_MAX = 500;         // sane research bounds for the reference depth

// A snapshot is "stale" for display when the newest completed M15 snapshot is older than
// this behind the requested moment (live or replay). Presentation flag only.
const STALE_MS = 2 * 60 * 60 * 1000;  // 2h (covers the normal minutes between M15 closes)

function numEnv(name, dflt) { const v = parseFloat(process.env[name]); return isFinite(v) ? v : dflt; }
function intEnv(name, dflt) { const v = parseInt(process.env[name], 10); return isFinite(v) ? v : dflt; }

function clampH(h) { const v = parseFloat(h); if (!isFinite(v)) return DEFAULT_H; return Math.min(H_MAX, Math.max(H_MIN, v)); }
function clampK(k) { const v = parseInt(k, 10); if (!isFinite(v)) return DEFAULT_K; return Math.min(K_MAX, Math.max(K_MIN, v)); }

module.exports = {
  STRENGTH_VERSION, INDEX_SCALE,
  DEFAULT_H, DEFAULT_K, H_MIN, H_MAX, K_MIN, K_MAX, STALE_MS,
  clampH, clampK,
  CURRENCIES, PAIRS, legsFor, pairFor, M15_MS,
};
