'use strict';
/* NervaFX Inverted Flow Chart — frontend controller, client block engine (port of
 * research/flow/blocks.js) and custom SVG renderer. x-axis = cumulative activity (eligible
 * observations), y-axis = price / index value. Research only — no orders. */
(function () {
  // ---------- instruments (mirror research/comparison/config.js) ----------
  var PAIRS = ['AUD_CAD','AUD_CHF','AUD_JPY','AUD_NZD','AUD_USD','CAD_CHF','CAD_JPY','CHF_JPY','EUR_AUD','EUR_CAD','EUR_CHF','EUR_GBP','EUR_JPY','EUR_NZD','EUR_USD','GBP_AUD','GBP_CAD','GBP_CHF','GBP_JPY','GBP_NZD','GBP_USD','NZD_CAD','NZD_CHF','NZD_JPY','NZD_USD','USD_CAD','USD_CHF','USD_JPY'];
  var CCYS = ['USD','EUR','GBP','JPY','CHF','CAD','AUD','NZD'];
  var JPY = { EUR_JPY:1,GBP_JPY:1,AUD_JPY:1,NZD_JPY:1,CAD_JPY:1,CHF_JPY:1,USD_JPY:1 };
  // A setup is "improving" (gets the ↑ badge + triggers the alert) when its gap widened at least this
  // many LOG BPS over the last hour. Mirrors IMPROVE_ALERT_MIN_BPS in research/flow/ranking.js.
  var IMPROVE_MIN = 15;
  function pipOf(p){ return JPY[p] ? 0.01 : 0.0001; }
  function precOf(p){ return JPY[p] ? 3 : 5; }

  // ---------- client block engine (faithful port) ----------
  function unitsOf(v,a,s){ return Math.round(((v-a)/s)*1e6)/1e6; }
  function levelsFor(vu,Cu,dir){
    var bodies=[];
    for(var g=0;g<100000;g++){
      if(dir==='up'){
        if(vu>=Cu+1){bodies.push({dir:'up',kind:'continuation',openUnit:Cu,closeUnit:Cu+1});Cu+=1;continue;}
        if(vu<=Cu-2){bodies.push({dir:'down',kind:'reversal',openUnit:Cu-1,closeUnit:Cu-2});Cu-=2;dir='down';continue;}
        break;
      } else if(dir==='down'){
        if(vu<=Cu-1){bodies.push({dir:'down',kind:'continuation',openUnit:Cu,closeUnit:Cu-1});Cu-=1;continue;}
        if(vu>=Cu+2){bodies.push({dir:'up',kind:'reversal',openUnit:Cu+1,closeUnit:Cu+2});Cu+=2;dir='up';continue;}
        break;
      } else {
        if(vu>=Cu+1){bodies.push({dir:'up',kind:'opening',openUnit:Cu,closeUnit:Cu+1});Cu+=1;dir='up';continue;}
        if(vu<=Cu-1){bodies.push({dir:'down',kind:'opening',openUnit:Cu,closeUnit:Cu-1});Cu-=1;dir='down';continue;}
        break;
      }
    }
    return {bodies:bodies,Cu:Cu,dir:dir};
  }
  function runBlocks(observations,opts){
    var o=opts||{}, step=o.step, precision=o.precision==null?6:o.precision;
    var obs=(observations||[]).filter(function(p){return p&&isFinite(p.value)&&isFinite(p.ms);});
    if(!obs.length) return {ok:false,reason:'no observations'};
    var anchor=o.anchor!=null?o.anchor:obs[0].value;
    var f=Math.pow(10,precision), priceOf=function(u){return Math.round((anchor+u*step)*f)/f;};
    var Cu=0, dir=o.dir0||null, events=[], blocks=[], seq=0;
    var pending=[], startValue=anchor, startMs=obs[0].ms, prevMs=obs[0].ms;
    for(var i=1;i<obs.length;i++){
      var p=obs[i]; pending.push(p);
      var gap=(o.intervalMs&&prevMs!=null&&(p.ms-prevMs)>o.intervalMs*1.5)||false; prevMs=p.ms;
      var vu=unitsOf(p.value,anchor,step), res=levelsFor(vu,Cu,dir);
      if(res.bodies.length){
        var activity=pending.length, trace=pending.map(function(q){return {value:q.value,ms:q.ms};});
        var hi=-Infinity, lo=Infinity; pending.forEach(function(q){if(q.value>hi)hi=q.value;if(q.value<lo)lo=q.value;});
        var levels=res.bodies.map(function(b){return {dir:b.dir,kind:b.kind,openUnit:b.openUnit,closeUnit:b.closeUnit,open:priceOf(b.openUnit),close:priceOf(b.closeUnit)};});
        var ev={seq:seq++,ms:p.ms,activity:activity,startValue:startValue,startMs:startMs,trace:trace,levels:levels,observedTrigger:p.value,bid:p.bid!=null?p.bid:null,ask:p.ask!=null?p.ask:null,obsHigh:hi,obsLow:lo,flags:{multiJump:levels.length>1,gap:gap,stale:!!p.stale}};
        events.push(ev);
        for(var k=0;k<levels.length;k++) blocks.push({dir:levels[k].dir,kind:levels[k].kind,theoreticalOpen:levels[k].open,theoreticalClose:levels[k].close,activity:k===0?activity:0,groupSize:levels.length,groupIndex:k,startMs:startMs,confirmMs:p.ms,obsHigh:hi,obsLow:lo,flags:ev.flags});
        Cu=res.Cu; dir=res.dir; startValue=p.value; startMs=p.ms; pending=[];
      }
    }
    var forming=null;
    if(pending.length){
      var hi2=-Infinity, lo2=Infinity; pending.forEach(function(q){if(q.value>hi2)hi2=q.value;if(q.value<lo2)lo2=q.value;});
      var last=pending[pending.length-1];
      forming={activity:pending.length,startValue:startValue,startMs:startMs,trace:pending.map(function(q){return {value:q.value,ms:q.ms};}),obsHigh:hi2,obsLow:lo2,latest:{value:last.value,ms:last.ms,bid:last.bid!=null?last.bid:null,ask:last.ask!=null?last.ask:null},unit:Cu,dir:dir,nextUp:priceOf(dir==='down'?Cu+2:Cu+1),nextDown:priceOf(dir==='up'?Cu-2:Cu-1)};
    }
    return {ok:true,anchor:anchor,step:step,precision:precision,events:events,blocks:blocks,forming:forming,finalUnit:Cu,finalDir:dir,firstMs:obs[0].ms,lastMs:obs[obs.length-1].ms,nObs:obs.length-1};
  }

  // ---------- time (EAT = UTC+3) ----------
  var EAT=3*3600000;
  function pad(n){return (n<10?'0':'')+n;}
  function eatStamp(ms){var d=new Date(ms+EAT);return d.getUTCFullYear()+'-'+pad(d.getUTCMonth()+1)+'-'+pad(d.getUTCDate())+' '+pad(d.getUTCHours())+':'+pad(d.getUTCMinutes())+' EAT';}
  function eatNaive(ms){var d=new Date(ms+EAT);return d.getUTCFullYear()+'-'+pad(d.getUTCMonth()+1)+'-'+pad(d.getUTCDate())+'T'+pad(d.getUTCHours())+':'+pad(Math.floor(d.getUTCMinutes()/15)*15);}
  function msFromEat(v){if(!v)return NaN;var t=Date.parse(v+':00Z');return isNaN(t)?NaN:t-EAT;}
  function durStr(ms){if(ms==null)return '—';var s=Math.round(ms/1000);if(s<60)return s+'s';var m=Math.round(s/60);if(m<60)return m+'m';var h=Math.floor(m/60);return h+'h '+(m%60)+'m';}

  // ---------- query / state ----------
  function qp(k){var m=location.search.match(new RegExp('[?&]'+k+'=([^&]+)'));if(!m)return undefined;try{return decodeURIComponent(m[1]);}catch(e){return m[1];}}
  var S={
    kind: qp('instrument') && qp('instrument').indexOf('IDX:')===0 ? 'index' : (qp('kind')||'pair'),
    instrument: qp('instrument') || 'EUR_USD',
    mode: 'close',
    view: qp('view')==='compare'?'compare':(qp('view')==='participation'?'participation':(qp('view')==='performance'?'performance':'single')),
    resolution: qp('resolution') || 'M5',
    step: qp('step') ? parseFloat(qp('step')) : null,
    asOf: qp('asOf') ? +qp('asOf') : null,
    date: qp('date') || null,
    showReversals: false,
    chartType: (function(){ var q=qp('chart'); if(q==='candles'||q==='renko')return q; try{var s=localStorage.getItem('nfx_flow_chart'); if(s==='candles')return 'candles';}catch(e){} return 'renko'; })(),
    candleTf: (function(){ var ok={'5m':1,'15m':1,'30m':1,'1H':1,'4H':1,'1D':1,'1W':1,'1M':1}; var q=qp('tf'); if(ok[q])return q; try{var s=localStorage.getItem('nfx_flow_tf'); if(ok[s])return s;}catch(e){} return '1H'; })(),
    alignedOnly: qp('aligned')==='0' ? false : true,
    // The 8-Index Compare pair table is always ranked by relative confirmation speed (the single system).
    // bosOnly filters to setups with an H4 (or H4+H1) BoS in the lean direction. Default TICKED (on); an
    // explicit user choice ('0' or '1') is honoured, only the first-visit default is on.
    bosOnly: (function(){ try{var v=localStorage.getItem('nfx_flow_bosonly'); if(v!=null) return v==='1';}catch(e){} return true; })(),
    zoom: 1,
    cursor: null,            // replay cursor (null = full)
    data: null, computed: null, play: null, speed: 4,
  };
  if (S.instrument.indexOf('IDX:')===0) S.kind='index';

  var host=document.getElementById('host');
  var _ver=document.getElementById('ver'); if(_ver)_ver.textContent='flow';
  var histDt=document.getElementById('histDt'); histDt.value = S.asOf?eatNaive(S.asOf):eatNaive(Date.now());

  // ---------- navigation ----------
  function nav(params){
    var p={};
    if(S.view==='compare'){p.view='compare';}
    else if(S.view==='participation'){p.view='participation';}
    else if(S.view==='performance'){p.view='performance';}
    else if(S.view==='sim'){p.view='sim';}
    else {p.instrument=S.instrument; if(S.kind==='pair')p.resolution=S.resolution;}
    if(S.step!=null)p.step=S.step;
    if(S.asOf)p.asOf=S.asOf;
    if(S.date)p.date=S.date;
    Object.keys(params||{}).forEach(function(k){ if(params[k]==null) delete p[k]; else p[k]=params[k]; });
    var qs=Object.keys(p).filter(function(k){return p[k]!=null&&p[k]!=='';}).map(function(k){return k+'='+encodeURIComponent(p[k]);}).join('&');
    location.href=location.pathname+'?'+qs;
  }

  // ---------- data load ----------
  function apiUrl(){
    if(S.view==='sim') return '/api/inverted-flow?mode=sim';
    if(S.view==='compare'){var u='/api/inverted-flow?view=compare'; if(S.step!=null)u+='&step='+S.step; if(S.asOf)u+='&asOf='+S.asOf; if(S.date)u+='&date='+encodeURIComponent(S.date); return u;}
    if(S.view==='participation'){var up='/api/inverted-flow?view=participation'; if(S.step!=null)up+='&step='+S.step; if(S.asOf)up+='&asOf='+S.asOf; return up;}
    if(S.view==='performance'){var upf='/api/inverted-flow?view=performance'; if(S.asOf)upf+='&asOf='+S.asOf; return upf;}
    var u='/api/inverted-flow?instrument='+encodeURIComponent(S.instrument);
    if(S.kind==='pair')u+='&resolution='+S.resolution;
    if(S.step!=null)u+='&step='+S.step;
    if(S.asOf)u+='&asOf='+S.asOf;
    if(S.date)u+='&date='+encodeURIComponent(S.date);
    return u;
  }
  var _lastLoadMs=0;
  function load(quiet){
    if(!quiet) host.innerHTML='<div class="banner">Loading…</div>';
    _lastLoadMs=Date.now();
    fetch(apiUrl()).then(function(r){return r.json();}).then(function(j){
      S.data=j; S.cursor=null; _lastLoadMs=Date.now();
      if(j.version){var _v=document.getElementById('ver'); if(_v)_v.textContent=j.version;}
      // Live view: advance the Replay (EAT) time field to the data's latest timestamp (else now)
      if(S.asOf==null){ var _dt=document.getElementById('histDt'); if(_dt){ var tms=j.asOfUtc?Date.parse(j.asOfUtc):Date.now(); _dt.value=eatNaive(isFinite(tms)?tms:Date.now()); } }
      render();
    }).catch(function(e){ if(!quiet) host.innerHTML='<div class="banner warn">Failed to load: '+e+'</div>'; });
  }
  // Background auto-refresh: silently re-pull the current view, Live only.
  // Skips historical replay (asOf set) and active replay playback.
  var AUTO_REFRESH_MS=300000;
  function autoRefresh(minGapMs){
    if(S.asOf!=null) return;                                   // viewing a past date — leave it be
    if(S.play) return;                                         // mid replay-playback — don't disrupt
    if(minGapMs && (Date.now()-_lastLoadMs)<minGapMs) return;  // refreshed recently — skip
    load(true);
  }
  setInterval(function(){ if(!document.hidden) autoRefresh(0); }, AUTO_REFRESH_MS);
  // Returning to the tab (background timers get throttled/skipped) refreshes immediately if stale.
  document.addEventListener('visibilitychange', function(){ if(!document.hidden) autoRefresh(60000); });
  window.addEventListener('focus', function(){ autoRefresh(60000); });

  // ---------- compute (client engine from observations up to cursor) ----------
  function computeFlow(flow,meta){
    if(!flow||!flow.observations)return flow;
    var cur = S.cursor==null ? flow.observations.length-1 : S.cursor;
    var slice = flow.observations.slice(0, cur+1);
    var anchor = meta.kind==='index' ? 0 : flow.anchor;
    return runBlocks(slice,{anchor:anchor,step:flow.step!=null?flow.step:meta.step,precision:meta.precision!=null?meta.precision:(meta.kind==='index'?3:5),intervalMs: meta.kind==='pair'?(({M5:300000,M15:900000,H1:3600000})[meta.resolution]):null});
  }

  // ========================= SVG RENDER (single) =========================
  var NS='http://www.w3.org/2000/svg';
  function el(tag,attrs){var e=document.createElementNS(NS,tag);if(attrs)for(var k in attrs)e.setAttribute(k,attrs[k]);return e;}
  function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}

  function layout(flow){
    // event x spans + value domain
    var events=flow.events||[], forming=flow.forming;
    var cum=0, spans=[]; var vMin=Infinity,vMax=-Infinity;
    function note(v){if(v<vMin)vMin=v;if(v>vMax)vMax=v;}
    events.forEach(function(ev){
      var a0=cum, a1=cum+ev.activity; cum=a1;
      ev.levels.forEach(function(l){note(l.open);note(l.close);});
      ev.trace.forEach(function(t){note(t.value);}); note(ev.startValue);
      spans.push({type:'event',ev:ev,a0:a0,a1:a1});
    });
    if(forming){var a0=cum,a1=cum+forming.activity;cum=a1;note(forming.obsHigh);note(forming.obsLow);note(forming.startValue);spans.push({type:'forming',f:forming,a0:a0,a1:a1});}
    if(vMin===Infinity){vMin=flow.anchor-1;vMax=flow.anchor+1;}
    var pad=(vMax-vMin)*0.10||flow.step||1; vMin-=pad; vMax+=pad;
    return {spans:spans,totalA:cum||1,vMin:vMin,vMax:vMax};
  }

  // ========================= lightweight-charts renderer (single) =========================
  // Each confirmed block = one Renko-style candle (body = the fixed step, wicks = observed
  // range); the lower panel is feed activity (the block's "width" in the original idea).
  // Native TradingView pan / wheel-zoom / crosshair / scroll-through-history.
  var LW=null, LWkey=null;
  function fmtVal(v,meta){var prec=meta.precision!=null?meta.precision:(meta.kind==='index'?3:5);return meta.kind==='index'?((v>=0?'+':'')+v.toFixed(3)+'pp'):v.toFixed(prec);}
  function lwEatTick(t){var d=new Date(t*1000+EAT);var h=pad(d.getUTCHours())+':'+pad(d.getUTCMinutes());return (d.getUTCHours()===0&&d.getUTCMinutes()<16)?(pad(d.getUTCDate())+'/'+pad(d.getUTCMonth()+1)):h;}
  function lwEatFull(t){return eatStamp(t*1000);}
  function destroyLW(){ if(LW){try{LW.chart.remove();}catch(e){} try{window.removeEventListener('resize',LW.resize);}catch(e){} LW=null; LWkey=null;} }
  function ensureChart(){
    var box=document.getElementById('flowchartbox');
    if(LW&&box&&box.firstChild) return false;
    destroyLW(); host.innerHTML='';
    var wrap=document.createElement('div');wrap.className='chartwrap';
    box=document.createElement('div');box.id='flowchartbox';wrap.appendChild(box);
    var leg=document.createElement('div');leg.className='lwlegend';leg.id='lwlegend';wrap.appendChild(leg);
    host.appendChild(wrap);
    var cap=document.createElement('div');cap.className='flowcap';cap.id='flowcap';host.appendChild(cap);
    var chart=LightweightCharts.createChart(box,{
      width:box.clientWidth, height:box.clientHeight||480,
      layout:{background:{color:'transparent'},textColor:'#94a3b8',fontFamily:'Inter, sans-serif'},
      grid:{vertLines:{color:'rgba(42,49,72,.45)'},horzLines:{color:'rgba(42,49,72,.45)'}},
      rightPriceScale:{borderColor:'#2a3148',scaleMargins:{top:0.05,bottom:0.16}},
      timeScale:{borderColor:'#2a3148',timeVisible:true,secondsVisible:false,tickMarkFormatter:lwEatTick,rightOffset:4,minBarSpacing:2},
      localization:{timeFormatter:lwEatFull},
      crosshair:{mode:0},
    });
    var candle=chart.addCandlestickSeries({upColor:'#16c784',downColor:'#f6465d',borderVisible:false,wickUpColor:'rgba(22,199,132,.95)',wickDownColor:'rgba(246,70,93,.95)'});
    var vol=chart.addHistogramSeries({priceFormat:{type:'volume'},priceScaleId:'vol',lastValueVisible:false});
    chart.priceScale('vol').applyOptions({scaleMargins:{top:0.88,bottom:0}});
    var resize=function(){var b=document.getElementById('flowchartbox');if(b&&LW&&LW.chart)LW.chart.applyOptions({width:b.clientWidth,height:b.clientHeight});};
    window.addEventListener('resize',resize);
    LW={chart:chart,candle:candle,vol:vol,resize:resize,byTime:{}};
    chart.subscribeCrosshairMove(function(param){ updateLegend(param); });
    return true;
  }
  function renderSingle(){
    var d=S.data, meta=d.meta;
    if(!window.LightweightCharts){ host.innerHTML='<div class="banner warn">Chart library unavailable.</div>'; return; }
    var flow=computeFlow(d.flow, meta); S.computed=flow;
    var prec=meta.precision!=null?meta.precision:(meta.kind==='index'?3:5);
    var built=ensureChart();
    if(S.chartType==='candles'){ renderCandleMode(d,meta,prec,built); return; }
    if(!flow||!flow.ok){ destroyLW(); host.innerHTML='<div class="banner warn">'+esc((d.reason||(flow&&flow.reason)||'No data for this configuration'))+'</div>'; return; }
    var candles=[],vols=[],markers=[],byTime={},lastT=-Infinity;
    function pushCandle(o,c,hi,lo,ms,act,forming,ev,colDir){
      var t=Math.floor(ms/1000); if(t<=lastT)t=lastT+1; lastT=t;
      var pt={time:t,open:o,high:Math.max(hi,o,c),low:Math.min(lo,o,c),close:c};
      // colDir forces the brick colour (up=green, down=red) regardless of close-vs-open. Used for the
      // FORMING brick so it keeps the confirmed Renko direction's colour until a real reversal confirms.
      if(colDir){var up=colDir==='up';pt.color=up?'#16c784':'#f6465d';pt.borderColor=pt.color;pt.wickColor=up?'rgba(22,199,132,.95)':'rgba(246,70,93,.95)';}
      candles.push(pt);
      vols.push({time:t,value:act,color:forming?'rgba(148,163,184,.5)':(c>=o?'rgba(22,199,132,.55)':'rgba(246,70,93,.55)')});
      byTime[t]={o:o,c:c,hi:hi,lo:lo,act:act,forming:forming,ev:ev};
    }
    (flow.events||[]).forEach(function(ev){
      var o=ev.levels[0].open, c=ev.levels[ev.levels.length-1].close, rev=null;
      ev.levels.forEach(function(l){if(l.kind==='reversal')rev=l;});
      pushCandle(o,c,ev.obsHigh,ev.obsLow,ev.ms,ev.activity,false,ev);
      if(rev&&S.showReversals){var t=candles[candles.length-1].time;markers.push({time:t,position:rev.dir==='up'?'belowBar':'aboveBar',color:rev.dir==='up'?'#16c784':'#f6465d',shape:rev.dir==='up'?'arrowUp':'arrowDown',text:(rev.dir==='up'?'Upward':'Downward')+' reversal · '+fmtVal(rev.close,meta)});}
    });
    if(flow.forming){var f=flow.forming;pushCandle(f.startValue,f.latest.value,f.obsHigh,f.obsLow,f.latest.ms,f.activity,true,null,f.dir);}
    if(LW.line)LW.line.setData([]);   // leaving the index line view → clear it
    LW.byTime=byTime;
    LW.candle.applyOptions({priceFormat:{type:'price',precision:prec,minMove:Math.pow(10,-prec)}});
    LW.candle.setData(candles);
    LW.vol.setData(vols);
    LW.candle.setMarkers(markers);
    var key=S.chartType+'|'+S.view+'|'+S.instrument+'|'+S.resolution+'|'+S.asOf+'|'+S.step;
    if(built||key!==LWkey){ LW.chart.timeScale().fitContent(); LWkey=key; }
    var cap=document.getElementById('flowcap');
    if(cap) cap.textContent = (meta.kind==='index')
      ? ('Each brick = one '+meta.step+'pp step of the index · wicks = observed snapshot range · lower panel = basket-snapshot activity. Drag to pan · wheel to zoom.')
      : ('Each brick = one '+meta.step+' ('+meta.stepPips+'-pip) step · wicks = observed '+meta.resolution+'-close range · lower panel = feed activity. Drag to pan · wheel to zoom.');
    updateLegend(null);
  }
  // Normal candlestick view at a selectable timeframe. Fetches real OHLC from ?view=candles
  // (pairs → OANDA at the chosen granularity; indices → the index-value series aggregated to the TF)
  // and draws it. Cached per instrument|tf|asOf; stale responses are ignored.
  function renderCandleMode(d,meta,prec,built){
    var key=S.instrument+'|'+S.candleTf+'|'+S.asOf;
    if(S._candleCache&&S._candleCache.key===key){ drawCandles(S._candleCache.data,meta,prec,built,key); return; }
    var leg=document.getElementById('lwlegend'); if(leg)leg.innerHTML='<b>'+esc(meta.label||S.instrument)+'</b> · loading '+esc(S.candleTf)+'…';
    S._candleReq=key;
    var u='/api/inverted-flow?view=candles&instrument='+encodeURIComponent(S.instrument)+'&tf='+encodeURIComponent(S.candleTf);
    if(S.asOf)u+='&asOf='+S.asOf;
    fetch(u).then(function(r){return r.json();}).then(function(j){
      if(S._candleReq!==key||S.chartType!=='candles'||S.view!=='single')return;   // stale / view changed
      S._candleCache={key:key,data:j};
      drawCandles(j,meta,prec,built,key);
    }).catch(function(e){ if(S._candleReq===key){ var l=document.getElementById('lwlegend'); if(l)l.innerHTML='<b>Candles failed:</b> '+esc(e.message||'load error'); } });
  }
  function ensureLineSeries(){
    if(LW.line)return;
    LW.line=LW.chart.addLineSeries({color:'#38bdf8',lineWidth:2,lastValueVisible:true,priceLineVisible:false,crosshairMarkerVisible:true});
  }
  // Index "Candles" view: an index has one value per M15 snapshot and NO intrabar OHLC/volume,
  // so it is drawn as a continuous value line (never single-point dot bricks) at every timeframe.
  function drawIndexLine(j,meta,prec,built,key){
    ensureLineSeries();
    LW.candle.setData([]);LW.vol.setData([]);LW.candle.setMarkers([]);
    var pts=[],byTime={},lastT=-Infinity;
    j.line.forEach(function(p){ var t=Math.floor(p.t/1000); if(t<=lastT)t=lastT+1; lastT=t; pts.push({time:t,value:p.v}); byTime[t]={o:p.v,c:p.v,hi:p.v,lo:p.v,act:null,forming:false,line:true}; });
    LW.byTime=byTime;
    LW.line.applyOptions({priceFormat:{type:'price',precision:prec,minMove:Math.pow(10,-prec)}});
    LW.line.setData(pts);
    var lwkey='L|'+key;
    if(built||lwkey!==LWkey){ LW.chart.timeScale().fitContent(); LWkey=lwkey; }
    var cap=document.getElementById('flowcap');
    if(cap) cap.textContent=(j.meta&&j.meta.currency||meta.currency||'')+' index — continuous line of the zero-sum value (one point per M15 basket snapshot). An index has no intrabar OHLC or volume, so it is drawn as a line at every timeframe; the timeframe selector sets how much history is shown. Drag to pan · wheel to zoom.';
    updateLegend(null);
  }
  function drawCandles(j,meta,prec,built,key){
    if(!LW)return;
    if(j&&j.render==='line'&&j.line&&j.line.length){ drawIndexLine(j,meta,prec,built,key); return; }
    if(LW.line)LW.line.setData([]);   // leaving the index line view → clear it
    if(!j||j.available===false||!j.candles||!j.candles.length){
      var l=document.getElementById('lwlegend'); if(l)l.innerHTML='<b>'+esc(meta.label||S.instrument)+'</b> · no candles'+(j&&j.reason?' ('+esc(j.reason)+')':'');
      LW.candle.setData([]);LW.vol.setData([]);LW.candle.setMarkers([]);LW.byTime={}; return;
    }
    var cands=[],vols=[],byTime={},lastT=-Infinity,hasVol=false;
    j.candles.forEach(function(c){
      var t=Math.floor(c.t/1000); if(t<=lastT)t=lastT+1; lastT=t;
      cands.push({time:t,open:c.o,high:Math.max(c.h,c.o,c.c),low:Math.min(c.l,c.o,c.c),close:c.c});
      if(c.v!=null){ vols.push({time:t,value:c.v,color:c.c>=c.o?'rgba(22,199,132,.55)':'rgba(246,70,93,.55)'}); hasVol=true; }
      byTime[t]={o:c.o,c:c.c,hi:c.h,lo:c.l,act:c.v,forming:false,candle:true};
    });
    LW.byTime=byTime;
    LW.candle.applyOptions({priceFormat:{type:'price',precision:prec,minMove:Math.pow(10,-prec)}});
    LW.candle.setData(cands);
    LW.vol.setData(hasVol?vols:[]);
    LW.candle.setMarkers([]);
    var lwkey='C|'+key;
    if(built||lwkey!==LWkey){ LW.chart.timeScale().fitContent(); LWkey=lwkey; }
    var tf=j.tf||S.candleTf, cap=document.getElementById('flowcap');
    if(cap) cap.textContent = (meta.kind==='index')
      ? ((j.meta&&j.meta.currency||'')+' index aggregated to '+tf+' from M15 snapshots — no intrabar range exists for an index'+(j.clampedFrom?' · '+j.clampedFrom+'→'+tf+' (native M15)':'')+'. Drag to pan · wheel to zoom.')
      : ('Real '+tf+' candlesticks (midpoint OHLC'+(j.aggregatedFrom?', aggregated from stored '+j.aggregatedFrom:', stored sync')+') · lower panel = volume. Drag to pan · wheel to zoom.');
    updateLegend(null);
  }
  function updateLegend(param){
    var leg=document.getElementById('lwlegend'); if(!leg||!LW)return;
    var meta=S.data&&S.data.meta; if(!meta)return;
    var info=null, t=param&&param.time;
    if(t!=null&&LW.byTime[t])info=LW.byTime[t];
    if(!info){var ks=Object.keys(LW.byTime);if(!ks.length){leg.innerHTML='';return;}info=LW.byTime[ks[ks.length-1]];}
    if(info.line){
      leg.innerHTML='<b>'+esc(meta.label||S.instrument)+'</b> · <span class="muted">index value</span><br>'+fmtVal(info.c,meta);
      return;
    }
    if(info.candle){
      var cu=info.c>=info.o;
      leg.innerHTML='<b>'+esc(meta.label||S.instrument)+'</b> · <b class="'+(cu?'up':'dn')+'">'+(cu?'up':'down')+'</b>'
        +'<br>O '+fmtVal(info.o,meta)+' · C '+fmtVal(info.c,meta)
        +'<br>H '+fmtVal(info.hi,meta)+' · L '+fmtVal(info.lo,meta)+(info.act!=null?' · vol '+info.act:'');
      return;
    }
    var up=info.c>=info.o;
    var dir=info.forming?'<b>forming</b>':('<b class="'+(up?'up':'dn')+'">'+(up?'up':'down')+(info.ev&&info.ev.levels.length>1?' ×'+info.ev.levels.length:'')+(info.ev&&info.ev.levels.some(function(l){return l.kind==='reversal';})?' · reversal':'')+'</b>');
    var unit=meta.kind==='index'?'snaps':(meta.resolution+' closes');
    leg.innerHTML='<b>'+esc(meta.label||S.instrument)+'</b> · '+dir
      +'<br>body '+fmtVal(info.o,meta)+' → '+fmtVal(info.c,meta)
      +'<br>range '+fmtVal(info.lo,meta)+' … '+fmtVal(info.hi,meta)+' · activity '+info.act+' '+unit;
  }

  // tooltip
  function showTip(e,obj,type,meta){
    var tip=document.getElementById('flowtip'); if(!tip)return;
    var prec=meta.precision!=null?meta.precision:(meta.kind==='index'?3:5);
    var fmt=function(v){return v==null?'—':(meta.kind==='index'?(v>=0?'+':'')+v.toFixed(3)+'pp':v.toFixed(prec));};
    var html='';
    var unit=meta.unit, resLbl=meta.resolution;
    if(type==='event'){
      var l=obj.levels[0], last=obj.levels[obj.levels.length-1];
      var statusCls=l.dir==='up'?'up':'dn';
      html+='<div><b>'+esc(meta.label||S.instrument)+'</b> <span class="muted">· '+esc(resLbl)+'</span></div>';
      html+='<div class="'+statusCls+'"><b>'+(obj.levels.length>1?'Multi-level '+ (l.kind==='reversal'?'reversal':'jump')+' ('+obj.levels.length+' levels)':(l.kind==='opening'?'Opening block':l.kind==='reversal'?(l.dir==='up'?'Upward':'Downward')+' reversal':(l.dir==='up'?'Up':'Down')+' continuation'))+'</b></div>';
      html+='<div class="muted">Body '+fmt(l.open)+' → '+fmt(last.close)+'</div>';
      html+='<div class="muted">Observed '+(meta.kind==='pair'&&S.mode!=='sim'?'close ':'')+'range '+fmt(obj.obsLow)+' … '+fmt(obj.obsHigh)+(meta.kind==='pair'&&S.mode!=='sim'?' (close extremes)':'')+'</div>';
      html+='<div class="muted">Start '+eatStamp(obj.startMs)+'</div>';
      html+='<div class="muted">Confirm '+eatStamp(obj.ms)+' · '+durStr(obj.ms-obj.startMs)+'</div>';
      html+='<div class="muted">Activity '+obj.activity+' '+unit+'</div>';
      html+='<div class="muted">Trigger '+fmt(obj.observedTrigger)+(obj.bid!=null?' · bid '+obj.bid+' / ask '+obj.ask:'')+'</div>';
      var fl=[]; if(obj.flags.multiJump)fl.push('multi-level jump'); if(obj.flags.gap)fl.push('after gap'); if(obj.flags.stale)fl.push('stale'); if(fl.length)html+='<div style="color:var(--yellow)">⚑ '+fl.join(', ')+'</div>';
    } else {
      html+='<div><b>'+esc(meta.label||S.instrument)+'</b> <span class="muted">· '+esc(resLbl)+'</span></div>';
      html+='<div class="muted"><b>Forming</b> (unconfirmed)</div>';
      html+='<div class="muted">Observed range '+fmt(obj.obsLow)+' … '+fmt(obj.obsHigh)+'</div>';
      html+='<div class="muted">Latest '+fmt(obj.latest.value)+' @ '+eatStamp(obj.latest.ms)+'</div>';
      html+='<div class="muted">Activity '+obj.activity+' '+unit+' · '+durStr(obj.latest.ms-obj.startMs)+'</div>';
      html+='<div class="muted">Needs '+fmt(obj.dir==='down'?obj.nextDown:obj.nextUp)+' to confirm '+(obj.dir==='down'?'down':'up')+(obj.dir? ' continuation':'')+'</div>';
    }
    tip.innerHTML=html; tip.style.display='block';
    var wrap=tip.parentElement, br=wrap.getBoundingClientRect();
    var x=e.clientX-br.left+12, y=e.clientY-br.top+12;
    if(x+tip.offsetWidth>br.width)x=br.width-tip.offsetWidth-6;
    if(y+tip.offsetHeight>br.height)y=e.clientY-br.top-tip.offsetHeight-10;
    tip.style.left=Math.max(4,x)+'px'; tip.style.top=Math.max(4,y)+'px';
  }
  function hideTip(){var t=document.getElementById('flowtip');if(t)t.style.display='none';}

  // ========================= SVG RENDER (compare) =========================
  function renderCompare(){
    var d=S.data;
    if(!d||!d.ok||!d.panels){ host.innerHTML='<div class="banner warn">'+esc((d&&d.reason)||'Comparison unavailable')+'</div>'; return; }
    // common vertical scale across panels (pp)
    var vMin=Infinity,vMax=-Infinity;
    d.panels.forEach(function(p){ if(!p.flow)return; var L=layout(p.flow); if(L.vMin<vMin)vMin=L.vMin; if(L.vMax>vMax)vMax=L.vMax; });
    if(vMin===Infinity){vMin=-0.5;vMax=0.5;}
    var order={}; (d.ranking||[]).forEach(function(r){order[r.currency]=r.rank;});
    var panels=d.panels.slice().sort(function(a,b){return (order[a.currency]||99)-(order[b.currency]||99);});
    var grid=document.createElement('div');grid.className='cmpgrid';
    panels.forEach(function(p){
      var card=document.createElement('div');card.className='cmpcard';
      var pp=p.lastPp;
      var top='<div class="top"><span class="ccy">'+p.currency+'</span><span class="rk">#'+(order[p.currency]||'–')+'</span>';
      if(p.finalDir)top+='<span class="dir '+(p.finalDir==='up'?'up':'dn')+'">'+(p.finalDir==='up'?'▲ up':'▼ down')+(p.lastConfirmMs?' · '+durStr(d.asOfUtc? (Date.parse(d.asOfUtc)-p.lastConfirmMs):null):'')+'</span>';
      top+='<span class="pp '+(pp>=0?'up':'dn')+'">'+(pp==null?'—':(pp>=0?'+':'')+pp.toFixed(3)+'pp')+'</span>';
      if(p.step!=null)top+='<span class="stp" title="volatility-calibrated brick step (daily, trailing 180-day)" style="font-size:10px;color:var(--text-muted);margin-left:6px">◼ '+p.step+'pp</span>';
      if(p.bosDir&&p.bosDir===p.finalDir)top+='<span class="bos '+(p.bosDir==='up'?'up':'dn')+'" title="Break of structure in the trend direction — the latest completed H1 index close broke its prior-2 H1 range (the same H1 prior-2 rule the pair ranking and the email alert use). The index has no native candles, so H1 bars are built from the M15 basket snapshots.">H1 BoS '+(p.bosDir==='up'?'▲':'▼')+'</span>';
      if(p.improving&&p.strengthDelta!=null)top+='<span class="imp" title="Strength extending — this currency has moved +'+p.strengthDelta.toFixed(1)+' log bps further in its '+(p.finalDir==='up'?'up':'down')+'-trend over the last hour (the single-currency analogue of a pair setup improving).">↑ extending +'+p.strengthDelta.toFixed(1)+'</span>';
      top+='</div>';
      card.innerHTML=top;
      if(p.available) card.insertAdjacentHTML('beforeend', cardSpeedHtml(p.speed));
      if(p.flow&&p.available){ card.appendChild(miniSvg(p.flow,vMin,vMax)); }
      else { var nd=document.createElement('div');nd.className='coverage warn';nd.textContent=p.reason||'unavailable';card.appendChild(nd); }
      card.style.cursor='pointer';
      card.addEventListener('click',function(){ S.view='single'; S.kind='index'; S.instrument='IDX:'+p.currency; nav({view:null,instrument:'IDX:'+p.currency}); });
      grid.appendChild(card);
    });
    host.innerHTML='';
    // 0) NEW: currency direction-shift read — at the very top, independent of the pair table/gates.
    var sp=buildShiftPanel(d); if(sp) host.appendChild(sp);
    // 1) pairs ranked by colour + relative speed + 6h movement — on top
    var pr=buildPairStrength(d); if(pr) host.appendChild(pr);
    // 2) currency strength section (title + meta + coverage) — below the table
    var chead=document.createElement('div'); chead.className='cmpHead';
    chead.innerHTML='<h3 class="cmpTitle">Currency Strength · 8 Indices</h3>';
    host.appendChild(chead);
    // 3) the 8 currency cards
    host.appendChild(grid);
  }

  // Short EAT stamp for axis ticks: "DD/MM HH:MM" from the full "YYYY-MM-DD HH:MM EAT".
  function eatShort(ms){ var m=eatStamp(ms).match(/(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/); return m?(m[3]+'/'+m[2]+' '+m[4]+':'+m[5]):eatStamp(ms); }

  // Market-participation view: a 15M time series of the SUM of gap-since-setup across qualifying pairs.
  // Higher = more pairs trending apart (or wider setups) = broader participation. ?asOf replays history.
  // ---- Participation Renko (price movement, not time) ----------------------------------------
  // The participation VALUE is drawn as inverted-flow bricks: a brick appears only when participation
  // moves one step, so clock time (noise) is removed and the x-axis advances on movement alone. Reuses
  // lightweight-charts like the single Inverted Flow chart; its own instance so it never clashes.
  var PLW=null;
  function destroyPLW(){ if(PLW){try{PLW.chart.remove();}catch(e){} try{window.removeEventListener('resize',PLW.resize);}catch(e){} PLW=null;} }
  function partLegend(param){
    var leg=document.getElementById('plwlegend'); if(!leg||!PLW)return;
    var t=null,obj=null;
    if(param&&param.time!=null){ t=param.time; obj=PLW.byTime[t]; }
    if(!obj){ var keys=Object.keys(PLW.byTime); if(keys.length){ t=keys[keys.length-1]; obj=PLW.byTime[t]; } }
    if(!obj){ leg.innerHTML=''; return; }
    // List the BoS pairs contributing at the hovered (or latest) bar — buy ▸ sell with the lean arrow
    // and that pair's gap. Empty when participation is 0.
    var pairs=obj.pairs||[];
    var chips=pairs.map(function(x){
      var pq=x.p.split('_'), buy=x.u?pq[0]:pq[1], sell=x.u?pq[1]:pq[0];
      return '<span class="pchip '+(x.u?'up':'dn')+'">'+x.p.replace('_','/')+' <span class="bs">'+buy+'▸'+sell+'</span> <b>+'+Number(x.g).toFixed(1)+'</b></span>';
    }).join('');
    leg.innerHTML='<div class="plhead"><b>'+Number(obj.v).toFixed(1)+' log bps</b> participation · '
      +'<span class="mut"><b>'+(obj.count||0)+'</b> qualifying pair'+(obj.count===1?'':'s')+' · '+eatStamp(obj.ms)+'</span></div>'
      +(chips?('<div class="pchips">'+chips+'</div>'):'<div class="pchips mut">no qualifying pair at this point</div>');
  }
  // Participation drawn as a continuous LINE over time: value = Σ signed gap across the qualifying
  // BoS pairs only (no BoS → no contribution), 0 when none. Real EAT time on the x-axis (weekends dropped).
  function partChart(line){
    var box=document.getElementById('partchartbox'); if(!box)return;
    if(!window.LightweightCharts){ box.innerHTML='<div class="banner warn">Chart library unavailable.</div>'; return; }
    destroyPLW();
    var chart=LightweightCharts.createChart(box,{ width:box.clientWidth, height:box.clientHeight||440,
      layout:{background:{color:'transparent'},textColor:'#94a3b8',fontFamily:'Inter, sans-serif'},
      grid:{vertLines:{color:'rgba(42,49,72,.45)'},horzLines:{color:'rgba(42,49,72,.45)'}},
      rightPriceScale:{borderColor:'#2a3148',scaleMargins:{top:0.10,bottom:0.06}},
      timeScale:{borderColor:'#2a3148',timeVisible:true,secondsVisible:false,tickMarkFormatter:lwEatTick,rightOffset:3,minBarSpacing:2},
      localization:{timeFormatter:lwEatFull}, crosshair:{mode:0} });
    var area=chart.addAreaSeries({lineColor:'#38bdf8',topColor:'rgba(56,189,248,.26)',bottomColor:'rgba(56,189,248,.02)',lineWidth:2,priceLineVisible:false,crosshairMarkerVisible:true,baseLineVisible:false,priceFormat:{type:'price',precision:3,minMove:0.001}});
    var pts=[],byTime={},lastT=-Infinity;
    line.forEach(function(p){ var t=Math.floor(p.t/1000); if(t<=lastT)t=lastT+1; lastT=t; pts.push({time:t,value:p.v}); byTime[t]={v:p.v,count:p.count,bos:p.bos,ms:p.t,pairs:p.pairs||[]}; });
    area.setData(pts);
    var resize=function(){var b=document.getElementById('partchartbox'); if(b&&PLW&&PLW.chart)PLW.chart.applyOptions({width:b.clientWidth,height:b.clientHeight});};
    window.addEventListener('resize',resize);
    PLW={chart:chart,area:area,resize:resize,byTime:byTime};
    chart.timeScale().fitContent();
    chart.subscribeCrosshairMove(function(param){ partLegend(param); });
    partLegend(null);
  }
  function renderParticipation(){
    var d=S.data; destroyPLW(); host.innerHTML='';
    if(!d||!d.ok||!d.line){ host.innerHTML='<div class="banner warn">'+esc((d&&d.reason)||'Participation unavailable')+'</div>'; return; }
    var line=d.line, meta=d.meta||{}, cur=d.current||{sum:0,count:0,bos:0};
    var wDays=meta.windowDays||3;
    var head=document.createElement('div'); head.className='cmpHead';
    head.innerHTML='<h3 class="cmpTitle">Market Participation · Σ gap of qualifying pairs</h3>'
      +'<div class="partnow"><span class="big'+(cur.sum>0?' up':'')+'">'+(cur.sum>=0?'+':'')+Number(cur.sum||0).toFixed(1)+'&nbsp;log bps</span>'
      +'<span class="mut"> participation &nbsp;=&nbsp; Σ gap across <b>'+(cur.count||0)+'</b> qualifying pair'+((cur.count===1)?'':'s')+' (0 when none)</span></div>'
      +'<div class="cmpMeta">window <b>'+wDays+'d</b> · value = Σ gap (log bps) over opposing-currency setups with a <b>positive gap</b> that also pass the 8-Index Compare gate — a recent trend-direction <b>daily BoS</b> AND a trend-direction <b>H4 (or H4+H1) BoS</b> · <b>0 when none qualify</b> · through '+(d.asOfUtc?eatStamp(Date.parse(d.asOfUtc)):'—')+(S.asOf?' <b>(replay)</b>':' (live)')+'</div>';
    host.appendChild(head);
    var hasLine=line&&line.length;
    if(!hasLine){ var nb=document.createElement('div'); nb.className='coverage warn'; nb.textContent='No participation data in this window.'; host.appendChild(nb); }
    else {
      var wrap=document.createElement('div'); wrap.className='chartwrap';
      var box=document.createElement('div'); box.id='partchartbox'; wrap.appendChild(box);
      var leg=document.createElement('div'); leg.className='lwlegend'; leg.id='plwlegend'; wrap.appendChild(leg);
      host.appendChild(wrap);
      var cap=document.createElement('div'); cap.className='flowcap';
      cap.textContent='Participation over time = the SUM of the gap-since-setup across the opposing-currency setups with a positive gap that also pass the 8-Index Compare gate — a recent trend-direction daily BoS AND a trend-direction H4 (or H4+H1) break of structure. It is 0 when none qualify. Hover the line to list the contributing pairs at that point · drag to pan · wheel to zoom.';
      host.appendChild(cap);
      partChart(line);
    }
    // breakdown: the qualifying pairs that make up the current sum (gap-desc)
    var cons=d.contributors||[];
    var tbl=document.createElement('div'); tbl.className='pairrank';
    var h='<h3>Contributing pairs now <span class="mut" style="font-weight:400">'+cons.length+' qualifying with a positive gap</span></h3>';
    if(!cons.length){ h+='<div class="sub">No pair currently passes the daily + H4 BoS gate with a positive gap — participation is 0.</div>'; }
    else {
      var maxG=0; cons.forEach(function(c){ if(c.gap>maxG)maxG=c.gap; }); if(maxG<=0)maxG=1;
      h+='<table class="ptbl"><thead><tr><th>#</th><th>Pair</th><th>Buy</th><th>Sell</th><th class="num">Gap&nbsp;(log&nbsp;bps)</th><th style="width:40%">Share</th></tr></thead><tbody>';
      cons.forEach(function(c,i){ var bb=c.bos?(' <span class="bosbadge">'+((c.bosSources&&c.bosSources.length)?c.bosSources.join('+'):'')+' BoS</span>'):'';
        h+='<tr data-pair="'+c.pair+'"><td class="num">'+(i+1)+'</td><td class="pair">'+c.pair.replace('_','/')+bb+'</td><td class="s">'+c.strong+'</td><td class="w">'+c.weak+'</td>'
        +'<td class="num" style="color:var(--up);font-weight:700">+'+Number(c.gap).toFixed(1)+'</td>'
        +'<td><span class="bar" style="width:'+Math.max(4,Math.round(c.gap/maxG*100))+'%;background:var(--up)"></span></td></tr>'; });
      h+='</tbody></table>';
    }
    tbl.innerHTML=h; host.appendChild(tbl);
    tbl.querySelectorAll('tr[data-pair]').forEach(function(tr){tr.addEventListener('click',function(){var p=tr.getAttribute('data-pair');S.view='single';S.kind='pair';S.instrument=p;nav({view:null,instrument:p,resolution:S.resolution});});});
  }

  // PAIR PERFORMANCE view: pairs that qualified for the alert, tracked from the first trigger in the
  // current lean episode until the direction flips. Performance = the pair's own price move in the trade
  // direction since the trigger (pips + %). Calculation-based; the date selector replays the past.
  function renderPerformance(){
    var d=S.data||{}; host.innerHTML='';
    if(d.available===false){ var nb=document.createElement('div'); nb.className='coverage warn'; nb.textContent='Performance data unavailable: '+(d.reason||'no data'); host.appendChild(nb); return; }
    var rows=d.rows||[];
    var WH=(d.meta&&d.meta.rankWindowHours)||24;   // recent move horizon (hours), from the API
    var RW=(d.meta&&d.meta.renkoWindowHours)||48;  // Renko ranking window (hours)
    var RM=(d.meta&&d.meta.renkoStepMult)||3;      // Renko step multiple
    var MB=(d.meta&&d.meta.m15BosBars)||24;        // 15M BoS lookback (candles) — informational badge only
    var HB=(d.meta&&d.meta.h1BosBars)||6;          // H1 BoS lookback (candles) — informational badge only
    var head=document.createElement('div'); head.className='cmpHead';
    head.innerHTML='<h3 class="cmpTitle">Pair Performance · tracked alert setups</h3>'
      +'<div class="cmpMeta">each pair that qualified for the alert, from its <b>first trigger</b> until the <b>direction flips</b> · move = the pair’s own price in the trade direction since the trigger · through '+(d.asOfUtc?eatStamp(Date.parse(d.asOfUtc)):'—')+(S.asOf?' <b>(replay)</b>':' (live)')+'</div>';
    host.appendChild(head);
    var wrap=document.createElement('div'); wrap.className='pairrank';
    if(!rows.length){ var hid=(d.meta&&d.meta.hiddenAdverse)||0; var msg=hid>0?('All '+hid+' tracked pair'+(hid===1?' is':'s are')+' currently below the trigger (negative pips) and hidden — they’ll reappear here when they turn positive.'):'No pair is currently being tracked — none has qualified for the alert in its current direction, or every qualifying setup’s direction has since flipped.'; wrap.innerHTML='<h3>Tracked pairs</h3><div class="sub">'+msg+'</div>'; host.appendChild(wrap); return; }
    var maxQ=0, nH4=0; rows.forEach(function(r){ var a=Math.abs(r.h4Struct!=null?r.h4Struct:0); if(a>maxQ)maxQ=a; if(r.h4NowAligned)nH4++; }); if(maxQ<=0)maxQ=1;
    var H4N=(d.meta&&d.meta.h4StructCandles)||5;
    // status → badge label + css class (strong/slowing/negative/positive)
    function statusBadge(s){
      if(s==='strong')   return '<span class="pstat strong" title="Profitable and not decelerating">⚡ Strong</span>';
      if(s==='slowing')  return '<span class="pstat slowing" title="Still profitable but velocity is declining">↘ Slowing</span>';
      if(s==='negative') return '<span class="pstat negative" title="Price is moving against the trade direction">✕ Against</span>';
      return '<span class="pstat positive" title="Profitable; acceleration not available from the loaded history">• Positive</span>';
    }
    var h='<h3>Tracked pairs</h3>';
    h+='<table class="ptbl"><thead><tr><th>#</th><th>Pair</th>'
      +'<th title="Buy currency (green)">Buy&nbsp;▲</th><th title="Sell currency (red)">Sell&nbsp;▼</th>'
      +'<th title="When the pair first met the full alert gate in the current direction (EAT), and weekend-excluded elapsed time since">Triggered · elapsed</th>'
      +'<th class="num" title="Move in the trade direction SINCE THE TRIGGER (the full trade so far; percent) — green favourable, red adverse">Move&nbsp;%</th>'
      +'<th class="num" title="Favourable PIPS moved SINCE THE TRIGGER (the full trade so far), signed by the trade direction — green favourable, red adverse">Pips</th>'
      +'<th class="num" title="MAX favourable pips reached since the trigger (the peak of the move). ⤒ = currently at a NEW maximum; ↓ −N = pulled back N pips from the peak (pips decreasing).">Max</th>'
      +'<th class="num" title="PRIMARY RANK — H4 candle-structure score over the completed 4-hour candles SINCE THE TRIGGER (−1…+1; the count differs per pair by how long the setup has been live). Rewards candles that CLOSE in the trade direction with large bodies and wicks that reject the counter-trend side; penalises opposite candles. Newer and bigger candles weigh more. The dots show each candle (oldest→newest): filled = closed in the trade direction, hollow = against.">H4 Struct</th>'
      +'<th class="num" title="Renko brick size for this pair = '+RM+'× its mean per-bar % move over the last '+RW+'h. Calibrated per pair so one brick is a comparable real move for every pair.">Step</th>'
      +'<th class="num" title="Renko bricks over the last '+RW+'h: in-trend (with the trade) vs counter-trend (against). Each brick is one Step-sized move; counter-bricks mark pullbacks.">Bricks&nbsp;(in/vs)</th>'
      +'<th class="num" title="TIE-BREAKER — Net bricks = in-trend − counter-trend Renko bricks over the last '+RW+'h. Noise-filtered directional progress; breaks ties on equal H4 structure.">Net</th>'
      +'<th class="num" title="Current in-trend run = consecutive in-trend bricks right now (0 if the latest brick is a counter-brick, i.e. the pair is pulling back this moment).">Run</th>'
      +'<th title="Strong = moving favourably over the recent window and not decelerating · Slowing = favourable but decelerating · Against = moving against the trade">Status</th>'
      +'<th class="num" title="Signed relative-strength gap since the setup began (log basis points)">Gap</th>'
      +'<th style="width:14%" title="Net-brick magnitude">&nbsp;</th></tr></thead><tbody>';
    rows.forEach(function(r,i){
      var disp=r.pair.replace('_','/');
      var ls=' <span class="lstag '+(r.leanUp?'up':'dn')+'">'+(r.leanUp?'LONG':'SHORT')+'</span>';
      var h4b=r.h4NowAligned?(' <span class="h4now '+(r.leanUp?'up':'dn')+'">H4 BoS '+(r.leanUp?'▲':'▼')+'</span>'):'';
      // no H4 BoS now, but the last closed candle closed in the trend direction — early in-trend momentum
      var closeIn=(!r.h4NowAligned && r.lastCloseInTrend===true);
      var ctag=closeIn?(' <span class="closetag" title="No H4 break-of-structure yet, but the last completed candle closed in the trade direction (early in-trend momentum)">'+(r.leanUp?'▲':'▼')+' last close</span>'):'';
      // INFORMATIONAL 15-minute BoS = the latest completed M15 candle closed beyond the prior MB-candle
      // high/low — shown ONLY when it agrees with the trade direction. Badge only, NOT a gate.
      var m15b=(r.m15Bos && r.m15BosAligned)?(' <span class="m15tag '+(r.leanUp?'up':'dn')+'" title="Information only — NOT a gate. The latest completed 15-minute candle closed '+(r.leanUp?'above the HIGH':'below the LOW')+' of the previous '+MB+' M15 candles (in the trade direction).">15M BoS '+(r.leanUp?'▲':'▼')+'</span>'):'';
      // INFORMATIONAL H1 BoS = the latest completed H1 candle closed beyond the prior HB-candle high/low —
      // shown ONLY when it agrees with the trade direction. Badge only, NOT a gate.
      var h1b=(r.h1Bos && r.h1BosAligned)?(' <span class="h1tag '+(r.leanUp?'up':'dn')+'" title="Information only — NOT a gate. The latest completed 1-hour candle closed '+(r.leanUp?'above the HIGH':'below the LOW')+' of the previous '+HB+' H1 candles (in the trade direction).">H1 BoS '+(r.leanUp?'▲':'▼')+'</span>'):'';
      // BoS confluence tier (H4-anchored): best = H4+H1+15M (gold, the best), good = H4 + one of (H1|15M)
      // (green), medium = any other combo with ≥1 aligned BoS (blue). Row is tinted + left-barred to match.
      var tier=r.tier||(function(){var a=!!r.h4NowAligned,b=!!(r.h1Bos&&r.h1BosAligned),c=!!(r.m15Bos&&r.m15BosAligned);return (a&&b&&c)?'best':(a&&(b||c))?'good':(a||b||c)?'medium':null;})();
      var tchip=tier?(' <span class="tier t'+tier+'" title="BoS confluence — '+(tier==='best'?'H4 + H1 + 15M (all three): the best':tier==='good'?'H4 + one of H1/15M: good':'single or non-H4 break: medium')+'">'+(tier==='best'?'🥇 BEST':tier==='good'?'GOOD':'MED')+'</span>'):'';
      // Row highlight: tier (BoS confluence) only. The "last close" state keeps its badge (ctag) but gets
      // NO row highlight.
      var rowCls=tier?('tier'+tier):'';
      var pos=(r.favPct||0)>=0, col=pos?'var(--up)':'var(--dn)';
      var pips=(((r.favPips||0)>=0)?'+':'')+Number(r.favPips||0).toFixed(1)+' pips';
      var pipsTxt=(((r.favPips||0)>=0)?'+':'')+Number(r.favPips||0).toFixed(1);
      var pct=(pos?'+':'')+Number(r.favPct||0).toFixed(3)+'%';
      // max favourable pips reached (MFE) + whether at a new max or decreasing from it
      var maxTxt, maxCol, maxTip;
      if(r.maxFavPips==null){ maxTxt='—'; maxCol='var(--muted)'; maxTip=''; }
      else if(r.atMax){ maxTxt=((r.maxFavPips>=0?'+':'')+Number(r.maxFavPips).toFixed(1))+' <span style="font-weight:800">⤒</span>'; maxCol='var(--up)'; maxTip='at a new maximum'; }
      else { maxTxt=((r.maxFavPips>=0?'+':'')+Number(r.maxFavPips).toFixed(1))+' <span style="font-size:10px">↓'+Number(r.pipsFromMax||0).toFixed(1)+'</span>'; maxCol='var(--dn)'; maxTip='down '+Number(r.pipsFromMax||0).toFixed(1)+' pips from the peak (decreasing)'; }
      var trTs=r.triggerUtc?eatStamp(Date.parse(r.triggerUtc)):'—';
      var durAgo=r.durationMs!=null?(durStr(r.durationMs)+' elapsed'):'';
      // RENKO — step %, in/counter bricks, net (primary, bold), current run
      var step=(r.renkoStepPct==null)?'—':(Number(r.renkoStepPct).toFixed(2)+'%');
      var bricks=(r.renkoUp==null)?'<span title="price path too short for a Renko build">—</span>':('<span style="color:var(--up)">'+r.renkoUp+'</span>/<span style="color:var(--dn)">'+r.renkoDn+'</span>');
      var nbCol=(r.netBricks==null)?'var(--muted)':(r.netBricks>=0?'var(--up)':'var(--dn)');
      var nb=(r.netBricks==null)?'<span title="no Renko score">—</span>':((r.netBricks>=0?'+':'−')+Math.abs(r.netBricks));
      var run=(r.curRun==null||r.curRun===0)?'<span class="mut" title="latest brick is a counter-brick — pulling back right now">0</span>':(''+r.curRun);
      // H4 STRUCTURE (primary rank) — score + a per-candle dot glyph (oldest→newest; filled = closed in-trend)
      var h4s=(r.h4Struct==null)?null:Number(r.h4Struct);
      var h4Txt,h4Col,h4Glyph='';
      if(h4s==null){ h4Txt='—'; h4Col='var(--muted)'; }
      else{
        h4Txt=(h4s>=0?'+':'')+h4s.toFixed(2);
        h4Col=h4s>=0?'var(--up)':'var(--dn)';
        // Compact per-candle sparkline (since the trigger, oldest→newest): one thin bar per H4 candle —
        // tall + solid = closed in the trade direction, short + faded = against. Far denser than ●/○ dots
        // when a setup has run for many candles. Cap the count so a very old trigger can't stretch the row.
        var per=(r.h4StructPer||[]), MAXD=60, shown=(per.length>MAXD)?per.slice(-MAXD):per;
        var more=(per.length>MAXD)?('<span class="mut" style="font-size:9px;margin-right:2px" title="'+(per.length-MAXD)+' older candles not shown">+'+(per.length-MAXD)+'</span>'):'';
        h4Glyph=more+shown.map(function(cdl){ return '<i style="display:inline-block;width:2px;height:'+(cdl.aligned?9:5)+'px;vertical-align:middle;margin-right:1px;background:'+(cdl.aligned?'var(--up)':'var(--dn)')+';opacity:'+(cdl.aligned?1:0.6)+'"></i>'; }).join('');
      }
      var h4Tip=(h4s==null)?'not enough completed H4 candles since the trigger yet':('structure score '+h4Txt+' · '+(r.h4StructAligned||0)+'/'+(r.h4StructCandles||0)+' H4 candles since the trigger closed in the trade direction');
      var barw=Math.max(3,Math.round(Math.abs(h4s||0)/maxQ*100));
      var barCol=(h4s==null||h4s<0)?'var(--dn)':'var(--up)';
      h+='<tr data-pair="'+r.pair+'"'+(rowCls?(' class="'+rowCls+'"'):'')+'><td class="num">'+(i+1)+'</td>'
        +'<td class="pair">'+disp+ls+tchip+h4b+ctag+h1b+m15b+'</td>'
        +'<td class="s">'+r.strong+' ▲</td><td class="w">'+r.weak+' ▼</td>'
        +'<td class="s" title="'+durAgo+' since trigger (weekends excluded)">'+trTs+' <span class="age">· '+durAgo+'</span></td>'
        +'<td class="num" style="color:'+col+'" title="'+pips+' since trigger">'+pct+'</td>'
        +'<td class="num" style="color:'+col+'" title="favourable pips since trigger">'+pipsTxt+'</td>'
        +'<td class="num" style="color:'+maxCol+'" title="'+maxTip+'">'+maxTxt+'</td>'
        +'<td class="num" style="color:'+h4Col+';font-weight:800" title="'+h4Tip+'">'+h4Txt+' <span style="margin-left:4px;white-space:nowrap" title="each bar = one H4 candle since the trigger (oldest→newest); tall = closed in the trade direction, short = against">'+h4Glyph+'</span></td>'
        +'<td class="num mut">'+step+'</td>'
        +'<td class="num">'+bricks+'</td>'
        +'<td class="num" style="color:'+nbCol+';font-weight:800">'+nb+'</td>'
        +'<td class="num">'+run+'</td>'
        +'<td>'+statusBadge(r.status)+'</td>'
        +'<td class="num">'+((r.gap>=0?'+':'')+Number(r.gap||0).toFixed(1))+'</td>'
        +'<td><span class="bar" style="width:'+barw+'%;background:'+barCol+'"></span></td></tr>';
    });
    h+='</tbody></table>';
    wrap.innerHTML=h; host.appendChild(wrap);
    wrap.querySelectorAll('tr[data-pair]').forEach(function(tr){tr.addEventListener('click',function(){var p=tr.getAttribute('data-pair');S.view='single';S.kind='pair';S.instrument=p;nav({view:null,instrument:p,resolution:S.resolution});});});
  }

  // Render the pair ranking the server computed (research/flow/ranking.js rankedSetups): pairs with an
  // ACTIVE opposing-currency setup (two currencies' current Renko bricks point opposite ways — green =
  // buy, red = sell), ranked by the SIGNED GAP since each setup began. Rows already arrive gap-sorted.
  // ---- confirmation-speed formatting (research overlay; UNVALIDATED) ----
  // Relative speed → "2.4×"; its class buckets fast / mid / slow for colour. Absolute speed → "0.30 pp/h".
  function fmtRel(x){ return (x==null||!isFinite(x))?'—':((x>=10?Math.round(x):x.toFixed(x<1?2:1))+'×'); }
  function fmtAbs(x){ return (x==null||!isFinite(x))?'—':(x.toFixed(x<1?3:2)+' pp/h'); }
  function relCls(x){ return (x==null||!isFinite(x))?'na':(x>=1.5?'fast':(x<0.75?'slow':'mid')); }
  // Why a currency's speed is unavailable for ranking (shown in the cell tooltip + the unranked note).
  function speedReason(sv){
    if(!sv||!sv.available) return 'no opposing-colour confirmation to measure';
    if(sv.reason==='insufficient-history') return 'insufficient speed history ('+(sv.baselineCount||0)+' of 5+ comparable events)';
    if(sv.reason==='closure-span') return 'latest confirmation spans a market closure / data gap';
    if(sv.reason==='opening'||sv.reason==='no-confirmation') return 'no prior confirmation to measure speed';
    if(sv.reason==='zero-duration') return 'zero / invalid duration';
    return sv.reason||'';
  }
  // A full speed tooltip for a currency leg or a card.
  function speedTip(sv){
    if(!sv||!sv.available) return speedReason(sv);
    var crossedIn=(sv.spanClosure&&sv.activeDurationMs!=null)?(durStr(sv.activeDurationMs)+' of trading time ('+durStr(sv.durationMs)+' wall-clock incl. a market closure)'):durStr(sv.durationMs);
    var t='Effective speed '+fmtAbs(sv.effectiveSpeedPpPerHour)+' = '+fmtRel(sv.effectiveRelative)+' of typical (the confirmed speed, slowed as the forming brick ages). '
      +'Latest: '+(sv.kind||'event')+' crossed its threshold in '+crossedIn+' at '+(sv.speedPpPerHour!=null?sv.speedPpPerHour.toFixed(3):'—')+' pp/h (confirmed '+fmtRel(sv.confirmedRelative)+' of typical). '
      +'Baseline = median of '+(sv.baselineCount||0)+' prior '+(sv.kind||'')+'s. Confirmed '+durStr(sv.ageMs)+' ago.';
    if(sv.spanClosure) t+=' ⚑ weekend/closure-adjusted: the single longest market-closure gap is stripped so the speed reflects trading time, not the hours the market was shut.';
    if(sv.insufficientHistory) t+=' ⚑ fewer than 5 comparable prior events.';
    return t;
  }
  // A pair-table speed cell for one leg: its effective RELATIVE speed (×typical), or "—" with the reason.
  function spdCell(sv){
    var val=sv&&sv.effectiveRelative;
    if(!sv||!sv.rankable||val==null||!isFinite(val)) return '<td class="num spd na" title="'+esc(speedReason(sv))+'">—</td>';
    var adj=sv.spanClosure?'<sup class="adjm" title="weekend/closure-adjusted — ranked on trading time">⚑</sup>':'';
    return '<td class="num spd '+relCls(val)+'" title="'+esc(speedTip(sv))+'">'+fmtRel(val)+adj+'</td>';
  }
  // BoS timeframes in the lean direction (H4 required; H1 only rides along). Mirrors ranking.bosSources.
  function bosSrcs(r){
    var leanDir=r.leanUp?'up':'down', b=r.bos, srcs=[];
    if(b){ if(typeof b==='string'){ if(b===leanDir)srcs.push('BoS'); } else if(('h1' in b)||('h4' in b)){ if(b.h4===leanDir){ srcs.push('H4'); if(b.h1===leanDir)srcs.push('H1'); } } else if(b[leanDir])srcs.push('BoS'); }
    return srcs;
  }
  // Per-currency speed block for a Compare card: a capped speed bar (same encoding on all 8 cards) +
  // latest duration, confirmed & effective relative speed, time since confirmation, data-quality flag.
  var SPEED_BAR_CAP=3;   // bar fills at ≥3× typical (disclosed); keeps one slow/fast scale across cards
  function cardSpeedHtml(sv){
    if(!sv||!sv.available) return '<div class="sspeed na"><span class="sqwarn" title="'+esc(speedReason(sv))+'">confirmation speed n/a</span></div>';
    var eff=sv.effectiveRelative, conf=sv.confirmedRelative;
    var barw=(eff==null||!isFinite(eff))?0:Math.max(2,Math.min(100,Math.round(eff/SPEED_BAR_CAP*100)));
    var warn='';
    if(sv.spanClosure) warn='<span class="sqwarn" title="latest confirmation spans a market closure (weekend / data gap) — ranked on closure-adjusted trading time, not the hours the market was shut">⚑ adj</span>';
    else if(sv.insufficientHistory) warn='<span class="sqwarn" title="fewer than 5 comparable prior events — excluded from speed ranking">⚑ thin</span>';
    return '<div class="sspeed" title="'+esc(speedTip(sv))+'. Bar = effective relative speed, capped at '+SPEED_BAR_CAP+'× typical.">'
      +'<div class="sbar"><span class="sfill '+relCls(eff)+'" style="width:'+barw+'%"></span></div>'
      +'<div class="sstats"><span class="sstat"><i>dur</i>'+durStr(sv.durationMs)+'</span>'
      +'<span class="sstat"><i>conf</i>'+fmtRel(conf)+'</span>'
      +'<span class="sstat"><i>eff</i><b class="'+relCls(eff)+'">'+fmtRel(eff)+'</b></span>'
      +'<span class="sstat"><i>since</i>'+durStr(sv.ageMs)+'</span>'+warn+'</div></div>';
  }

  // NEW — Currency Direction-Shift panel (top of the compare page). Lists currencies whose last three
  // confirmed Renko bricks show a TURN: down,up,up = a fresh shift UP (two greens after a red); up,down,down
  // = a fresh shift DOWN (two reds after a green). Standalone read of each index's brick colour sequence —
  // it does not depend on the pair table, the daily/H4 BoS gates, speed, or the ranking. d.directionShifts
  // is [{ currency, dir, lastPp, step, lastConfirmMs }], already ordered (shift-up first, then shift-down).
  function buildShiftPanel(d){
    var shifts=(d&&d.directionShifts)||[];
    var wrap=document.createElement('div'); wrap.className='pairrank shiftpanel';
    var h='<h3>Currency Direction Shift</h3>';
    if(!shifts.length){
      h+='<div class="sub">No currency has a fresh direction shift right now.</div>';
      wrap.innerHTML=h; return wrap;
    }
    var chips='<div class="shiftchips">';
    shifts.forEach(function(s){
      var up=s.dir==='up';
      var pp=(s.lastPp==null)?'':(' <span class="mut">'+(s.lastPp>=0?'+':'')+Number(s.lastPp).toFixed(3)+'pp</span>');
      var age=(s.lastConfirmMs&&d.asOfUtc)?(' <span class="age">'+durStr(Date.parse(d.asOfUtc)-s.lastConfirmMs)+'</span>'):'';
      chips+='<span class="shiftchip '+(up?'up':'dn')+'" title="'+s.currency+' — last three confirmed Renko bricks '+(up?'down → up → up (shift UP)':'up → down → down (shift DOWN)')+'. Standalone brick read; not a pair/BoS signal.">'
        +'<b>'+s.currency+'</b> '+(up?'▲ shift up':'▼ shift down')+pp+age+'</span>';
    });
    chips+='</div>';
    h+=chips;
    wrap.innerHTML=h;
    // click a chip → open that currency's single index chart
    wrap.querySelectorAll('.shiftchip').forEach(function(ch){ ch.style.cursor='pointer'; ch.addEventListener('click',function(){ var c=ch.querySelector('b').textContent; S.view='single'; S.kind='index'; S.instrument='IDX:'+c; nav({view:null,instrument:'IDX:'+c}); }); });
    return wrap;
  }

  // Render the opposing-currency pair ranking — ordered by RELATIVE confirmation speed (the single
  // system): the slower leg's effective relative speed (its latest confirmed brick speed ÷ that
  // currency's own median comparable-event speed, slowed as the forming brick ages). "Which pair's legs
  // are moving unusually fast for themselves." The signed gap + its momentum stay as context columns.
  // d.pairSpeed carries the gap rows augmented with each leg's speed + the pair relative score, pre-split
  // into the speed-ranked group (pre-sorted: rankedRel) and the unranked group (a leg without a speed).
  function buildPairStrength(d){
    d = d || {};
    // Currency DIRECTION-SHIFT highlight: a map currency -> 'up'|'down' for currencies whose last 3 confirmed
    // index Renko bricks just turned (agreeing with pp). A pair with one or both legs in this set is flagged.
    var shiftMap={}; ((d&&d.directionShifts)||[]).forEach(function(s){ if(s&&(s.dir==='up'||s.dir==='down')) shiftMap[s.currency]=s.dir; });
    var ps = d.pairSpeed || null;
    var allRows = (ps && ps.rows) ? ps.rows : (d.pairRows || []);   // gap-sorted, speed-augmented
    var asOfMs = d.asOfUtc ? Date.parse(d.asOfUtc) : NaN;
    var nTotal=(PAIRS&&PAIRS.length)||28, nNoSetup=nTotal-allRows.length;
    var bosOnly = !!S.bosOnly;
    var passBos=function(r){ return !bosOnly || bosSrcs(r).length>0; };

    // Ranked = both legs have a valid relative speed (pre-sorted rankedRel); unranked = a leg without one.
    var nBosHidden=0;
    var ranked=(ps?ps.rankedRel:allRows.filter(function(r){return r.speedRankable;})).filter(passBos);
    var unranked=(ps?ps.unranked:allRows.filter(function(r){return !r.speedRankable;})).filter(passBos);
    if(bosOnly){ nBosHidden=(allRows.length)-(ranked.length+unranked.length); }
    // bar + ordering reflect the composite 12h M15 score: movement × buyer/seller × structure × smoothness
    // (computed server-side; rows arrive already sorted by it). Fall back to 0 when it cannot be computed.
    var scoreOf=function(r){ return (r.flowScore!=null?r.flowScore:0)||0; };
    var maxBar=1;
    ranked.forEach(function(r){ var v=scoreOf(r); if(v>maxBar)maxBar=v; });

    var wrap=document.createElement('div');wrap.className='pairrank';
    // header: title + H1-BoS filter (ordered by the 12h movement/buyer-seller/structure/smoothness score)
    var h='<h3>Pairs ranked by 12h structure · smoothness · movement · leg direction'
      +'<label class="flt" title="Show only setups with an H4 (or H4+H1) break of structure in the lean direction"><input type="checkbox" id="bosOnlyChk"'+(bosOnly?' checked':'')+'> H4 BoS only</label>'
      +'</h3>';
    // notes
    var notes=[];
    if(bosOnly&&nBosHidden>0) notes.push('<b class="hid">'+nBosHidden+' setup'+(nBosHidden===1?'':'s')+' without an H4 BoS hidden</b> by the filter.');
    var nEntryHidden=(ps&&ps.entryHidden)||0;
    if(nEntryHidden>0) notes.push('<b class="hid">'+nEntryHidden+' setup'+(nEntryHidden===1?'':'s')+' waiting for entry-Renko alignment hidden</b> (the small M5 entry brick is not yet in the trade direction).');
    if(notes.length) h+='<div class="sub">'+notes.join('<br>')+'</div>';

    // Momentum-window label: the gap Δ window is clamped to the setup start, so a setup younger than one
    // hour has a SHORTER window than "1h". Report the honest span per row.
    var IMPROVE_WIN_MS=3600000;
    var momWinMs=function(r){ if(!isFinite(asOfMs)||r.setupStartMs==null) return IMPROVE_WIN_MS; return Math.min(IMPROVE_WIN_MS, Math.max(0, asOfMs-r.setupStartMs)); };
    var momWinStr=function(ms){ return (ms>=IMPROVE_WIN_MS-1000)?'1h':durStr(ms); };

    // table
    var cols='<thead><tr><th>#</th><th>Pair</th>'
      +'<th title="Buy currency — its index Renko brick is green (up)">Buy&nbsp;▲</th>'
      +'<th title="Sell currency — its index Renko brick is red (down)">Sell&nbsp;▼</th>'
      +'<th class="num" title="Buy leg: effective RELATIVE confirmation speed = its latest confirmed brick speed ÷ its own median comparable-event speed, slowed as the forming brick ages. Hover a value for the breakdown.">Buy&nbsp;spd</th>'
      +'<th class="num" title="Sell leg: effective relative confirmation speed (as the buy leg).">Sell&nbsp;spd</th>'
      +'<th class="num" title="Pair speed score = the slower supporting leg\'s effective relative speed (min of the two), so one fast currency cannot mask a measurably-slow opposite leg. If one leg\'s brick has not confirmed yet (no speed), the pair is ranked by the leg that has one. The speed pillar of the combined ranking.">Rel&nbsp;spd</th>'
      +'<th class="num" title="Rank score = structure × smoothness × movement × leg-direction over the last 12h of M15 — the value the list is sorted by. Structure = ½ range-position (closing at the trend extreme) + ½ trend fit (R²); smoothness = |net| ÷ total path; movement = favourable net % move; leg-direction = both/one/neither currency trending the right way. Hover a value for the breakdown.">Rank&nbsp;score</th>'
      +'<th class="num" title="Signed gap since the setup began: 10000·[ln(bought now / bought at setup start) − ln(sold now / sold at setup start)] log basis points. Baseline-invariant. Context only.">Gap&nbsp;(log&nbsp;bps)</th>'
      +'<th class="num" title="Change in the gap over the trailing hour — improving (▲) or deteriorating (▼), log bps. For a setup younger than 1h the window is clamped to the setup start, so the per-row label shows the true span.">Δ&nbsp;since&nbsp;setup</th>'
      +'<th style="width:16%" title="Rank score (bar) = structure × smoothness × movement × leg-direction over the last 12h of M15. Structure = ½ range-position (closing at the trend extreme) + ½ trend fit (R² of a one-way move); smoothness = |net| ÷ total path (1 = clean run); movement = favourable net % move; leg-direction = both/one/neither currency trending the right way (direction only, not size). Structure &amp; smoothness lead; a flat leg dampens but does not dominate.">&nbsp;</th></tr></thead>';
    h+='<table class="ptbl">'+cols+'<tbody>';
    var rowHtml=function(r,i){
      var gpos=r.gap>=0, gcol=gpos?'var(--up)':'var(--dn)', gstr=(gpos?'+':'')+Number(r.gap).toFixed(1);
      var srcs=bosSrcs(r);
      var bosBadge=srcs.length?(' <span class="bos '+(r.leanUp?'up':'dn')+'" title="Break of structure in the lean direction ('+srcs.join(' + ')+'). H4 is required; H1 only rides along with H4 — never H1 alone.">'+srcs.join('+')+' BoS '+(r.leanUp?'▲':'▼')+'</span>'):'';
      // Small per-pair ENTRY Renko: latest confirmed M5 brick, aligned with the lean (it's a gate, so shown
      // rows are always aligned). Step shown in pips for context.
      var entPips=(r.entryStep!=null&&r.entryStep>0)?(r.entryStep/pipOf(r.pair)).toFixed(1):null;
      var entTag=r.entryDir?(' <span class="ent '+(r.leanUp?'up':'dn')+'" title="Small M5 entry Renko aligned with the trade direction — its latest confirmed brick is '+(r.entryDir==='up'?'green (up)':'red (down)')+(entPips?('; per-pair step '+entPips+' pip (90-day ÷3)'):'')+'. Entry timing only.">Entry '+(r.leanUp?'▲':'▼')+'</span>'):'';
      // Badge only (no gate). Shown ONLY when the break is ALIGNED with the pair's trend (lean): a LONG
      // (leanUp) shows the up break, a SHORT shows the down break — a counter-trend break is hidden.
      // TODAY's forming daily candle vs the PREVIOUS weekday's high/low on an H1 close.
      var hb=r.h1DayBreak, hbBadge='';
      if(hb&&hb.up&&r.leanUp) hbBadge+=' <span class="bos up" title="Today’s candle broke the PREVIOUS weekday HIGH on an H1 close ('+Number(hb.upClose).toFixed(5)+' &gt; prev-day high '+Number(hb.prevHigh).toFixed(5)+').">H1 &gt; PDH ▲</span>';
      if(hb&&hb.down&&!r.leanUp) hbBadge+=' <span class="bos dn" title="Today’s candle broke the PREVIOUS weekday LOW on an H1 close ('+Number(hb.downClose).toFixed(5)+' &lt; prev-day low '+Number(hb.prevLow).toFixed(5)+').">H1 &lt; PDL ▼</span>';
      // THIS week vs the PREVIOUS week's high/low on an H4 close (PWH/PWL), same trend-alignment rule.
      var wk=r.weekBreak, wkBadge='';
      if(wk&&wk.up&&r.leanUp) wkBadge+=' <span class="bos up" title="This week broke the PREVIOUS week HIGH on an H4 close ('+Number(wk.upClose).toFixed(5)+' &gt; prev-week high '+Number(wk.prevHigh).toFixed(5)+').">H4 &gt; PWH ▲</span>';
      if(wk&&wk.down&&!r.leanUp) wkBadge+=' <span class="bos dn" title="This week broke the PREVIOUS week LOW on an H4 close ('+Number(wk.downClose).toFixed(5)+' &lt; prev-week low '+Number(wk.prevLow).toFixed(5)+').">H4 &lt; PWL ▼</span>';
      var d2=(r.gapDelta==null)?null:Number(r.gapDelta);
      var win=momWinMs(r), winS=momWinStr(win), young=(win<IMPROVE_WIN_MS-1000);
      var improving=(d2!=null&&d2>=IMPROVE_MIN);
      var impBadge=improving?(' <span class="imp" title="Improving — the gap has widened by '+d2.toFixed(1)+' log bps over the last '+winS+'.">↑ improving +'+d2.toFixed(1)+'</span>'):'';
      var momCls=(d2==null)?'flat':(d2>0?'up':(d2<0?'dn':'flat'));
      var momStr=(d2==null)?'—':((d2>0?'▲ +':(d2<0?'▼ ':'~ '))+d2.toFixed(1)+(young?(' <span class="age">· '+winS+'</span>'):''));
      var momTip=(d2==null)?'no momentum yet':('gap change over the last '+winS+(young?' (setup is only '+winS+' old — window clamped to its start)':''));
      var ls=r.leanUp?'LONG':'SHORT';
      var lsTag=' <span class="lstag '+(r.leanUp?'up':'dn')+'" title="'+(r.leanUp?'Buy the base (green), sell the quote (red)':'Sell the base (red), buy the quote (green)')+'">'+ls+'</span>';
      // ⭐ ALIGNED: both currencies agree in direction AND evolution sign — buy (green) up with a POSITIVE pp,
      // sell (red) down with a NEGATIVE pp. (A currency can trend up yet sit below baseline, pp<0 — not aligned.)
      var ppStr=function(v){return v==null?'?':(v>=0?'+':'')+v.toFixed(3)+'pp';};
      var starTag=r.aligned?('<span class="algn" title="Aligned — both legs agree in direction and evolution: '+r.strong+' up ('+ppStr(r.buyPp)+') and '+r.weak+' down ('+ppStr(r.sellPp)+').">⭐</span> '):'';
      // ⇄ DIRECTION SHIFT: one or both of this pair's currencies just had a direction shift (last 3 confirmed
      // index Renko bricks turned, agreeing with pp). Highlight the row + a pill per shifted leg. Display only.
      var shiftLegs=r.pair.split('_').filter(function(c){return shiftMap[c];});
      var hasShift=shiftLegs.length>0;
      var shiftBadge=hasShift?(' '+shiftLegs.map(function(c){return '<span class="shiftb '+(shiftMap[c]==='up'?'up':'dn')+'" title="Currency direction shift — '+c+'’s last 3 confirmed index Renko bricks turned '+(shiftMap[c]==='up'?'up (down → up → up)':'down (up → down → down)')+', agreeing with its pp.">⇄ '+c+' '+(shiftMap[c]==='up'?'▲':'▼')+'</span>';}).join('')):'';
      var bage=(r.buySpeed&&r.buySpeed.ageMs!=null)?('<span class="age">'+durStr(r.buySpeed.ageMs)+'</span>'):'';
      var sage=(r.sellSpeed&&r.sellSpeed.ageMs!=null)?('<span class="age">'+durStr(r.sellSpeed.ageMs)+'</span>'):'';
      var sVal=r.pairSpeedScore;
      var score=(sVal!=null)?('<td class="num spd '+relCls(sVal)+'" style="font-weight:800" title="Slower-leg effective relative speed (min of the two); if one leg\'s brick has not confirmed yet, this is the measured leg alone.">'+fmtRel(sVal)+'</td>'):'<td class="num spd na" title="neither leg has a complete speed measurement yet">—</td>';
      var barv=Math.max(4,Math.round(scoreOf(r)/maxBar*100));
      var fp=r.flowParts, barTip;
      if(fp){ barTip='12h score '+(r.flowScore||0).toExponential(2)+' = structure '+Math.round(fp.structure*100)+'% (range '+Math.round(fp.rangePos*100)+'% · fit '+Math.round(fp.trendFit*100)+'%) × smooth '+Math.round(fp.smooth*100)+'% × move '+fp.movement.toFixed(2)+'% × legs '+(fp.legDir===1?'both':(fp.legDir===0.5?'one':'none')); }
      else { barTip='no 12h M15 score (too little recent data)'; }
      // Rank-score column (replaces the old 6h-move column): the composite value the list is sorted by.
      var fs=r.flowScore;
      var fsStr=(fs==null)?'—':(fs===0?'0':Number(fs).toPrecision(2));
      var rankCell='<td class="num" style="font-weight:800" title="'+esc(barTip)+'">'+fsStr+'</td>';
      return '<tr data-pair="'+r.pair+'"'+(hasShift?' class="shiftrow"':'')+'><td class="num">'+(i+1)+'</td>'
        +'<td class="pair">'+starTag+r.pair.replace('_','/')+lsTag+bosBadge+entTag+hbBadge+wkBadge+impBadge+shiftBadge+'</td>'
        +'<td class="s" title="latest brick confirmed '+durStr(r.buySpeed&&r.buySpeed.ageMs)+' ago">'+r.strong+' ▲'+bage+'</td>'
        +'<td class="w" title="latest brick confirmed '+durStr(r.sellSpeed&&r.sellSpeed.ageMs)+' ago">'+r.weak+' ▼'+sage+'</td>'
        +spdCell(r.buySpeed)+spdCell(r.sellSpeed)+score+rankCell
        +'<td class="num" style="color:'+gcol+';font-weight:700">'+gstr+'</td>'
        +'<td class="num mom '+momCls+'" title="'+esc(momTip)+'">'+momStr+'</td>'
        +'<td title="'+esc(barTip)+'"><span class="bar" style="width:'+barv+'%;background:var(--accent)"></span></td></tr>';
    };
    if(!ranked.length){ h+='<tr><td colspan="11" class="noalign">No opposing-colour setup with a complete speed measurement'+(bosOnly?' and an H4 BoS':'')+' right now.</td></tr>'; }
    ranked.forEach(function(r,i){ h+=rowHtml(r,i); });
    // Unranked group: eligible opposing-colour setups whose speed is incomplete.
    if(unranked.length){
      h+='<tr class="grouphd"><td colspan="11">Unranked — opposing-colour setups without a complete speed measurement ('+unranked.length+')</td></tr>';
      unranked.forEach(function(r,i){ h+=rowHtml(r,i); });
    }
    h+='</tbody></table>';
    wrap.innerHTML=h;
    // wire the H1-BoS filter
    var chk=wrap.querySelector('#bosOnlyChk'); if(chk) chk.onchange=function(){ S.bosOnly=this.checked; try{localStorage.setItem('nfx_flow_bosonly',S.bosOnly?'1':'0');}catch(e){} renderCompare(); };
    wrap.querySelectorAll('tr[data-pair]').forEach(function(tr){tr.addEventListener('click',function(){var p=tr.getAttribute('data-pair');S.view='single';S.kind='pair';S.instrument=p;nav({view:null,instrument:p,resolution:S.resolution});});});
    return wrap;
  }
  function miniSvg(flow,vMin,vMax){
    var L=layout(flow); var W=360,H=120,ML=4,MR=4,MT=8,MB=8;
    var pxU=(W-ML-MR)/(L.totalA||1);
    var xAt=function(a){return ML+a*pxU;}, yAt=function(v){return (H-MB)-(v-vMin)/((vMax-vMin)||1)*(H-MB-MT);};
    var svg=el('svg',{viewBox:'0 0 '+W+' '+H,preserveAspectRatio:'none'});
    svg.appendChild(el('line',{x1:ML,y1:yAt(0),x2:W-MR,y2:yAt(0),stroke:'var(--flow-axis)','stroke-dasharray':'2 3',opacity:.7}));
    L.spans.forEach(function(sp){
      if(sp.type==='event'){var x0=xAt(sp.a0),w=Math.max(0.5,xAt(sp.a1)-x0);
        sp.ev.levels.forEach(function(l){var yo=yAt(l.open),yc=yAt(l.close),up=l.dir==='up';svg.appendChild(el('rect',{x:x0,y:Math.min(yo,yc),width:w,height:Math.max(1,Math.abs(yo-yc)),fill:up?'var(--flow-up)':'var(--flow-dn)','fill-opacity':.8}));});
      } else {var fx0=xAt(sp.a0),fw=Math.max(0.5,xAt(sp.a1)-fx0),yhi=yAt(sp.f.obsHigh),ylo=yAt(sp.f.obsLow);
        // forming brick: fill with the CONFIRMED Renko direction's colour (stays green while trend up until
        // a real reversal), dashed outline marks it still unconfirmed.
        var fcol=sp.f.dir==='up'?'var(--flow-up)':sp.f.dir==='down'?'var(--flow-dn)':'var(--flow-axis)';
        svg.appendChild(el('rect',{x:fx0,y:Math.min(yhi,ylo),width:fw,height:Math.max(1,Math.abs(yhi-ylo)),fill:fcol,'fill-opacity':.18,'stroke-dasharray':'3 2',stroke:fcol,'stroke-opacity':.8}));}
    });
    // continuous trace
    var pts=[], cum=0;
    (flow.events||[]).forEach(function(ev){pts.push([xAt(cum),yAt(ev.startValue)]);for(var i=0;i<ev.trace.length;i++)pts.push([xAt(cum+1+i),yAt(ev.trace[i].value)]);cum+=ev.activity;});
    if(flow.forming){pts.push([xAt(cum),yAt(flow.forming.startValue)]);for(var j=0;j<flow.forming.trace.length;j++)pts.push([xAt(cum+1+j),yAt(flow.forming.trace[j].value)]);}
    if(pts.length)svg.appendChild(el('polyline',{points:pts.map(function(p){return p[0].toFixed(1)+','+p[1].toFixed(1);}).join(' '),fill:'none',stroke:'var(--flow-trace)','stroke-width':1.5,'stroke-opacity':.9,vector:'non-scaling-stroke'}));
    return svg;
  }

  // ========================= header / coverage / legend =========================
  function renderHeader(){
    var d=S.data, hdr=document.getElementById('charthdr'), cov=document.getElementById('coverage');
    var title='', sub='';
    if(S.view==='sim'){ title='EUR/USD · Simulated example'; sub='<b>5-pip</b> step · 10-pip reversal · width = <b>received quote updates</b>'; }
    else if(S.view==='compare'){ title='Currency Strength · 8 Indices'; sub=d.meta?((d.meta.stepMode==='override'?('flat step <b>'+d.meta.step+'pp</b>'):'<b>per-currency volatility-scaled step</b> (daily, 180-day)')+' · '+d.meta.resolution+' basket snapshots · 8 currencies ranked, then every pair ranked by its strength gap'):''; }
    else if(d&&d.meta){ var m=d.meta; title=(m.label||S.instrument)+' · Inverted Flow';
      if(m.kind==='pair')sub='step <b>'+m.step+'</b> ('+m.stepPips+' pip) · <b>'+m.resolution+' closes</b> · width = received closes';
      else sub='step <b>'+m.step+'pp</b>'+(m.stepMode==='dynamic'?' (180-day vol-scaled)':'')+' · <b>M15 basket snapshots</b> · continuous '+((m.lookbackDays)||45)+'-day engine (matches 8-Index Compare) · width = basket snapshots';
    }
    // the compare, performance & participation views render their own title/coverage inside #host — keep header empty
    var ownHead=(S.view==='compare'||S.view==='participation'||S.view==='performance');
    hdr.innerHTML=ownHead?'':('<div class="chrow"><span class="chTitle">'+esc(title)+'</span></div><div class="chSub">'+sub+'</div>');
    // coverage
    var c='';
    if(S.view==='sim'){ c='Simulated illustrative quote sequence — NOT broker history.'; }
    else if(d&&d.coverage){
      if(S.view==='compare'){ var cc=d.coverage; c='Index M15 · '+(cc.nObs||0)+' snapshots · '+(cc.gaps&&cc.gaps.length?cc.gaps.length+' gap(s)':'no gaps')+' · baseline '+(d.baselineUtc?eatStamp(Date.parse(d.baselineUtc)):'—'); }
      else if(d.meta&&d.meta.kind==='pair'){ var w=d.coverage.window,ir=d.coverage.instrument;
        c='Window '+(w&&w.ok?(w.nObs+' '+w.resolution+' closes · '+eatStamp(w.firstMs)+' → '+eatStamp(w.lastMs)):'—')+' · stored '+ir.resolution+' '+(ir.earliestMs?eatStamp(ir.earliestMs).slice(0,10):'?')+' → '+(ir.latestMs?eatStamp(ir.latestMs).slice(0,10):'?')+(w&&w.gaps&&w.gaps.length?' · <span class="warn">'+w.gaps.length+' gap(s)</span>':'');
      } else { c='Index M15 · baseline '+(d.baselineUtc?eatStamp(Date.parse(d.baselineUtc)):'—')+' · through '+(d.asOfUtc?eatStamp(Date.parse(d.asOfUtc)):'—'); }
    }
    cov.innerHTML=ownHead?'':c;
    // legend
    var leg=document.getElementById('legend');
    if(S.view==='performance'){
      leg.innerHTML='';
      var ftp=document.getElementById('foot'); if(ftp) ftp.innerHTML=''; return;
    }
    if(S.view==='participation'){
      leg.innerHTML='<span class="k"><span class="sw up"></span> participation = Σ gap of qualifying pairs (log bps)</span>'
        +'<span class="k">0 when none qualify · higher = more/deeper qualifying setups</span>'
        +'<span class="k">qualifying = active setup, positive gap, daily BoS + H4 (or H4+H1) BoS</span>'
        +'<span class="k">15M snapshots · select date &amp; time to replay</span>';
      var ft0=document.getElementById('foot'); if(ft0) ft0.innerHTML='';
      return;
    }
    var wUnit = S.view==='sim'?'received quote updates':(d&&d.meta&&d.meta.kind==='index'?'constituent basket snapshots':'received '+((d&&d.meta&&d.meta.resolution)||'')+' closes');
    leg.innerHTML='<span class="k"><span class="sw up"></span> up brick</span>'
      +'<span class="k"><span class="sw dn"></span> down brick</span>'
      +'<span class="k"><span class="sw form"></span> forming (unconfirmed)</span>'
      +'<span class="k">wicks = observed range</span>'
      +'<span class="k">lower panel = activity ('+wUnit+')</span>'
      +'<span class="k">each brick = one '+((d&&d.meta&&d.meta.step)||'')+(d&&d.meta&&d.meta.kind==='index'?'pp':'')+' step</span>';
    // footer (intentionally empty)
    var ft=document.getElementById('foot'); if(ft) ft.innerHTML='';
  }

  // ========================= replay =========================
  function eventConfirmIndices(flow){ var idx=[],cum=0; (flow.events||[]).forEach(function(ev){cum+=ev.activity;idx.push(cum);}); return idx; }
  function renderReplay(){
    var bar=document.getElementById('replaybar');
    if(S.view==='compare'||S.chartType==='candles'||!S.data||!S.data.flow||!S.data.flow.observations){bar.style.display='none';return;}
    bar.style.display='flex';
    var total=S.data.flow.observations.length-1; var cur=S.cursor==null?total:S.cursor;
    document.getElementById('rpPos').textContent='observation '+cur+' / '+total+(S.cursor==null?(S.asOf?' (as-of)':' (live)'):'');
    document.getElementById('rpPlay').textContent=S.play?'❚❚ Pause':'▶ Play';
  }
  function stopPlay(){ if(S.play){clearInterval(S.play);S.play=null;} }
  function setCursor(c){ var total=S.data.flow.observations.length-1; S.cursor=Math.max(0,Math.min(total,c)); if(S.cursor>=total)S.cursor=null; renderSingle(); renderReplay(); }

  // ========================= main render =========================
  function render(){
    renderHeader();
    // controls visibility
    document.getElementById('resCtl').style.display = (S.view==='single'&&S.kind==='pair')?'inline-flex':'none';
    document.getElementById('chartSeg').style.display = (S.view==='single')?'inline-flex':'none';
    document.getElementById('tfSel').style.display = (S.view==='single'&&S.chartType==='candles')?'inline-block':'none';
    // Step box only for a single PAIR Renko (a real user-set absolute step). Index steps (single index
    // and the 8-Index Compare) are now auto-calibrated per currency from trailing volatility, so there
    // is nothing to set here — the per-currency step is shown on the cards / in the subtitle instead.
    document.getElementById('stepIn').parentElement.style.display = (S.view==='single'&&S.chartType!=='candles'&&S.kind==='pair')?'inline-flex':'none';
    if(S.view==='compare'){ destroyLW(); destroyPLW(); renderCompare(); document.getElementById('replaybar').style.display='none'; }
    else if(S.view==='participation'){ destroyLW(); renderParticipation(); document.getElementById('replaybar').style.display='none'; }
    else if(S.view==='performance'){ destroyLW(); destroyPLW(); renderPerformance(); document.getElementById('replaybar').style.display='none'; }
    else { destroyPLW(); renderSingle(); renderReplay(); }
    syncControls();
  }

  // ========================= controls =========================
  function buildInstruments(){
    var sel=document.getElementById('instSel'); sel.innerHTML='';
    var list = S.kind==='index' ? CCYS.map(function(c){return {v:'IDX:'+c,t:c+' index'};}) : PAIRS.map(function(p){return {v:p,t:p.replace('_','/')};});
    var filt=(document.getElementById('instSearch').value||'').toUpperCase();
    list.forEach(function(o){ if(filt&&o.t.toUpperCase().indexOf(filt)<0&&o.v.toUpperCase().indexOf(filt)<0)return; var op=document.createElement('option');op.value=o.v;op.textContent=o.t;if(o.v===S.instrument)op.selected=true;sel.appendChild(op); });
  }
  function syncControls(){
    document.querySelectorAll('#kindSeg button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-kind')===S.kind);});
    document.querySelectorAll('#viewSeg button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-view')===S.view);});
    document.querySelectorAll('#resSeg button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-res')===S.resolution);});
    document.querySelectorAll('#chartSeg button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-chart')===S.chartType);});
    document.getElementById('tfSel').value=S.candleTf;
    var rc=document.getElementById('revChk'); rc.checked=S.showReversals&&S.chartType!=='candles'; rc.disabled=(S.chartType==='candles');
    rc.parentElement.style.opacity=(S.chartType==='candles')?'.4':'';
    // step field + unit
    var m=S.data&&S.data.meta;
    var stepIn=document.getElementById('stepIn'), unit=document.getElementById('stepUnit'), lbl=document.getElementById('stepLbl');
    if(m){ stepIn.value=m.step; if(m.kind==='index'){unit.textContent='pp';lbl.textContent='Step';stepIn.step='0.01';}else{unit.textContent='('+m.stepPips+' pip)';lbl.textContent='Step';stepIn.step=String(m.pip);} }
    document.getElementById('instSel').parentElement.style.display = (S.view==='sim'||S.view==='compare'||S.view==='participation'||S.view==='performance')?'none':'inline-flex';
  }

  // wire events
  document.querySelectorAll('#kindSeg button').forEach(function(b){b.onclick=function(){ S.kind=b.getAttribute('data-kind'); S.instrument = S.kind==='index'?'IDX:EUR':'EUR_USD'; S.step=null; S.view='single'; nav({view:null,instrument:S.instrument, resolution:S.kind==='pair'?S.resolution:null}); };});
  document.querySelectorAll('#viewSeg button').forEach(function(b){b.onclick=function(){ var v=b.getAttribute('data-view'); if(v==='compare')nav({view:'compare',instrument:null,resolution:null}); else if(v==='participation')nav({view:'participation',instrument:null,resolution:null,step:null}); else if(v==='performance')nav({view:'performance',instrument:null,resolution:null,step:null}); else if(v==='sim')nav({view:'sim',instrument:null,resolution:null,step:null}); else nav({view:null,instrument:S.instrument}); };});
  document.querySelectorAll('#resSeg button').forEach(function(b){b.onclick=function(){ S.resolution=b.getAttribute('data-res'); S.step=null; nav({resolution:S.resolution,step:null}); };});
  document.getElementById('instSel').onchange=function(){ S.instrument=this.value; S.kind=this.value.indexOf('IDX:')===0?'index':'pair'; nav({instrument:S.instrument}); };
  document.getElementById('instSearch').oninput=function(){ buildInstruments(); };
  document.getElementById('stepIn').onchange=function(){ var v=parseFloat(this.value); if(isFinite(v)&&v>0){S.step=v;nav({step:v});} };
  document.getElementById('revChk').onchange=function(){ S.showReversals=this.checked; if(S.view==='single'||S.view==='sim')renderSingle(); };
  document.querySelectorAll('#chartSeg button').forEach(function(b){b.onclick=function(){ var c=b.getAttribute('data-chart'); if(c===S.chartType)return; S.chartType=c; try{localStorage.setItem('nfx_flow_chart',c);}catch(e){} render(); };});
  document.getElementById('tfSel').onchange=function(){ S.candleTf=this.value; try{localStorage.setItem('nfx_flow_tf',this.value);}catch(e){} if(S.view==='single'&&S.chartType==='candles')renderSingle(); };
  function lwZoom(f){ if(!LW)return; var ts=LW.chart.timeScale(); var bs=(ts.options().barSpacing||6)*f; ts.applyOptions({barSpacing:Math.max(1,Math.min(80,bs))}); }
  document.getElementById('zoomIn').onclick=function(){ lwZoom(1.4); };
  document.getElementById('zoomOut').onclick=function(){ lwZoom(1/1.4); };
  document.getElementById('zoomReset').onclick=function(){ if(LW)LW.chart.timeScale().fitContent(); };
  document.getElementById('histGo').onclick=function(){ var ms=msFromEat(histDt.value); if(isNaN(ms)||ms>=Date.now()){histDt.focus();return;} S.asOf=ms; nav({asOf:ms}); };
  document.getElementById('histLive').onclick=function(){ S.asOf=null; nav({asOf:null}); };
  // replay
  document.getElementById('rpPlay').onclick=function(){ if(S.play){stopPlay();}else{ var total=S.data.flow.observations.length-1; if(S.cursor==null)S.cursor=Math.min(2,total); S.play=setInterval(function(){ var t=S.data.flow.observations.length-1; var nx=(S.cursor==null?t:S.cursor)+1; if(nx>=t){setCursor(t);stopPlay();} else setCursor(nx); }, Math.max(30,400/S.speed)); } renderReplay(); };
  document.getElementById('rpStepObs').onclick=function(){ stopPlay(); var t=S.data.flow.observations.length-1; setCursor((S.cursor==null?t:S.cursor)+1); };
  document.getElementById('rpStepEvt').onclick=function(){ stopPlay(); var idx=eventConfirmIndices(S.data.flow); var cur=S.cursor==null?(S.data.flow.observations.length-1):S.cursor; var nx=idx.find(function(x){return x>cur;}); setCursor(nx==null?(S.data.flow.observations.length-1):nx); };
  document.getElementById('rpLive').onclick=function(){ stopPlay(); S.cursor=null; renderSingle(); renderReplay(); };
  document.getElementById('rpSpeed').onchange=function(){ S.speed=parseFloat(this.value)||4; if(S.play){stopPlay();document.getElementById('rpPlay').click();} };
  // Re-render the width-dependent views on resize — but ONLY when the viewport WIDTH changes, and
  // debounced. Mobile browsers fire 'resize' continuously as the address bar shows/hides during scroll
  // (height changes, width doesn't); rebuilding host.innerHTML on every one of those resets the scroll
  // position and makes the page feel stuck. Guarding on width + debounce keeps scrolling smooth.
  var _lastW=window.innerWidth, _rzT=null;
  window.addEventListener('resize',function(){
    if(window.innerWidth===_lastW) return;            // height-only (mobile toolbar) → ignore
    _lastW=window.innerWidth;
    if(_rzT)clearTimeout(_rzT);
    _rzT=setTimeout(function(){ if(S.view==='compare')renderCompare(); else if(S.view==='performance')renderPerformance(); else if(S.view==='participation'){ if(PLW&&PLW.resize)PLW.resize(); else renderParticipation(); } /* single: lightweight-charts handles its own resize */ },150);
  });

  buildInstruments();
  load();
})();
