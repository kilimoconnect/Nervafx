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

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });

async function insertBatch(rows) {
  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500);
    const { error } = await sb.from('backtest_candles').upsert(batch, { onConflict: 'instrument,timeframe,time', ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
}

(async () => {
  if (!config.oanda.apiKey) { console.error('OANDA_API_KEY missing'); process.exit(3); }
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) { console.error('SUPABASE_URL / SUPABASE_SERVICE_KEY missing'); process.exit(3); }
  console.log('OANDA baseUrl:', config.oanda.baseUrl, '| pairs:', PAIRS.length, '| range:', START_ISO, '→', new Date(END_MS).toISOString());

  let grandTotal = 0;
  for (const inst of PAIRS) {
    let from = START_ISO, pairTotal = 0, reqs = 0, lastTime = null, earliest = null;
    while (true) {
      let raw;
      try { raw = await fetchCandles(inst, { from, count: PAGE, granularity: 'M5' }); }
      catch (e) {
        console.log(`  ${inst} fetch error @${from}: ${e.message.slice(0, 160)} — retrying once`);
        await sleep(1500);
        try { raw = await fetchCandles(inst, { from, count: PAGE, granularity: 'M5' }); }
        catch (e2) { console.log(`  ${inst} ABORT: ${e2.message.slice(0, 160)}`); break; }
      }
      reqs++;
      const done = raw.filter((c) => c.complete === true && Date.parse(c.time) < END_MS)
        .map((c) => ({ instrument: inst, timeframe: 'M5', time: c.time, open: +c.mid.o, high: +c.mid.h, low: +c.mid.l, close: +c.mid.c, volume: c.volume, complete: true, source: 'OANDA' }));
      if (done.length) { await insertBatch(done); pairTotal += done.length; if (!earliest) earliest = done[0].time; }
      const lastRaw = raw.length ? raw[raw.length - 1].time : null;
      if (!lastRaw || Date.parse(lastRaw) >= END_MS || raw.length < 2) break;
      if (lastRaw === lastTime) break;                       // no forward progress — stop
      lastTime = lastRaw;
      from = new Date(Date.parse(lastRaw) + 1000).toISOString();
      await sleep(REQ_DELAY_MS);
    }
    grandTotal += pairTotal;
    console.log(`${inst.padEnd(8)} +${pairTotal} M5 rows in ${reqs} reqs${earliest ? ' (earliest ' + earliest + ')' : ' (none)'}`);
  }
  console.log(`\nDONE: ${grandTotal} M5 rows inserted across ${PAIRS.length} pairs.`);
})().catch((e) => { console.error('FAILED:', e && e.stack || e); process.exit(1); });
