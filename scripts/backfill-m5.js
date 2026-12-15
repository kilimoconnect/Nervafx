'use strict';
/**
 * One-off BACKFILL of M5 candles from OANDA for all 28 pairs, from M15/H1 inception (2025-05-19) up to
 * where the existing M5 history begins (2026-04-05). Runs in GitHub Actions (.github/workflows/backfill-m5.yml)
 * so it uses the repo secrets and a clean runner (the local dev box can't reach OANDA and supabase-js hangs
 * there). Fetch via OANDA midpoint candles; write via supabase-js upsert, idempotent on (instrument,timeframe,
 * time) with ignoreDuplicates — safe to re-run. Pair Performance needs M5 for its entry-Renko gate, so without
 * this the Performance view is blank for replay dates before April 2026.
 */
const { createClient } = require('@supabase/supabase-js');
const { fetchCandles } = require('../src/oanda');
const { config } = require('../src/config');

const PAIRS = config.instruments.slice();
const START_ISO = '2025-05-19T13:15:00Z';           // M15/H1 inception (covers "July 2025" and earlier)
const END_MS = Date.parse('2026-04-05T22:00:00Z');  // where existing M5 begins — stop here (overlap harmless)
const PAGE = 5000;                                   // OANDA max candles / request
const REQ_DELAY_MS = 150;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Trim defensively — a trailing newline pasted into a GitHub secret silently breaks every request.
const SUPA_URL = (process.env.SUPABASE_URL || '').trim();
const SUPA_KEY = (process.env.SUPABASE_SERVICE_KEY || '').trim();
let sb = null;   // created AFTER the env checks below — createClient throws on an empty url/key, which would
                 // otherwise crash before any diagnostics print (an opaque exit 1).

async function insertBatch(rows) {
  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500);
    const { error } = await sb.from('backtest_candles').upsert(batch, { onConflict: 'instrument,timeframe,time', ignoreDuplicates: true });
    if (error) { const err = new Error('supabase: ' + (error.message || '?')); err.detail = error; throw err; }
  }
}

// Backfill ONE pair. Throws only on a hard stop for this pair; the caller logs and moves to the next pair,
// so one bad pair never kills the whole run. Returns { rows, reqs, earliest }.
async function backfillPair(inst) {
  let from = START_ISO, pairTotal = 0, reqs = 0, lastTime = null, earliest = null;
  while (true) {
    let raw;
    try { raw = await fetchCandles(inst, { from, count: PAGE, granularity: 'M5' }); }
    catch (e) {
      console.log(`  ${inst} fetch error @${from}: ${e.message.slice(0, 200)} — retrying once`);
      await sleep(1500);
      try { raw = await fetchCandles(inst, { from, count: PAGE, granularity: 'M5' }); }
      catch (e2) { console.log(`  ${inst} ABORT (fetch): ${e2.message.slice(0, 200)}`); break; }
    }
    reqs++;
    const done = raw.filter((c) => c.complete === true && c.mid && Date.parse(c.time) < END_MS)
      .map((c) => ({ instrument: inst, timeframe: 'M5', time: c.time, open: +c.mid.o, high: +c.mid.h, low: +c.mid.l, close: +c.mid.c, volume: c.volume, complete: true, source: 'OANDA' }));
    if (done.length) { await insertBatch(done); pairTotal += done.length; if (!earliest) earliest = done[0].time; }
    const lastRaw = raw.length ? raw[raw.length - 1].time : null;
    if (!lastRaw || Date.parse(lastRaw) >= END_MS || raw.length < 2) break;
    if (lastRaw === lastTime) break;                         // no forward progress — stop
    lastTime = lastRaw;
    from = new Date(Date.parse(lastRaw) + 1000).toISOString();
    await sleep(REQ_DELAY_MS);
  }
  return { rows: pairTotal, reqs, earliest };
}

(async () => {
  // env presence (names only — never print secret values)
  console.log('env present →', ['OANDA_API_KEY', 'OANDA_BASE_URL', 'OANDA_ACCOUNT_ID', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY']
    .map((k) => `${k}:${process.env[k] ? 'yes' : 'NO'}`).join(' '));
  // whitespace sanity (lengths/flags only — never values): a secret pasted with a trailing newline is the classic footgun
  const oaRaw = process.env.OANDA_API_KEY || '', urlRaw = process.env.SUPABASE_URL || '', keyRaw = process.env.SUPABASE_SERVICE_KEY || '';
  console.log('sanity → SUPABASE_URL len', urlRaw.length, 'clean', urlRaw === urlRaw.trim(), 'https', SUPA_URL.startsWith('https://'),
    '| SERVICE_KEY len', keyRaw.length, 'clean', keyRaw === keyRaw.trim(),
    '| OANDA_API_KEY len', oaRaw.length, 'clean', oaRaw === oaRaw.trim(), '| OANDA_BASE_URL', (process.env.OANDA_BASE_URL || '(default)').trim());
  if (!config.oanda.apiKey) { console.error('OANDA_API_KEY missing from the workflow env'); process.exit(3); }
  if (!SUPA_URL || !SUPA_KEY) { console.error(`SUPABASE_${!SUPA_URL ? 'URL' : 'SERVICE_KEY'} missing/empty in the workflow env — check Settings → Secrets and variables → Actions`); process.exit(3); }
  sb = createClient(SUPA_URL, SUPA_KEY, { auth: { persistSession: false } });
  // Preflight the Supabase service key with a raw REST read (bypasses the supabase-js client entirely) so an
  // auth/whitespace problem is reported clearly up front instead of as an opaque insert failure.
  try {
    const r = await fetch(SUPA_URL + '/rest/v1/backtest_candles?select=time&limit=1', { headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + SUPA_KEY } });
    console.log('supabase preflight:', r.status, r.statusText);
    if (r.status !== 200) { console.error('Supabase REST auth failed — fix the SUPABASE_URL / SUPABASE_SERVICE_KEY secret. Body:', (await r.text()).slice(0, 200)); process.exit(4); }
  } catch (e) { console.error('Supabase preflight threw:', e.message); process.exit(4); }
  console.log('OANDA baseUrl:', config.oanda.baseUrl, '| pairs:', PAIRS.length, '| range:', START_ISO, '→', new Date(END_MS).toISOString());

  let grandTotal = 0, failed = 0;
  for (const inst of PAIRS) {
    try {
      const r = await backfillPair(inst);
      grandTotal += r.rows;
      console.log(`${inst.padEnd(8)} +${r.rows} M5 rows in ${r.reqs} reqs${r.earliest ? ' (earliest ' + r.earliest + ')' : ' (none)'}`);
    } catch (e) {
      failed++;
      console.log(`${inst.padEnd(8)} FAILED: ${e.message}${e.detail ? ' | ' + JSON.stringify(e.detail) : ''}`);
    }
  }
  console.log(`\nDONE: ${grandTotal} M5 rows across ${PAIRS.length} pairs (${failed} pair(s) failed).`);
  if (grandTotal === 0) process.exit(1);   // nothing inserted → surface as a red run
})().catch((e) => { console.error('FATAL:', e && e.stack || e); process.exit(1); });
