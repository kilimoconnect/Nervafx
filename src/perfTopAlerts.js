'use strict';

/**
 * Inverted Flow — Pair-Performance TOP-3 CHANGE email alert.
 *
 * The ONE market email NervaFX sends. It fires on either of two events:
 *   (1) the SET of the top-3 pairs (ranked by net Renko bricks over the last 48h) changes — a pair
 *       enters or leaves the top 3 (re-orderings within the same three do NOT re-alert); or
 *   (2) a current top-3 pair makes a NEW MAXIMUM — it is at its peak favourable pips right now AND
 *       that peak is higher than the max last emailed for the same trigger (de-duped so it fires once
 *       per new high, not every tick the pair sits at the peak).
 * GATES: either event emails ONLY when the current top-3 BOTH (a) has at least one pair with status
 * 'strong' (favourable and not decelerating) AND (b) has at least one pair with a structure break in the
 * trade direction right now — an H4 BoS OR an H1 BoS (6-candle range break). If either fails, NO email is
 * sent for either event, and state is not persisted — so the event still alerts once the top-3 qualifies.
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
const { computeStrengthData } = require('../api/currency-strength');
const { sendBulk, perfTopEmail } = require('./emailService');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Gap-widening gate (mirrors the page badge): the alert emails ONLY when MORE THAN this share of the
// top-N Price-Strength pairs have an increasing (widening) Gap Δ1h over the last hour. Below it, the
// page states "no trading · no email" and this alert sends nothing.
const GAP_TREND_THRESH = 0.69;
const STRENGTH_TOP_N = 10;

// Top-N Price-Strength pairs (ranked exactly as the page/table) + how many have a widening gap.
async function computeStrengthWidening(sb, asOfMs) {
  try {
    const sdata = await computeStrengthData(sb, { asOf: asOfMs });
    if (!sdata || sdata.available === false || !Array.isArray(sdata.pairScores)) {
      return { ok: false, reason: (sdata && sdata.reason) || 'strength unavailable', top: [], inc: 0, n: 0, frac: 0, met: false };
    }
    const ranked = sdata.pairScores.slice()
      .sort((a, b) => (b.rankScore || 0) - (a.rankScore || 0)).slice(0, STRENGTH_TOP_N);
    const top = ranked.map((r) => ({ pair: r.pair, score: r.score, gapChgPct: r.gapChgPct, structComp: r.structComp, bos: r.bos }));
    const inc = ranked.filter((r) => r.gapChgPct != null && r.gapChgPct > 0).length;
    const n = ranked.length;
    const frac = n ? inc / n : 0;
    return { ok: true, top, inc, n, frac, met: n > 0 && frac > GAP_TREND_THRESH };
  } catch (e) {
    return { ok: false, reason: 'strength error: ' + ((e && e.message) || e), top: [], inc: 0, n: 0, frac: 0, met: false };
  }
}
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

    // Per-pair state at the LAST email, so the email can show "pips moved since the last email" and so a
    // NEW-MAXIMUM can be detected against the max we last reported (not re-firing while a pair sits at max).
    const prevByPair = {};
    ((st && Array.isArray(st.snapshot)) ? st.snapshot : []).forEach((s) => {
      if (s && s.pair) prevByPair[s.pair] = { favPips: s.favPips, triggerUtc: s.triggerUtc, maxFavPips: s.maxFavPips };
    });

    // SECOND TRIGGER — a current TOP-3 pair is making a NEW MAXIMUM: it is at its peak right now (atMax)
    // AND that peak is higher than the max we last emailed for the SAME trigger (or it is a fresh episode
    // with no prior max recorded). De-duped by the stored snapshot max, so it fires once per new high, not
    // every tick the pair sits there. EPS guards floating-point noise.
    const EPS = 0.1; // pips
    const topRows = rows.slice(0, 3);
    const newMaxPairs = topRows.filter((r) => {
      if (!r.atMax || !(r.maxFavPips > 0) || !isFinite(r.maxFavPips)) return false;
      const p = prevByPair[r.pair];
      if (!p || p.triggerUtc !== r.triggerUtc || p.maxFavPips == null) return true; // fresh episode / never reported
      return r.maxFavPips > p.maxFavPips + EPS;                                     // exceeded the last-emailed peak
    }).map((r) => ({ pair: r.pair, maxFavPips: r.maxFavPips }));
    const newMax = newMaxPairs.length > 0;

    // Snapshot of the CURRENT board — includes favPips, maxFavPips + triggerUtc so the NEXT email can diff.
    const snapshot = rows.map((r) => ({ pair: r.pair, dir: r.dir, net: r.netBricks, h4: !!r.h4NowAligned, lastClose: r.lastCloseInTrend === true, favPips: r.favPips, maxFavPips: r.maxFavPips, triggerUtc: r.triggerUtc }));

    // 3) First run ever → establish the baseline without emailing.
    if (firstRun && !opts.force) {
      if (!dry) {
        await sb.from('flow_perf_top_state').upsert(
          { id: 1, top_pairs: top, snapshot, as_of_utc: asOfUtc, sent_at: null, updated_at: new Date().toISOString() },
          { onConflict: 'id' });
      }
      return finish({ ok: true, asOfUtc, top, changed: false, reason: 'seeded baseline (first run)' });
    }

    if (!changed && !newMax && !opts.force) {
      return finish({ ok: true, asOfUtc, top, prev, changed: false, reason: prev.length ? 'top 3 unchanged' : 'no tracked pairs' });
    }

    // GAP-WIDENING GATE — the Price-Strength board must show MORE THAN 69% of its top-10 pairs with a
    // widening (increasing) Gap Δ1h, the same condition the page shows as its green badge. Below it the
    // page states "no trading · no email", so no email is sent. State is NOT persisted while suppressed,
    // so the event still alerts once the gap trend turns broad. force bypasses it. Computed here (not
    // every tick) so the heavy strength build runs only when there is actually a candidate to send.
    const widening = await computeStrengthWidening(sb, asOfMs);
    if (!widening.met && !opts.force) {
      const why = widening.ok ? ('gap widening ' + Math.round(widening.frac * 100) + '% ≤ 69% (' + widening.inc + '/' + widening.n + ')') : widening.reason;
      return finish({ ok: true, asOfUtc, top, prev, changed, newMax, sent: false, widening, reason: 'suppressed: ' + why });
    }

    // GATES — send ONLY if the current top-3 BOTH (a) has at least one pair with status 'strong' (moving
    // favourably and not decelerating) AND (b) has at least one pair with a structure break in the trade
    // direction right now — an H4 BoS OR an H1 BoS (6-candle range break). If either gate fails, suppress
    // BOTH the top-3-change and the new-max email. State is NOT persisted while suppressed, so the event
    // still alerts once the top-3 qualifies. force bypasses both gates.
    const topStrong = topRows.some((r) => r && r.status === 'strong');
    const topBos = topRows.some((r) => r && (r.h4NowAligned === true || r.h1BosAligned === true));
    if ((!topStrong || !topBos) && !opts.force) {
      const why = !topStrong ? 'no Strong pair in top 3' : 'no H4/H1 BoS in top 3';
      return finish({ ok: true, asOfUtc, top, prev, changed, newMax, sent: false, reason: 'suppressed: ' + why });
    }

    // Why we are sending — set change takes precedence; otherwise a new maximum on a top-3 pair.
    const event = changed ? 'change' : 'newmax';
    const sendReason = changed ? 'top3 changed' : ('new max: ' + newMaxPairs.map((p) => `${p.pair} ${p.maxFavPips.toFixed(1)}p`).join(', '));

    // 4) Recipients (admin-managed; shared with the old alert list).
    const { data: recRows, error: recErr } = await sb
      .from('bos_alert_recipients').select('email').eq('active', true);
    if (recErr) throw recErr;
    const recipients = [...new Set((recRows || []).map((r) => String(r.email || '').trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))];

    if (dry) {
      return { ok: true, dry: true, asOfUtc, top, prev, changed, newMax, event, reason: sendReason, recipients: recipients.length, rows: rows.length, widening };
    }
    // No recipients → do NOT persist, so the event still alerts once a recipient is added.
    if (!recipients.length) {
      return finish({ ok: true, asOfUtc, top, prev, changed, newMax, event, recipients: 0, sent: false, reason: 'no active recipients' });
    }

    // 5) One batched email (force:true — intended alert path, exempt from the global send guard).
    const template = perfTopEmail({ asOfUtc, rows, prevTop: prev, prevByPair, event, newMaxPairs, strengthTop: widening.top, widening });
    const result = await sendBulk(recipients, template, { force: true });
    const sent = Array.isArray(result) && result.length > 0;

    // 6) Persist the new top only after a real send (a missing BREVO key then retries next tick).
    if (sent) {
      await sb.from('flow_perf_top_state').upsert(
        { id: 1, top_pairs: top, snapshot, as_of_utc: asOfUtc, sent_at: new Date().toISOString(), updated_at: new Date().toISOString() },
        { onConflict: 'id' });
    }

    return finish({ ok: true, asOfUtc, top, prev, changed, newMax, event, reason: sendReason, recipients: recipients.length, sent, widening });
  } catch (e) {
    if (!dry) await recordRun(sb, source, { changed: false, sent: false, reason: 'ERROR: ' + ((e && e.message) || e) });
    throw e;
  }
}

module.exports = { runPerfTopAlerts };
