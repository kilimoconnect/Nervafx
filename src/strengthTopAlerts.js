'use strict';

/**
 * Price-Strength #1 (top pair) email alert.
 *
 * A second market email, parallel to the Pair-Performance top-3 alert (perfTopAlerts) but keyed on the
 * Price Strength board's #1 pair (the top row, ranked by the blended rankScore). It fires on either:
 *   (1) the #1 pair CHANGES — a different pair takes the top rank; or
 *   (2) NEW MAXIMUM — the current #1 pair makes a new peak in FAVOURABLE PIPS since it became #1. The
 *       entry price is captured when the pair becomes #1 (the change email), monitoring starts there,
 *       and this fires once per new high above the peak last emailed (de-duped by the stored peak).
 * GATES (both must pass, else NO email and state is NOT persisted — so the event still alerts once it
 * qualifies; force bypasses both): (a) MORE THAN 69% of the top-10 Price-Strength pairs have a widening
 * Gap Δ1h (the same gate as the perf alert); AND (b) the #1 pair has a structure break in its trade
 * direction right now — an M15 BoS AND (an H4 BoS OR an H1 BoS) — using the BoS the Price Strength
 * board already computes (no new BoS).
 *
 * State (sql/040): flow_strength_top_state holds the #1 pair last emailed, its direction, the entry
 * price/time it became #1, and the peak favPips last emailed; flow_strength_alert_runs is a heartbeat.
 * Recipients reuse the admin-managed bos_alert_recipients list (sql/033). On the FIRST run ever (no
 * state row) the current #1 is seeded silently as the baseline — no email — so deploying never fires a
 * spurious "change".
 *
 * Research/notification only — no orders, no buy/sell signal, no profitability claim.
 */

const { computeStrengthData } = require('../api/currency-strength');
const { loadM15Parallel } = require('../research/comparison/dbload');
const { pairPip } = require('../research/flow/config');
const { sendBulk, strengthTopEmail } = require('./emailService');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const M15_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// Gap-widening gate (mirrors the page badge / the perf alert): send ONLY when MORE THAN this share of
// the top-N Price-Strength pairs have an increasing (widening) Gap Δ1h over the last hour.
const GAP_TREND_THRESH = 0.69;
const STRENGTH_TOP_N = 10;
// A NEW MAXIMUM must beat the peak last emailed by at least this many pips, so a pair inching up tick by
// tick does not spam. Env-overridable.
const NEWMAX_EPS_PIPS = Number(process.env.NFX_STR_NEWMAX_EPS_PIPS) || 1;

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());

// Latest COMPLETED M15 close at/≤ cutoff for one pair — the pair's price "now". null if no candles.
async function latestClose(sb, pair, cutoffMs) {
  const by = await loadM15Parallel(
    sb, [pair], { fromIso: iso(cutoffMs - 3 * DAY_MS), toIso: iso(cutoffMs) }, 1
  ).catch(() => ({}));
  const arr = by[pair] || [];
  let px = null, best = -Infinity;
  for (const c of arr) {
    const o = (c.openMs != null ? c.openMs : Date.parse(c.time));
    if (!isFinite(o) || (o + M15_MS) > cutoffMs) continue;   // completed by cutoff (causal)
    if (o > best) { best = o; px = +c.close; }
  }
  return (px != null && isFinite(px)) ? px : null;
}

// Heartbeat — record every invocation so the trigger is observable; never break the alert path.
async function recordRun(sb, source, out) {
  try {
    await sb.from('flow_strength_alert_runs').insert({
      ran_at: new Date().toISOString(),
      source: source || 'unknown',
      as_of_utc: out.asOfUtc || null,
      top1: out.top1 || null,
      event: out.event || null,
      changed: out.changed === true,
      new_max: out.newMax === true,
      recipients: out.recipients || 0,
      sent: out.sent === true,
      reason: out.reason || (out.sent ? 'sent' : null),
    });
  } catch (_) { /* best-effort heartbeat only */ }
}

