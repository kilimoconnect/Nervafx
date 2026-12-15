'use strict';
/**
 * One-off BACKFILL of M5 candles from OANDA for all 28 pairs, from M15/H1 inception (2025-05-19) up to
 * where the existing M5 history begins (2026-04-05). Runs in GitHub Actions (.github/workflows/backfill-m5.yml)
 * so it uses the repo secrets and a clean runner (the local dev box can't reach OANDA). Fetch via OANDA
 * midpoint candles; write via raw PostgREST upsert, idempotent on (instrument,timeframe,time) with
 * resolution=ignore-duplicates — safe to re-run. Pair Performance needs M5 for its entry-Renko gate, so
 * without this the Performance view is blank for replay dates before April 2026.
 */
// NOTE: deliberately NOT using @supabase/supabase-js — its Realtime client needs a global WebSocket, which
// Node < 22 lacks, so createClient throws on the runner. All writes go through raw PostgREST (fetch), which
// needs no WebSocket and works on any Node with global fetch (18+).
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

// Write a diagnostics row to _m5_diag via raw REST (readable later via pg) — never throws.
async function postDiag(note) {
  try {
    await fetch(SUPA_URL + '/rest/v1/_m5_diag', {
      method: 'POST',
      headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + SUPA_KEY, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ note }),
    });
  } catch (_) {}
}
// Probe one date for one pair: returns { count, first, last } or { error }.
async function probe(inst, from) {
  try { const cs = await fetchCandles(inst, { from, count: 3, granularity: 'M5' }); return { from, count: cs.length, first: cs[0] && cs[0].time, last: cs[cs.length - 1] && cs[cs.length - 1].time }; }
  catch (e) { return { from, error: e.message.slice(0, 200) }; }
}

// Backfill ONE pair. Throws only on a hard stop for this pair; the caller logs and moves to the next pair,
// so one bad pair never kills the whole run. Returns { rows, reqs, earliest }.
async function backfillPair(inst) {
  let from = START_ISO, pairTotal = 0, reqs = 0, lastTime = null, earliest = null, firstErr = null;
  while (true) {
    let raw;
    try { raw = await fetchCandles(inst, { from, count: PAGE, granularity: 'M5' }); }
    catch (e) {
      if (!firstErr) firstErr = e.message.slice(0, 200);
      console.log(`  ${inst} fetch error @${from}: ${e.message.slice(0, 200)} — retrying once`);
      await sleep(1500);
      try { raw = await fetchCandles(inst, { from, count: PAGE, granularity: 'M5' }); }
      catch (e2) { if (!firstErr) firstErr = e2.message.slice(0, 200); console.log(`  ${inst} ABORT (fetch): ${e2.message.slice(0, 200)}`); break; }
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
  return { rows: pairTotal, reqs, earliest, firstErr };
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
  // Preflight the Supabase service key with a raw REST read (bypasses the supabase-js client entirely) so an
  // auth/whitespace problem is reported clearly up front instead of as an opaque insert failure.
  let preflightStatus = null;
  try {
    const r = await fetch(SUPA_URL + '/rest/v1/backtest_candles?select=time&limit=1', { headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + SUPA_KEY } });
    preflightStatus = r.status;
    console.log('supabase preflight:', r.status, r.statusText);
    if (r.status !== 200) { await postDiag({ phase: 'preflight-fail', status: r.status, body: (await r.text()).slice(0, 200) }); console.error('Supabase REST auth failed — fix the SUPABASE_URL / SUPABASE_SERVICE_KEY secret.'); process.exit(4); }
  } catch (e) { await postDiag({ phase: 'preflight-threw', error: e.message }); console.error('Supabase preflight threw:', e.message); process.exit(4); }

  // OANDA reach probe: does the account serve M5 at the 2025 start vs a known-good 2026 date? This answers
  // "why 0 rows" directly, written to _m5_diag so it's readable without the Actions log.
  const probes = {
    oandaBaseUrl: (config.oanda.baseUrl || ''),
    y2025_05: await probe('EUR_USD', START_ISO),
    y2025_07: await probe('EUR_USD', '2025-07-01T00:00:00Z'),
    y2026_04: await probe('EUR_USD', '2026-04-05T00:00:00Z'),
  };
  console.log('OANDA probes:', JSON.stringify(probes));
  await postDiag({ phase: 'probe', preflightStatus, probes });
  console.log('OANDA baseUrl:', config.oanda.baseUrl, '| pairs:', PAIRS.length, '| range:', START_ISO, '→', new Date(END_MS).toISOString());

  let grandTotal = 0, failed = 0; const pairDiag = [];
  try {
    for (const inst of PAIRS) {
      try {
        const r = await backfillPair(inst);
        grandTotal += r.rows;
        pairDiag.push({ inst, rows: r.rows, reqs: r.reqs, earliest: r.earliest || null, err: r.firstErr || null });
        console.log(`${inst.padEnd(8)} +${r.rows} M5 rows in ${r.reqs} reqs${r.earliest ? ' (earliest ' + r.earliest + ')' : ' (none)'}`);
      } catch (e) {
        failed++;
        pairDiag.push({ inst, failed: e.message, detail: e.detail || null });
        console.log(`${inst.padEnd(8)} FAILED: ${e.message}${e.detail ? ' | ' + JSON.stringify(e.detail) : ''}`);
      }
    }
  } finally {
    await postDiag({ phase: 'final', grandTotal, failed, pairs: pairDiag });
  }
  console.log(`\nDONE: ${grandTotal} M5 rows across ${PAIRS.length} pairs (${failed} pair(s) failed).`);
  if (grandTotal === 0) process.exit(1);   // nothing inserted → surface as a red run
})().catch(async (e) => { await postDiag({ phase: 'fatal', error: (e && e.message) || String(e) }); console.error('FATAL:', e && e.stack || e); process.exit(1); });
