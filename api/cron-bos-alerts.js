'use strict';

/**
 * GET /api/cron-bos-alerts — trigger for the Inverted Flow Pair-Performance TOP-3 CHANGE email alert.
 *
 * (Kept at this path so the existing cron-job.org / vercel.json schedule keeps firing.) The alert also
 * runs from the main pipeline (run-pipeline) and candle-sync; the flow_perf_top_state table de-dups, so
 * this extra trigger only ever sends when the top-3 SET changes. Emails list all tracked pairs with
 * their H4-BoS and last-closed-candle status, exactly as the Pair Performance page shows.
 *
 * Auth: Vercel Cron header or CRON_SECRET bearer token.
 * Query: ?dry=1 compute only (no send, no log); ?asOf=<ms|ISO> replay a past cutoff; ?force=1 send
 *        even if the top-3 set is unchanged (for testing).
 *
 * Research/notification only — no orders, no buy/sell signal, no profitability claim.
 */

const { getClient } = require('./_db');
const { runPerfTopAlerts } = require('../src/perfTopAlerts');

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
    const out = await runPerfTopAlerts(sb, { asOfMs, dry, force, source: 'dedicated-cron' });
    return res.json(out);
  } catch (e) {
    return res.status(500).json({ ok: false, error: String((e && e.message) || e) });
  }
};

module.exports.maxDuration = 300;