// sb: a Supabase service-role client. opts: { asOfMs?, dry?, force?, source? }.
async function runStrengthTopAlerts(sb, opts = {}) {
  const asOfMs = Math.min(opts.asOfMs || Date.now(), Date.now());
  const dry = !!opts.dry;
  const force = !!opts.force;
  const source = opts.source || 'manual';
  const finish = async (out) => { if (!dry) await recordRun(sb, source, out); return out; };

  try {
    // 1) Compute the Price Strength board exactly as the page does, and rank by the blended rankScore.
    const sdata = await computeStrengthData(sb, { asOf: asOfMs });
    if (!sdata || sdata.available === false || !Array.isArray(sdata.pairScores) || !sdata.pairScores.length) {
      return finish({ ok: true, available: false, reason: (sdata && sdata.reason) || 'strength unavailable' });
    }
    const ranked = sdata.pairScores.slice().sort((a, b) => (b.rankScore || 0) - (a.rankScore || 0));
    const topN = ranked.slice(0, STRENGTH_TOP_N);
    const top1row = ranked[0];
    const top1 = top1row.pair;
    const dir = (top1row.score >= 0) ? 'up' : 'down';
    const cutoffMs = sdata.dataMs || asOfMs;
    const asOfUtc = sdata.asOfUtc || iso(asOfMs);

    // Gap-widening fraction over the top-10 (the shared 70% gate).
    const inc = topN.filter((r) => r.gapChgPct != null && r.gapChgPct > 0).length;
    const nW = topN.length;
    const frac = nW ? inc / nW : 0;
    const widening = { inc, n: nW, frac, met: nW > 0 && frac > GAP_TREND_THRESH };

    // Compact top-10 for the email + the stored snapshot.
    const strengthTop = topN.map((r) => ({ pair: r.pair, score: r.score, gapChgPct: r.gapChgPct, structComp: r.structComp }));

    // 2) Previous state (single row). Absent row = never run → seed baseline silently.
    const { data: st, error: stErr } = await sb
      .from('flow_strength_top_state')
      .select('top1, dir, entry_price, entry_utc, max_fav_pips').eq('id', 1).maybeSingle();
    if (stErr) throw stErr;
    const firstRun = !st;

    // Price of the #1 pair "now" — the favourable-pips anchor and the live reading.
    const priceNow = await latestClose(sb, top1, cutoffMs);

    // 3) First run ever → establish the baseline without emailing (monitoring the current #1 from now).
    if (firstRun && !force) {
      if (!dry) {
        await sb.from('flow_strength_top_state').upsert({
          id: 1, top1, dir, entry_price: priceNow, entry_utc: asOfUtc, max_fav_pips: 0,
          score: top1row.score, snapshot: strengthTop, as_of_utc: asOfUtc, sent_at: null,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'id' });
      }
      return finish({ ok: true, asOfUtc, top1, changed: false, reason: 'seeded baseline (first run)' });
    }

    const prevTop1 = st ? st.top1 : null;
    const changed = top1 !== prevTop1;

    // 4) When the #1 is UNCHANGED, measure favourable pips since it became #1 and look for a NEW MAXIMUM
    //    above the peak last emailed. On a CHANGE, favPips restart at the new #1 (monitored from now).
    const pip = pairPip(top1) || 0.0001;
    let favPips = null, newMax = false;
    if (!changed && st && st.entry_price != null && priceNow != null) {
      const sign = (st.dir === 'up') ? 1 : -1;
      favPips = ((priceNow - st.entry_price) / pip) * sign;
      const prevMax = (st.max_fav_pips != null) ? st.max_fav_pips : 0;
      newMax = isFinite(favPips) && favPips > prevMax + NEWMAX_EPS_PIPS;
    }

    if (!changed && !newMax && !force) {
      return finish({ ok: true, asOfUtc, top1, changed: false, newMax: false, favPips, reason: prevTop1 ? '#1 unchanged, no new max' : 'no #1 pair' });
    }

    // 5) GAP-WIDENING GATE — the top-10 must show MORE THAN 69% of pairs widening. Below it, the page
    //    states "no trading · no email", so nothing is sent and state is NOT persisted.
    if (!widening.met && !force) {
      const why = 'gap widening ' + Math.round(frac * 100) + '% ≤ 69% (' + inc + '/' + nW + ')';
      return finish({ ok: true, asOfUtc, top1, changed, newMax, favPips, sent: false, widening, reason: 'suppressed: ' + why });
    }

    // 6) BoS GATE on the #1 pair — a structure break in the trade direction NOW: an M15 BoS AND (an H4
    //    BoS OR an H1 BoS). Uses the BoS the Price Strength board already computed (pair.bos.{h4,h1,m15}).
    const bos = top1row.bos || {};
    const m15Ok = bos.m15 === dir;
    const h4Ok = bos.h4 === dir;
    const h1Ok = bos.h1 === dir;
    const bosOk = m15Ok && (h4Ok || h1Ok);
    const bosCombo = m15Ok ? (h4Ok && h1Ok ? 'H4+H1+M15' : (h4Ok ? 'H4+M15' : (h1Ok ? 'H1+M15' : null))) : null;
    if (!bosOk && !force) {
      const why = !m15Ok ? 'no M15 BoS on #1' : 'no H4/H1 BoS on #1';
      return finish({ ok: true, asOfUtc, top1, changed, newMax, favPips, sent: false, widening, reason: 'suppressed: ' + why });
    }

    const event = changed ? 'change' : 'newmax';
    const sendReason = changed
      ? ('#1 changed: ' + (prevTop1 ? prevTop1 + ' → ' : '') + top1)
      : ('new max: ' + top1 + ' +' + (favPips != null ? favPips.toFixed(1) : '?') + 'p');

    // 7) Recipients (admin-managed; shared with the other alert).
    const { data: recRows, error: recErr } = await sb
      .from('bos_alert_recipients').select('email').eq('active', true);
    if (recErr) throw recErr;
    const recipients = [...new Set((recRows || []).map((r) => String(r.email || '').trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))];

    if (dry) {
      return { ok: true, dry: true, asOfUtc, top1, prevTop1, dir, changed, newMax, favPips, event, bosCombo, reason: sendReason, recipients: recipients.length, widening };
    }
    // No recipients → do NOT persist, so the event still alerts once a recipient is added.
    if (!recipients.length) {
      return finish({ ok: true, asOfUtc, top1, changed, newMax, favPips, event, recipients: 0, sent: false, reason: 'no active recipients' });
    }

    // 8) One batched email (force:true — intended alert path, exempt from the global send guard).
    const template = strengthTopEmail({
      asOfUtc, event, top1, dir, score: top1row.score, bos, bosCombo,
      prevTop1, favPips, entryUtc: (st && st.entry_utc) || asOfUtc, widening, strengthTop,
    });
    const result = await sendBulk(recipients, template, { force: true });
    const sent = Array.isArray(result) && result.length > 0;

    // 9) Persist only after a real send. On a CHANGE, start monitoring the new #1 from now (entry = price
    //    now, peak = 0). On a NEW MAXIMUM, keep the entry and raise the stored peak to the new high.
    if (sent) {
      const row = (changed || !st || st.entry_price == null)
        ? { entry_price: priceNow, entry_utc: asOfUtc, max_fav_pips: 0 }
        : { entry_price: st.entry_price, entry_utc: st.entry_utc, max_fav_pips: (favPips != null ? favPips : st.max_fav_pips) };
      await sb.from('flow_strength_top_state').upsert({
        id: 1, top1, dir, score: top1row.score, snapshot: strengthTop,
        as_of_utc: asOfUtc, sent_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        ...row,
      }, { onConflict: 'id' });
    }

    return finish({ ok: true, asOfUtc, top1, prevTop1, changed, newMax, favPips, event, bosCombo, reason: sendReason, recipients: recipients.length, sent, widening });
  } catch (e) {
    if (!dry) await recordRun(sb, source, { changed: false, sent: false, reason: 'ERROR: ' + ((e && e.message) || e) });
    throw e;
  }
}

module.exports = { runStrengthTopAlerts };
