'use strict';

/**
 * Price-Strength TOP-3 email alert.
 *
 * A second market email, parallel to the Pair-Performance top-3 alert (perfTopAlerts) but keyed on the
 * Price Strength board's top-3 pairs (the top three rows, ranked by the blended rankScore). It fires on:
 *   (1) the top-3 SET changes — a pair enters or leaves the top 3 (a reorder within the same three does
 *       NOT re-alert); or
 *   (2) NEW MAXIMUM — a current top-3 pair makes a new peak in FAVOURABLE PIPS since it entered the
 *       top-3. Each tracked pair's entry price/time is captured when it joins the top-3; monitoring
 *       starts there; de-duped by the peak last emailed, +1 pip EPS so it can't spam.
 * GATES (both must pass, else NO email and state is NOT persisted — so the event still alerts once it
 * qualifies; force bypasses both): (a) MORE THAN 69% of the top-10 Price-Strength pairs have a widening
 * Gap Δ1h (the same gate as the perf alert); AND (b) at least one of the top-3 pairs has structure
 * breaks in its trade direction right now on at least TWO of the three timeframes H4/H1/M15 — i.e. any
 * of H4+M15, H1+M15, H4+H1 or H4+H1+M15 — using the BoS the Price Strength board already computes (no
 * new BoS).
 *
 * State (sql/040 + sql/041): flow_strength_top_state holds the ordered top-3 set last emailed
 * (top_pairs) and per-pair tracking in snapshot ([{pair,dir,entryPrice,entryUtc,maxFavPips}]);
 * flow_strength_alert_runs is a heartbeat. Recipients reuse the admin-managed bos_alert_recipients list
 * (sql/033). On the FIRST run ever (no state / no top_pairs) the current top-3 is seeded silently — no
 * email — so deploying never fires a spurious "change".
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
const TOP_K = 3;
// A NEW MAXIMUM must beat the peak last emailed by at least this many pips, so a pair inching up tick by
// tick does not spam. Env-overridable.
const NEWMAX_EPS_PIPS = Number(process.env.NFX_STR_NEWMAX_EPS_PIPS) || 1;

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
// Order-independent key for a top-3 list, so a reorder within the same three pairs is NOT a change.
const setKey = (arr) => (arr || []).slice().sort().join(',');

// Latest COMPLETED M15 close at/≤ cutoff for each pair — the pairs' prices "now". Missing ⇒ absent key.
async function latestCloses(sb, pairs, cutoffMs) {
  const by = await loadM15Parallel(
    sb, pairs, { fromIso: iso(cutoffMs - 3 * DAY_MS), toIso: iso(cutoffMs) }, Math.min(8, pairs.length || 1)
  ).catch(() => ({}));
  const out = {};
  for (const p of pairs) {
    const arr = by[p] || [];
    let px = null, best = -Infinity;
    for (const c of arr) {
      const o = (c.openMs != null ? c.openMs : Date.parse(c.time));
      if (!isFinite(o) || (o + M15_MS) > cutoffMs) continue;   // completed by cutoff (causal)
      if (o > best) { best = o; px = +c.close; }
    }
    if (px != null && isFinite(px)) out[p] = px;
  }
  return out;
}

// Heartbeat — record every invocation so the trigger is observable; never break the alert path.
async function recordRun(sb, source, out) {
  try {
    await sb.from('flow_strength_alert_runs').insert({
      ran_at: new Date().toISOString(),
      source: source || 'unknown',
      as_of_utc: out.asOfUtc || null,
      top_pairs: out.top || null,
      top1: (out.top && out.top[0]) || null,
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
    const topRows = ranked.slice(0, TOP_K);
    const top = topRows.map((r) => r.pair);              // ordered top-3 pairs
    const cutoffMs = sdata.dataMs || asOfMs;
    const asOfUtc = sdata.asOfUtc || iso(asOfMs);
    const dirOf = (r) => (r.score >= 0 ? 'up' : 'down');

    // Gap-widening fraction over the top-10 (the shared 70% gate).
    const inc = topN.filter((r) => r.gapChgPct != null && r.gapChgPct > 0).length;
    const nW = topN.length;
    const frac = nW ? inc / nW : 0;
    const widening = { inc, n: nW, frac, met: nW > 0 && frac > GAP_TREND_THRESH };

    // Compact top-10 for the email.
    const strengthTop = topN.map((r) => ({ pair: r.pair, score: r.score, gapChgPct: r.gapChgPct, structComp: r.structComp }));

    // 2) Previous state (single row). Absent row / no top_pairs = never run under the top-3 scheme →
    //    seed baseline silently (also migrates a stale #1-era row cleanly).
    const { data: st, error: stErr } = await sb
      .from('flow_strength_top_state').select('top_pairs, snapshot').eq('id', 1).maybeSingle();
    if (stErr) throw stErr;
    const firstRun = !st || !Array.isArray(st.top_pairs);

    // Prices "now" for the current top-3 — favourable-pips anchor and the live reading.
    const priceNow = await latestCloses(sb, top, cutoffMs);

    // Build the per-pair tracking snapshot for the CURRENT top-3. A pair already tracked in the SAME
    // direction keeps its entry (its favPips episode continues); a new pair (or one whose direction
    // flipped) starts a fresh episode anchored at the price now.
    const prevByPair = {};
    ((st && Array.isArray(st.snapshot)) ? st.snapshot : []).forEach((s) => { if (s && s.pair) prevByPair[s.pair] = s; });
    const curFavOf = (r) => {
      const px = priceNow[r.pair]; const prev = prevByPair[r.pair];
      if (px == null || !prev || prev.entryPrice == null || prev.dir !== dirOf(r)) return null;
      const pip = pairPip(r.pair) || 0.0001;
      const sign = (prev.dir === 'up') ? 1 : -1;
      const fav = ((px - prev.entryPrice) / pip) * sign;
      return isFinite(fav) ? fav : null;
    };
    const buildSnapshot = () => topRows.map((r) => {
      const dir = dirOf(r); const prev = prevByPair[r.pair];
      if (prev && prev.entryPrice != null && prev.dir === dir) {
        const fav = curFavOf(r);
        const maxFav = Math.max(prev.maxFavPips || 0, fav != null ? fav : 0);
        return { pair: r.pair, dir, entryPrice: prev.entryPrice, entryUtc: prev.entryUtc, maxFavPips: maxFav };
      }
      return { pair: r.pair, dir, entryPrice: (priceNow[r.pair] != null ? priceNow[r.pair] : null), entryUtc: asOfUtc, maxFavPips: 0 };
    });

    // 3) First run ever → establish the baseline without emailing.
    if (firstRun && !force) {
      if (!dry) {
        await sb.from('flow_strength_top_state').upsert({
          id: 1, top_pairs: top, snapshot: buildSnapshot(), as_of_utc: asOfUtc, sent_at: null,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'id' });
      }
      return finish({ ok: true, asOfUtc, top, changed: false, reason: 'seeded baseline (first run)' });
    }

    const prev = (st && Array.isArray(st.top_pairs)) ? st.top_pairs : [];
    const changed = top.length > 0 && setKey(top) !== setKey(prev);

    // 4) NEW MAXIMUM — a current top-3 pair, tracked in the same direction, now exceeds the peak favPips
    //    last emailed for it (+EPS). A pair new to the top-3 has no prior peak → it is part of the CHANGE
    //    event, not a new-max.
    const newMaxPairs = topRows.filter((r) => {
      const prevP = prevByPair[r.pair];
      if (!prevP || prevP.dir !== dirOf(r) || prevP.entryPrice == null) return false;
      const fav = curFavOf(r);
      return fav != null && fav > (prevP.maxFavPips || 0) + NEWMAX_EPS_PIPS;
    }).map((r) => ({ pair: r.pair, favPips: curFavOf(r) }));
    const newMax = newMaxPairs.length > 0;

    if (!changed && !newMax && !force) {
      return finish({ ok: true, asOfUtc, top, changed: false, newMax: false, reason: prev.length ? 'top 3 unchanged, no new max' : 'no tracked pairs' });
    }

    // 5) GAP-WIDENING GATE — the top-10 must show MORE THAN 69% of pairs widening.
    if (!widening.met && !force) {
      const why = 'gap widening ' + Math.round(frac * 100) + '% ≤ 69% (' + inc + '/' + nW + ')';
      return finish({ ok: true, asOfUtc, top, prev, changed, newMax, sent: false, widening, reason: 'suppressed: ' + why });
    }

    // 6) BoS GATE — at least one of the top-3 pairs has structure breaks in its trade direction NOW on at
    //    least TWO of the three timeframes (H4, H1, M15) — i.e. any of H4+M15, H1+M15, H4+H1 or
    //    H4+H1+M15. Uses the BoS the Price Strength board already computed.
    const bosOf = (r) => {
      const b = r.bos || {}; const dir = dirOf(r);
      const parts = [];
      if (b.h4 === dir) parts.push('H4');
      if (b.h1 === dir) parts.push('H1');
      if (b.m15 === dir) parts.push('M15');
      return parts.length >= 2 ? parts.join('+') : null;
    };
    const bosByPair = {}; topRows.forEach((r) => { const c = bosOf(r); if (c) bosByPair[r.pair] = c; });
    const topBos = Object.keys(bosByPair).length > 0;
    if (!topBos && !force) {
      return finish({ ok: true, asOfUtc, top, prev, changed, newMax, sent: false, widening, reason: 'suppressed: no ≥2-of-3 (H4/H1/M15) BoS in top 3' });
    }

    const event = changed ? 'change' : 'newmax';
    const sendReason = changed
      ? ('top3 changed: ' + top.join(', '))
      : ('new max: ' + newMaxPairs.map((p) => `${p.pair} +${(p.favPips != null ? p.favPips : 0).toFixed(1)}p`).join(', '));

    // 7) Recipients (admin-managed; shared with the other alert).
    const { data: recRows, error: recErr } = await sb
      .from('bos_alert_recipients').select('email').eq('active', true);
    if (recErr) throw recErr;
    const recipients = [...new Set((recRows || []).map((r) => String(r.email || '').trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))];

    // Per-pair view for the email: direction, score, favPips since entry, qualifying BoS combo, new-max.
    const nmSet = new Set(newMaxPairs.map((p) => p.pair));
    const top3View = topRows.map((r) => ({
      pair: r.pair, dir: dirOf(r), score: r.score, favPips: curFavOf(r),
      bosCombo: bosByPair[r.pair] || null, isNewMax: nmSet.has(r.pair),
    }));

    if (dry) {
      return { ok: true, dry: true, asOfUtc, top, prev, changed, newMax, event, newMaxPairs, reason: sendReason, recipients: recipients.length, widening };
    }
    // No recipients → do NOT persist, so the event still alerts once a recipient is added.
    if (!recipients.length) {
      return finish({ ok: true, asOfUtc, top, prev, changed, newMax, event, recipients: 0, sent: false, reason: 'no active recipients' });
    }

    // 8) One batched email (force:true — intended alert path, exempt from the global send guard).
    const template = strengthTopEmail({ asOfUtc, event, top3: top3View, prevTop: prev, widening, strengthTop });
    const result = await sendBulk(recipients, template, { force: true });
    const sent = Array.isArray(result) && result.length > 0;

    // 9) Persist only after a real send. The rebuilt snapshot continues each tracked pair's episode,
    //    raises its peak to the new high, and starts fresh episodes for pairs new to the top-3.
    if (sent) {
      await sb.from('flow_strength_top_state').upsert({
        id: 1, top_pairs: top, snapshot: buildSnapshot(),
        as_of_utc: asOfUtc, sent_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }, { onConflict: 'id' });
    }

    return finish({ ok: true, asOfUtc, top, prev, changed, newMax, event, newMaxPairs, reason: sendReason, recipients: recipients.length, sent, widening });
  } catch (e) {
    if (!dry) await recordRun(sb, source, { changed: false, sent: false, reason: 'ERROR: ' + ((e && e.message) || e) });
    throw e;
  }
}

module.exports = { runStrengthTopAlerts };
