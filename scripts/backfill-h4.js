'use strict';
/**
 * One-off BACKFILL of REAL H4 candles from OANDA for all 28 pairs, from M15/H1 inception (2025-05-19) up to
 * now. OANDA H4 candles are aligned to the 5pm New York close (OANDA's default — exactly what OANDA/
 * TradingView FX charts show), so the Pair Performance H4 BoS / structure now reads real candles instead of
 * aggregating H4 from H1 on UTC boundaries (which produced spurious weekend-fragment breaks). Runs in
 * GitHub Actions (.github/workflows/backfill-h4.yml) using repo secrets and a clean runner (the local dev
 * box can't reach OANDA). Fetch OANDA midpoint candles; write via raw PostgREST upsert, idempotent on
 * (instrument,timeframe,time) with resolution=ignore-duplicates — safe to re-run.
 */
// Deliberately NOT using @supabase/supabase-js (its Realtime client needs a global WebSocket). All writes go
// through raw PostgREST (fetch), which works on any Node with global fetch (18+).
const { fetchCandles } = require('../src/oanda');
const { config } = require('../src/config');

const PAIRS = config.instruments.slice();
const START_ISO = '2025-05-19T00:00:00Z';   // M15/H1 inception — backfill H4 from here
const END_MS = Date.now();                   // up to now; the 15-min cron keeps H4 current afterwards
const PAGE = 5000;                           // OANDA max candles / request (one page covers ~3.4y of H4)
const REQ_DELAY_MS = 150;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SUPA_URL = (process.env.SUPABASE_URL || '').trim();
const SUPA_KEY = (process.env.SUPABASE_SERVICE_KEY || '').trim();

// Upsert via raw PostgREST: INSERT ... ON CONFLICT (instrument,timeframe,time) DO NOTHING.
async function insertBatch(rows) {
  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500);
    const res = await fetch(SUPA_URL + '/rest/v1/backtest_candles?on_conflict=instrument,timeframe,time', {
      method: 'POST',
      headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + SUPA_KEY, 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify(batch),
    });
    if (res.status >= 300) { const err = new Error('supabase ' + res.status); err.detail = (await res.text()).slice(0, 300); throw err; }
  }
}

// Backfill ONE pair. Throws only on a hard stop for this pair; the caller logs and moves on. Default OANDA
// alignment = 5pm NY close (no alignment params passed) → native OANDA H4 candles.
async function backfillPair(inst) {
  let from = START_ISO, pairTotal = 0, reqs = 0, lastTime = null, earliest = null, firstErr = null;
  while (true) {
    let raw;
    try { raw = await fetchCandles(inst, { from, count: PAGE, granularity: 'H4' }); }
    catch (e) {
      if (!firstErr) firstErr = e.message.slice(0, 200);
      console.log(`  ${inst} fetch error @${from}: ${e.message.slice(0, 200)} — retrying once`);
      await sleep(1500);
      try { raw = await fetchCandles(inst, { from, count: PAGE, granularity: 'H4' }); }
      catch (e2) { if (!firstErr) firstErr = e2.message.slice(0, 200); console.log(`  ${inst} ABORT (fetch): ${e2.message.slice(0, 200)}`); break; }
    }
    reqs++;
    const done = raw.filter((c) => c.complete === true && c.mid && Date.parse(c.time) < END_MS)
      .map((c) => ({ instrument: inst, timeframe: 'H4', time: c.time, open: +c.mid.o, high: +c.mid.h, low: +c.mid.l, close: +c.mid.c, volume: c.volume, complete: true, source: 'OANDA' }));
    if (done.length) { await insertBatch(done); pairTotal += done.length; if (!earliest) earliest = done[0].time; }
    const lastRaw = raw.length ? raw[raw.length - 1].time : null;
    if (!lastRaw || Date.parse(lastRaw) >= END_MS || raw.length < 2) break;
    if (lastRaw === lastTime) break;                         // no forward progress — stop
    lastTime = lastRaw;
    from = new Date(Date.parse(lastRaw) + 1000).toISOString();
    await sleep(REQ_DELAY_MS);
  }
  return { rows: pairTotal, reqs, earliest, firstErr };
}

(async () => {
  console.log('env present →', ['OANDA_API_KEY', 'OANDA_BASE_URL', 'OANDA_ACCOUNT_ID', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY']
    .map((k) => `${k}:${process.env[k] ? 'yes' : 'NO'}`).join(' '));
  if (!config.oanda.apiKey) { console.error('OANDA_API_KEY missing from the workflow env'); process.exit(3); }
  if (!SUPA_URL || !SUPA_KEY) { console.error(`SUPABASE_${!SUPA_URL ? 'URL' : 'SERVICE_KEY'} missing/empty in the workflow env`); process.exit(3); }
  // Preflight the service key with a raw REST read so an auth/whitespace problem is reported clearly up front.
  try {
    const r = await fetch(SUPA_URL + '/rest/v1/backtest_candles?select=time&limit=1', { headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + SUPA_KEY } });
    console.log('supabase preflight:', r.status, r.statusText);
    if (r.status !== 200) { console.error('Supabase REST auth failed — fix the SUPABASE_URL / SUPABASE_SERVICE_KEY secret.'); process.exit(4); }
  } catch (e) { console.error('Supabase preflight threw:', e.message); process.exit(4); }
  console.log('OANDA baseUrl:', config.oanda.baseUrl, '| alignment: OANDA default (5pm NY close) | pairs:', PAIRS.length, '| range:', START_ISO, '→', new Date(END_MS).toISOString());

  let grandTotal = 0, failed = 0;
  for (const inst of PAIRS) {
    try {
      const r = await backfillPair(inst);
      grandTotal += r.rows;
      console.log(`${inst.padEnd(8)} +${r.rows} H4 rows in ${r.reqs} reqs${r.earliest ? ' (earliest ' + r.earliest + ')' : ' (none)'}${r.firstErr ? ' [err: ' + r.firstErr + ']' : ''}`);
    } catch (e) {
      failed++;
      console.log(`${inst.padEnd(8)} FAILED: ${e.message}${e.detail ? ' | ' + JSON.stringify(e.detail) : ''}`);
    }
  }
  console.log(`\nDONE: ${grandTotal} H4 rows across ${PAIRS.length} pairs (${failed} pair(s) failed).`);
  if (grandTotal === 0) process.exit(1);   // nothing inserted → surface as a red run
})().catch((e) => { console.error('FATAL:', e && e.stack || e); process.exit(1); });
