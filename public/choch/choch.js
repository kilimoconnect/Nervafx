/* NervaFX — CHoCH (Change of Character) dashboard renderer.
 * Candlestick chart (lightweight-charts) with the active swing levels + CHoCH/BoS markers, over a
 * multi-timeframe structure table for all 28 pairs. Reads /api/choch. Research only — no orders. */
(function () {
  'use strict';
  var LW = window.LightweightCharts;

  var PAIRS = ['AUD_CAD','AUD_CHF','AUD_JPY','AUD_NZD','AUD_USD','CAD_CHF','CAD_JPY','CHF_JPY','EUR_AUD','EUR_CAD','EUR_CHF','EUR_GBP','EUR_JPY','EUR_NZD','EUR_USD','GBP_AUD','GBP_CAD','GBP_CHF','GBP_JPY','GBP_NZD','GBP_USD','NZD_CAD','NZD_CHF','NZD_JPY','NZD_USD','USD_CAD','USD_CHF','USD_JPY'];
  var disp = function (p) { return String(p).replace('_', '/'); };

  var S = { instrument: 'EUR_USD', tf: 'H1', asOf: null, showSwings: false, precision: 5 };
  var chart = null, series = null, priceLines = [];

  function css(name, dflt) { try { var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); return v || dflt; } catch (e) { return dflt; } }
  function el(id) { return document.getElementById(id); }
  function fmt(x) { return (x == null || !isFinite(x)) ? '—' : Number(x).toFixed(S.precision); }
  function eat(ms) { var d = new Date(ms + 3 * 3600000); return d.toISOString().slice(0, 16).replace('T', ' ') + ' EAT'; }

  function api(params) {
    var u = '/api/choch?' + params;
    if (S.asOf) u += '&asOf=' + S.asOf;
    return fetch(u).then(function (r) { return r.json(); });
  }

  /* ---- chart ---------------------------------------------------------------------------------- */
  function ensureChart() {
    if (chart) return;
    var box = el('chartbox');
    chart = LW.createChart(box, {
      width: box.clientWidth, height: box.clientHeight,
      layout: { background: { type: 'solid', color: css('--flow-bg', '#0d1526') }, textColor: css('--flow-axis', '#5f6f8c'), fontFamily: 'Inter, sans-serif' },
      grid: { vertLines: { color: css('--flow-grid', '#1b2740') }, horzLines: { color: css('--flow-grid', '#1b2740') } },
      timeScale: { timeVisible: true, secondsVisible: false, borderColor: css('--flow-grid', '#1b2740'), rightOffset: 6 },
      rightPriceScale: { borderColor: css('--flow-grid', '#1b2740') },
      crosshair: { mode: LW.CrosshairMode ? LW.CrosshairMode.Normal : 0 },
    });
    series = chart.addCandlestickSeries({
      upColor: 'rgba(25,201,132,.9)', downColor: 'rgba(246,70,93,.9)',
      borderUpColor: '#19c984', borderDownColor: '#f6465d', wickUpColor: '#19c984', wickDownColor: '#f6465d',
    });
    if (window.ResizeObserver) {
      new ResizeObserver(function () { if (chart) chart.resize(box.clientWidth, box.clientHeight); }).observe(box);
    } else {
      window.addEventListener('resize', function () { if (chart) chart.resize(box.clientWidth, box.clientHeight); });
    }
  }

  function clearLines() { priceLines.forEach(function (l) { try { series.removePriceLine(l); } catch (e) {} }); priceLines = []; }
  function addLine(price, color, dashed, title) {
    priceLines.push(series.createPriceLine({
      price: price, color: color, lineWidth: 2,
      lineStyle: dashed ? (LW.LineStyle ? LW.LineStyle.Dashed : 2) : (LW.LineStyle ? LW.LineStyle.Solid : 0),
      axisLabelVisible: true, title: title,
    }));
  }

  function renderChart(j) {
    ensureChart();
    S.precision = (j.meta && j.meta.precision != null) ? j.meta.precision : 5;
    series.applyOptions({ priceFormat: { type: 'price', precision: S.precision, minMove: (j.meta && j.meta.pip) || Math.pow(10, -S.precision) } });
    var data = (j.candles || []).map(function (c) { return { time: c.t, open: c.o, high: c.h, low: c.l, close: c.c }; });
    series.setData(data);

    // markers: CHoCH (arrow, coloured) and BoS (circle, muted); optional faint swing pivots.
    var markers = [];
    (j.events || []).forEach(function (e) {
      var up = e.dir === 'up';
      if (e.type === 'CHoCH') markers.push({ time: e.t, position: up ? 'belowBar' : 'aboveBar', color: up ? '#19c984' : '#f6465d', shape: up ? 'arrowUp' : 'arrowDown', text: 'CHoCH ' + (up ? '▲' : '▼') });
      else markers.push({ time: e.t, position: up ? 'belowBar' : 'aboveBar', color: '#8aa0c6', shape: 'circle', text: 'BoS' });
    });
    if (S.showSwings) (j.swings || []).forEach(function (s) { markers.push({ time: s.t, position: s.type === 'H' ? 'aboveBar' : 'belowBar', color: '#5f6f8c', shape: 'circle', text: '' }); });
    markers.sort(function (a, b) { return a.time - b.time; });
    series.setMarkers(markers);

    // horizontal structure levels: current unbroken swing high/low (orange), last broken level (dashed).
    clearLines();
    var lv = j.levels || {};
    if (lv.high && !lv.high.broken) addLine(lv.high.price, css('--c-level', '#f59e0b'), false, 'R ' + fmt(lv.high.price));
    if (lv.low && !lv.low.broken) addLine(lv.low.price, css('--c-level', '#f59e0b'), false, 'S ' + fmt(lv.low.price));
    if (j.lastBroken) addLine(j.lastBroken.price, css('--c-broken', '#8a6d3b'), true, 'broken ' + fmt(j.lastBroken.price));

    chart.timeScale().fitContent();

    // header
    var lc = null; for (var i = (j.events || []).length - 1; i >= 0; i--) { if (j.events[i].type === 'CHoCH') { lc = j.events[i]; break; } }
    var trend = j.trend || null;
    var pill = '<span class="trendpill ' + (trend === 'up' ? 'up' : trend === 'down' ? 'dn' : 'none') + '">' + (trend ? trend : 'no trend') + '</span>';
    var lcTxt = lc ? ('latest CHoCH <b>' + (lc.dir === 'up' ? '▲ up' : '▼ down') + '</b> @ ' + fmt(lc.price) + ' · ' + eat(lc.t * 1000)) : 'no CHoCH in window';
    el('charthdr').innerHTML =
      '<div class="chrow"><span class="chTitle">' + disp(j.instrument) + '</span> ' + pill +
      '<span class="chSub">' + j.tf + (j.meta && j.meta.aggregatedFromH1 ? ' <span class="mut">(aggregated from H1)</span>' : '') + ' · ' + (j.meta ? j.meta.shown : '') + ' bars</span></div>' +
      '<div class="chSub">' + lcTxt + ' · as of <b>' + (j.asOfUtc ? eat(Date.parse(j.asOfUtc)) : '—') + '</b>' + (S.asOf ? ' <b>(replay)</b>' : ' (live)') + '</div>';

    el('legend').innerHTML =
      '<span class="k"><span class="dot" style="background:#f6465d"></span>CHoCH (reversal — trend flips)</span>' +
      '<span class="k"><span class="dot" style="background:#8aa0c6"></span>BoS (continuation)</span>' +
      '<span class="k"><span class="ln"></span>active swing high / low</span>' +
      '<span class="k"><span class="ln dash"></span>last broken level</span>';
  }

  function loadSingle() {
    el('charthdr').innerHTML = '<div class="chSub mut">Loading ' + disp(S.instrument) + ' ' + S.tf + '…</div>';
    api('instrument=' + encodeURIComponent(S.instrument) + '&tf=' + S.tf).then(function (j) {
      if (!j || !j.ok) { el('charthdr').innerHTML = '<div class="banner">Could not load chart' + (j && j.error ? ': ' + j.error : '') + '.</div>'; return; }
      renderChart(j);
    }).catch(function (e) { el('charthdr').innerHTML = '<div class="banner">Chart error: ' + e.message + '</div>'; });
  }

  /* ---- MTF table ------------------------------------------------------------------------------ */
  function trendCell(x) {
    var t = x.trend || null;
    var cls = t === 'up' ? 'up' : t === 'down' ? 'dn' : 'none';
    var top = '<span class="t ' + cls + '">' + (t ? (t === 'up' ? '▲ up' : '▼ down') : '—') + '</span>';
    var sub = '';
    if (x.choch) sub = '<span class="c">CHoCH <span class="choch ' + (x.choch.dir === 'up' ? 'up' : 'dn') + '">' + (x.choch.dir === 'up' ? '▲' : '▼') + '</span> ' + Number(x.choch.price) + '<br>' + eat(x.choch.ms) + '</span>';
    else sub = '<span class="c">—</span>';
    return '<div class="cell">' + top + sub + '</div>';
  }

  function renderStrength(j) {
    var cs = j.ccyStrength || null, box = el('ccyStrength');
    if (box && cs && cs.scores) {
      box.innerHTML = cs.scores.map(function (s) {
        var pct = Math.min(100, Math.abs(s.score) / 7 * 100) * 0.5;  // half-track max
        var fill = s.score >= 0 ? '<span class="fill pos" style="width:' + pct + '%"></span>' : '<span class="fill neg" style="width:' + pct + '%"></span>';
        var lbl = s.label === 'strong' ? '<span class="lbl s">STR</span>' : s.label === 'weak' ? '<span class="lbl w">WK</span>' : '';
        var scCls = s.label === 'strong' ? 's' : s.label === 'weak' ? 'w' : 'n';
        var title = s.up + ' strong / ' + s.down + ' weak' + (s.mixed ? ' · ' + s.mixed + ' mixed (H1≠M5)' : '');
        return '<div class="ccyrow" title="' + title + '"><span class="nm">' + s.ccy + lbl + '</span>' +
          '<span class="track"><span class="mid"></span>' + fill + '</span>' +
          '<span class="sc ' + scCls + '">' + (s.score >= 0 ? '+' : '') + s.score + '</span></div>';
      }).join('');
    }
    var dbody = el('drvBody'), drivers = j.drivers || [];
    if (dbody) {
      if (!drivers.length) {
        dbody.innerHTML = '<tr><td colspan="5" class="drvempty">No pair currently has one strong currency and one weak currency.</td></tr>';
      } else {
        dbody.innerHTML = drivers.map(function (d) {
          var up = d.dir === 'up';
          return '<tr data-pair="' + d.pair + '"' + (d.pair === S.instrument ? ' class="sel"' : '') + '>' +
            '<td class="pair">' + d.disp + '</td>' +
            '<td class="drvdir"><span class="t ' + (up ? 'up' : 'dn') + '">' + (up ? '▲ buy' : '▼ sell') + '</span> <span class="mut">' + d.strongCcy + ' · sell ' + d.weakCcy + '</span></td>' +
            '<td class="num s">' + d.strongCcy + ' +' + d.scoreStrong + '</td>' +
            '<td class="num w">' + d.weakCcy + ' ' + d.scoreWeak + '</td>' +
            '<td class="num">' + d.spread + '</td></tr>';
        }).join('');
        Array.prototype.forEach.call(dbody.querySelectorAll('tr[data-pair]'), function (tr) {
          tr.addEventListener('click', function () { selectPair(tr.getAttribute('data-pair')); });
        });
      }
    }
  }

  function renderTable(j) {
    renderStrength(j);
    var body = el('mtfBody');
    var rows = j.pairs || [];
    var html = '';
    rows.forEach(function (r) {
      var allUp = r.H4.trend === 'up' && r.H1.trend === 'up' && r.M15.trend === 'up';
      var allDn = r.H4.trend === 'down' && r.H1.trend === 'down' && r.M15.trend === 'down';
      var cls = (r.pair === S.instrument ? 'sel ' : '') + (allUp ? 'aligned' : allDn ? 'aligned dn' : '');
      var badge = allUp ? '<span class="alignbadge up">▲ aligned</span>' : allDn ? '<span class="alignbadge dn">▼ aligned</span>' : '';
      html += '<tr data-pair="' + r.pair + '" class="' + cls.trim() + '">' +
        '<td class="pair">' + r.disp + badge + '</td>' +
        '<td>' + trendCell(r.H4) + '</td>' +
        '<td>' + trendCell(r.H1) + '</td>' +
        '<td>' + trendCell(r.M15) + '</td></tr>';
    });
    body.innerHTML = html || '<tr><td colspan="4" class="mut" style="padding:14px">No data.</td></tr>';
    Array.prototype.forEach.call(body.querySelectorAll('tr[data-pair]'), function (tr) {
      tr.addEventListener('click', function () { selectPair(tr.getAttribute('data-pair')); });
    });
    var c = j.counts || {};
    el('counts').innerHTML = 'Over the lookback — ' +
      ['H4', 'H1', 'M15'].map(function (tf) { return '<b>' + tf + '</b> ' + (c[tf] ? c[tf].choch : 0) + ' CHoCH / ' + (c[tf] ? c[tf].bos : 0) + ' BoS'; }).join(' · ');
    el('foot').innerHTML = '<b>Method.</b> ' + (j.disclaimer || '');
  }

  function loadOverview() {
    el('mtfBody').innerHTML = '<tr><td colspan="4" class="mut" style="padding:14px">Loading 28 pairs…</td></tr>';
    api('view=overview').then(function (j) {
      if (!j || !j.ok) { el('mtfBody').innerHTML = '<tr><td colspan="4" class="mut" style="padding:14px">Could not load' + (j && j.error ? ': ' + j.error : '') + '.</td></tr>'; return; }
      renderTable(j);
    }).catch(function (e) { el('mtfBody').innerHTML = '<tr><td colspan="4" class="mut" style="padding:14px">Error: ' + e.message + '</td></tr>'; });
  }

  /* ---- controls ------------------------------------------------------------------------------- */
  function selectPair(p) {
    S.instrument = p;
    if (el('instSel').value !== p) el('instSel').value = p;
    ['mtfBody', 'drvBody'].forEach(function (id) {
      var b = el(id); if (!b) return;
      Array.prototype.forEach.call(b.querySelectorAll('tr'), function (tr) {
        tr.classList.toggle('sel', tr.getAttribute('data-pair') === p);
      });
    });
    loadSingle();
  }

  function setTf(tf) {
    S.tf = tf;
    Array.prototype.forEach.call(el('tfSeg').querySelectorAll('button'), function (b) { b.classList.toggle('on', b.getAttribute('data-tf') === tf); });
    loadSingle();
  }

  function buildDropdown() {
    var sel = el('instSel');
    sel.innerHTML = PAIRS.map(function (p) { return '<option value="' + p + '"' + (p === S.instrument ? ' selected' : '') + '>' + disp(p) + '</option>'; }).join('');
  }

  function wire() {
    buildDropdown();
    el('instSel').addEventListener('change', function () { selectPair(this.value); });
    el('instSearch').addEventListener('input', function () {
      var q = this.value.trim().toUpperCase().replace('/', '_');
      if (!q) return;
      var hit = PAIRS.find(function (p) { return p.indexOf(q) === 0 || disp(p).indexOf(this.value.trim().toUpperCase()) === 0; }.bind(this));
      if (hit) { el('instSel').value = hit; selectPair(hit); }
    });
    Array.prototype.forEach.call(el('tfSeg').querySelectorAll('button'), function (b) {
      b.addEventListener('click', function () { setTf(b.getAttribute('data-tf')); });
    });
    el('swingChk').addEventListener('change', function () { S.showSwings = this.checked; loadSingle(); });

    el('histGo').addEventListener('click', function () {
      var v = el('histDt').value; if (!v) return;
      var ms = Date.parse(v + ':00Z'); if (isNaN(ms)) return;
      S.asOf = ms - 3 * 3600000;   // the control is EAT (UTC+3)
      loadOverview(); loadSingle();
    });
    el('histLive').addEventListener('click', function () { S.asOf = null; el('histDt').value = ''; loadOverview(); loadSingle(); });

    setTf('H1');
    loadOverview();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();
})();
