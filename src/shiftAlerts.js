'use strict';

/**
 * Inverted Flow "currency direction-shift" email-alert core — a SEPARATE alert from the BoS one.
 *
 * Shared by the scheduled pipeline (src/updater.js) and the candle-sync cron (api/cron-backtest-sync.js),
 * on the SAME ~15-min trigger that already runs. It flags a currency whose last three CONFIRMED index
 * Renko bricks have TURNED: down,up,up (shift up — two greens after a red) or up,down,down (shift down —
 * two reds after a green). This is a standalone read of each zero-sum 1/8 currency index's Renko colour
 * sequence — it does NOT touch or depend on the opposing-pair setup, the daily/H4 BoS gates, speed or the
 * ranking, and it changes none of them.
 *
 * Recipients are REUSED from bos_alert_recipients (same people as the BoS alert). De-dup and heartbeat use
 * their own tables (shift_alert_log, shift_alert_runs) so this alert is fully independent of the BoS one:
 * a currency+direction re-alerts once a 4-HOUR rolling window has passed since its last send.
 *
 * Research/notification only — no orders, no buy/sell signal, no profitability claim.
 */

const { computeCompareData } = require('../api/inverted-flow');
const { sendBulk, directionShiftEmail } = require('./emailService');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());

// De-dup reset window: a currency+direction re-alerts once this long has passed since its last alert.
const ALERT_RESET_MS = 4 * 60 * 60 * 1000;   // 4 hours (matches the BoS alert)

// EAT (UTC+3) calendar day for a given instant, as YYYY-MM-DD.
function eatDateStr(ms) {
  return new Date(ms + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// Heartbeat: record every invocation so the automatic trigger is observable. Best-effort — never breaks
// the alert path. Query shift_alert_runs to see the cron's activity.
async function recordRun(sb, source, out) {
  try {
    await sb.from('shift_alert_runs').insert({
      ran_at: new Date().toISOString(),
      source: source || 'unknown',
      available: out.available !== false,
      candidates: out.candidates || 0,
      fresh: out.new || 0,
      recipients: out.recipients || 0,
      sent: out.sent === true,
      reason: out.reason || (out.sent ? 'sent' : (out.available === false ? out.reason || 'unavailable' : null)),
    });
  } catch (_) { /* best-effort heartbeat only */ }
}

// sb: a Supabase service-role client. opts: { asOfMs?, dry?, source? }.
async function runShiftAlerts(sb, opts = {}) {
  const asOfMs = Math.min(opts.asOfMs || Date.now(), Date.now());
  const dry = !!opts.dry;
  const source = opts.source || 'manual';
  const finish = async (out) => { if (!dry) await recordRun(sb, source, out); return out; };

  try {
    // 1) Recompute the compare view and read the standalone direction-shift list (independent of pairs).
    const cd = await computeCompareData(sb, { view: 'compare' }, asOfMs);
    if (!cd.available) return finish({ ok: true, available: false, reason: cd.reason });
    const asOfUtc = iso(cd.cutoffMs);
    const shifts = (cd.directionShifts || []).filter((s) => s && (s.dir === 'up' || s.dir === 'down'));
    if (!shifts.length) return finish({ ok: true, asOfUtc, candidates: 0, new: 0, reason: 'no direction shifts' });

    // 2) De-dup with a ROLLING 4-HOUR reset, keyed (currency, direction). "Seen" = alerted within the last
    //    4h (by sent_at). The log row is keyed (currency,direction,eat_date); its sent_at is refreshed on a
    //    re-alert (step 5) so the window tracks the latest send, independent of the EAT day.
    const eatDate = eatDateStr(cd.cutoffMs);
    const windowStartIso = iso(cd.cutoffMs - ALERT_RESET_MS);
    const { data: logged, error: logErr } = await sb
      .from('shift_alert_log').select('currency, direction, sent_at').gte('sent_at', windowStartIso);
    if (logErr) throw logErr;
    const seen = new Set((logged || []).map((r) => `${r.currency}:${r.direction}`));
    const fresh = shifts.filter((s) => !seen.has(`${s.currency}:${s.dir}`));
    if (!fresh.length) return finish({ ok: true, asOfUtc, eatDate, candidates: shifts.length, new: 0, reason: 'all alerted within the last 4h' });

    // 3) Active recipients — REUSED from the BoS alert list (managed on /admin).
    const { data: recRows, error: recErr } = await sb
      .from('bos_alert_recipients').select('email').eq('active', true);
    if (recErr) throw recErr;
    const recipients = [...new Set((recRows || []).map((r) => String(r.email || '').trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))];

    if (dry) {
      return { ok: true, dry: true, asOfUtc, eatDate, candidates: shifts.length, new: fresh.length, newShifts: fresh.map((s) => `${s.currency} ${s.dir}`), recipients: recipients.length };
    }
    if (!recipients.length) {
      return finish({ ok: true, asOfUtc, eatDate, candidates: shifts.length, new: fresh.length, recipients: 0, sent: false, reason: 'no active recipients' });
    }

    // 4) One batched email. Triggered by at least one fresh shift, but the BODY carries the FULL current
    //    shift set (so a currency still shifted from an earlier alert rides along when a new one joins).
    const template = directionShiftEmail({ asOfUtc, shifts });
    const result = await sendBulk(recipients, template, { force: true });
    const sent = Array.isArray(result) && result.length > 0;

    // 5) Only record the de-dup rows if the email actually went out.
    if (sent) {
      const nowIso = new Date().toISOString();
      const rows = fresh.map((s) => ({
        currency: s.currency, direction: s.dir, eat_date: eatDate,
        last_pp: (s.lastPp != null && isFinite(s.lastPp)) ? s.lastPp : null,
        recipient_count: recipients.length, sent_at: nowIso,
      }));
      const { error: insErr } = await sb
        .from('shift_alert_log')
        .upsert(rows, { onConflict: 'currency,direction,eat_date', ignoreDuplicates: false });
      if (insErr) throw insErr;
    }

    return finish({ ok: true, asOfUtc, eatDate, candidates: shifts.length, new: fresh.length, newShifts: fresh.map((s) => `${s.currency} ${s.dir}`), recipients: recipients.length, sent });
  } catch (e) {
    if (!dry) await recordRun(sb, source, { available: false, candidates: 0, new: 0, recipients: 0, sent: false, reason: 'ERROR: ' + ((e && e.message) || e) });
    throw e;
  }
}

module.exports = { runShiftAlerts };
