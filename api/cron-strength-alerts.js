'use strict';

/**
 * GET /api/cron-strength-alerts — trigger for the Price-Strength #1 (top pair) email alert.
 *
 * The alert also runs from the main pipeline (run-pipeline), candle-sync and the GHA updater; the
 * flow_strength_top_state table de-dups, so this extra trigger only ever sends when the #1 pair changes
 * or the current #1 makes a new maximum in favourable pips. Mainly here for manual dry/force testing.
 *
 * Auth: Vercel Cron header or CRON_SECRET bearer token.
 * Query: ?dry=1 compute only (no send, no log); ?asOf=<ms|ISO> replay a past cutoff; ?force=1 send even
 *        if there is no change / new max and bypass the gates (for testing).
 *
 * Research/notification only — no orders, no buy/sell signal, no profitability claim.
 */

const { getClient } = require('./_db');
const { runStrengthTopAlerts } = require('../src/strengthTopAlerts');

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function authorized(req) {
  if (req.headers['x-vercel-cron'] === '1') return true;
  const auth = (req.headers.authorization || '').replace('Bearer ', '');
  return !!(process.env.CRON_SECRET && auth === process.env.CRON_SECRET);
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });

  const q = req.query || {};
  const dry = q.dry === '1' || q.dry === 'true';
  const force = q.force === '1' || q.force === 'true';
  const asOfMs = q.asOf ? (/^\d+$/.test('' + q.asOf) ? parseInt(q.asOf, 10) : Date.parse(q.asOf)) : undefined;

  try {
    const sb = getClient();
    const out = await runStrengthTopAlerts(sb, { asOfMs, dry, force, source: 'dedicated-cron' });
    return res.json(out);
  } catch (e) {
    return res.status(500).json({ ok: false, error: String((e && e.message) || e) });
  }
};

module.exports.maxDuration = 300;
