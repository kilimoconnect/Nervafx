'use strict';

/**
 * Inverted Flow — Pair-Performance TOP-3 CHANGE email alert.
 *
 * The ONE market email NervaFX sends. It fires ONLY when the SET of the top-3 pairs on the Pair
 * Performance page (ranked by net Renko bricks over the last 48h) changes — i.e. a pair enters or
 * leaves the top 3. Re-orderings WITHIN the same three pairs do not re-alert (that would be noisy).
 * The email body lists every tracked pair with its H4-BoS (blue) and last-closed-candle-in-trend
 * (amber) status, exactly as the page shows at that moment, with the new top-3 marked.
 *
 * State (sql/038): flow_perf_top_state holds the top-3 set last emailed; flow_perf_alert_runs is a
 * heartbeat. Recipients reuse the admin-managed bos_alert_recipients list (sql/033). On the FIRST run
 * ever (no state row) the current top-3 is seeded silently as the baseline — no email — so deploying
 * this never fires a spurious "change". Thereafter every change to the top-3 set emails the set.
 *
 * Research/notification only — no orders, no buy/sell signal, no profitability claim.
 */

const { computePerformanceData } = require('../api/inverted-flow');
const { sendBulk, perfTopEmail } = require('./emailService');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());

// Order-independent key for a top-3 list, so a reorder within the same three pairs is NOT a change.
const setKey = (arr) => (arr || []).slice().sort().join(',');

// Heartbeat — record every invocation so the trigger is observable; never break the alert path.
async function recordRun(sb, source, out) {
  try {
    await sb.from('flow_perf_alert_runs').insert({
      ran_at: new Date().toISOString(),
      source: source || 'unknown',
      as_of_utc: out.asOfUtc || null,
      top_pairs: out.top || null,
      changed: out.changed === true,
      recipients: out.recipients || 0,
      sent: out.sent === true,
      reason: out.reason || (out.sent ? 'sent' : null),
    });
  } catch (_) { /* best-effort heartbeat only */ }
}

// sb: a Supabase service-role client. opts: { asOfMs?, dry?, source? }.
async function runPerfTopAlerts(sb, opts = {}) {
  const asOfMs = Math.min(opts.asOfMs || Date.now(), Date.now());
  const dry = !!opts.dry;
  const source = opts.source || 'manual';
  const finish = async (out) => { if (!dry) await recordRun(sb, source, out); return out; };

  try {
    // 1) Compute the Pair Performance board exactly as the page does (ranked by net Renko bricks).
    const data = await computePerformanceData(sb, { view: 'performance' }, asOfMs, 'close');
    if (!data || data.ok === false || data.available === false) {
      return finish({ ok: true, available: false, reason: (data && data.reason) || 'performance unavailable' });
    }
    const rows = data.rows || [];
    const asOfUtc = data.asOfUtc || iso(asOfMs);
    const top = rows.slice(0, 3).map((r) => r.pair);

    // 2) Previous top-3 set (single-row state). Absent row = never run → seed baseline silently.
    const { data: st, error: stErr } = await sb
      .from('flow_perf_top_state').select('top_pairs, snapshot').eq('id', 1).maybeSingle();
    if (stErr) throw stErr;
    const firstRun = !st;
    const prev = (st && Array.isArray(st.top_pairs)) ? st.top_pairs : [];
    const changed = top.length > 0 && setKey(top) !== setKey(prev);

    // Per-pair state at the LAST email, so the email can show "pips moved since the last email".
    const prevByPair = {};
    ((st && Array.isArray(st.snapshot)) ? st.snapshot : []).forEach((s) => {
      if (s && s.pair) prevByPair[s.pair] = { favPips: s.favPips, triggerUtc: s.triggerUtc };
    });

    // Snapshot of the CURRENT board — includes favPips + triggerUtc so the NEXT email can diff against it.
    const snapshot = rows.map((r) => ({ pair: r.pair, dir: r.dir, net: r.netBricks, h4: !!r.h4NowAligned, lastClose: r.lastCloseInTrend === true, favPips: r.favPips, triggerUtc: r.triggerUtc }));

    // 3) First run ever → establish the baseline without emailing.
    if (firstRun && !opts.force) {
      if (!dry) {
        await sb.from('flow_perf_top_state').upsert(
          { id: 1, top_pairs: top, snapshot, as_of_utc: asOfUtc, sent_at: null, updated_at: new Date().toISOString() },
          { onConflict: 'id' });
      }
      return finish({ ok: true, asOfUtc, top, changed: false, reason: 'seeded baseline (first run)' });
    }

    if (!changed && !opts.force) {
      return finish({ ok: true, asOfUtc, top, prev, changed: false, reason: prev.length ? 'top 3 unchanged' : 'no tracked pairs' });
    }

    // 4) Recipients (admin-managed; shared with the old alert list).
    const { data: recRows, error: recErr } = await sb
      .from('bos_alert_recipients').select('email').eq('active', true);
    if (recErr) throw recErr;
    const recipients = [...new Set((recRows || []).map((r) => String(r.email || '').trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))];

    if (dry) {
      return { ok: true, dry: true, asOfUtc, top, prev, changed: true, recipients: recipients.length, rows: rows.length };
    }
    // No recipients → do NOT persist, so the change still alerts once a recipient is added.
    if (!recipients.length) {
      return finish({ ok: true, asOfUtc, top, prev, changed: true, recipients: 0, sent: false, reason: 'no active recipients' });
    }

    // 5) One batched email (force:true — intended alert path, exempt from the global send guard).
    const template = perfTopEmail({ asOfUtc, rows, prevTop: prev, prevByPair });
    const result = await sendBulk(recipients, template, { force: true });
    const sent = Array.isArray(result) && result.length > 0;

    // 6) Persist the new top only after a real send (a missing BREVO key then retries next tick).
    if (sent) {
      await sb.from('flow_perf_top_state').upsert(
        { id: 1, top_pairs: top, snapshot, as_of_utc: asOfUtc, sent_at: new Date().toISOString(), updated_at: new Date().toISOString() },
        { onConflict: 'id' });
    }

    return finish({ ok: true, asOfUtc, top, prev, changed: true, recipients: recipients.length, sent });
  } catch (e) {
    if (!dry) await recordRun(sb, source, { changed: false, sent: false, reason: 'ERROR: ' + ((e && e.message) || e) });
    throw e;
  }
}

module.exports = { runPerfTopAlerts };
