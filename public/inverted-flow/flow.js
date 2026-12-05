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
    view: qp('view')==='compare'?'compare':(qp('view')==='participation'?'participation':'single'),
    resolution: qp('resolution') || 'M5',
    step: qp('step') ? parseFloat(qp('step')) : null,
    asOf: qp('asOf') ? +qp('asOf') : null,
    date: qp('date') || null,
    showReversals: false,
    chartType: (function(){ var q=qp('chart'); if(q==='candles'||q==='renko')return q; try{var s=localStorage.getItem('nfx_flow_chart'); if(s==='candles')return 'candles';}catch(e){} return 'renko'; })(),
    candleTf: (function(){ var ok={'5m':1,'15m':1,'30m':1,'1H':1,'4H':1,'1D':1,'1W':1,'1M':1}; var q=qp('tf'); if(ok[q])return q; try{var s=localStorage.getItem('nfx_flow_tf'); if(ok[s])return s;}catch(e){} return '1H'; })(),
    alignedOnly: qp('aligned')==='0' ? false : true,
    // Pair ranking mode for the 8-Index Compare table: 'abs' (colour + absolute pp/h speed, default),
    // 'rel' (colour + relative speed) or 'gap' (the signed-gap ordering). Legacy 'speed' migrates to 'rel'.
    // bosOnly filters to H1-required BoS setups.
    rankBy: (function(){ var ok={abs:1,rel:1,gap:1}; var mig=function(v){return v==='speed'?'rel':v;}; var q=mig(qp('rankby')); if(ok[q])return q; try{var s=mig(localStorage.getItem('nfx_flow_rankby')); if(ok[s])return s;}catch(e){} return 'abs'; })(),
    bosOnly: (function(){ try{return localStorage.getItem('nfx_flow_bosonly')==='1';}catch(e){} return false; })(),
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
      if(p.bosDir&&p.bosDir===p.finalDir)top+='<span class="bos '+(p.bosDir==='up'?'up':'dn')+'" title="Break of structure in the trend direction — the latest completed H1 index close broke its prior-2 H1 range (the same H1 prior-2 rule the pair ranking and the email alert use). The index has no native candles, so H1 bars are built from the M15 basket snapshots.">⚡ H1 BoS '+(p.bosDir==='up'?'▲':'▼')+'</span>';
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
    // 1) pairs ranked by gap since setup — on top
    var pr=buildPairStrength(d); if(pr) host.appendChild(pr);
    // 2) currency strength section (title + meta + coverage) — below the table
    var chead=document.createElement('div'); chead.className='cmpHead';
    var meta=d.meta?((d.meta.stepMode==='override'?('flat step <b>'+d.meta.step+'pp</b>'):'<b>per-currency volatility-scaled step</b> (daily, 180-day)')+' · '+d.meta.resolution+' basket snapshots · continuous Renko over a fixed '+((d.meta.lookbackDays)||45)+'-day lookback · pairs ranked by gap since setup'):'';
    var covLine=''; if(d.coverage){ var cc=d.coverage; covLine='Index M15 · '+(cc.nObs||0)+' snapshots · '+(cc.gaps&&cc.gaps.length?cc.gaps.length+' gap(s)':'no gaps')+' · baseline '+(d.baselineUtc?eatStamp(Date.parse(d.baselineUtc)):'—'); }
    chead.innerHTML='<h3 class="cmpTitle">Currency Strength · 8 Indices</h3>'+(meta?'<div class="cmpMeta">'+meta+'</div>':'')+(covLine?'<div class="cmpMeta">'+covLine+'</div>':'');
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
      +'<span class="mut"><b>'+(obj.count||0)+'</b> ⚡ BoS pair'+(obj.count===1?'':'s')+' · '+eatStamp(obj.ms)+'</span></div>'
      +(chips?('<div class="pchips">'+chips+'</div>'):'<div class="pchips mut">no BoS pair at this point</div>');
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
    head.innerHTML='<h3 class="cmpTitle">Market Participation · Σ gap of ⚡ BoS pairs</h3>'
      +'<div class="partnow"><span class="big'+(cur.sum>0?' up':'')+'">'+(cur.sum>=0?'+':'')+Number(cur.sum||0).toFixed(1)+'&nbsp;log bps</span>'
      +'<span class="mut"> participation &nbsp;=&nbsp; Σ gap across <b>'+(cur.count||0)+'</b> pair'+((cur.count===1)?'':'s')+' in ⚡ BoS (0 when none)</span></div>'
      +'<div class="cmpMeta">window <b>'+wDays+'d</b> · value = Σ gap (log bps) over opposing-currency setups with a <b>positive gap</b> that are in <b>break of structure</b> (no BoS → no sum) · <b>0 when none qualify</b> · through '+(d.asOfUtc?eatStamp(Date.parse(d.asOfUtc)):'—')+(S.asOf?' <b>(replay)</b>':' (live)')+'</div>';
    host.appendChild(head);
    var hasLine=line&&line.length;
    if(!hasLine){ var nb=document.createElement('div'); nb.className='coverage warn'; nb.textContent='No participation data in this window.'; host.appendChild(nb); }
    else {
      var wrap=document.createElement('div'); wrap.className='chartwrap';
      var box=document.createElement('div'); box.id='partchartbox'; wrap.appendChild(box);
      var leg=document.createElement('div'); leg.className='lwlegend'; leg.id='plwlegend'; wrap.appendChild(leg);
      host.appendChild(wrap);
      var cap=document.createElement('div'); cap.className='flowcap';
      cap.textContent='Participation over time = the SUM of the gap-since-setup across the opposing-currency setups with a positive gap that are in break of structure (no BoS → no contribution). It is 0 when none qualify. Hover the line to list the contributing pairs at that point · drag to pan · wheel to zoom.';
      host.appendChild(cap);
      partChart(line);
    }
    // breakdown: the qualifying pairs that make up the current sum (gap-desc)
    var cons=d.contributors||[];
    var tbl=document.createElement('div'); tbl.className='pairrank';
    var h='<h3>Contributing pairs now <span class="mut" style="font-weight:400">'+cons.length+' in ⚡ BoS with a positive gap</span></h3>';
    if(!cons.length){ h+='<div class="sub">No pair currently has a positive-gap setup in break of structure — participation is 0.</div>'; }
    else {
      var maxG=0; cons.forEach(function(c){ if(c.gap>maxG)maxG=c.gap; }); if(maxG<=0)maxG=1;
      h+='<table class="ptbl"><thead><tr><th>#</th><th>Pair</th><th>Buy</th><th>Sell</th><th class="num">Gap&nbsp;(log&nbsp;bps)</th><th style="width:40%">Share</th></tr></thead><tbody>';
      cons.forEach(function(c,i){ var bb=c.bos?(' <span class="bosbadge">⚡ '+((c.bosSources&&c.bosSources.length)?c.bosSources.join('+'):'')+' BoS</span>'):'';
        h+='<tr data-pair="'+c.pair+'"><td class="num">'+(i+1)+'</td><td class="pair">'+c.pair.replace('_','/')+bb+'</td><td class="s">'+c.strong+'</td><td class="w">'+c.weak+'</td>'
        +'<td class="num" style="color:var(--up);font-weight:700">+'+Number(c.gap).toFixed(1)+'</td>'
        +'<td><span class="bar" style="width:'+Math.max(4,Math.round(c.gap/maxG*100))+'%;background:var(--up)"></span></td></tr>'; });
      h+='</tbody></table>';
    }
    tbl.innerHTML=h; host.appendChild(tbl);
    tbl.querySelectorAll('tr[data-pair]').forEach(function(tr){tr.addEventListener('click',function(){var p=tr.getAttribute('data-pair');S.view='single';S.kind='pair';S.instrument=p;nav({view:null,instrument:p,resolution:S.resolution});});});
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
  // A pair-table speed cell for one leg. metric='abs' → effective pp/h (coloured by relative pace, since
  // absolute pp/h has no cross-currency fast/slow scale); metric='rel' → effective relative speed.
  function spdCell(sv,metric){
    var isAbs=(metric==='abs');
    var val=isAbs?(sv&&sv.effectiveSpeedPpPerHour):(sv&&sv.effectiveRelative);
    if(!sv||!sv.rankable||val==null||!isFinite(val)) return '<td class="num spd na" title="'+esc(speedReason(sv))+'">—</td>';
    var adj=sv.spanClosure?'<sup class="adjm" title="weekend/closure-adjusted — ranked on trading time">⚑</sup>':'';
    return '<td class="num spd '+relCls(sv.effectiveRelative)+'" title="'+esc(speedTip(sv))+'">'+(isAbs?fmtAbs(val):fmtRel(val))+adj+'</td>';
  }
  // BoS timeframes in the lean direction (H1 required; H4 only rides along). Mirrors ranking.bosSources.
  function bosSrcs(r){
    var leanDir=r.leanUp?'up':'down', b=r.bos, srcs=[];
    if(b){ if(typeof b==='string'){ if(b===leanDir)srcs.push('BoS'); } else if(('h1' in b)||('h4' in b)){ if(b.h1===leanDir){ srcs.push('H1'); if(b.h4===leanDir)srcs.push('H4'); } } else if(b[leanDir])srcs.push('BoS'); }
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
      +'<span class="sstat"><i>pp/h</i>'+fmtAbs(sv.effectiveSpeedPpPerHour)+'</span>'
      +'<span class="sstat"><i>since</i>'+durStr(sv.ageMs)+'</span>'+warn+'</div></div>';
  }

  // Render the opposing-currency pair ranking. Three orderings (S.rankBy):
  //   'abs' — colour + ABSOLUTE confirmation speed: the slower leg's effective pp/hour (default). Answers
  //           "which pair is crossing its thresholds fastest in absolute terms" (a fixed brick in 1h beats
  //           the same brick in 10h). Independent of each currency's own history.
  //   'rel' — colour + RELATIVE confirmation speed: the slower leg's effective relative speed (latest
  //           confirmed brick speed vs that currency's own median). Answers "which pair's legs are moving
  //           unusually fast for themselves" — a normally-slow currency can rank high after a modest pickup.
  //   'gap' — the existing signed-gap order (gap since the setup began).
  // d.pairSpeed carries the gap rows augmented with each leg's speed + both pair speed scores, pre-split
  // into the speed-ranked group (pre-sorted BOTH ways: rankedAbs / rankedRel) and the unranked group.
  function buildPairStrength(d){
    d = d || {};
    var ps = d.pairSpeed || null;
    var allRows = (ps && ps.rows) ? ps.rows : (d.pairRows || []);   // gap-sorted, speed-augmented
    var asOfMs = d.asOfUtc ? Date.parse(d.asOfUtc) : NaN;
    var nTotal=(PAIRS&&PAIRS.length)||28, nNoSetup=nTotal-allRows.length;
    var mode = (S.rankBy==='gap') ? 'gap' : (S.rankBy==='rel' ? 'rel' : 'abs');
    var isSpeed = (mode!=='gap'), metric = isSpeed ? mode : null;   // 'abs' | 'rel' | null
    var scoreField = (mode==='rel') ? 'pairSpeedScore' : 'pairAbsScore';
    var bosOnly = !!S.bosOnly;
    var passBos=function(r){ return !bosOnly || bosSrcs(r).length>0; };

    // Row groups per mode.
    var GAP_FLOOR=0.1, ranked=[], unranked=[], nNeg=0, nBosHidden=0;
    if(isSpeed){
      // Speed tables: NO gap floor (negative gaps shown). Ranked = both legs rankable; pre-sorted per metric.
      var baseRanked = ps ? (mode==='rel'?ps.rankedRel:ps.rankedAbs) : allRows.filter(function(r){return r.speedRankable;});
      ranked = baseRanked.filter(passBos);
      unranked=(ps?ps.unranked:allRows.filter(function(r){return !r.speedRankable;})).filter(passBos);
      if(bosOnly){ nBosHidden=(allRows.length)-(ranked.length+unranked.length); }
    } else {
      // Gap table: keep the existing behaviour — hide gap ≤ GAP_FLOOR, order by gap (rows already are).
      var shown=allRows.filter(function(r){ return r.gap>GAP_FLOOR; });
      nNeg=allRows.length-shown.length;
      ranked=shown.filter(passBos);
      if(bosOnly){ nBosHidden=shown.length-ranked.length; }
    }
    var scoreOf=function(r){ return isSpeed ? (r[scoreField]||0) : Math.abs(r.gap); };
    var maxBar=1;
    ranked.forEach(function(r){ var v=scoreOf(r); if(v>maxBar)maxBar=v; });

    var wrap=document.createElement('div');wrap.className='pairrank';
    // header: title + ranking selector + H1-BoS filter
    var titleOf={abs:'colour + absolute speed (pp/h)',rel:'colour + relative speed',gap:'gap since setup'};
    var h='<h3>Pairs ranked by '+titleOf[mode]
      +'<label class="flt" title="How to order the opposing-colour setups">sort'
      +' <select id="rankBySel">'
        +'<option value="abs"'+(mode==='abs'?' selected':'')+'>absolute speed (pp/h)</option>'
        +'<option value="rel"'+(mode==='rel'?' selected':'')+'>relative speed (×typical)</option>'
        +'<option value="gap"'+(mode==='gap'?' selected':'')+'>gap since setup</option>'
      +'</select></label>'
      +'<label class="flt" title="Show only setups with an H1 (or H1+H4) break of structure in the lean direction"><input type="checkbox" id="bosOnlyChk"'+(bosOnly?' checked':'')+'> H1 BoS only</label>'
      +'</h3>';
    // notes
    var notes=[];
    if(nNoSetup>0) notes.push('<b class="hid">'+nNoSetup+' pair'+(nNoSetup===1?'':'s')+' without an active setup</b> — the two currencies'+"'"+' current Renko bricks are not pointing opposite ways (or a currency has no confirmed brick yet).');
    if(mode==='abs') notes.push('Ordered by <b>pair speed score</b> = the <b>slower</b> leg'+"'"+'s <b>effective absolute speed</b> in <b>pp/hour</b> (the latest confirmed brick'+"'"+'s pp-distance ÷ its elapsed hours, slowed as the forming brick ages) — fastest absolute mover first. Speed is an <b>observed feature</b>; trading performance is <b>unvalidated</b>. Duration = <b>elapsed clock time</b> (no trading calendar); a brick spanning a market closure (⚑) is ranked on <b>closure-adjusted trading time</b> — the weekend/data gap is stripped out. Negative gaps are shown.');
    else if(mode==='rel') notes.push('Ordered by <b>pair speed score</b> = the <b>slower</b> leg'+"'"+'s <b>effective relative speed</b> (its latest confirmed brick speed ÷ that currency'+"'"+'s own median comparable-event speed, slowed as the forming brick ages) — most unusually-fast-for-itself first. Speed is an <b>observed feature</b>; trading performance is <b>unvalidated</b>. Duration = <b>elapsed clock time</b>; a brick spanning a market closure (⚑) is ranked on <b>closure-adjusted trading time</b> — the weekend/data gap is stripped out. Negative gaps are shown.');
    else if(nNeg>0) notes.push('<b class="hid">'+nNeg+' setup'+(nNeg===1?'':'s')+' with gap ≤ 0.1 log bps hidden</b> — freshly-formed (the lean has not gained ground yet) or negative (it has lost ground) since the setup formed.');
    if(bosOnly&&nBosHidden>0) notes.push('<b class="hid">'+nBosHidden+' setup'+(nBosHidden===1?'':'s')+' without an H1 BoS hidden</b> by the filter.');
    if(notes.length) h+='<div class="sub">'+notes.join('<br>')+'</div>';

    // Momentum-window label: the gap Δ window is clamped to the setup start, so a setup younger than one
    // hour has a SHORTER window than "1h". Report the honest span per row.
    var IMPROVE_WIN_MS=3600000;
    var momWinMs=function(r){ if(!isFinite(asOfMs)||r.setupStartMs==null) return IMPROVE_WIN_MS; return Math.min(IMPROVE_WIN_MS, Math.max(0, asOfMs-r.setupStartMs)); };
    var momWinStr=function(ms){ return (ms>=IMPROVE_WIN_MS-1000)?'1h':durStr(ms); };

    // table
    var spdHdr = (mode==='rel')
      ? {buy:'Buy leg: effective RELATIVE confirmation speed = its latest confirmed brick speed ÷ its own median comparable-event speed, slowed as the forming brick ages. Hover a value for the breakdown.', sell:'Sell leg: effective relative confirmation speed (as the buy leg).', score:'Pair speed score = min(buy, sell) effective relative speed — the slower supporting leg, so one fast currency cannot mask a stalled opposite leg.'}
      : {buy:'Buy leg: effective ABSOLUTE confirmation speed in pp/hour = its latest confirmed brick pp-distance ÷ elapsed hours, slowed as the forming brick ages. Coloured by its relative pace. Hover for the breakdown.', sell:'Sell leg: effective absolute confirmation speed in pp/hour (as the buy leg).', score:'Pair speed score = min(buy, sell) effective absolute speed (pp/h) — the slower supporting leg, so one fast currency cannot mask a stalled opposite leg.'};
    var cols='<thead><tr><th>#</th><th>Pair</th>'
      +'<th title="Buy currency — its index Renko brick is green (up)">Buy&nbsp;▲</th>'
      +'<th title="Sell currency — its index Renko brick is red (down)">Sell&nbsp;▼</th>'
      +'<th class="num" title="'+esc(spdHdr.buy)+'">Buy&nbsp;spd</th>'
      +'<th class="num" title="'+esc(spdHdr.sell)+'">Sell&nbsp;spd</th>'
      +'<th class="num" title="'+esc(spdHdr.score)+'">Score</th>'
      +'<th class="num" title="Signed gap since the setup began: 10000·[ln(bought now / bought at setup start) − ln(sold now / sold at setup start)] log basis points. Baseline-invariant. Ranking only.">Gap&nbsp;(log&nbsp;bps)</th>'
      +'<th class="num" title="Change in the gap over the trailing hour — improving (▲) or deteriorating (▼), log bps. For a setup younger than 1h the window is clamped to the setup start, so the per-row label shows the true span.">Δ&nbsp;since&nbsp;setup</th>'
      +'<th style="width:16%">Score</th></tr></thead>';
    h+='<table class="ptbl">'+cols+'<tbody>';
    var rowHtml=function(r,i){
      var gpos=r.gap>=0, gcol=gpos?'var(--up)':'var(--dn)', gstr=(gpos?'+':'')+Number(r.gap).toFixed(1);
      var srcs=bosSrcs(r);
      var bosBadge=srcs.length?(' <span class="bos '+(r.leanUp?'up':'dn')+'" title="Break of structure in the lean direction ('+srcs.join(' + ')+'). H1 is required; H4 only rides along with H1 — never H4 alone.">⚡ '+srcs.join('+')+' BoS '+(r.leanUp?'▲':'▼')+'</span>'):'';
      var d2=(r.gapDelta==null)?null:Number(r.gapDelta);
      var win=momWinMs(r), winS=momWinStr(win), young=(win<IMPROVE_WIN_MS-1000);
      var improving=(d2!=null&&d2>=IMPROVE_MIN);
      var impBadge=improving?(' <span class="imp" title="Improving — the gap has widened by '+d2.toFixed(1)+' log bps over the last '+winS+'.">↑ improving +'+d2.toFixed(1)+'</span>'):'';
      var momCls=(d2==null)?'flat':(d2>0?'up':(d2<0?'dn':'flat'));
      var momStr=(d2==null)?'—':((d2>0?'▲ +':(d2<0?'▼ ':'~ '))+d2.toFixed(1)+(young?(' <span class="age">· '+winS+'</span>'):''));
      var momTip=(d2==null)?'no momentum yet':('gap change over the last '+winS+(young?' (setup is only '+winS+' old — window clamped to its start)':''));
      var ls=r.leanUp?'LONG':'SHORT';
      var lsTag=' <span class="lstag '+(r.leanUp?'up':'dn')+'" title="'+(r.leanUp?'Buy the base (green), sell the quote (red)':'Sell the base (red), buy the quote (green)')+'">'+ls+'</span>';
      var bage=(r.buySpeed&&r.buySpeed.ageMs!=null)?('<span class="age">'+durStr(r.buySpeed.ageMs)+'</span>'):'';
      var sage=(r.sellSpeed&&r.sellSpeed.ageMs!=null)?('<span class="age">'+durStr(r.sellSpeed.ageMs)+'</span>'):'';
      var sVal=r[scoreField], scoreStr=(metric==='abs')?fmtAbs(sVal):fmtRel(sVal);
      var scoreTip=(metric==='abs')?'min(buy, sell) effective absolute speed (pp/h) = the slower leg.':'min(buy, sell) effective relative speed = the slower leg.';
      var score=(sVal!=null)?('<td class="num spd '+relCls(r.pairSpeedScore)+'" style="font-weight:800" title="'+esc(scoreTip)+'">'+scoreStr+'</td>'):'<td class="num spd na" title="one leg has no complete speed measurement">—</td>';
      var barv=Math.max(4,Math.round(scoreOf(r)/maxBar*100));
      var barcol=isSpeed?'var(--accent)':gcol;
      return '<tr data-pair="'+r.pair+'"><td class="num">'+(i+1)+'</td>'
        +'<td class="pair">'+r.pair.replace('_','/')+lsTag+bosBadge+impBadge+'</td>'
        +'<td class="s" title="latest brick confirmed '+durStr(r.buySpeed&&r.buySpeed.ageMs)+' ago">'+r.strong+' ▲'+bage+'</td>'
        +'<td class="w" title="latest brick confirmed '+durStr(r.sellSpeed&&r.sellSpeed.ageMs)+' ago">'+r.weak+' ▼'+sage+'</td>'
        +spdCell(r.buySpeed,metric)+spdCell(r.sellSpeed,metric)+score
        +'<td class="num" style="color:'+gcol+';font-weight:700">'+gstr+'</td>'
        +'<td class="num mom '+momCls+'" title="'+esc(momTip)+'">'+momStr+'</td>'
        +'<td><span class="bar" style="width:'+barv+'%;background:'+barcol+'"></span></td></tr>';
    };
    if(!ranked.length){ h+='<tr><td colspan="10" class="noalign">'+(isSpeed?'No opposing-colour setup with a complete speed measurement'+(bosOnly?' and an H1 BoS':'')+' right now.':'No pairs with a positive gap right now.')+'</td></tr>'; }
    ranked.forEach(function(r,i){ h+=rowHtml(r,i); });
    // Unranked group (speed modes): eligible opposing-colour setups whose speed is incomplete.
    if(isSpeed && unranked.length){
      h+='<tr class="grouphd"><td colspan="10">Unranked — opposing-colour setups without a complete speed measurement ('+unranked.length+')</td></tr>';
      unranked.forEach(function(r,i){ h+=rowHtml(r,i); });
    }
    h+='</tbody></table>';
    wrap.innerHTML=h;
    // wire the selector + filter
    var sel=wrap.querySelector('#rankBySel'); if(sel) sel.onchange=function(){ var v=this.value; S.rankBy=(v==='gap'||v==='rel'||v==='abs')?v:'abs'; try{localStorage.setItem('nfx_flow_rankby',S.rankBy);}catch(e){} renderCompare(); };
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
    // the compare & participation views render their own title/coverage inside #host — keep header empty
    var ownHead=(S.view==='compare'||S.view==='participation');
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
    if(S.view==='participation'){
      leg.innerHTML='<span class="k"><span class="sw up"></span> participation = Σ gap of ⚡ BoS pairs (log bps)</span>'
        +'<span class="k">0 when no BoS pair qualifies · higher = more/deeper BoS setups</span>'
        +'<span class="k">qualifying = active setup with a positive gap</span>'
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
    document.getElementById('instSel').parentElement.style.display = (S.view==='sim'||S.view==='compare'||S.view==='participation')?'none':'inline-flex';
  }

  // wire events
  document.querySelectorAll('#kindSeg button').forEach(function(b){b.onclick=function(){ S.kind=b.getAttribute('data-kind'); S.instrument = S.kind==='index'?'IDX:EUR':'EUR_USD'; S.step=null; S.view='single'; nav({view:null,instrument:S.instrument, resolution:S.kind==='pair'?S.resolution:null}); };});
  document.querySelectorAll('#viewSeg button').forEach(function(b){b.onclick=function(){ var v=b.getAttribute('data-view'); if(v==='compare')nav({view:'compare',instrument:null,resolution:null}); else if(v==='participation')nav({view:'participation',instrument:null,resolution:null,step:null}); else if(v==='sim')nav({view:'sim',instrument:null,resolution:null,step:null}); else nav({view:null,instrument:S.instrument}); };});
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
    _rzT=setTimeout(function(){ if(S.view==='compare')renderCompare(); else if(S.view==='participation'){ if(PLW&&PLW.resize)PLW.resize(); else renderParticipation(); } /* single: lightweight-charts handles its own resize */ },150);
  });

  buildInstruments();
  load();
})();
