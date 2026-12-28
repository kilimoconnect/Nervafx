'use strict';

const https = require('https');

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const SENDER = {
  name:  process.env.BREVO_SENDER_NAME  || 'NervaFX',
  email: process.env.BREVO_SENDER_EMAIL || 'noreply@nervafx.com',
};

function send(apiKey, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = https.request(BREVO_API_URL, {
      method: 'POST',
      headers: {
        'api-key':      apiKey,
        'Content-Type': 'application/json',
        'Accept':       'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(JSON.parse(data || '{}'));
        } else {
          reject(new Error(`Brevo ${res.statusCode}: ${data}`));
        }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function baseLayout(content) {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<!--[if mso]><style>table,td{font-family:Arial,sans-serif!important}</style><![endif]-->
<style>
  body{margin:0;padding:0;background:#0a0e1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;-webkit-font-smoothing:antialiased}
  .outer{max-width:600px;margin:0 auto;background:#111827}
  .accent{height:3px;background:linear-gradient(90deg,#f59e0b,#d97706,#f59e0b)}
  .hdr{padding:24px 24px 18px;text-align:center;border-bottom:1px solid #1e293b}
  .cnt{padding:32px 24px;color:#cbd5e1;font-size:14px;line-height:1.7}
  .cnt h2{color:#f1f5f9;font-size:18px;font-weight:700;margin:0 0 6px;letter-spacing:-0.2px}
  .cnt .sub{color:#94a3b8;font-size:13px;margin:0 0 20px}
  .cnt p{margin:0 0 14px}
  .section{margin:20px 0}
  .section-label{font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:1.2px;margin:0 0 10px;padding-bottom:8px;border-bottom:1px solid #1e293b}
  .row{display:block;padding:10px 14px;background:#0f172a;border-radius:6px;margin:6px 0}
  .row-bordered{border-left:3px solid #334155}
  .row-green{border-left-color:#22c55e}
  .row-red{border-left-color:#ef4444}
  .row-amber{border-left-color:#f59e0b}
  .tag{display:inline-block;padding:2px 8px;border-radius:3px;font-size:11px;font-weight:600;line-height:18px}
  .tag-green{background:rgba(34,197,94,0.12);color:#4ade80}
  .tag-red{background:rgba(239,68,68,0.12);color:#f87171}
  .tag-amber{background:rgba(245,158,11,0.12);color:#fbbf24}
  .tag-blue{background:rgba(14,165,233,0.12);color:#38bdf8}
  .tag-gray{background:rgba(100,116,139,0.12);color:#94a3b8}
  .val{color:#f1f5f9;font-weight:700;font-size:14px}
  .dim{color:#64748b;font-size:12px}
  .sm{font-size:12px;color:#94a3b8}
  .cta{display:inline-block;padding:12px 32px;background:#f59e0b;color:#0f172a;font-weight:700;text-decoration:none;border-radius:6px;font-size:14px;letter-spacing:0.2px}
  .card{background:#0f172a;border:1px solid #1e293b;border-radius:8px;overflow:hidden;margin:16px 0}
  .card-hd{padding:12px 14px;border-bottom:1px solid #1e293b;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:1.2px}
  .card-bd{padding:4px 0}
  .card-row{padding:0;border-bottom:1px solid rgba(30,41,59,0.6)}
  .card-row:last-child{border-bottom:none}
  .metric{display:inline-block;background:#0f172a;border:1px solid #1e293b;border-radius:4px;padding:5px 10px;margin:2px 3px;font-size:12px;color:#94a3b8}
  .metric b{color:#f1f5f9}
  .ftr{padding:24px;text-align:center;border-top:1px solid #1e293b}
  .ftr-brand{font-size:12px;font-weight:600;color:#475569;margin:0 0 6px}
  .ftr-links{font-size:11px;color:#475569;margin:0}
  .ftr-links a{color:#64748b;text-decoration:none;border-bottom:1px solid #334155}
  .signal-buy{color:#4ade80;font-weight:700}
  .signal-sell{color:#f87171;font-weight:700}
  .divider{height:1px;background:#1e293b;margin:20px 0}
  @media only screen and (max-width:480px){
    .cnt{padding:24px 16px}
    .hdr{padding:20px 16px 16px}
    .ftr{padding:20px 16px}
    .card-row{padding:9px 12px}
    .row{padding:9px 12px}
  }
</style></head>
<body><div style="padding:12px 8px"><div class="outer">
  <div class="accent"></div>
  <div class="hdr">
    <a href="https://nervafx.com" style="text-decoration:none"><img src="https://nervafx.com/nervafx-logo.png" alt="NervaFX" width="160" style="display:inline-block;max-width:160px;height:auto;border:0" /></a>
  </div>
  <div class="cnt">${content}</div>
  <div class="ftr">
    <p class="ftr-brand">NervaFX</p>
    <p class="ftr-links"><a href="https://nervafx.com">Dashboard</a></p>
  </div>
</div></div></body></html>`;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function _fmtVal(v) {
  if (v == null) return '—';
  return (v >= 0 ? '+' : '') + (v * 100).toFixed(3) + '%';
}

function _fmtTime(iso) {
  const d = new Date(iso);
  const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const hh = String(d.getUTCHours()).padStart(2,'0');
  const mm = String(d.getUTCMinutes()).padStart(2,'0');
  return `${days[d.getUTCDay()]}, ${d.getUTCDate()} ${mon[d.getUTCMonth()]} ${hh}:${mm} UTC`;
}

function _tradeRow(t) {
  const isBuy = t.direction === 'BUY';
  const bgColor = isBuy ? 'rgba(34,197,94,0.10)' : 'rgba(239,68,68,0.10)';
  const borderColor = isBuy ? '#22c55e' : '#ef4444';
  const dirColor = isBuy ? '#22c55e' : '#ef4444';
  const arrow = isBuy ? '▲' : '▼';
  const scoreHtml = t.score != null
    ? `<span style="color:#94a3b8;font-size:12px;margin-left:8px">Score: <strong style="color:#e2e8f0">${t.score}</strong></span>`
    : '';
  return `<div style="background:${bgColor};border-left:3px solid ${borderColor};border-radius:6px;padding:10px 14px;margin:6px 0">
    <span style="color:${dirColor};font-weight:700;font-size:14px">${arrow} ${t.direction}</span>
    <span style="color:#f1f5f9;font-weight:700;font-size:14px;margin-left:8px">${t.pair}</span>
    ${scoreHtml}
    <span style="color:#64748b;font-size:11px;margin-left:8px">vs ${t.vs} (#${t.vsRank})</span>
  </div>`;
}

// ── Email templates ──────────────────────────────────────────────────────────

function audnzdSignalEmail(signal) {
  const ccys = [];
  if (signal.aud?.signal) ccys.push({ ccy: 'AUD', ...signal.aud });
  if (signal.nzd?.signal) ccys.push({ ccy: 'NZD', ...signal.nzd });

  const ccyCards = ccys.map(c => {
    const isStrong = c.signal === 'STRONGEST';
    const color = isStrong ? '#22c55e' : '#ef4444';
    const icon = isStrong ? '▲' : '▼';
    const label = isStrong ? 'STRONGEST' : 'WEAKEST';
    const tagCls = isStrong ? 'tag-green' : 'tag-red';

    const tradesHtml = (c.trades || []).map(t => _tradeRow(t)).join('');

    return `<div class="card" style="border-color:${color}40">
      <div style="padding:16px 14px;border-bottom:1px solid #1e293b">
        <table width="100%" cellpadding="0" cellspacing="0"><tr>
          <td><span style="color:${color};font-size:20px;font-weight:800">${icon} ${c.ccy} ${label}</span></td>
          <td style="text-align:right">
            <span class="tag ${tagCls}" style="font-size:13px;padding:4px 12px">Rank #${c.rank}</span>
          </td>
        </tr></table>
        <div style="margin-top:8px;font-size:15px;font-weight:700;color:${color}">${_fmtVal(c.value)}</div>
      </div>
      <div style="padding:12px 14px">
        <div style="font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px">Best Trade Pairs</div>
        ${tradesHtml}
      </div>
    </div>`;
  }).join('');

  // Scoreboard
  const ranking = signal.ranking || [];
  const maxAbs = Math.max(...ranking.map(r => Math.abs(r.value || 0)), 0.001);
  const scoreRows = ranking.map((r, i) => {
    const isAud = r.currency === 'AUD';
    const isNzd = r.currency === 'NZD';
    const nameColor = isAud ? '#60a5fa' : isNzd ? '#a78bfa' : '#e2e8f0';
    const nameWeight = (isAud || isNzd) ? '800' : '600';
    const valColor = r.value > 0.0001 ? '#4ade80' : r.value < -0.0001 ? '#f87171' : '#94a3b8';
    return `<tr style="border-bottom:1px solid rgba(30,41,59,0.4)">
      <td style="padding:6px 14px;width:30px;color:#64748b;font-size:11px">#${i + 1}</td>
      <td style="padding:6px 14px;color:${nameColor};font-weight:${nameWeight};font-size:13px">${r.currency}</td>
      <td style="padding:6px 14px;text-align:right;color:${valColor};font-weight:600;font-size:13px">${_fmtVal(r.value)}</td>
    </tr>`;
  }).join('');

  const scoreboardHtml = scoreRows ? `
    <div class="card">
      <div class="card-hd">Currency Scoreboard</div>
      <div class="card-bd"><table width="100%" cellpadding="0" cellspacing="0">${scoreRows}</table></div>
    </div>` : '';

  const subjectCcys = ccys.map(c => `${c.ccy} ${c.signal}`).join(' + ');

  return {
    subject: `${subjectCcys} — AUD/NZD M15 Signal`,
    html: baseLayout(`
      <h2>AUD/NZD Strength Signal</h2>
      <p class="sub">${_fmtTime(signal.time)} · M15 10-candle strength</p>
      ${ccyCards}
      ${scoreboardHtml}
      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com/audnzd-strength">View Full Analysis →</a></p>
      <p class="sm" style="text-align:center">Market observation — not a trade recommendation. Always apply your own risk management.</p>
    `),
  };
}

function audnzdDirectionChangeEmail(change) {
  const { currency, from, to, signal, time } = change;
  const isNowStrong = to === 'STRONGEST';
  const color = isNowStrong ? '#22c55e' : '#ef4444';
  const icon = isNowStrong ? '▲' : '▼';
  const fromLabel = from === 'STRONGEST' ? 'Strongest (#1)' : from === 'WEAKEST' ? 'Weakest (#8)' : 'Neutral';
  const toLabel = to === 'STRONGEST' ? 'Strongest (#1)' : 'Weakest (#8)';

  const tradesHtml = (signal.trades || []).map(t => _tradeRow(t)).join('');

  return {
    subject: `${currency} Direction Change: ${fromLabel} → ${toLabel}`,
    html: baseLayout(`
      <h2>Direction Change Detected</h2>
      <p class="sub">${_fmtTime(time)} · M15 10-candle strength</p>

      <div class="card" style="border-color:${color}40">
        <div style="padding:20px 14px;text-align:center">
          <div style="font-size:13px;color:#94a3b8;margin-bottom:12px">
            <span class="tag tag-gray" style="font-size:12px;padding:4px 12px">${fromLabel}</span>
            <span style="color:#64748b;margin:0 10px;font-size:16px">→</span>
            <span class="tag ${isNowStrong ? 'tag-green' : 'tag-red'}" style="font-size:12px;padding:4px 12px">${toLabel}</span>
          </div>
          <div style="font-size:28px;font-weight:800;color:${color}">${icon} ${currency}</div>
          <div style="font-size:15px;font-weight:700;color:${color};margin-top:4px">${_fmtVal(signal.value)}</div>
        </div>
      </div>

      ${tradesHtml ? `
      <div style="margin-top:16px">
        <div style="font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px">Suggested Trades</div>
        ${tradesHtml}
      </div>` : ''}

      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com/audnzd-strength">View Dashboard →</a></p>
      <p class="sm" style="text-align:center">Market observation — not a trade recommendation.</p>
    `),
  };
}

function confirmationEmail(firstName, code) {
  const name = firstName || 'Trader';
  return {
    subject: `${code} — Verify your NervaFX account`,
    html: baseLayout(`
      <h2>Verify your email, ${name}</h2>
      <p>Thanks for signing up! Enter this code on the signup page to activate your account:</p>
      <div style="text-align:center;margin:28px 0">
        <div style="display:inline-block;background:#0f172a;border:2px solid #f59e0b;border-radius:12px;padding:18px 36px;letter-spacing:8px;font-size:32px;font-weight:800;color:#f59e0b;font-family:monospace">${code}</div>
      </div>
      <p style="color:#94a3b8;font-size:13px;text-align:center">This code expires in 15 minutes.</p>
      <p style="color:#64748b;font-size:12px">If you didn't create a NervaFX account, you can safely ignore this email.</p>
    `),
  };
}

function welcomeEmail(firstName) {
  const name = firstName || 'Trader';
  return {
    subject: `Welcome to NervaFX, ${name}`,
    html: baseLayout(`
      <h2>Welcome aboard, ${name}!</h2>
      <p>You've just joined the platform that tells you <strong>when to trade</strong> — and more importantly, <strong>when not to</strong>.</p>
      <div class="card">
        <div class="card-title">What you get</div>
        <p style="margin:0;color:#cbd5e1">
          ✓ Real-time currency strength across 3H, 6H & 12H<br>
          ✓ Market Energy Engine — momentum, movement & session analysis<br>
          ✓ Hourly market journal with session-by-session tracking<br>
          ✓ Trade signals with confidence scores & risk management
        </p>
      </div>
      <p>Your dashboard is ready. Log in and check the current market conditions:</p>
      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com">Open Dashboard →</a></p>
      <p style="color:#94a3b8;font-size:13px">Tip: Check the Market Energy section first — it tells you whether the market supports trading right now.</p>
    `),
  };
}

function signalAlertEmail(signals, sessionSummary) {
  const signalRows = signals.map(s => {
    const dir = s.direction === 'BUY'
      ? '<span class="signal-buy">▲ BUY</span>'
      : '<span class="signal-sell">▼ SELL</span>';
    return `<tr>
      <td style="padding:8px;color:#fff;font-weight:600">${s.instrument.replace('_', '/')}</td>
      <td style="padding:8px">${dir}</td>
      <td style="padding:8px;color:#cbd5e1">${s.confidence}%</td>
      <td style="padding:8px;color:#94a3b8;font-size:13px">${s.reason || ''}</td>
    </tr>`;
  }).join('');

  const sessionHtml = sessionSummary ? `
    <div class="card">
      <div class="card-title">Session Energy</div>
      <p style="margin:0;color:#cbd5e1">${sessionSummary}</p>
    </div>` : '';

  return {
    subject: `${signals.length} Signal${signals.length > 1 ? 's' : ''} Active — NervaFX`,
    html: baseLayout(`
      <h2>New Trade Signals Detected</h2>
      <p>The following signals have fired this hour:</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0">
        <thead><tr style="border-bottom:1px solid #334155;color:#94a3b8;font-size:13px;text-align:left">
          <th style="padding:8px">Pair</th><th style="padding:8px">Signal</th>
          <th style="padding:8px">Confidence</th><th style="padding:8px">Reason</th>
        </tr></thead>
        <tbody>${signalRows}</tbody>
      </table>
      ${sessionHtml}
      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com">View Full Analysis →</a></p>
      <p style="color:#94a3b8;font-size:13px">Signals are not trade recommendations. Always apply your own risk management.</p>
    `),
  };
}

function dailyDigestEmail(data) {
  const {
    marketFocusHtml, date, energyEvents, currencies, pairs, sessions,
    flowSpreadPairs, latestHourly, m15Latest, flowPerfPairs, newsEvents,
  } = data;

  const SESS_LABEL = { ASIA: 'Asia', LONDON: 'London', NEW_YORK: 'New York', LOW_LIQUIDITY: 'Off-hours' };
  const PHASE_COLOR = { ENTRY: '#22c55e', MOVING: '#fbbf24', COMPRESSION: '#a78bfa', PULLBACK: '#f59e0b', MONITORING: '#64748b' };

  // ── Market Pulse (energy, dispersion, tradability, DE, cycle) ──
  const pulseHtml = latestHourly ? (() => {
    const e = Math.round(parseFloat(latestHourly.market_energy) || 0);
    const d = Math.round(parseFloat(latestHourly.dispersion_score) || 0);
    const t = Math.round(parseFloat(latestHourly.tradability_score) || 0);
    const de = Math.round(parseFloat(latestHourly.de_score) || 0);
    const exp = Math.round(parseFloat(latestHourly.expansion_readiness) || 0);
    const cycle = latestHourly.energy_cycle || '—';
    const eColor = e >= 60 ? '#4ade80' : e >= 40 ? '#fbbf24' : '#64748b';
    return `
    <div class="card">
      <div class="card-hd">Market Pulse</div>
      <div class="card-bd">
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="padding:12px 14px;text-align:center;width:33%">
              <div style="font-size:22px;font-weight:800;color:${eColor}">${e}</div>
              <div class="dim" style="font-size:11px;margin-top:2px">Energy</div>
            </td>
            <td style="padding:12px 14px;text-align:center;width:33%">
              <div style="font-size:22px;font-weight:800;color:#60a5fa">${d}</div>
              <div class="dim" style="font-size:11px;margin-top:2px">Dispersion</div>
            </td>
            <td style="padding:12px 14px;text-align:center;width:33%">
              <div style="font-size:22px;font-weight:800;color:#a78bfa">${de}</div>
              <div class="dim" style="font-size:11px;margin-top:2px">DE Score</div>
            </td>
          </tr>
          <tr style="border-top:1px solid rgba(30,41,59,0.6)">
            <td style="padding:10px 14px;text-align:center">
              <div style="font-size:14px;font-weight:700;color:#e2e8f0">${t}</div>
              <div class="dim" style="font-size:11px">Tradability</div>
            </td>
            <td style="padding:10px 14px;text-align:center">
              <div style="font-size:14px;font-weight:700;color:#e2e8f0">${exp}</div>
              <div class="dim" style="font-size:11px">Expansion</div>
            </td>
            <td style="padding:10px 14px;text-align:center">
              <span class="tag tag-blue">${cycle}</span>
            </td>
          </tr>
        </table>
      </div>
    </div>`;
  })() : '';



  // ── Session Summary ──
  const sessionRows = (sessions || []).map(s => {
    const energy = Math.round(parseFloat(s.market_energy) || 0);
    const trad = s.tradability_grade || '';
    const liq = s.liquidity_grade || '';
    const state = s.energy_cycle || '';
    const eColor = energy >= 55 ? '#4ade80' : energy >= 40 ? '#fbbf24' : '#64748b';
    return `<tr style="border-bottom:1px solid rgba(30,41,59,0.6)">
      <td style="padding:10px 14px"><span class="val">${SESS_LABEL[s.session_name] || s.session_name}</span></td>
      <td style="padding:10px 14px;text-align:center"><span style="color:${eColor};font-weight:700">${energy}</span></td>
      <td style="padding:10px 14px;text-align:center" class="dim">${trad}</td>
      <td style="padding:10px 14px;text-align:right"><span class="tag tag-gray">${state}</span></td>
    </tr>`;
  }).join('');

  const sessionsHtml = sessionRows ? `
    <div class="card">
      <div class="card-hd">Sessions</div>
      <div class="card-bd">
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="padding:6px 14px" class="sm dim">Session</td>
            <td style="padding:6px 14px;text-align:center" class="sm dim">Energy</td>
            <td style="padding:6px 14px;text-align:center" class="sm dim">Tradability</td>
            <td style="padding:6px 14px;text-align:right" class="sm dim">Cycle</td>
          </tr>
          ${sessionRows}
        </table>
      </div>
    </div>` : '';

  // ── Currency Directions ──
  const strong = (currencies || []).filter(c => c.direction === 'STRONG');
  const weak = (currencies || []).filter(c => c.direction === 'WEAK');

  const ccyRow = (c) => {
    const isStrong = c.direction === 'STRONG';
    const color = isStrong ? '#4ade80' : '#f87171';
    const h12 = ((parseFloat(c.smooth_12h) || 0) * 10000).toFixed(1);
    const h12Color = (parseFloat(c.smooth_12h) || 0) > 0 ? '#4ade80' : (parseFloat(c.smooth_12h) || 0) < 0 ? '#f87171' : '#94a3b8';
    const evTag = c.energy_event_type
      ? `<span class="tag tag-${c.energy_event_type === 'CONTINUATION' ? 'blue' : c.energy_event_type === 'NEW' ? 'green' : 'amber'}">${c.energy_event_type}</span>`
      : '';
    return `<tr style="border-bottom:1px solid rgba(30,41,59,0.6)">
      <td style="padding:8px 14px"><span class="val" style="color:${color}">${c.currency}</span></td>
      <td style="padding:8px 14px;text-align:right">
        <span style="color:${h12Color};font-weight:600;font-size:12px">12H ${h12}p</span>
        ${evTag}
      </td>
    </tr>`;
  };

  const directionsHtml = (strong.length || weak.length) ? `
    <div class="card">
      <div class="card-hd">Currency Directions</div>
      <div class="card-bd">
        ${strong.length ? `<table width="100%" cellpadding="0" cellspacing="0">
          <tr><td colspan="2" style="padding:10px 14px;color:#4ade80;font-weight:700;font-size:11px;text-transform:uppercase">Strong</td></tr>
          ${strong.map(c => ccyRow(c)).join('')}
        </table>` : ''}
        ${weak.length ? `<table width="100%" cellpadding="0" cellspacing="0" style="${strong.length ? 'border-top:1px solid rgba(30,41,59,0.6)' : ''}">
          <tr><td colspan="2" style="padding:10px 14px;color:#f87171;font-weight:700;font-size:11px;text-transform:uppercase">Weak</td></tr>
          ${weak.map(c => ccyRow(c)).join('')}
        </table>` : ''}
      </div>
    </div>` : '';

  // ── Flow Spread Pairs (≥ 30p) ──
  const spreadHtml = (flowSpreadPairs || []).length ? (() => {
    const rows = flowSpreadPairs.slice(0, 8).map(p => {
      const isBuy = p.dir === 'BUY';
      const dirColor = isBuy ? '#4ade80' : '#f87171';
      return `<tr style="border-bottom:1px solid rgba(30,41,59,0.6)">
        <td style="padding:8px 14px">
          <span class="val">${p.instrument.replace('_','/')}</span>
          <span style="color:${dirColor};font-weight:600;font-size:12px;margin-left:6px">${p.dir}</span>
        </td>
        <td style="padding:8px 14px;text-align:center" class="dim">${p.strong_ccy} ↑ ${p.weak_ccy} ↓</td>
        <td style="padding:8px 14px;text-align:right"><span style="color:#60a5fa;font-weight:700">${p.spreadPips.toFixed(1)}p</span></td>
      </tr>`;
    }).join('');
    return `
    <div class="card">
      <div class="card-hd">Flow Spread Pairs (≥30p)</div>
      <div class="card-bd">
        <table width="100%" cellpadding="0" cellspacing="0">${rows}</table>
      </div>
    </div>`;
  })() : '';

  // ── Flow Performance (top active pairs with M15 enrichment) ──
  const flowPerfHtml = (flowPerfPairs || []).length ? (() => {
    const rows = flowPerfPairs.slice(0, 6).map(p => {
      const isBuy = p.dir === 'BUY';
      const dirColor = isBuy ? '#4ade80' : '#f87171';
      const stateColor = p.state === 'EXPANDING' ? '#4ade80' : p.state === 'HOLDING' ? '#fbbf24' : '#64748b';
      const de = Math.round(p.de_combined || 0);
      return `<tr style="border-bottom:1px solid rgba(30,41,59,0.6)">
        <td style="padding:8px 14px">
          <span class="val" style="font-size:13px">${p.instrument.replace('_','/')}</span>
          <span style="color:${dirColor};font-weight:600;font-size:11px;margin-left:4px">${p.dir}</span>
        </td>
        <td style="padding:8px 14px;text-align:center"><span style="color:${stateColor};font-size:11px;font-weight:600">${p.state || '—'}</span></td>
        <td style="padding:8px 14px;text-align:center" class="dim">${p.vol_grade || '—'}</td>
        <td style="padding:8px 14px;text-align:right"><span class="dim">DE ${de}%</span></td>
      </tr>`;
    }).join('');
    return `
    <div class="card">
      <div class="card-hd">Flow Performance</div>
      <div class="card-bd">
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="padding:6px 14px" class="sm dim">Pair</td>
            <td style="padding:6px 14px;text-align:center" class="sm dim">State</td>
            <td style="padding:6px 14px;text-align:center" class="sm dim">Vol</td>
            <td style="padding:6px 14px;text-align:right" class="sm dim">DE</td>
          </tr>
          ${rows}
        </table>
      </div>
    </div>`;
  })() : '';

  // ── Energy Events ──
  const eventRows = (energyEvents || []).map(ev => `
    <tr style="border-bottom:1px solid rgba(30,41,59,0.6)">
      <td style="padding:8px 14px">
        <span class="val" style="color:#fbbf24">${Math.round(ev.energy)}</span>
        <span class="dim" style="margin-left:6px">${SESS_LABEL[ev.session] || ev.session}</span>
      </td>
      <td style="padding:8px 14px;text-align:right" class="sm">${ev.time ? new Date(ev.time).toISOString().slice(11, 16) : '?'} UTC</td>
    </tr>`
  ).join('');

  const eventsHtml = eventRows ? `
    <div class="card">
      <div class="card-hd">Energy Crosses</div>
      <div class="card-bd"><table width="100%" cellpadding="0" cellspacing="0">${eventRows}</table></div>
    </div>` : '';

  // ── M15 Energy ──
  const m15Html = m15Latest ? (() => {
    const e15 = Math.round(parseFloat(m15Latest.energy) || 0);
    const e15Color = e15 >= 60 ? '#4ade80' : e15 >= 40 ? '#fbbf24' : '#64748b';
    const sess = SESS_LABEL[m15Latest.session_name] || m15Latest.session_name || '';
    return `
    <div style="padding:10px 14px;border-bottom:1px solid rgba(30,41,59,0.6)">
      <span class="dim">Latest M15 Energy:</span>
      <span style="color:${e15Color};font-weight:700;margin-left:6px">${e15}</span>
      <span class="dim" style="margin-left:6px">(${sess})</span>
    </div>`;
  })() : '';

  // ── Signal Pairs ──
  const PHASE_ORDER = { ENTRY: 0, MOVING: 1, COMPRESSION: 2, PULLBACK: 3, MONITORING: 4 };
  const sorted = (pairs || []).sort((a, b) => (PHASE_ORDER[a.phase] ?? 9) - (PHASE_ORDER[b.phase] ?? 9));

  const pairRows = sorted.slice(0, 8).map(p => {
    const color = p.dir === 'BUY' ? '#4ade80' : '#f87171';
    const phColor = PHASE_COLOR[p.phase] || '#64748b';
    return `<tr style="border-bottom:1px solid rgba(30,41,59,0.6)">
      <td style="padding:8px 14px">
        <span class="val" style="font-size:13px">${p.instrument.replace('_','/')}</span>
        <span style="color:${color};font-weight:600;font-size:12px;margin-left:6px">${p.dir}</span>
      </td>
      <td style="padding:8px 14px;text-align:right">
        <span style="color:${phColor};font-weight:600;font-size:11px">${p.phase}</span>
        <span class="dim" style="margin-left:6px">DE ${Math.round(p.de_combined || 0)}%</span>
      </td>
    </tr>`;
  }).join('');

  const pairsHtml = pairRows ? `
    <div class="card">
      <div class="card-hd">Signal Pairs (${pairs.length})</div>
      <div class="card-bd"><table width="100%" cellpadding="0" cellspacing="0">${pairRows}</table></div>
    </div>` : '';

  // ── News Outlook ──
  const newsHtml = (newsEvents || []).length ? (() => {
    const rows = newsEvents.slice(0, 10).map(n => {
      const t = new Date(n.event_time);
      const timeStr = t.toISOString().slice(11, 16) + ' UTC';
      const impColor = n.impact === 'high' ? '#ef4444' : '#f59e0b';
      const impIcon = n.impact === 'high' ? '🔴' : '🟡';
      return `<tr style="border-bottom:1px solid rgba(30,41,59,0.6)">
        <td style="padding:6px 14px;width:55px" class="sm">${timeStr}</td>
        <td style="padding:6px 14px;width:35px"><span style="color:${impColor};font-weight:700;font-size:11px">${n.currency}</span></td>
        <td style="padding:6px 14px;font-size:12px;color:#cbd5e1">${impIcon} ${n.event_name}</td>
      </tr>`;
    }).join('');
    return `
    <div class="card">
      <div class="card-hd">Upcoming News (24h)</div>
      <div class="card-bd"><table width="100%" cellpadding="0" cellspacing="0">${rows}</table></div>
    </div>`;
  })() : '';

  // ── Phase Summary line ──
  const phases = {};
  for (const p of (pairs || [])) phases[p.phase] = (phases[p.phase] || 0) + 1;
  const phaseText = Object.entries(phases)
    .sort((a, b) => (PHASE_ORDER[a[0]] ?? 9) - (PHASE_ORDER[b[0]] ?? 9))
    .map(([ph, n]) => `${ph}(${n})`).join(' · ');

  return {
    subject: `NervaFX Daily Digest — ${date}`,
    html: baseLayout(`
      <h2>Daily Digest</h2>
      <p class="sub">${date}${phaseText ? ` · ${phaseText}` : ''}</p>

      ${marketFocusHtml || ''}
      ${pulseHtml}
      ${sessionsHtml}
      ${m15Html}
      ${eventsHtml}
      ${directionsHtml}
      ${spreadHtml}
      ${flowPerfHtml}
      ${pairsHtml}
      ${newsHtml}

      <p style="text-align:center;margin:24px 0 16px"><a class="cta" href="https://nervafx.com">Open Dashboard</a></p>
      <p class="sm" style="text-align:center">Market observations — not trade recommendations.</p>
    `),
  };
}

function upgradePromptEmail(firstName) {
  const name = firstName || 'Trader';
  return {
    subject: `${name}, unlock the full NervaFX edge`,
    html: baseLayout(`
      <h2>You're missing the full picture, ${name}</h2>
      <p>You've been using NervaFX to track currency strength and market conditions — but there's more under the hood.</p>
      <div class="card">
        <div class="card-title">Premium unlocks</div>
        <p style="margin:0;color:#cbd5e1">
          ✓ Hourly momentum chart with continuation signals<br>
          ✓ Advanced AI market intelligence<br>
          ✓ Full historical journal & analytics<br>
          ✓ M15 impulse detection across all 28 pairs<br>
          ✓ Signal alerts & daily digest emails
        </p>
      </div>
      <p>The secret in forex isn't finding more trades — it's knowing when the market supports your next move. Premium gives you that clarity.</p>
      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com/#pricing">Upgrade Now →</a></p>
    `),
  };
}

function momentumAlertEmail(momentum, impulses) {
  const momHtml = momentum ? `
    <div class="card" style="border-color:rgba(34,197,94,0.4)">
      <div class="card-title" style="color:#22c55e">Momentum Continuation</div>
      <p style="margin:0;color:#cbd5e1"><strong>${momentum.streak} consecutive rises in ${momentum.session}</strong> — sustained momentum buildup suggests the trend has structural support and is likely to persist. Peak value: ${momentum.peakVal}.</p>
    </div>` : '';

  const impulseRows = (impulses || []).map(imp => {
    const dir = imp.direction === 'BUY'
      ? '<span class="signal-buy">▲ Bullish</span>'
      : '<span class="signal-sell">▼ Bearish</span>';
    return `<tr>
      <td style="padding:8px;color:#fff;font-weight:600">${imp.instrument.replace('_', '/')}</td>
      <td style="padding:8px">${dir}</td>
      <td style="padding:8px;color:#cbd5e1">${imp.state || 'EXPANDING'}</td>
    </tr>`;
  }).join('');

  const impulseHtml = impulseRows ? `
    <div class="divider"></div>
    <h2 style="font-size:16px">M15 Impulse Moves</h2>
    <p style="color:#94a3b8;font-size:13px;margin-bottom:12px">These pairs show expanding momentum on the 15-minute timeframe — price is accelerating.</p>
    <table style="width:100%;border-collapse:collapse;margin:12px 0">
      <thead><tr style="border-bottom:1px solid #334155;color:#94a3b8;font-size:13px;text-align:left">
        <th style="padding:8px">Pair</th><th style="padding:8px">Direction</th><th style="padding:8px">State</th>
      </tr></thead>
      <tbody>${impulseRows}</tbody>
    </table>` : '';

  const subject = momentum && impulseRows
    ? `Momentum + ${impulses.length} Impulse Move${impulses.length > 1 ? 's' : ''} — NervaFX`
    : momentum
      ? `Momentum Continuation in ${momentum.session} — NervaFX`
      : `${impulses.length} M15 Impulse Move${impulses.length > 1 ? 's' : ''} — NervaFX`;

  return {
    subject,
    html: baseLayout(`
      <h2>Market Activity Alert</h2>
      ${momHtml}
      ${impulseHtml}
      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com">View Live Dashboard →</a></p>
      <p style="color:#94a3b8;font-size:13px">These are market observations, not trade recommendations. Always apply your own analysis.</p>
    `),
  };
}

function confluenceAlertEmail(confluenceData) {
  const { passed, total, pct, results, session } = confluenceData;
  const pctStr = Math.round(pct * 100);
  const strong = pct >= 0.80;

  const statusBadge = strong
    ? '<span class="badge badge-green">STRONG</span>'
    : '<span class="badge badge-amber">ACTIVE</span>';

  // Build a 2-column table grid for email compatibility
  const chipCells = results.map(r => {
    const bgColor = r.pass ? 'rgba(34,197,94,0.12)' : 'rgba(239,68,68,0.10)';
    const borderColor = r.pass ? '#22c55e' : '#ef4444';
    const icon = r.pass ? '✓' : '✗';
    const iconColor = r.pass ? '#22c55e' : '#ef4444';
    const prefix = r.signed && r.value > 0 ? '+' : '';
    const dir = r.inverted ? '≤' : '≥';
    return `<td style="padding:4px;width:50%">
      <div style="background:${bgColor};border:1px solid ${borderColor};border-radius:6px;padding:8px 10px;font-size:13px;color:#e2e8f0">
        <span style="color:${iconColor};font-weight:700">${icon}</span> ${r.label}: <strong style="color:#fff">${prefix}${r.value}</strong> <span style="color:#64748b;font-size:11px">(${dir}${r.threshold})</span>
      </div>
    </td>`;
  });
  // Pair cells into 2-column rows
  const chipTableRows = [];
  for (let i = 0; i < chipCells.length; i += 2) {
    const cell1 = chipCells[i];
    const cell2 = chipCells[i + 1] || '<td style="padding:4px;width:50%"></td>';
    chipTableRows.push(`<tr>${cell1}${cell2}</tr>`);
  }

  const failList = results.filter(r => !r.pass);
  const failHtml = failList.length ? `
    <div style="margin-top:12px;padding-top:12px;border-top:1px solid #334155">
      <p style="color:#94a3b8;font-size:13px;margin:0 0 6px"><strong>Failing engines:</strong></p>
      ${failList.map(r => {
        const prefix = r.signed && r.value > 0 ? '+' : '';
        const dir = r.inverted ? '≤' : '≥';
        return `<p style="color:#f87171;font-size:13px;margin:2px 0">✗ ${r.label}: ${prefix}${r.value} (need ${dir}${r.threshold})</p>`;
      }).join('')}
    </div>` : '';

  return {
    subject: `Engine Confluence ${strong ? 'STRONG' : 'Active'} (${passed}/${total}) — NervaFX`,
    html: baseLayout(`
      <h2>Engine Confluence ${statusBadge}</h2>
      <p>${passed} of ${total} engines are aligned (${pctStr}%).${session ? ` Current session: <strong>${session}</strong>.` : ''} Market conditions support high-probability setups.</p>
      <div class="card">
        <div class="card-title">Engine Status</div>
        <table style="width:100%;border-collapse:collapse;border-spacing:0">
          ${chipTableRows.join('\n          ')}
        </table>
        ${failHtml}
      </div>
      <p>Scanners, trade watchlist, and impulse detection are <strong>active</strong>. Check the dashboard for live opportunities.</p>
      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com">Open Dashboard →</a></p>
      <p style="color:#94a3b8;font-size:13px">Engine confluence is an analytical tool, not a trade recommendation. Always apply your own risk management.</p>
    `),
  };
}

function approvedTradesEmail(trades, confluenceData) {
  const { passed, total, pct } = confluenceData;
  const pctStr = Math.round(pct * 100);

  const tradeCards = trades.map(t => {
    const isBuy = (t.direction || t.signal) === 'BUY';
    const dir = isBuy
      ? '<span style="color:#22c55e;font-weight:700">▲ BUY</span>'
      : '<span style="color:#ef4444;font-weight:700">▼ SELL</span>';
    const borderColor = isBuy ? '#22c55e' : '#ef4444';
    const inst = (t.instrument || '').replace('_', '/');
    return `<div style="background:#1e293b;border:1px solid ${borderColor};border-radius:8px;padding:14px 16px;margin:8px 0">
      <table style="width:100%;border-collapse:collapse">
        <tr>
          <td style="color:#fff;font-weight:700;font-size:16px;padding:0 0 8px">${inst}</td>
          <td style="text-align:right;padding:0 0 8px">${dir}</td>
        </tr>
        <tr>
          <td colspan="2" style="padding:0">
            <table style="width:100%;border-collapse:collapse">
              <tr style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:0.5px">
                <td style="padding:4px 0">Confidence</td>
                <td style="padding:4px 0">Entry</td>
                <td style="padding:4px 0">Stop Loss</td>
                <td style="padding:4px 0">Take Profit</td>
              </tr>
              <tr style="font-size:14px">
                <td style="padding:2px 0;color:#f59e0b;font-weight:600">${t.confidence || '—'}%</td>
                <td style="padding:2px 0;color:#e2e8f0">${t.entry_price || '—'}</td>
                <td style="padding:2px 0;color:#ef4444">${t.stop_loss || '—'}</td>
                <td style="padding:2px 0;color:#22c55e">${t.take_profit || '—'}</td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </div>`;
  }).join('');

  return {
    subject: `${trades.length} Approved Trade${trades.length > 1 ? 's' : ''} — Engine Confluence ${pctStr}%`,
    html: baseLayout(`
      <h2>Approved Trades</h2>
      <p>Engine Confluence is active (<strong>${passed}/${total}</strong> engines, ${pctStr}%). The following trades meet all approval criteria:</p>
      ${tradeCards}
      <div class="card" style="margin-top:16px">
        <div class="card-title">Engine Confluence</div>
        <p style="margin:0;color:#cbd5e1">${passed}/${total} engines aligned — conditions are favourable for these setups.</p>
      </div>
      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com">View Trade Details →</a></p>
      <p style="color:#94a3b8;font-size:13px">Approved trades are system-generated plans, not financial advice. Manage your own risk.</p>
    `),
  };
}

function impulseAlertEmail(impulses, confluenceData) {
  const { passed, total, pct } = confluenceData;

  const impulseCells = impulses.map(imp => {
    const isBuy = imp.direction === 'BUY';
    const borderColor = isBuy ? '#22c55e' : '#ef4444';
    const arrow = isBuy ? '▲' : '▼';
    const dirLabel = isBuy ? 'Bullish' : 'Bearish';
    const dirColor = isBuy ? '#22c55e' : '#ef4444';
    const inst = (imp.instrument || '').replace('_', '/');
    return `<td style="padding:4px;width:50%">
      <div style="background:#1e293b;border:1px solid ${borderColor};border-radius:8px;padding:12px 14px">
        <div style="color:#fff;font-weight:700;font-size:15px;margin:0 0 4px">${inst}</div>
        <div style="color:${dirColor};font-size:13px;font-weight:600">${arrow} ${dirLabel}</div>
        <div style="color:#64748b;font-size:11px;margin-top:2px">EXPANDING</div>
      </div>
    </td>`;
  });
  const impulseTableRows = [];
  for (let i = 0; i < impulseCells.length; i += 2) {
    const cell1 = impulseCells[i];
    const cell2 = impulseCells[i + 1] || '<td style="padding:4px;width:50%"></td>';
    impulseTableRows.push(`<tr>${cell1}${cell2}</tr>`);
  }

  return {
    subject: `${impulses.length} M15 Impulse${impulses.length > 1 ? 's' : ''} — Engine Active (${passed}/${total})`,
    html: baseLayout(`
      <h2>M15 Impulse Moves Detected</h2>
      <p>Engine Confluence is active (<strong>${passed}/${total}</strong>, ${Math.round(pct * 100)}%). These pairs are showing expanding momentum across 45M/90M/180M:</p>
      <table style="width:100%;border-collapse:collapse;border-spacing:0;margin:16px 0">
        ${impulseTableRows.join('\n        ')}
      </table>
      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com">View Live Dashboard →</a></p>
      <p style="color:#94a3b8;font-size:13px">Impulse detection is a market observation, not a trade recommendation.</p>
    `),
  };
}

function flowSpreadAlertEmail(pairs) {
  const pairCells = pairs.map(p => {
    const isBuy = p.dir === 'BUY';
    const borderColor = isBuy ? '#22c55e' : '#ef4444';
    const dirLabel = isBuy ? '▲ BUY' : '▼ SELL';
    const dirColor = isBuy ? '#22c55e' : '#ef4444';
    const inst = p.instrument.replace('_', '/');
    return `<td style="padding:4px;width:50%">
      <div style="background:#1e293b;border:1px solid ${borderColor};border-radius:8px;padding:12px 14px">
        <div style="color:#fff;font-weight:700;font-size:15px;margin:0 0 4px">${inst}</div>
        <div style="color:${dirColor};font-size:13px;font-weight:600">${dirLabel}</div>
        <div style="color:#94a3b8;font-size:11px;margin-top:4px">${p.strong_ccy} ↑ ${p.weak_ccy} ↓</div>
        <div style="color:#60a5fa;font-size:14px;font-weight:700;margin-top:4px">${p.spreadPips.toFixed(1)}p</div>
      </div>
    </td>`;
  });
  const tableRows = [];
  for (let i = 0; i < pairCells.length; i += 2) {
    const cell1 = pairCells[i];
    const cell2 = pairCells[i + 1] || '<td style="padding:4px;width:50%"></td>';
    tableRows.push(`<tr>${cell1}${cell2}</tr>`);
  }

  return {
    subject: `${pairs.length} Flow Spread Pair${pairs.length > 1 ? 's' : ''} Active (≥30p) — NervaFX`,
    html: baseLayout(`
      <h2>Flow Spread Alert</h2>
      <p>${pairs.length} pair${pairs.length > 1 ? 's' : ''} with currency spread <strong>≥ 30 pips</strong> detected. Direction derived from 3H + 6H aligned currency strength.</p>
      <table style="width:100%;border-collapse:collapse;border-spacing:0;margin:16px 0">
        ${tableRows.join('\n        ')}
      </table>
      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com/flow-pairs.html">View All Pairs →</a></p>
      <p style="color:#94a3b8;font-size:13px">Flow spread pairs are market observations based on currency strength divergence, not trade recommendations.</p>
    `),
  };
}

// ── Send helpers ─────────────────────────────────────────────────────────────

async function sendEmail(to, template) {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) { console.warn('[email] BREVO_API_KEY not set — skipping'); return null; }

  const payload = {
    sender: SENDER,
    to: Array.isArray(to) ? to : [{ email: to }],
    subject: template.subject,
    htmlContent: template.html,
  };

  return send(apiKey, payload);
}

// ─── ALL ALERT EMAILS ARE DISABLED ──────────────────────────────────────────
// Every alert path in the codebase (continuation, AUD/NZD, H1 breaks, quality,
// approved-trade/structure, and the manual /api/email-notify endpoint) sends
// through sendBulk. Neutralising it here is the single choke point that stops
// them all, regardless of what triggers them — cron, the hourly pipeline, or a
// manual request.
//
// The signature and return shape are unchanged so no caller breaks: they still
// await it and get an array-ish result back, they just never reach the network.
//
// To re-enable, delete this guard and restore the body kept below it.
const ALERT_EMAILS_DISABLED = true;

// One alert path is exempt from the global block: the continuation Trigger-2
// cron passes { force: true }. Everything else still routes through the guard
// above and stays suppressed, so re-enabling this one alert did not resurrect
// AUD/NZD, H1-break, quality, structure, or digest emails.
async function sendBulk(recipients, template, opts = {}) {
  if (ALERT_EMAILS_DISABLED && !opts.force) {
    const n = Array.isArray(recipients) ? recipients.length : 0;
    console.log(`[email] alerts disabled — suppressed "${template?.subject || 'untitled'}" to ${n} recipient(s)`);
    return [];
  }

  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) { console.warn('[email] BREVO_API_KEY not set — skipping'); return null; }

  const batchSize = 50;
  const results = [];
  for (let i = 0; i < recipients.length; i += batchSize) {
    const batch = recipients.slice(i, i + batchSize).map(r =>
      typeof r === 'string' ? { email: r } : r
    );
    const payload = {
      sender: SENDER,
      to: batch,
      subject: template.subject,
      htmlContent: template.html,
    };
    results.push(await send(apiKey, payload));
  }
  return results;
}

// ── H1 Structure Breaks email ───────────────────────────────────────────────

function h1BreaksEmail(data) {
  const { time, breaks, totalBreaks } = data;
  const timeStr = _fmtTime(time);

  // Summary stats
  const buyCount = breaks.filter(b => b.direction === 'BUY').length;
  const sellCount = breaks.filter(b => b.direction === 'SELL').length;
  const firstBreaks = breaks.filter(b => b._first).length;
  const avgScore = breaks.length ? Math.round(breaks.reduce((s, b) => s + b.score, 0) / breaks.length) : 0;

  // Summary metrics row
  const metricsHtml = `
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0">
      <tr>
        <td style="width:25%;text-align:center;padding:12px 4px">
          <div style="background:#0f172a;border:1px solid #1e293b;border-radius:8px;padding:14px 8px">
            <div style="font-size:22px;font-weight:800;color:#f1f5f9">${breaks.length}</div>
            <div style="font-size:10px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:0.8px;margin-top:4px">Qualified</div>
          </div>
        </td>
        <td style="width:25%;text-align:center;padding:12px 4px">
          <div style="background:#0f172a;border:1px solid #1e293b;border-radius:8px;padding:14px 8px">
            <div style="font-size:22px;font-weight:800;color:#4ade80">${buyCount}</div>
            <div style="font-size:10px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:0.8px;margin-top:4px">Buys</div>
          </div>
        </td>
        <td style="width:25%;text-align:center;padding:12px 4px">
          <div style="background:#0f172a;border:1px solid #1e293b;border-radius:8px;padding:14px 8px">
            <div style="font-size:22px;font-weight:800;color:#f87171">${sellCount}</div>
            <div style="font-size:10px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:0.8px;margin-top:4px">Sells</div>
          </div>
        </td>
        <td style="width:25%;text-align:center;padding:12px 4px">
          <div style="background:#0f172a;border:1px solid #1e293b;border-radius:8px;padding:14px 8px">
            <div style="font-size:22px;font-weight:800;color:#facc15">${firstBreaks}</div>
            <div style="font-size:10px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:0.8px;margin-top:4px">1st Break</div>
          </div>
        </td>
      </tr>
    </table>`;

  // Break cards table
  const breakRows = breaks.map((b, i) => {
    const isBuy = b.direction === 'BUY';
    const dirColor = isBuy ? '#22c55e' : '#ef4444';
    const dirBg = isBuy ? 'rgba(34,197,94,0.10)' : 'rgba(239,68,68,0.10)';
    const arrow = isBuy ? '▲' : '▼';
    const decimals = b.close > 10 ? 3 : 5;

    // Score bar (visual)
    const scoreWidth = Math.max(8, b.score);
    const scoreColor = b.score >= 70 ? '#22c55e' : b.score >= 45 ? '#f59e0b' : '#ef4444';
    const scoreBg = b.score >= 70 ? 'rgba(34,197,94,0.12)' : b.score >= 45 ? 'rgba(245,158,11,0.12)' : 'rgba(239,68,68,0.12)';

    const firstBadge = b._first
      ? `<div style="display:inline-block;background:rgba(250,204,21,0.15);color:#facc15;font-size:9px;font-weight:800;padding:2px 8px;border-radius:3px;letter-spacing:0.5px;margin-left:8px">1ST BREAK</div>`
      : '';

    const breakDist = Math.abs(b.close - b.level);
    const pipsLabel = b.close > 10 ? (breakDist * 10).toFixed(1) : (breakDist * 10000).toFixed(1);

    return `
    <div style="background:#0f172a;border:1px solid #1e293b;border-left:3px solid ${dirColor};border-radius:8px;padding:0;margin:8px 0;overflow:hidden">
      <!-- Header row -->
      <div style="padding:14px 16px;border-bottom:1px solid rgba(30,41,59,0.6)">
        <table width="100%" cellpadding="0" cellspacing="0"><tr>
          <td>
            <span style="background:${dirBg};color:${dirColor};font-size:11px;font-weight:800;padding:3px 10px;border-radius:4px;letter-spacing:0.3px">${arrow} ${b.direction}</span>
            <span style="color:#f1f5f9;font-size:16px;font-weight:800;margin-left:10px;letter-spacing:-0.2px">${b.pair}</span>
            ${firstBadge}
          </td>
          <td style="text-align:right">
            <span style="color:#64748b;font-size:11px;font-weight:600">#${i + 1}</span>
          </td>
        </tr></table>
      </div>

      <!-- Score bar -->
      <div style="padding:12px 16px;border-bottom:1px solid rgba(30,41,59,0.6)">
        <table width="100%" cellpadding="0" cellspacing="0"><tr>
          <td style="width:50px;color:#94a3b8;font-size:11px;font-weight:600">Score</td>
          <td style="padding:0 12px">
            <div style="background:rgba(255,255,255,0.04);border-radius:4px;height:8px;overflow:hidden">
              <div style="width:${scoreWidth}%;height:100%;background:${scoreColor};border-radius:4px"></div>
            </div>
          </td>
          <td style="width:40px;text-align:right">
            <span style="background:${scoreBg};color:${scoreColor};font-size:13px;font-weight:800;padding:2px 8px;border-radius:4px">${b.score}</span>
          </td>
        </tr></table>
      </div>

      <!-- Metrics row -->
      <div style="padding:10px 16px">
        <table width="100%" cellpadding="0" cellspacing="0"><tr>
          <td style="text-align:center;padding:4px">
            <div style="font-size:10px;color:#64748b;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Wick</div>
            <div style="font-size:13px;color:#e2e8f0;font-weight:700;margin-top:2px">${b.wickPct}%</div>
          </td>
          <td style="width:1px;background:#1e293b"></td>
          <td style="text-align:center;padding:4px">
            <div style="font-size:10px;color:#64748b;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Level</div>
            <div style="font-size:13px;color:#e2e8f0;font-weight:700;margin-top:2px">${b.level.toFixed(decimals)}</div>
          </td>
          <td style="width:1px;background:#1e293b"></td>
          <td style="text-align:center;padding:4px">
            <div style="font-size:10px;color:#64748b;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Close</div>
            <div style="font-size:13px;color:${dirColor};font-weight:700;margin-top:2px">${b.close.toFixed(decimals)}</div>
          </td>
          <td style="width:1px;background:#1e293b"></td>
          <td style="text-align:center;padding:4px">
            <div style="font-size:10px;color:#64748b;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Pips</div>
            <div style="font-size:13px;color:${dirColor};font-weight:700;margin-top:2px">${pipsLabel}</div>
          </td>
        </tr></table>
      </div>
    </div>`;
  }).join('');

  const html = baseLayout(`
    <div style="text-align:center;margin-bottom:6px">
      <span style="display:inline-block;background:rgba(96,165,250,0.12);color:#60a5fa;font-size:10px;font-weight:700;padding:3px 12px;border-radius:10px;letter-spacing:0.8px;text-transform:uppercase">Structure Alert</span>
    </div>
    <h2 style="text-align:center">H1 Structure Breaks</h2>
    <p class="sub" style="text-align:center">${timeStr}</p>
    <p style="text-align:center;color:#94a3b8;font-size:13px;line-height:1.6;margin:0 0 4px">
      Price closed beyond the <strong style="color:#e2e8f0">10-hour high/low</strong> with
      <strong style="color:#e2e8f0">momentum confirmation</strong> and
      <strong style="color:#e2e8f0">clean wick structure</strong>.
    </p>
    <p style="text-align:center;color:#64748b;font-size:11px;margin:0 0 16px">
      ${totalBreaks} total break${totalBreaks !== 1 ? 's' : ''} detected &middot; Top ${breaks.length} shown
    </p>

    ${metricsHtml}

    <div class="section">
      <div class="section-label">Top Structure Breaks</div>
      ${breakRows}
    </div>

    <div style="background:#0f172a;border:1px solid #1e293b;border-radius:8px;padding:16px;margin:20px 0">
      <table width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="width:40px;vertical-align:top">
          <div style="background:rgba(96,165,250,0.12);width:32px;height:32px;border-radius:8px;text-align:center;line-height:32px;font-size:16px">&#9432;</div>
        </td>
        <td style="vertical-align:top;padding-left:8px">
          <div style="font-size:11px;font-weight:700;color:#60a5fa;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px">How to Read</div>
          <div style="font-size:12px;color:#94a3b8;line-height:1.6">
            <strong style="color:#e2e8f0">Score</strong> measures break quality — body size, wick cleanliness, and impulse strength.
            <strong style="color:#facc15">1ST BREAK</strong> marks the first time a pair breaks in that direction today.
            <strong style="color:#e2e8f0">Pips</strong> shows how far past the structure level price closed.
          </div>
        </td>
      </tr></table>
    </div>

    <div style="text-align:center;margin:28px 0 8px">
      <a href="https://www.nervafx.com/h1-breaks" class="cta" style="padding:14px 40px;font-size:15px">View All Breaks →</a>
    </div>

    <p class="sm" style="text-align:center;margin-top:20px">Market observation — not a trade recommendation. Always apply your own risk management.</p>
  `);

  // Clean subject line
  const topPair = breaks[0];
  const subjectDir = buyCount > sellCount ? 'Bullish' : sellCount > buyCount ? 'Bearish' : 'Mixed';
  return {
    subject: `⚡ H1 Break: ${topPair.pair} ${topPair.direction}${breaks.length > 1 ? ` +${breaks.length - 1} more` : ''} — ${subjectDir} Structure`,
    html,
  };
}

function pairImbalanceEmail(signals) {
  if (!signals || !signals.length) return null;

  const rows = signals.map(s => {
    const dirColor = s.direction === 'BUY' ? '#22c55e' : '#ef4444';
    const dirBg = s.direction === 'BUY' ? '#062b15' : '#2b0606';
    const brkBadge = s.h1Break
      ? `<span style="display:inline-block;padding:2px 8px;border-radius:4px;background:#3d2f00;color:#facc15;font-size:11px;font-weight:700;margin-left:6px">BRK ${s.direction === 'BUY' ? 'HIGH' : 'LOW'}</span>`
      : '';

    return `
      <tr>
        <td style="padding:12px 16px;border-bottom:1px solid #1e293b">
          <div style="margin-bottom:6px">
            <span style="font-size:16px;font-weight:800;color:#e2e8f0">${s.pair}</span>
            <span style="display:inline-block;padding:2px 10px;border-radius:4px;background:${dirBg};color:${dirColor};font-size:11px;font-weight:800;margin-left:6px">${s.direction}</span>
            ${brkBadge}
          </div>
          <div style="font-size:12px;color:#94a3b8;margin-bottom:4px">
            <span style="color:#4ade80;font-weight:700">${s.strongest} +${s.strongVal.s6.toFixed(1)}</span>
            <span style="color:#64748b"> vs </span>
            <span style="color:#f87171;font-weight:700">${s.weakest} ${s.weakVal.s6.toFixed(1)}</span>
          </div>
          <div style="font-size:11px;color:#64748b">
            Spread: 3H ${s.spread.s3.toFixed(1)} · 4H ${s.spread.s4.toFixed(1)} · 6H ${s.spread.s6.toFixed(1)}
          </div>
        </td>
      </tr>`;
  }).join('');

  const time = new Date().toLocaleString('en-US', { timeZone: 'Africa/Nairobi', hour: '2-digit', minute: '2-digit', hour12: false, day: '2-digit', month: 'short' });

  const html = baseLayout(`
    <div style="text-align:center;margin-bottom:20px">
      <div style="font-size:20px;font-weight:800;color:#e2e8f0;margin-bottom:4px">⚡ Pair Imbalance Alert</div>
      <div style="font-size:12px;color:#64748b">${time} EAT · Strongest vs Weakest aligned on 3H + 4H + 6H</div>
    </div>
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#0f172a;border-radius:8px;border:1px solid #1e293b">
      ${rows}
    </table>
    <div style="text-align:center;margin-top:20px">
      <a href="https://www.nervafx.com/pair-imbalance" style="display:inline-block;padding:10px 24px;background:#3b82f6;color:#fff;border-radius:8px;font-weight:700;font-size:13px;text-decoration:none">View Pair Imbalance →</a>
    </div>
  `);

  const topPair = signals[0];
  return {
    subject: `⚡ Pair Imbalance: ${topPair.pair} ${topPair.direction}${signals.length > 1 ? ` +${signals.length - 1} more` : ''} — ${topPair.strongest} vs ${topPair.weakest}`,
    html,
  };
}

function m15ImpulseEmail(signals) {
  if (!signals || !signals.length) return null;

  const rows = signals.map(s => {
    const dirColor = s.direction === 'BUY' ? '#22c55e' : '#ef4444';
    const dirBg = s.direction === 'BUY' ? '#062b15' : '#2b0606';
    const pips = s.movePips != null ? s.movePips.toFixed(1) : '—';

    return `
      <tr>
        <td style="padding:14px 16px;border-bottom:1px solid #1e293b">
          <div style="margin-bottom:6px">
            <span style="font-size:16px;font-weight:800;color:#e2e8f0">${s.pair}</span>
            <span style="display:inline-block;padding:2px 10px;border-radius:4px;background:${dirBg};color:${dirColor};font-size:11px;font-weight:800;margin-left:6px">${s.direction}</span>
          </div>
          <div style="font-size:12px;color:#94a3b8;margin-bottom:4px">
            <span style="font-weight:700;color:#e2e8f0">${s.count}</span> consecutive M15 candles
            <span style="color:#64748b">·</span>
            Avg body <span style="font-weight:700;color:#e2e8f0">${s.avgBodyPct}%</span>
          </div>
          <div style="font-size:12px;color:#94a3b8">
            Move: <span style="font-weight:700;color:${dirColor}">${pips} pips</span>
            <span style="color:#64748b">·</span>
            ${s.startTime} → ${s.endTime} UTC
          </div>
        </td>
      </tr>`;
  }).join('');

  const time = new Date().toLocaleString('en-US', { timeZone: 'Africa/Nairobi', hour: '2-digit', minute: '2-digit', hour12: false, day: '2-digit', month: 'short' });

  const html = baseLayout(`
    <div style="text-align:center;margin-bottom:20px">
      <div style="font-size:20px;font-weight:800;color:#e2e8f0;margin-bottom:4px">🚀 M15 Impulse Detected</div>
      <div style="font-size:12px;color:#64748b">${time} EAT · Strong directional M15 moves</div>
    </div>
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#0f172a;border-radius:8px;border:1px solid #1e293b">
      ${rows}
    </table>
    <div style="text-align:center;margin-top:20px">
      <a href="https://www.nervafx.com/app" style="display:inline-block;padding:10px 24px;background:#3b82f6;color:#fff;border-radius:8px;font-weight:700;font-size:13px;text-decoration:none">Open Dashboard →</a>
    </div>
  `);

  const top = signals[0];
  return {
    subject: `🚀 M15 Impulse: ${top.pair} ${top.direction} — ${top.count} candles${signals.length > 1 ? ` +${signals.length - 1} more` : ''}`,
    html,
  };
}

// ── Continuation top-3 alert ─────────────────────────────────────────────────

function continuationAlertsEmail({ daily = [], h4 = [], session = [] }) {
  const totalCount = daily.length + h4.length + session.length;
  if (!totalCount) return null;

  function scoreColor(n) {
    if (n == null) return '#94a3b8';
    if (n >= 70) return '#4ade80';
    if (n >= 50) return '#fbbf24';
    return '#f87171';
  }

  // One signal row. Table-based, single-cell layout that stacks cleanly on mobile.
  function row(p) {
    const isBuy = p.direction === 'BUY';
    const dirBg = isBuy ? 'rgba(34,197,94,0.12)' : 'rgba(239,68,68,0.12)';
    const dirColor = isBuy ? '#4ade80' : '#f87171';
    const accent = isBuy ? '#22c55e' : '#ef4444';
    const scColor = scoreColor(p.currentScore);
    const trig = p.triggerTime ? _fmtTime(p.triggerTime) : '';
    const pipsHtml = p.triggerBreakPips != null
      ? `<span style="color:#38bdf8;font-weight:700;font-size:12px">+${p.triggerBreakPips} pips</span>`
      : '';

    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;border-spacing:0;margin:6px 0">
      <tr>
        <td style="background:#0f172a;border-left:3px solid ${accent};border-radius:6px;padding:12px 14px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td style="vertical-align:middle;padding-right:10px">
                <span style="display:inline-block;background:${dirBg};color:${dirColor};font-weight:700;font-size:11px;padding:3px 9px;border-radius:4px;letter-spacing:0.5px">${p.direction}</span>
                <span style="color:#f1f5f9;font-weight:800;font-size:15px;margin-left:8px;letter-spacing:-0.2px">${p.pair}</span>
              </td>
              <td align="right" style="vertical-align:middle;white-space:nowrap">
                <span style="color:${scColor};font-weight:800;font-size:15px;font-family:'SF Mono','Cascadia Code','Fira Code',Menlo,Consolas,monospace">${p.currentScore ?? '—'}</span>
              </td>
            </tr>
            <tr>
              <td colspan="2" style="padding-top:6px;color:#94a3b8;font-size:11px">
                <span style="color:#64748b">Triggered</span> ${trig}${pipsHtml ? ' &nbsp;·&nbsp; ' + pipsHtml : ''}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>`;
  }

  function group(label, sub, href, list) {
    const body = list.length
      ? list.map(row).join('')
      : `<div style="padding:14px;color:#64748b;font-size:12px">No live triggers.</div>`;
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0f172a;border:1px solid #1e293b;border-radius:8px;margin:14px 0;overflow:hidden">
      <tr>
        <td style="padding:12px 14px;border-bottom:1px solid #1e293b">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td style="color:#f1f5f9;font-weight:700;font-size:13px;letter-spacing:0.3px">${label}</td>
              <td align="right" style="color:#64748b;font-size:11px;font-weight:600">${sub}</td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:6px 12px 12px">
          ${body}
          ${list.length ? `<div style="text-align:right;padding:6px 4px 0"><a href="${href}" style="color:#60a5fa;font-size:12px;font-weight:600;text-decoration:none">View all →</a></div>` : ''}
        </td>
      </tr>
    </table>`;
  }

  const dailySub   = daily.length   ? `${daily.length} trigger${daily.length > 1 ? 's' : ''}`   : '—';
  const h4Sub      = h4.length      ? `${h4.length} trigger${h4.length > 1 ? 's' : ''}`         : '—';
  const sessionSub = session.length ? `${session.length} trigger${session.length > 1 ? 's' : ''}` : '—';

  const html = baseLayout(`
    <h2>Continuation triggers</h2>
    <p class="sub">Top 3 earliest triggers per engine · ${_fmtTime(new Date().toISOString())}</p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:14px 0">
      <tr>
        <td style="background:#0f172a;border:1px solid #1e293b;border-radius:8px;padding:12px 14px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td align="center" style="padding:0 6px">
                <div style="color:#64748b;font-size:10px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase">Daily</div>
                <div style="color:#f1f5f9;font-size:20px;font-weight:800;margin-top:4px;font-family:'SF Mono',monospace">${daily.length}</div>
              </td>
              <td align="center" style="padding:0 6px;border-left:1px solid #1e293b">
                <div style="color:#64748b;font-size:10px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase">H4</div>
                <div style="color:#f1f5f9;font-size:20px;font-weight:800;margin-top:4px;font-family:'SF Mono',monospace">${h4.length}</div>
              </td>
              <td align="center" style="padding:0 6px;border-left:1px solid #1e293b">
                <div style="color:#64748b;font-size:10px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase">Session</div>
                <div style="color:#f1f5f9;font-size:20px;font-weight:800;margin-top:4px;font-family:'SF Mono',monospace">${session.length}</div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>

    ${group('Daily Continuation',   dailySub,   'https://www.nervafx.com/daily-continuation',   daily)}
    ${group('H4 Continuation',      h4Sub,      'https://www.nervafx.com/h1-continuation',      h4)}
    ${group('Session Continuation', sessionSub, 'https://www.nervafx.com/session-continuation', session)}

    <div style="text-align:center;margin-top:24px">
      <a href="https://www.nervafx.com/app" class="cta" style="display:inline-block;padding:12px 32px;background:#3b82f6;color:#fff;font-weight:700;text-decoration:none;border-radius:6px;font-size:14px;letter-spacing:0.2px">Open Dashboard →</a>
    </div>
  `);

  return {
    subject: `Continuation triggers: ${daily.length}D · ${h4.length}H4 · ${session.length}S`,
    html,
  };
}

// ── Single-pair continuation trigger alert (per-user timezone) ───────────────

function _fmtTimeInTz(iso, tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz || 'UTC',
      weekday: 'short', day: '2-digit', month: 'short',
      hour: '2-digit', minute: '2-digit', hour12: false,
      timeZoneName: 'short',
    }).formatToParts(new Date(iso));
    const m = {};
    for (const p of parts) m[p.type] = p.value;
    return `${m.weekday}, ${m.day} ${m.month} ${m.hour}:${m.minute} ${m.timeZoneName || ''}`.trim();
  } catch (_) {
    return _fmtTime(iso);
  }
}

function continuationPairAlertEmail(signal, tz) {
  if (!signal) return null;
  const isBuy = signal.direction === 'BUY';
  const dirColor = isBuy ? '#22c55e' : '#ef4444';
  const dirBg    = isBuy ? 'rgba(34,197,94,0.14)' : 'rgba(239,68,68,0.14)';
  const arrow    = isBuy ? '▲' : '▼';
  const scColor  = (signal.currentScore ?? 0) >= 70 ? '#4ade80'
                 : (signal.currentScore ?? 0) >= 50 ? '#fbbf24' : '#f87171';
  const trigTime = _fmtTimeInTz(signal.triggerTime, tz);
  const confTime = signal.strongConfirmTime ? _fmtTimeInTz(signal.strongConfirmTime, tz) : null;
  const pips     = signal.triggerBreakPips != null ? `+${signal.triggerBreakPips} pips` : '';

  const html = baseLayout(`
    <h2>${arrow} ${signal.pair} ${signal.direction} — ${signal.engine} continuation</h2>
    <p class="sub">Trigger 2 confirmed${confTime ? ` ${confTime}` : ''} · first break ${trigTime}</p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0">
      <tr>
        <td style="background:#0f172a;border-left:4px solid ${dirColor};border-radius:8px;padding:18px 20px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td style="vertical-align:middle">
                <span style="display:inline-block;background:${dirBg};color:${dirColor};font-weight:800;font-size:13px;padding:5px 12px;border-radius:5px;letter-spacing:0.6px">${signal.direction}</span>
                <span style="color:#f1f5f9;font-weight:800;font-size:22px;margin-left:12px;letter-spacing:-0.3px">${signal.pair}</span>
              </td>
              <td align="right" style="vertical-align:middle;white-space:nowrap">
                <div style="color:#64748b;font-size:10px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase">Score</div>
                <div style="color:${scColor};font-weight:800;font-size:22px;font-family:'SF Mono','Cascadia Code','Fira Code',Menlo,Consolas,monospace">${signal.currentScore ?? '—'}</div>
              </td>
            </tr>
          </table>

          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px;border-top:1px solid #1e293b;padding-top:12px">
            <tr>
              <td style="color:#64748b;font-size:11px;font-weight:700;letter-spacing:0.5px;text-transform:uppercase;padding:2px 0">Engine</td>
              <td align="right" style="color:#f1f5f9;font-size:13px;font-weight:700;padding:2px 0">${signal.engine} Continuation</td>
            </tr>
            <tr>
              <td style="color:#64748b;font-size:11px;font-weight:700;letter-spacing:0.5px;text-transform:uppercase;padding:2px 0">Break beyond level</td>
              <td align="right" style="color:#38bdf8;font-size:13px;font-weight:700;padding:2px 0">${pips || '—'}</td>
            </tr>
            <tr>
              <td style="color:#64748b;font-size:11px;font-weight:700;letter-spacing:0.5px;text-transform:uppercase;padding:2px 0">Trigger time</td>
              <td align="right" style="color:#f1f5f9;font-size:13px;font-weight:600;padding:2px 0">${trigTime}</td>
            </tr>
          </table>
        </td>
      </tr>
    </table>

    <div style="text-align:center;margin-top:24px">
      <a href="${signal.href || 'https://www.nervafx.com/app'}" class="cta" style="display:inline-block;padding:12px 28px;background:${dirColor};color:#fff;font-weight:700;text-decoration:none;border-radius:6px;font-size:14px;letter-spacing:0.2px">Open ${signal.engine} Continuation →</a>
    </div>
  `);

  return {
    subject: `${arrow} ${signal.pair} ${signal.direction} — ${signal.engine} continuation Trigger 2`,
    html,
  };
}


// Currency Movement Engine — Structure-Confirmed Movement (BOS) alert.
function cmeStructureAlertEmail(signal, tz) {
  if (!signal) return null;
  const isBull = signal.bosDirection === 'BULLISH';
  const dirColor = isBull ? '#22c55e' : '#ef4444';
  const dirBg = isBull ? 'rgba(34,197,94,0.14)' : 'rgba(239,68,68,0.14)';
  const arrow = isBull ? '▲' : '▼';
  const dirWord = isBull ? 'BULLISH' : 'BEARISH';
  const gradeLabel = (signal.bosGrade || '').replace(/_/g, ' ');
  const sigTime = _fmtTimeInTz(signal.generatedAt, tz);
  const rowsHtml = (label, value, color) => `
    <tr>
      <td style="color:#64748b;font-size:11px;font-weight:700;letter-spacing:0.5px;text-transform:uppercase;padding:2px 0">${label}</td>
      <td align="right" style="color:${color || '#f1f5f9'};font-size:13px;font-weight:700;padding:2px 0">${value}</td>
    </tr>`;

  const html = baseLayout(`
    <h2>${arrow} ${signal.pair} — Structure-Confirmed ${dirWord}</h2>
    <p class="sub">Currency Movement Engine · Break of Structure · ${sigTime}</p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0">
      <tr>
        <td style="background:#0f172a;border-left:4px solid ${dirColor};border-radius:8px;padding:18px 20px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td style="vertical-align:middle">
                <span style="display:inline-block;background:${dirBg};color:${dirColor};font-weight:800;font-size:13px;padding:5px 12px;border-radius:5px;letter-spacing:0.6px">${dirWord}</span>
                <span style="color:#f1f5f9;font-weight:800;font-size:22px;margin-left:12px;letter-spacing:-0.3px">${signal.pair}</span>
              </td>
              <td align="right" style="vertical-align:middle;white-space:nowrap">
                <div style="color:#64748b;font-size:10px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase">BOS Grade</div>
                <div style="color:${dirColor};font-weight:800;font-size:18px">${gradeLabel}</div>
              </td>
            </tr>
          </table>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px;border-top:1px solid #1e293b;padding-top:12px">
            ${rowsHtml('Break distance', (signal.breakDistanceATR != null ? signal.breakDistanceATR : '—') + ' ATR', '#38bdf8')}
            ${rowsHtml('Close quality', Math.round((signal.closeQuality || 0) * 100) + '%')}
            ${rowsHtml('Pair move edge', (signal.pairMovementEdge > 0 ? '+' : '') + signal.pairMovementEdge)}
            ${rowsHtml('Confirmed edge', (signal.pairConfirmedEdge > 0 ? '+' : '') + signal.pairConfirmedEdge, dirColor)}
            ${rowsHtml('Base / quote', signal.baseCurrency + ' / ' + signal.quoteCurrency)}
            ${rowsHtml('Snapshot', sigTime)}
          </table>
        </td>
      </tr>
    </table>

    <div style="text-align:center;margin-top:24px">
      <a href="${signal.href || 'https://www.nervafx.com/currency-movement-engine'}" class="cta" style="display:inline-block;padding:12px 28px;background:${dirColor};color:#fff;font-weight:700;text-decoration:none;border-radius:6px;font-size:14px;letter-spacing:0.2px">Open Currency Movement Engine →</a>
    </div>
    <p class="sm" style="text-align:center;margin-top:16px">Analytical observation — a decisive H1 close beyond the previous candle's ${isBull ? 'high' : 'low'} confirming the currency movement. Not a trade recommendation.</p>
  `);

  return {
    subject: `${arrow} ${signal.pair} — Structure-Confirmed ${dirWord} (${gradeLabel} BOS)`,
    html,
  };
}

// ── Inverted Flow: setup pair + Break of Structure alert ─────────────────────
// data = { asOfUtc, pairs: [{ pair, direction:'up'|'down', strong, weak, spread }] }
// Each pair here has an active opposing-currency setup (positive gap, forming-gated) AND a break
// of structure in that direction. H1 is required (latest H1 close broke its prior-2 range); H4 (latest
// H4 bar, aggregated from H1, broke its prior-2 range) only rides along WITH H1 — never H4 alone.
// Candle-structure alignment is NOT required. No orders.
function _fmtEat(iso) {
  const d = new Date(new Date(iso).getTime() + 3 * 60 * 60 * 1000);
  const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${days[d.getUTCDay()]}, ${d.getUTCDate()} ${mon[d.getUTCMonth()]} ${hh}:${mm} EAT`;
}

// Compact elapsed-time label from a (weekend-excluded) duration in ms: "45m", "8h 10m", "2d 3h".
function _durStr(ms) {
  if (ms == null || !isFinite(ms) || ms < 0) return '';
  const m = Math.floor(ms / 60000);
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60), mm = m % 60;
  if (h < 24) return h + 'h' + (mm ? ' ' + mm + 'm' : '');
  const d = Math.floor(h / 24), hh = h % 24;
  return d + 'd' + (hh ? ' ' + hh + 'h' : '');
}

function bosAlertEmail(data) {
  const pairs = (data && data.pairs) || [];
  // Currency DIRECTION-SHIFT highlight: a map currency -> 'up'|'down' for currencies whose last 3 confirmed
  // index Renko bricks just turned (agreeing with pp). A pair with one or both legs in this set is flagged.
  const shiftMap = {};
  ((data && data.directionShifts) || []).forEach((s) => { if (s && (s.dir === 'up' || s.dir === 'down')) shiftMap[s.currency] = s.dir; });
  const rows = pairs.map((p) => {
    const up = p.direction === 'up';
    const arrow = up ? '▲' : '▼';
    const disp = String(p.pair).replace('_', '/');
    // Which of this pair's two currencies just had a direction shift?
    const shiftLegs = String(p.pair).split('_').filter((c) => shiftMap[c]);
    const hasShift = shiftLegs.length > 0;
    // Highlight a shifted pair: a brighter amber frame/background overrides the direction tint.
    const color = up ? '#22c55e' : '#ef4444';
    const bg = hasShift ? 'rgba(245,158,11,0.16)' : (up ? 'rgba(34,197,94,0.10)' : 'rgba(239,68,68,0.10)');
    const frame = hasShift ? '#f59e0b' : color;
    const shiftBadge = hasShift
      ? ' ' + shiftLegs.map((c) => `<span style="color:${shiftMap[c] === 'up' ? '#22c55e' : '#ef4444'};background:rgba(245,158,11,0.18);border:1px solid #f59e0b;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:700;margin-left:6px">⇄ ${c} ${shiftMap[c] === 'up' ? '▲' : '▼'} shift</span>`).join('')
      : '';
    const g = (p.gap != null && isFinite(p.gap)) ? (p.gap >= 0 ? '+' : '') + Number(p.gap).toFixed(1) + ' log bps' : '';
    const fmtRel = (x) => (x == null || !isFinite(x)) ? '—' : (x >= 10 ? Math.round(x) : Number(x).toFixed(x < 1 ? 2 : 1)) + '×';
    // A pair qualifies on a trend-direction H1 (or H1+H4) BoS AND both legs fast-for-themselves
    // (effective relative confirmation speed ≥ 1.0×). Show the BoS timeframes and the pair speed.
    // Clean text pills (no emoji): colour-coded labelled spans with ▲/▼ for direction.
    const pill = (col, txt) => `<span style="color:${col};font-size:11px;font-weight:700;margin-left:8px">${txt}</span>`;
    // Gate badge: the recent trend-direction DAILY BoS (the same gate as the 8-Index Compare list).
    const dailyTag = p.daily
      ? pill(p.daily === 'up' ? '#22c55e' : '#ef4444', `Daily BoS ${p.daily === 'up' ? '▲' : '▼'}`) : '';
    // Badge only (no gate): TODAY's forming daily candle broke the previous weekday's high/low on an H1 close.
    // Shown ONLY when aligned with the trend — an up break on a buy, a down break on a sell; else hidden.
    let h1BreakTag = '';
    if (p.h1Break && p.h1Break.up && up) h1BreakTag += pill('#22c55e', 'H1 &gt; PDH ▲');
    if (p.h1Break && p.h1Break.down && !up) h1BreakTag += pill('#ef4444', 'H1 &lt; PDL ▼');
    // Badge only (no gate): THIS EAT week broke the previous week's high/low on an H4 close. Trend-aligned.
    let weekBreakTag = '';
    if (p.weekBreak && p.weekBreak.up && up) weekBreakTag += pill('#22c55e', 'H4 &gt; PWH ▲');
    if (p.weekBreak && p.weekBreak.down && !up) weekBreakTag += pill('#ef4444', 'H4 &lt; PWL ▼');
    // Intraday BoS timeframes (H1, or H1+H4) in the lean direction.
    const bosTag = (Array.isArray(p.sources) && p.sources.length)
      ? pill(color, `${p.sources.join('+')} BoS ${arrow}`) : '';
    // Small per-pair ENTRY Renko (gate): its latest confirmed M5 brick is aligned with the trade direction.
    const entryTag = p.entryDir ? pill(color, `Entry ${arrow}`) : '';
    const relTag = (p.relative != null && isFinite(p.relative))
      ? pill('#f59e0b', `${fmtRel(p.relative)} rel`) : '';
    const legs = (p.buyRel != null || p.sellRel != null)
      ? `<span style="color:#64748b;font-size:11px;margin-left:10px">buy ${fmtRel(p.buyRel)} · sell ${fmtRel(p.sellRel)}</span>` : '';
    // ⭐ Aligned: both currencies agree in direction AND evolution sign (buy up with pp>0, sell down with pp<0).
    const star = p.aligned ? `<span title="Aligned — ${p.strong || ''} up and ${p.weak || ''} down, both with the evolution sign to match" style="font-size:15px;margin-right:4px">⭐</span>` : '';
    return `<div style="background:${bg};border-left:3px solid ${frame};border-radius:6px;padding:10px 14px;margin:6px 0">
      <span style="color:${color};font-weight:800;font-size:15px">${star}${arrow} ${disp}</span>${shiftBadge}
      ${dailyTag}${h1BreakTag}${weekBreakTag}${bosTag}${entryTag}${relTag}
      <span style="color:#94a3b8;font-size:12px;margin-left:10px">${p.strong || ''} buy ▸ ${p.weak || ''} sell</span>
      ${legs}
      ${g ? `<span style="color:#64748b;font-size:11px;margin-left:10px">· gap since setup ${g}</span>` : ''}
    </div>`;
  }).join('');

  const n = pairs.length;
  const label = pairs.map((p) => `${String(p.pair).replace('_', '/')} ${p.direction === 'up' ? '▲' : '▼'}`);
  const subjList = label.slice(0, 3).join(', ') + (n > 3 ? ` +${n - 3}` : '');
  // Unique time stamp per send so Gmail never folds two alerts into one thread.
  const _eat = new Date(new Date(data.asOfUtc).getTime() + 3 * 60 * 60 * 1000);
  const _eatHm = `${String(_eat.getUTCHours()).padStart(2, '0')}:${String(_eat.getUTCMinutes()).padStart(2, '0')}`;
  const subject = `${n} Inverted Flow setup alert${n > 1 ? 's' : ''} — ${subjList} · ${_eatHm} EAT`;

  return {
    subject,
    html: baseLayout(`
      <h2>Inverted Flow — setup pairs</h2>
      <p class="sub">${_fmtEat(data.asOfUtc)} · recent daily BoS + trend-direction H4 BoS + aligned M5 entry Renko · ranked by 12h structure · smoothness · movement · leg direction</p>
      ${rows}
      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com/inverted-flow?view=compare">Open Inverted Flow →</a></p>
      <p class="sm" style="text-align:center">Each pair's two currencies point opposite ways on their current Renko brick (buy the green one, sell the red one). A ⭐ marks an <b>aligned</b> pair — both currencies agree in direction AND in evolution sign: the buy currency is up with a POSITIVE pp and the sell currency is down with a NEGATIVE pp (a currency can trend up yet still sit below its baseline with a negative pp — that is not aligned). An <b>amber frame</b> and a "⇄ CCY ▲/▼ shift" pill mark a pair where one or both currencies just had a <b>direction shift</b> — its last three confirmed index Renko bricks turned (agreeing with its pp); this is a highlight only, not part of the gate. A pair is flagged when BOTH of the following hold: (1) a recent DAILY break of structure in the lean direction — a COMPLETED daily candle (00:00–24:00 EAT) closed above the previous day's high for a buy, or below the previous day's low for a sell, within the last 7 EAT days (the "Daily BoS" badge; today's still-forming day is NOT counted — a break is confirmed only once the EAT day has closed, so an intraday spike does not flip the gate); an extra badge ("H1 &gt; PDH" / "H1 &lt; PDL") appears when TODAY's forming daily candle has already broken the previous weekday's high (buy) or low (sell) on an H1 close — a badge only, not part of the gate; a weekly badge ("H4 &gt; PWH" / "H4 &lt; PWL") appears when THIS week has broken the previous week's high (buy) or low (sell) on an H4 close — also a badge only; both break badges are shown only when aligned with the pair's direction; (2) a break of structure in the lean direction on the H4 (the latest closed H4 bar broke its prior-2-bar range), optionally confirmed on the H1 as well (H4 is required — an H1 break on its own does not qualify); AND (3) an <b>aligned small ENTRY Renko</b> — a finer Renko built on the pair's own M5 closes, with its step calibrated per pair from that pair's last-90-day daily range (base ÷ 3), whose latest confirmed brick points the trade way (green for a buy, red for a sell) — the "Entry ▲/▼" pill. The entry Renko is for timing only; while it is against the trade direction the pair is held back from this list and email. This is exactly the 8-Index Compare list plus an H4 BoS. Confirmation SPEED no longer gates the alert — the "relative speed" badge (the slower of the two legs; "buy"/"sell" show each leg) is shown for context only. Pairs are ordered by a composite 12-hour M15 score = structure × smoothness × movement × leg-direction, where price STRUCTURE and SMOOTHNESS lead: structure = ½ range-position (closing at the trend extreme, i.e. making highs for a buy / lows for a sell) + ½ trend fit (R² of a one-way move); smoothness = |net move| ÷ total path (1 = a clean run); movement = favourable net % move; leg-direction counts only whether both/one/neither currency is trending the right way (direction, not size) — so a clean, currently-advancing pair outranks one that merely moved more but has stalled. Same order as the 8-Index Compare list. "Gap since setup" is the signed relative LOG return of the two indices since the setup began (log basis points, baseline-invariant), shown for context — it does not gate the alert. Confirmation speed is an observed feature measured over trading time (weekend/closure gaps stripped); trading performance is UNVALIDATED. Relative-movement research — not a trade recommendation. Apply your own risk management.</p>
    `),
  };
}

// ── Inverted Flow: Currency DIRECTION-SHIFT alert (separate from the BoS alert) ──────────────
// data = { asOfUtc, shifts: [{ currency, dir:'up'|'down', lastPp, lastConfirmMs }] }
// A shift = a currency whose last three CONFIRMED index Renko bricks turned: down,up,up (shift up,
// two greens after a red) or up,down,down (shift down, two reds after a green). Standalone brick read —
// independent of the pair setup, the daily/H4 BoS gates, speed and the ranking. No orders.
function directionShiftEmail(data) {
  const shifts = (data && data.shifts) || [];
  const rows = shifts.map((s) => {
    const up = s.dir === 'up';
    const color = up ? '#22c55e' : '#ef4444';
    const bg = up ? 'rgba(34,197,94,0.10)' : 'rgba(239,68,68,0.10)';
    const arrow = up ? '▲' : '▼';
    const seq = up ? 'down → up → up' : 'up → down → down';
    const pp = (s.lastPp != null && isFinite(s.lastPp)) ? `${s.lastPp >= 0 ? '+' : ''}${Number(s.lastPp).toFixed(3)}pp` : '';
    return `<div style="background:${bg};border-left:3px solid ${color};border-radius:6px;padding:10px 14px;margin:6px 0">
      <span style="color:${color};font-weight:800;font-size:15px">${arrow} ${s.currency}</span>
      <span style="color:${color};font-weight:700;font-size:12px;margin-left:8px">shift ${up ? 'up' : 'down'}</span>
      <span style="color:#94a3b8;font-size:12px;margin-left:10px">last 3 bricks: ${seq}</span>
      ${pp ? `<span style="color:#64748b;font-size:11px;margin-left:10px">· ${pp}</span>` : ''}
    </div>`;
  }).join('');

  const n = shifts.length;
  const label = shifts.map((s) => `${s.currency} ${s.dir === 'up' ? '▲' : '▼'}`);
  const subjList = label.slice(0, 4).join(', ') + (n > 4 ? ` +${n - 4}` : '');
  const _eat = new Date(new Date(data.asOfUtc).getTime() + 3 * 60 * 60 * 1000);
  const _eatHm = `${String(_eat.getUTCHours()).padStart(2, '0')}:${String(_eat.getUTCMinutes()).padStart(2, '0')}`;
  const subject = `${n} Inverted Flow direction shift${n > 1 ? 's' : ''} — ${subjList} · ${_eatHm} EAT`;

  return {
    subject,
    html: baseLayout(`
      <h2>Inverted Flow — currency direction shift</h2>
      <p class="sub">${_fmtEat(data.asOfUtc)} · last 3 Renko bricks turned · currency indices only</p>
      ${rows}
      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com/inverted-flow?view=compare">Open Inverted Flow →</a></p>
      <p class="sm" style="text-align:center">A currency is flagged when its last THREE confirmed index Renko bricks have TURNED: down → up → up (a shift up — the newest two bricks are green after a red) or up → down → down (a shift down — the newest two are red after a green). The two same-colour bricks after the opposite one are a confirmed Renko reversal that a follow-through brick has already held, so it marks a direction change that has carried, not a one-brick wobble. This is a STANDALONE read of each zero-sum 1/8 currency index's Renko colour sequence (M15 basket snapshots, per-currency volatility-scaled step) — it is independent of the opposing-pair setups, the daily/H4 break-of-structure gates, confirmation speed and the ranking, and it does not change any of them. Relative-movement research — not a trade recommendation. Apply your own risk management.</p>
    `),
  };
}

// ── Inverted Flow: Pair-Performance TOP-3 CHANGE alert ───────────────────────────────────────
// Fires only when the SET of the top-3 pairs on the Pair Performance page changes. The body lists
// EVERY tracked pair with its H4-BoS (blue) and last-closed-candle-in-trend (amber) status, exactly
// as the page shows at that moment, with the top-3 marked. No orders, no buy/sell signal.
// data = { asOfUtc, rows:[{pair,leanUp,strong,weak,favPips,triggerUtc,netBricks,curRun,renkoUp,renkoDn,h4NowAligned,lastCloseInTrend}],
//          prevTop:[...], prevByPair:{ PAIR: { favPips, triggerUtc } } }  (prevByPair = the board at the LAST email)
function perfTopEmail(data) {
  const rows = (data && data.rows) || [];
  const prevTop = (data && data.prevTop) || [];
  const prevByPair = (data && data.prevByPair) || {};
  const disp = (p) => String(p).replace('_', '/');
  const top3 = rows.slice(0, 3);

  // Cross-match with the Price Strength top 10 — same rule as the Side-by-Side page: a tracked pair
  // that also sits in the strength top 10 with the SAME direction (Performance lean vs sign of the
  // gap) gets a ★. strengthTop (passed by the alert) is the ranked top-10 Price-Strength board.
  const strDirByPair = {};
  ((data && data.strengthTop) || []).forEach((s) => { if (s && s.pair) strDirByPair[s.pair] = (Number(s.score) >= 0); });
  const isStrMatch = (r) => (r.pair in strDirByPair) && (strDirByPair[r.pair] === !!r.leanUp);
  const starIf = (r) => isStrMatch(r) ? ' <span title="Also in the Price Strength top 10 with the same direction" style="color:#60a5fa;font-weight:800">★</span>' : '';

  // Pips helpers. sincePips(r) = favourable pips since the trigger; deltaPips(r) = pips moved since the
  // LAST email (favPips now − favPips at the last email) when the pair had the SAME trigger then; a pair
  // that is new to the board or has re-triggered since the last email has no comparable delta.
  const fp = (x) => (x == null || !isFinite(x)) ? '—' : ((x >= 0 ? '+' : '−') + Math.abs(x).toFixed(1) + 'p');
  const col = (x) => (x == null || !isFinite(x)) ? '#94a3b8' : (x >= 0 ? '#22c55e' : '#ef4444');
  const deltaSinceLast = (r) => {
    const p = prevByPair[r.pair];
    if (!p || p.favPips == null || r.favPips == null) return { txt: 'new to board', val: null };
    if (p.triggerUtc && r.triggerUtc && p.triggerUtc !== r.triggerUtc) return { txt: 'new trigger', val: null };
    return { txt: fp(r.favPips - p.favPips) + ' since last email', val: r.favPips - p.favPips };
  };

  // Per-pair status badge — mirrors the page: H4 BoS now (blue) OR last candle closed in-trend (amber).
  const badge = (r) => {
    const arrow = r.leanUp ? '▲' : '▼';
    if (r.h4NowAligned) return `<span style="display:inline-block;white-space:nowrap;color:#60a5fa;background:rgba(59,130,246,0.15);border:1px solid #3b82f6;border-radius:4px;padding:1px 7px;font-size:11px;font-weight:700;margin-left:8px">H4 BoS ${arrow}</span>`;
    if (r.lastCloseInTrend === true) return `<span style="display:inline-block;white-space:nowrap;color:#fbbf24;background:rgba(240,185,11,0.14);border:1px dashed rgba(240,185,11,0.8);border-radius:4px;padding:1px 7px;font-size:11px;font-weight:700;margin-left:8px">last close ${arrow}</span>`;
    return `<span style="color:#475569;font-size:11px;margin-left:8px">—</span>`;
  };
  // INFORMATIONAL 15-minute BoS (swing break, last 24 M15 candles) — shown ONLY when aligned with the
  // trade direction. Badge only, NEVER a gate. Dotted/muted so it reads as a note.
  const m15Badge = (r) => {
    if (!r.m15Bos || !r.m15BosAligned) return '';
    const c = r.leanUp ? '#22c55e' : '#ef4444';
    const a = r.leanUp ? '▲' : '▼';
    return `<span style="display:inline-block;white-space:nowrap;color:${c};border:1px dotted #64748b;border-radius:4px;padding:1px 7px;font-size:10px;font-weight:600;margin-left:8px" title="info only, not a gate">15M BoS ${a}</span>`;
  };
  // INFORMATIONAL H1 BoS (range break, last 6 H1 candles) — shown ONLY when aligned with the trade
  // direction. Badge only, NEVER a gate. Dashed/muted so it reads as a note.
  const h1Badge = (r) => {
    if (!r.h1Bos || !r.h1BosAligned) return '';
    const c = r.leanUp ? '#22c55e' : '#ef4444';
    const a = r.leanUp ? '▲' : '▼';
    return `<span style="display:inline-block;white-space:nowrap;color:${c};border:1px dashed #64748b;border-radius:4px;padding:1px 7px;font-size:10px;font-weight:600;margin-left:8px" title="info only, not a gate">H1 BoS ${a}</span>`;
  };
  // DAILY candle buy/sell — the current (forming) EAT-day candle (since 00:00 EAT) is in the trade
  // direction. Shown ONLY when aligned with the lean. Badge only, NEVER a gate. Solid border so the
  // highest timeframe reads a touch stronger than the H1/15M notes.
  const d1Badge = (r) => {
    if (!r.d1Aligned) return '';
    const c = r.leanUp ? '#22c55e' : '#ef4444';
    const t = r.leanUp ? '▲ BUY' : '▼ SELL';
    return `<span style="display:inline-block;white-space:nowrap;color:${c};border:1px solid ${c};border-radius:4px;padding:1px 7px;font-size:10px;font-weight:800;margin-left:8px" title="daily candle since 00:00 EAT, in the trade direction — info only">D1 ${t}</span>`;
  };
  // Per-pair momentum status — mirrors the page (⚡ Strong · ↘ Slowing · ✕ Against · • Positive).
  const statusPill = (s) => {
    const map = {
      strong: ['⚡ Strong', '#22c55e', 'rgba(34,197,94,0.15)', '#22c55e'],
      slowing: ['↘ Slowing', '#fbbf24', 'rgba(240,185,11,0.14)', 'rgba(240,185,11,0.8)'],
      negative: ['✕ Against', '#ef4444', 'rgba(239,68,68,0.14)', '#ef4444'],
      positive: ['• Positive', '#94a3b8', 'rgba(148,163,184,0.12)', '#475569'],
    };
    const m = map[s] || map.positive;
    return `<span style="display:inline-block;white-space:nowrap;color:${m[1]};background:${m[2]};border:1px solid ${m[3]};border-radius:4px;padding:1px 7px;font-size:11px;font-weight:700;margin-left:8px">${m[0]}</span>`;
  };
  // BoS confluence tier (H4-anchored): best = H4+H1+15M (gold, the best), good = H4 + one of (H1|15M)
  // (green), medium = any other combo with ≥1 aligned BoS (blue). Row is tinted + left-barred to match.
  const TIER = {
    best:   { label: '🥇 BEST', text: '#f4d03f', bg: 'rgba(212,175,55,0.16)', bar: '#d4af37' },
    good:   { label: 'GOOD',    text: '#4ade80', bg: 'rgba(34,197,94,0.12)',  bar: '#22c55e' },
    medium: { label: 'MED',     text: '#60a5fa', bg: 'rgba(59,130,246,0.12)', bar: '#3b82f6' },
  };
  const tierOf = (r) => r.tier || (() => {
    const h4 = !!r.h4NowAligned, h1 = !!r.h1BosAligned, m15 = !!r.m15BosAligned;
    if (h4 && h1 && m15) return 'best';
    if (h4 && (h1 || m15)) return 'good';
    if (h4 || h1 || m15) return 'medium';
    return null;
  })();
  const tierChip = (r) => { const t = TIER[tierOf(r)]; return t ? `<span style="display:inline-block;white-space:nowrap;color:${t.text};background:${t.bg};border:1px solid ${t.bar};border-radius:4px;padding:1px 8px;font-size:11px;font-weight:800;margin-left:8px">${t.label}</span>` : ''; };

  const rowHtml = rows.map((r, i) => {
    const up = !!r.leanUp;
    const color = up ? '#22c55e' : '#ef4444';
    const tier = TIER[tierOf(r)];
    // Left-border frame: tier (BoS confluence) only. The "last close" state keeps its badge but gets NO frame highlight.
    const frame = tier ? tier.bar : '#334155';
    const bg = tier ? tier.bg : ((i < 3) ? 'rgba(148,163,184,0.10)' : '#0f172a');
    const net = (r.netBricks == null) ? '—' : ((r.netBricks >= 0 ? '+' : '−') + Math.abs(r.netBricks));
    const bricks = (r.renkoUp == null) ? '' : `<span style="color:#64748b;font-size:11px;margin-left:8px">${r.renkoUp}/${r.renkoDn} bricks</span>`;
    const d = deltaSinceLast(r);
    const maxState = r.atMax
      ? `<span style="color:#22c55e;font-weight:700;margin-left:4px">⤒ new max</span>`
      : `<span style="color:#f59e0b;font-weight:700;margin-left:4px">↓ ${r.pipsFromMax == null ? '' : Math.abs(r.pipsFromMax).toFixed(1) + 'p'} from peak</span>`;
    const elapsed = _durStr(r.durationMs);
    // Each pips fact on its own line so nothing overflows on a narrow phone screen.
    const pipsLine = `<div style="margin-top:7px;font-size:13px;line-height:1.5">
      <div><span style="color:${col(r.favPips)};font-weight:700">${fp(r.favPips)}</span> <span style="color:#64748b">since trigger</span></div>
      <div><span style="color:${col(d.val)};font-weight:700">${d.val == null ? d.txt : fp(d.val)}</span>${d.val == null ? '' : '<span style="color:#64748b"> since last email</span>'}</div>
      <div><span style="color:#64748b">max </span><span style="color:${col(r.maxFavPips)};font-weight:700">${fp(r.maxFavPips)}</span>${maxState}</div>
    </div>`;
    // Mobile-friendly card: each logical group on its OWN line (inline spans wrapped mid-word on phones).
    return `<div style="background:${bg};border-left:3px solid ${frame};border-radius:6px;padding:11px 14px;margin:7px 0">
      <div style="font-size:15px;font-weight:800;color:${color};line-height:1.35">
        <span style="color:#64748b;font-size:12px;font-weight:700">#${i + 1}</span>
        ${up ? '▲' : '▼'} ${disp(r.pair)}${starIf(r)}
        <span style="color:#94a3b8;font-size:12px;font-weight:700">${up ? 'LONG' : 'SHORT'}</span>${tierChip(r)}
      </div>
      <div style="font-size:12px;color:#94a3b8;margin-top:3px">${r.strong || ''} buy ▸ ${r.weak || ''} sell${elapsed ? ` <span style="color:#475569">·</span> <span style="color:#cbd5e1">${elapsed} elapsed</span>` : ''}</div>
      <div style="margin-top:7px;line-height:2.1">
        <span style="color:#e2e8f0;font-size:12px;font-weight:700">net ${net}</span>${bricks}${statusPill(r.status)}${d1Badge(r)}${badge(r)}${h1Badge(r)}${m15Badge(r)}
      </div>
      ${pipsLine}
    </div>`;
  }).join('');

  // Concise grouped summary for the two highlight states.
  const bosPairs = rows.filter((r) => r.h4NowAligned).map((r) => `${disp(r.pair)} ${r.leanUp ? '▲' : '▼'}`);
  const closePairs = rows.filter((r) => !r.h4NowAligned && r.lastCloseInTrend === true).map((r) => `${disp(r.pair)} ${r.leanUp ? '▲' : '▼'}`);

  const topLabel = top3.map((r) => `${disp(r.pair)} ${r.leanUp ? '▲' : '▼'}`);
  const _eat = new Date(new Date(data.asOfUtc).getTime() + 3 * 60 * 60 * 1000);
  const _eatHm = `${String(_eat.getUTCHours()).padStart(2, '0')}:${String(_eat.getUTCMinutes()).padStart(2, '0')}`;
  // Two events share this template: a top-3 SET CHANGE, or a top-3 pair making a NEW MAXIMUM.
  const isNewMax = data.event === 'newmax' && Array.isArray(data.newMaxPairs) && data.newMaxPairs.length > 0;
  const nmLabel = isNewMax ? data.newMaxPairs.map((p) => `${disp(p.pair)} +${Number(p.maxFavPips).toFixed(1)}p`).join(', ') : '';
  const subject = isNewMax
    ? `NervaFX — new max: ${nmLabel} · ${_eatHm} EAT`
    : `NervaFX — top 3 changed: ${topLabel.join(', ') || '—'} · ${_eatHm} EAT`;
  const heading = isNewMax ? 'Pair Performance — new maximum ⤒' : 'Pair Performance — top 3 changed';
  const subLine = isNewMax
    ? `${_fmtEat(data.asOfUtc)} · ${nmLabel} hit a new peak · ranked by H4 candle structure`
    : `${_fmtEat(data.asOfUtc)} · ranked by H4 candle structure${prevTop.length ? ` · was: ${prevTop.map(disp).join(', ')}` : ''}`;

  return {
    subject,
    html: baseLayout(`
      <h2>${heading}</h2>
      <p class="sub">${subLine}</p>
      <div class="section">
        <div class="section-label">Top 3 now</div>
        ${top3.map((r, i) => { const d = deltaSinceLast(r); const el = _durStr(r.durationMs); return `<div style="padding:7px 0;border-bottom:1px solid rgba(30,41,59,0.6)">
          <div style="color:#f1f5f9;font-size:15px;font-weight:700">${i + 1}. ${r.leanUp ? '▲' : '▼'} ${disp(r.pair)}${starIf(r)}${el ? ` <span style="color:#94a3b8;font-size:12px;font-weight:600">· ${el} elapsed</span>` : ''}</div>
          <div style="color:#94a3b8;font-size:12px;font-weight:600;margin-top:2px">net ${r.netBricks == null ? '—' : ((r.netBricks >= 0 ? '+' : '−') + Math.abs(r.netBricks))} <span style="color:#475569">·</span> <span style="color:${col(r.favPips)}">${fp(r.favPips)}</span> since trigger <span style="color:#475569">·</span> <span style="color:${col(d.val)}">${d.val == null ? d.txt : fp(d.val)}</span>${d.val == null ? '' : ' since last email'}</div>
        </div>`; }).join('')}
      </div>
      ${(() => {
        const stop = (data && data.strengthTop) || [];
        if (!stop.length) return '';
        const w = (data && data.widening) || {};
        const gpTxt = (x) => (x == null || !isFinite(x)) ? '—' : ((x > 0 ? '▲ +' : (x < 0 ? '▼ ' : '')) + Number(x).toFixed(0) + '%');
        const gpCol = (x) => (x == null || !isFinite(x)) ? '#94a3b8' : (x > 0 ? '#22c55e' : (x < 0 ? '#ef4444' : '#94a3b8'));
        const wBadge = w.met
          ? `<span style="color:#22c55e;font-weight:700">▲ ${w.inc}/${w.n} gaps widening · ${Math.round((w.frac || 0) * 100)}%</span>`
          : `<span style="color:#ef4444;font-weight:700">⛔ only ${w.inc}/${w.n} widening · ${Math.round((w.frac || 0) * 100)}%</span>`;
        const sRows = stop.map((r, i) => {
          const up = Number(r.score) >= 0; const c = up ? '#22c55e' : '#ef4444';
          const strc = (Number(r.score) >= 0 ? '+' : '') + Number(r.score).toFixed(3);
          const st = (r.structComp == null) ? '—' : Math.round(r.structComp * 100) + '%';
          return `<div style="padding:5px 0;border-bottom:1px solid rgba(30,41,59,0.6);font-size:13px;line-height:1.5">
            <span style="color:#64748b">${i + 1}.</span>
            <span style="color:${c};font-weight:700">${up ? '▲' : '▼'} ${disp(r.pair)}</span>
            <span style="color:#94a3b8">· ${strc} pp</span>
            <span style="color:${gpCol(r.gapChgPct)}">· gap ${gpTxt(r.gapChgPct)}</span>
            <span style="color:#94a3b8">· struct ${st}</span>
          </div>`;
        }).join('');
        return `<div class="section">
          <div class="section-label">Top 10 — Price Strength</div>
          <p style="color:#94a3b8;font-size:12px;margin:0 0 8px">Gap Δ1h (last hour): ${wBadge}</p>
          ${sRows}
        </div>`;
      })()}
      <div class="section">
        <div class="section-label">All tracked pairs — BoS &amp; last-candle status</div>
        <p style="color:#94a3b8;font-size:12px;margin:0 0 10px">H4 BoS now: ${bosPairs.length ? bosPairs.join(', ') : 'none'}. &nbsp;Last candle closed in-trend (no BoS yet): ${closePairs.length ? closePairs.join(', ') : 'none'}.${Object.keys(strDirByPair).length ? ' &nbsp;<span style="color:#60a5fa;font-weight:700">★</span> = also in the Price Strength top 10 (same direction).' : ''}</p>
        ${rowHtml || '<p style="color:#94a3b8">No pair is currently tracked.</p>'}
      </div>
      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com/inverted-flow?view=performance">Open Pair Performance →</a></p>
    `),
  };
}

// Price-Strength TOP-3 alert email. Two events share this template: the top-3 SET CHANGED, or a current
// top-3 pair made a NEW MAXIMUM in favourable pips since it entered the top-3. data:
//   { asOfUtc, event:'change'|'newmax', prevTop:[pairs],
//     top3:[{pair,dir:'up'|'down',score,favPips,bosCombo,isNewMax}],
//     widening:{inc,n,frac,met}, strengthTop:[{pair,score,gapChgPct,structComp}] }
function strengthTopEmail(data) {
  const disp = (p) => String(p).replace('_', '/');
  const isNewMax = data.event === 'newmax';
  const top3 = data.top3 || [];
  const fp = (x) => (x == null || !isFinite(x)) ? '—' : ((x >= 0 ? '+' : '−') + Math.abs(x).toFixed(1) + 'p');
  const fpCol = (x) => (x == null || !isFinite(x)) ? '#94a3b8' : (x >= 0 ? '#22c55e' : '#ef4444');

  const _eat = new Date(new Date(data.asOfUtc).getTime() + 3 * 60 * 60 * 1000);
  const _eatHm = `${String(_eat.getUTCHours()).padStart(2, '0')}:${String(_eat.getUTCMinutes()).padStart(2, '0')}`;
  const topLabel = top3.map((r) => `${disp(r.pair)} ${r.dir === 'up' ? '▲' : '▼'}`);
  const nm = top3.filter((r) => r.isNewMax);
  const nmLabel = nm.map((r) => `${disp(r.pair)} ${fp(r.favPips)}`).join(', ');
  const subject = isNewMax
    ? `NervaFX — Strength new max: ${nmLabel || '—'} · ${_eatHm} EAT`
    : `NervaFX — Price Strength top 3: ${topLabel.join(', ') || '—'} · ${_eatHm} EAT`;
  const heading = isNewMax ? 'Price Strength — new maximum ⤒' : 'Price Strength — top 3 changed';
  const subLine = isNewMax
    ? `${_fmtEat(data.asOfUtc)} · ${nmLabel} made a new peak since entering the top 3`
    : `${_fmtEat(data.asOfUtc)} · the top-3 set changed${(data.prevTop && data.prevTop.length) ? ` · was: ${data.prevTop.map(disp).join(', ')}` : ''}`;

  // One card per top-3 pair: direction, score, favPips since entry, qualifying BoS combo, new-max mark.
  const cards = top3.map((r, i) => {
    const up = r.dir === 'up';
    const color = up ? '#22c55e' : '#ef4444';
    const arrow = up ? '▲' : '▼';
    const side = up ? 'LONG' : 'SHORT';
    const strc = (Number(r.score) >= 0 ? '+' : '') + Number(r.score).toFixed(3);
    const comboBadge = r.bosCombo
      ? `<span style="display:inline-block;white-space:nowrap;color:#60a5fa;background:rgba(59,130,246,0.15);border:1px solid #3b82f6;border-radius:4px;padding:1px 8px;font-size:11px;font-weight:800;margin-left:8px">BoS ${r.bosCombo} ${arrow}</span>`
      : '';
    return `<div style="background:rgba(148,163,184,0.10);border-left:3px solid ${color};border-radius:6px;padding:11px 14px;margin:7px 0">
      <div style="font-size:15px;font-weight:800;color:${color};line-height:1.35">
        <span style="color:#64748b;font-size:12px;font-weight:700">#${i + 1}</span>
        ${arrow} ${disp(r.pair)}
        <span style="color:#94a3b8;font-size:12px;font-weight:700">${side}</span>${comboBadge}
      </div>
      <div style="margin-top:6px;font-size:13px;line-height:1.6">
        <div><span style="color:#64748b">gap/score </span><span style="color:#e2e8f0;font-weight:700">${strc} pp</span></div>
        <div><span style="color:#64748b">favourable since entering top 3 </span><span style="color:${fpCol(r.favPips)};font-weight:700">${fp(r.favPips)}</span>${r.isNewMax ? ' <span style="color:#22c55e;font-weight:700">⤒ new max</span>' : ''}</div>
      </div>
    </div>`;
  }).join('');

  // Widening gate badge (shared with the perf alert).
  const w = data.widening || {};
  const wBadge = w.met
    ? `<span style="color:#22c55e;font-weight:700">▲ ${w.inc}/${w.n} gaps widening · ${Math.round((w.frac || 0) * 100)}%</span>`
    : `<span style="color:#ef4444;font-weight:700">⛔ only ${w.inc}/${w.n} widening · ${Math.round((w.frac || 0) * 100)}%</span>`;

  // Top-10 Price Strength list (same compact style as the perf alert's strength block).
  const stop = data.strengthTop || [];
  const gpTxt = (x) => (x == null || !isFinite(x)) ? '—' : ((x > 0 ? '▲ +' : (x < 0 ? '▼ ' : '')) + Number(x).toFixed(0) + '%');
  const gpCol = (x) => (x == null || !isFinite(x)) ? '#94a3b8' : (x > 0 ? '#22c55e' : (x < 0 ? '#ef4444' : '#94a3b8'));
  const sRows = stop.map((r, i) => {
    const rup = Number(r.score) >= 0; const c = rup ? '#22c55e' : '#ef4444';
    const rs = (Number(r.score) >= 0 ? '+' : '') + Number(r.score).toFixed(3);
    const str = (r.structComp == null) ? '—' : Math.round(r.structComp * 100) + '%';
    const mark = (i < 3) ? ` <span style="color:#f4d03f;font-weight:800">#${i + 1}</span>` : '';
    return `<div style="padding:5px 0;border-bottom:1px solid rgba(30,41,59,0.6);font-size:13px;line-height:1.5">
      <span style="color:#64748b">${i + 1}.</span>
      <span style="color:${c};font-weight:700">${rup ? '▲' : '▼'} ${disp(r.pair)}</span>${mark}
      <span style="color:#94a3b8">· ${rs} pp</span>
      <span style="color:${gpCol(r.gapChgPct)}">· gap ${gpTxt(r.gapChgPct)}</span>
      <span style="color:#94a3b8">· struct ${str}</span>
    </div>`;
  }).join('');

  return {
    subject,
    html: baseLayout(`
      <h2>${heading}</h2>
      <p class="sub">${subLine}</p>
      <div class="section">
        <div class="section-label">Top 3 now</div>
        ${cards || '<p style="color:#94a3b8">No pairs.</p>'}
      </div>
      <div class="section">
        <div class="section-label">Top 10 — Price Strength</div>
        <p style="color:#94a3b8;font-size:12px;margin:0 0 8px">Gap Δ1h (last hour): ${wBadge}</p>
        ${sRows || '<p style="color:#94a3b8">No pairs.</p>'}
      </div>
      <p style="text-align:center;margin:24px 0"><a class="cta" href="https://nervafx.com/inverted-flow?view=strength">Open Price Strength →</a></p>
    `),
  };
}

module.exports = {
  sendEmail,
  sendBulk,
  baseLayout,
  perfTopEmail,
  strengthTopEmail,
  bosAlertEmail,
  directionShiftEmail,
  confirmationEmail,
  welcomeEmail,
  upgradePromptEmail,
  audnzdSignalEmail,
  audnzdDirectionChangeEmail,
  h1BreaksEmail,
  pairImbalanceEmail,
  m15ImpulseEmail,
  continuationAlertsEmail,
  continuationPairAlertEmail,
  cmeStructureAlertEmail,
};
