"use strict";
/* ================= helpers =================
   Calculations live in lib/calc.js and storage parsing in lib/store.js.
   These short wrappers keep the view code below unchanged. */
var KCAL_PER_LB = Calc.KCAL_PER_LB;
var STORE = Store.STORE_KEY;
var DEFAULTS = Store.DEFAULTS;

var pad=Calc.pad, toKey=Calc.toKey, fromKey=Calc.fromKey, addDays=Calc.addDays,
    startOfWeek=Calc.startOfWeek, keysBack=Calc.keysBack,
    num=Calc.num, fmt=Calc.fmt, signed=Calc.signed, esc=Calc.esc,
    dayBurn=Calc.dayBurn, GET=Calc.GET;

function agg(keys,field){ return Calc.agg(S.days,keys,field); }
function trailingWeight(end,win,slack){ return Calc.trailingWeight(S.days,end,win,slack); }
function pace(field,goal){ return Calc.pace(S.days,S.goals.weekStart,TODAY,field,goal); }

/* ================= state ================= */
var S = Store.blankState();
var TODAY = toKey(new Date());
var TAB = "checkin", RANGE = 90;
var entryDate = TODAY, entryWorkouts = [], armed = false, exportBuf = null;
var storageOK = true;

function loadState(){
  S = Store.blankState();
  try{
    var raw = localStorage.getItem(STORE);
    /* first launch after the v2 update: keep an untouched copy of the old data */
    if(Store.needsSnapshot(raw) && !localStorage.getItem(Store.SNAPSHOT_KEY))
      localStorage.setItem(Store.SNAPSHOT_KEY, raw);
    S = Store.parseStored(raw);
  }
  catch(e){ storageOK = false; }
}
function saveState(msg){
  try{ localStorage.setItem(STORE, Store.serialize(S)); toast(msg||"Saved"); }
  catch(e){ storageOK=false; toast("Save failed","bad"); renderBanners(); }
}
var toastTimer=null;
function toast(t){
  var el=document.getElementById("toast");
  el.textContent=t; el.className="toast show";
  clearTimeout(toastTimer);
  toastTimer=setTimeout(function(){ el.className="toast"; },1500);
}

/* ---- ask the browser to protect this data from routine cleanup ----
   Safari wants this re-requested on each launch, so it also runs when the
   app comes back to the foreground. Harmless where unsupported. */
var persistState="checking";
function persistLabel(){
  if(persistState==="granted") return "Storage marked persistent \u2014 the browser has agreed not to clear it during routine cleanup.";
  if(persistState==="denied") return "The browser declined the persistence request. Opening from the home-screen icon still protects the data; keep exporting.";
  if(persistState==="unsupported") return "This browser doesn\u2019t offer the persistence API. Opening from the home-screen icon still protects the data.";
  return "Checking storage persistence\u2026";
}
function paintPersist(){
  var el=document.getElementById("persist-label");
  if(el) el.textContent=persistLabel();
}
function requestPersist(){
  try{
    if(!navigator.storage || !navigator.storage.persist){ persistState="unsupported"; paintPersist(); return; }
    navigator.storage.persisted().then(function(already){
      if(already){ persistState="granted"; paintPersist(); return null; }
      return navigator.storage.persist().then(function(granted){
        persistState = granted ? "granted" : "denied"; paintPersist();
      });
    })["catch"](function(){ persistState="unsupported"; paintPersist(); });
  }catch(e){ persistState="unsupported"; paintPersist(); }
}
document.addEventListener("visibilitychange",function(){
  if(!document.hidden && persistState!=="granted") requestPersist();
});
function daysSinceExport(){
  if(!S.lastExport) return null;
  return Math.floor((fromKey(TODAY)-fromKey(S.lastExport))/86400000);
}
function exportLineText(){
  var d=daysSinceExport();
  return d===null ? "No export taken yet."
    : d===0 ? "Last export: today."
    : "Last export: "+S.lastExport+" ("+d+" day"+(d===1?"":"s")+" ago).";
}
/* Only a full backup resets the "last backup" reminder. */
function exportDone(){ if(exportBuf && exportBuf.full) markExported(); else toast("Done"); }
function markExported(){
  S.lastExport=TODAY; saveState("Backed up");
  var el=document.getElementById("export-line");
  if(el) el.textContent=exportLineText();
  renderBanners();
}

/* ================= charts ================= */
var CHARTS = {};
function chart(cfg){
  var W=600, H=cfg.h||200, L=48, R=10, T=12, B=24;
  var labels=cfg.labels||[], n=labels.length;
  var all=[], i, j, s;
  for(i=0;i<(cfg.series||[]).length;i++)
    for(j=0;j<cfg.series[i].data.length;j++)
      if(cfg.series[i].data[j]!==null && cfg.series[i].data[j]!==undefined) all.push(cfg.series[i].data[j]);
  if(cfg.ref!==null && cfg.ref!==undefined && isFinite(cfg.ref)) all.push(cfg.ref);
  (cfg.refs||[]).forEach(function(rf){ if(rf.v!==null&&rf.v!==undefined&&isFinite(rf.v)&&rf.include) all.push(rf.v); });
  if(!all.length||!n) return '<div class="fine" style="padding:18px 0">Nothing logged in this range yet.</div>';
  var min=Math.min.apply(null,all), max=Math.max.apply(null,all);
  if(cfg.zero) min=Math.min(0,min);
  if(min===max){ min-=1; max+=1; }
  var padv=(max-min)*0.10; min-=padv; max+=padv;
  var X=function(i){ return n<=1 ? L : L + i*(W-L-R)/(n-1); };
  var Y=function(v){ return T + (H-T-B)*(1-(v-min)/(max-min)); };
  var out='<svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="xMidYMid meet" role="img">';
  /* gridlines + y labels */
  for(i=0;i<=3;i++){
    var gv=min+(max-min)*i/3, gy=Y(gv);
    out+='<line x1="'+L+'" y1="'+gy.toFixed(1)+'" x2="'+(W-R)+'" y2="'+gy.toFixed(1)+'" stroke="#e2e8f0" stroke-width="1"/>';
    out+='<text x="'+(L-6)+'" y="'+(gy+4).toFixed(1)+'" text-anchor="end" font-family="'+
         'ui-monospace,monospace" font-size="11" fill="#94a3b8">'+fmt(gv, (max-min)<12?1:0)+'</text>';
  }
  /* shaded marked periods (procedures, illness, travel...) */
  (cfg.bands||[]).forEach(function(bd){
    var step2=n>1? (W-L-R)/(n-1) : 0, x0=Math.max(L,X(bd.from)-step2/2), x1=Math.min(W-R,X(bd.to)+step2/2);
    out+='<rect x="'+x0.toFixed(1)+'" y="'+T+'" width="'+Math.max(2,x1-x0).toFixed(1)+'" height="'+(H-T-B)+'" fill="#fde68a" fill-opacity=".45"/>'+
      '<text x="'+(x0+2).toFixed(1)+'" y="'+(T+10)+'" font-family="ui-monospace,monospace" font-size="9.5" fill="#92400e">'+esc(String(bd.label).slice(0,22))+'</text>';
  });
  /* x labels */
  var step=Math.max(1,Math.round(n/5));
  for(i=0;i<n;i+=step)
    out+='<text x="'+X(i).toFixed(1)+'" y="'+(H-6)+'" text-anchor="middle" font-family="ui-monospace,monospace" '+
         'font-size="11" fill="#94a3b8">'+esc(labels[i])+'</text>';
  /* series */
  for(s=0;s<cfg.series.length;s++){
    var ser=cfg.series[s], d=ser.data;
    if(ser.type==="bar"){
      var bw=Math.max(1.2,(W-L-R)/n*0.62), base=Y(Math.max(min,0));
      for(i=0;i<n;i++){ if(d[i]===null||d[i]===undefined) continue;
        var yy=Y(d[i]), top=Math.min(yy,base), hh=Math.max(1,Math.abs(base-yy));
        out+='<rect x="'+(X(i)-bw/2).toFixed(1)+'" y="'+top.toFixed(1)+'" width="'+bw.toFixed(1)+
             '" height="'+hh.toFixed(1)+'" fill="'+ser.color+'"/>';
      }
    } else {
      /* lines break when more than `gap` days separate two points (default 7),
         so a stretch with no entries shows as a gap, not a straight line */
      var path="", last=null, gap=ser.gap===undefined?7:ser.gap;
      for(i=0;i<n;i++){ if(d[i]===null||d[i]===undefined) continue;
        path += ((last!==null && (gap===null || i-last<=gap))?"L":"M")+X(i).toFixed(1)+" "+Y(d[i]).toFixed(1)+" "; last=i; }
      if(path) out+='<path d="'+path.trim()+'" fill="none" stroke="'+ser.color+'" stroke-width="'+
                    (ser.width||2)+'" stroke-linejoin="round" stroke-linecap="round"'+
                    (ser.dash?' stroke-dasharray="'+ser.dash+'"':'')+'/>';
    }
  }
  if(cfg.ref!==null && cfg.ref!==undefined && isFinite(cfg.ref))
    out+='<line x1="'+L+'" y1="'+Y(cfg.ref).toFixed(1)+'" x2="'+(W-R)+'" y2="'+Y(cfg.ref).toFixed(1)+
         '" stroke="#0f172a" stroke-width="1" stroke-dasharray="4 4"/>';
  (cfg.refs||[]).forEach(function(rf){
    if(rf.v===null||rf.v===undefined||!isFinite(rf.v)||rf.v<min||rf.v>max) return;
    out+='<line x1="'+L+'" y1="'+Y(rf.v).toFixed(1)+'" x2="'+(W-R)+'" y2="'+Y(rf.v).toFixed(1)+
         '" stroke="'+rf.color+'" stroke-width="1" stroke-dasharray="2 3"/>'+
         '<text x="'+(W-R-2)+'" y="'+(Y(rf.v)-3).toFixed(1)+'" text-anchor="end" font-family="ui-monospace,monospace" '+
         'font-size="10" fill="'+rf.color+'">'+esc(rf.label)+'</text>';
  });
  out+='<rect id="hit-'+cfg.id+'" x="'+L+'" y="0" width="'+(W-L-R)+'" height="'+H+'" fill="transparent"/>';
  out+='</svg>';
  CHARTS[cfg.id]={ labels:labels, series:cfg.series, dp:cfg.dp||0 };
  return '<div class="chart" data-chart="'+cfg.id+'">'+out+'</div><div class="readout" id="ro-'+cfg.id+'"></div>';
}
function wireCharts(){
  var els=document.querySelectorAll(".chart"), i;
  for(i=0;i<els.length;i++){
    (function(el){
      var id=el.getAttribute("data-chart");
      function move(ev){
        var c=CHARTS[id]; if(!c) return;
        var r=el.getBoundingClientRect();
        var px=((ev.touches?ev.touches[0].clientX:ev.clientX)-r.left)/r.width*600;
        var L=48,R=10,n=c.labels.length;
        var idx=Math.round((px-L)/((600-L-R)/Math.max(1,n-1)));
        idx=Math.max(0,Math.min(n-1,idx));
        var parts=[], k;
        for(k=0;k<c.series.length;k++){
          var v=c.series[k].data[idx];
          if(v!==null&&v!==undefined) parts.push(c.series[k].name+" "+fmt(v,c.dp));
        }
        document.getElementById("ro-"+id).textContent = c.labels[idx]+"  \u00b7  "+(parts.join("   ")||"no entry");
        if(ev.cancelable) ev.preventDefault();
      }
      el.addEventListener("mousemove",move);
      el.addEventListener("touchstart",move,{passive:false});
      el.addEventListener("touchmove",move,{passive:false});
    })(els[i]);
  }
}

/* ================= derived ================= */
function allKeys(){ return Calc.allKeys(S.days); }
function spanDays(){ return Calc.spanDays(S.days,TODAY); }
function seriesFor(range){ return Calc.seriesFor(S.days,TODAY,range); }
function kcalPerLb(){ return num(S.goals.kcalPerLb)||KCAL_PER_LB; }
function tdeeRules(){ var g=S.goals;
  return { minDays:g.tdeeMinDays, minCalCoverage:g.tdeeMinCoverage, minWeighInRate:g.tdeeMinWeighInRate,
           maxGapDays:g.tdeeMaxGap, kcalPerLb:g.kcalPerLb }; }
var CACHE={};   /* cleared on every render */
function tdeeResults(){ return CACHE.tdee || (CACHE.tdee=Calc.tdeeAll(S.days,S.events,TODAY,tdeeRules())); }
function wm(){ return CACHE.wm || (CACHE.wm=Calc.workingMaintenance(S.goals,tdeeResults())); }
function planDay(k){ return Calc.plannedDay(S.plan,k); }
function targetFor(k){ return Calc.dayTarget(planDay(k),S.goals,wm().kcal); }
function calPace(){ return CACHE.cp || (CACHE.cp=Calc.paceTargets(S.days,S.goals.weekStart,TODAY,targetFor)); }
var TYPE_LABEL={ deficit:"Deficit", maintenance:"Maintenance", custom:"Custom", untracked:"Untracked", none:"No plan" };
function typeKey(t){ return t||"none"; }
function longDate(k){ return fromKey(k).toLocaleDateString(undefined,{weekday:"short",month:"short",day:"numeric"}); }
function phaseChip(k){
  var pd=planDay(k), t=targetFor(k);
  return '<span class="ph t-'+typeKey(pd.type)+'">'+TYPE_LABEL[typeKey(pd.type)]+' day'+
    (t!==null? ' \u00b7 '+fmt(t)+' kcal':'')+(pd.label? ' \u00b7 '+esc(pd.label):'')+'</span>';
}
function targetSeries(n){
  return keysBack(fromKey(TODAY),n).map(function(k){ var t=targetFor(k); return t===null?null:t; });
}
function ledger(){ return Calc.ledger(S.days,S.goals.weekStart,TODAY); }
function kcalPerStep(){ return Calc.kcalPerStep(S.days,TODAY); }

/* ================= view pieces ================= */
var WINDOWS=[["1 week",7],["2 weeks",14],["1 month",30],["3 months",91],["6 months",182],
             ["1 year",365],["18 months",548],["2 years",730],["Since start",null]];
var RANGES=[["30d",30],["90d",90],["6mo",182],["1y",365],["All",null]];
var DOW=["Su","Mo","Tu","We","Th","Fr","Sa"];

function card(title,right,body){
  return '<div class="card">'+
    (title!==null? '<div class="ch"><div class="eyebrow">'+title+'</div><div>'+(right||"")+'</div></div>':'')+
    '<div class="cb">'+body+'</div></div>';
}
function big(v,unit,tone){
  return '<div class="big '+(tone||"")+'">'+v+(unit?'<span class="unit">'+unit+'</span>':'')+'</div>';
}
function seg(name,items,current){
  return '<div class="seg">'+items.map(function(it){
    return '<button data-act="'+name+'" data-v="'+(it[1]===null?"null":it[1])+'" class="'+
      ((current===it[1])?"on":"")+'">'+it[0]+'</button>'; }).join("")+'</div>';
}
function strip(p,field,goal,dir,fmtv){
  return '<div class="strip">'+p.weekKeys.map(function(k){
    var d=fromKey(k), v=GET[field](S.days[k]), cls="n", txt="\u2014", gl=(typeof goal==="function")? goal(k) : goal;
    if(v!==null){ cls= gl===null ? "n" : ((dir==="under"? v<=gl : v>=gl)?"u":"o"); txt=fmtv(v); }
    else if(k>TODAY){ cls=""; txt="\u00b7"; }
    return '<div class="'+cls+(k===TODAY?" today":"")+'"><div class="d">'+DOW[d.getDay()]+
           '</div><div class="v">'+txt+'</div></div>';
  }).join("")+'</div>';
}
function compare(field,goal,dir,dp){
  var wNow=trailingWeight(fromKey(TODAY)), a=allKeys(), sp=spanDays();
  var head = field==="weight" ? ["Window","Avg then","Change","lb / wk"]
                              : ["Window","Average","Days logged",(typeof goal==="function"?"vs plan":"vs goal")];
  var rows=WINDOWS.map(function(w){
    var keys = w[1]===null ? (a.length? keysBack(fromKey(TODAY),sp):[]) : keysBack(fromKey(TODAY),w[1]);
    if(field==="weight"){
      var then = w[1]===null
        ? (a.length? agg(keysBack(addDays(fromKey(a[0]),6),7),"weight").avg : null)
        : trailingWeight(addDays(fromKey(TODAY),-w[1]));
      var chg=(then!==null&&wNow!==null)? wNow-then : null;
      var weeks=(w[1]===null? sp:w[1])/7;
      var cls=chg===null?"":(chg<0?"good":"bad");
      return '<tr><td>'+w[0]+'</td><td>'+(then!==null?fmt(then,1):"\u2014")+'</td>'+
             '<td class="'+cls+'">'+signed(chg,1)+'</td>'+
             '<td class="'+cls+'">'+(chg!==null?signed(chg/weeks,2):"\u2014")+'</td></tr>';
    }
    var ag=agg(keys,field);
    var val = field==="burn" ? (keys.length? ag.sum/keys.length : null) : ag.avg;
    var vs;
    if(typeof goal==="function"){
      var dsum=0, dn=0;
      keys.forEach(function(k){ var v2=GET[field](S.days[k]), t2=goal(k); if(v2!==null&&t2!==null){ dsum+=v2-t2; dn++; } });
      vs = dn? dsum/dn : null;
    } else vs=(val!==null&&goal)? val-goal : null;
    var ok = vs===null? null : (dir==="under"? vs<=0 : vs>=0);
    return '<tr><td>'+w[0]+'</td><td>'+(val!==null?fmt(val,dp||0):"\u2014")+'</td>'+
           '<td style="color:var(--mute)">'+ag.count+"/"+(w[1]===null?sp:w[1])+'</td>'+
           '<td class="'+(ok===null?"":(ok?"good":"bad"))+'">'+(vs!==null?signed(vs,dp||0):"\u2014")+'</td></tr>';
  }).join("");
  return '<div class="scroll"><table><thead><tr>'+head.map(function(h){return '<th>'+h+'</th>';}).join("")+
         '</tr></thead><tbody>'+rows+'</tbody></table></div>';
}

/* ================= tabs ================= */
function viewCheckin(){
  var sg=num(S.goals.steps)||0;
  var cp=calPace(), sp=pace("steps",sg), tt=cp.todayTarget, nc=Calc.nextChange(S.plan,TODAY);
  var rec=S.days[entryDate]||{};
  var names=[], seen={};
  allKeys().forEach(function(k){ (S.days[k].workouts||[]).forEach(function(w){
    if(w.name && !seen[w.name]){ seen[w.name]=1; names.push(w.name); } }); });

  var carryTxt = cp.loggedBefore===0 ? "" :
    Math.abs(cp.carry)<25 ? " You\u2019re right on plan so far this week." :
    " You\u2019re "+fmt(Math.abs(Math.round(cp.carry)))+" kcal "+(cp.carry>0?"under":"over")+" plan across "+
      cp.loggedBefore+" logged day"+(cp.loggedBefore===1?"":"s")+" this week.";
  var top = phaseChip(TODAY)+
    (tt===null
      ? big("\u2014","kcal today")+'<p>Untracked day \u2014 no calorie target, and it\u2019s left out of this week\u2019s math. '+
        'Logging what you can still helps the maintenance estimate.</p>'
      : big(fmt(Math.max(0,Math.round(cp.evenSplit))),"kcal today", cp.evenSplit>=tt?"good":"bad")+
        '<p>Today\u2019s planned target is '+fmt(tt)+'.'+carryTxt+(cp.remaining===1? ' Eat this today and the week lands on plan.' :
        ' Eat this on each of the '+cp.remaining+' planned days left and the week lands on plan.')+
        (cp.remaining>1 && cp.loggedBefore? ' Or '+fmt(Math.max(0,Math.round(cp.todayOnly)))+' today if the rest land on their targets.':'')+'</p>')+
    (nc? '<div class="sub">'+TYPE_LABEL[typeKey(nc.type)]+' starts '+esc(longDate(nc.key))+' (in '+nc.inDays+' day'+(nc.inDays===1?"":"s")+').</div>':'')+
    '<div style="margin-top:16px">'+big(fmt(Math.max(0,Math.round(sp.evenSplit))),"steps today",
      sp.evenSplit<=sg?"good":"bad")+
    '<div class="sub">Week to date '+fmt(sp.wtdAvg)+' / day.</div>'+trainingToday()+'</div>'+
    '<div class="grid g2" style="margin-top:16px">'+
      '<div><div class="eyebrow" style="margin-bottom:4px">Calories this week</div>'+
        strip(cp,"calories",targetFor,"under",function(v){return fmt(v);})+'</div>'+
      '<div><div class="eyebrow" style="margin-bottom:4px">Steps this week</div>'+
        strip(sp,"steps",sg,"over",function(v){return fmt(v/1000,1)+"k";})+'</div>'+
    '</div>'+
    (cp.missed>0? '<div class="sub">'+cp.missed+' earlier day'+(cp.missed===1?"":"s")+
      ' this week unlogged \u2014 averages use logged days only.</div>':'');

  var form =
    '<label class="f"><div class="eyebrow">Weight</div><div class="inp">'+
      '<input id="in-weight" type="number" step="0.1" inputmode="decimal" value="'+esc(rec.weight===undefined?"":rec.weight)+'"><span class="u2">lb</span></div></label>'+
    '<label class="f"><div class="eyebrow">Calories</div><div class="inp">'+
      '<input id="in-cal" type="number" inputmode="numeric" value="'+esc(rec.calories===undefined?"":rec.calories)+'"><span class="u2">kcal</span></div></label>'+
    '<label class="f"><div class="eyebrow">Steps</div><div class="inp">'+
      '<input id="in-steps" type="number" inputmode="numeric" value="'+esc(rec.steps===undefined?"":rec.steps)+'"><span class="u2">steps</span></div></label>'+
    '<label class="f"><div class="eyebrow">Protein <span style="color:var(--mute)">\u00b7 optional</span></div><div class="inp">'+
      '<input id="in-protein" type="number" inputmode="numeric" value="'+esc(rec.protein===undefined?"":rec.protein)+'"><span class="u2">g</span></div></label>'+
    moreSection(rec)+
    '<div class="eyebrow" style="margin:18px 0 7px">Workouts</div><div id="wo-list">'+woList()+'</div>'+
    '<div class="row"><input class="nm" id="d-name" placeholder="Add a workout">'+
      '<input class="sm" id="d-min" type="number" inputmode="numeric" placeholder="min">'+
      '<input class="md" id="d-kcal" type="number" inputmode="numeric" placeholder="kcal">'+
      '<button class="btn" data-act="wo-add" style="padding:11px 12px">Add</button></div>'+
    (names.length? '<div class="chips">'+names.slice(0,6).map(function(n){
        return '<button data-act="wo-name" data-v="'+esc(n)+'">'+esc(n)+'</button>'; }).join("")+'</div>':'')+
    '<div style="margin-top:20px"><button class="btn" data-act="save-day" style="width:100%">Save '+
      (entryDate===TODAY?"today":esc(entryDate))+'</button></div>';

  var dateCtl='<input type="date" id="entry-date" value="'+esc(entryDate)+'" max="'+TODAY+
              '" style="font-family:var(--mono);font-size:16px;border:1px solid var(--line);padding:7px;min-height:40px">';
  return card("Today's number",null,top)+card("Log a day",dateCtl,form);
}
var WO_FIELDS=[["distanceMi","Distance","mi","0.01"],["avgHr","Avg HR","bpm","1"],["maxHr","Max HR","bpm","1"],
                 ["paceMinMi","Avg pace","min/mi","text"],["elevFt","Elevation gain","ft","1"],["contRunMin","Longest continuous running","min","1"]];
/* Optional extras on check-in: other macros, recovery and symptoms, notes. Collapsed unless the day has some. */
function scaleSel(id,lo,hi,val,lowTxt,highTxt){
  var o='<option value="">\u2014</option>', i;
  for(i=lo;i<=hi;i++) o+='<option value="'+i+'"'+(num(val)===i?" selected":"")+'>'+i+(i===lo&&lowTxt?' \u00b7 '+lowTxt:'')+(i===hi&&highTxt?' \u00b7 '+highTxt:'')+'</option>';
  return '<select id="'+id+'">'+o+'</select>';
}
function moreSection(rec){
  var r=rec.recovery||{}, has=["carbs","fat","fiber","notes"].some(function(k){ return rec[k]!==undefined&&rec[k]!==""; }) ||
    Object.keys(r).length>0;
  function nf(id,label,val,unit,step){ return '<label class="f"><div class="eyebrow">'+label+'</div><div class="inp"><input id="'+id+
    '" type="number" step="'+(step||1)+'" inputmode="decimal" value="'+esc(val===undefined||val===null?"":val)+'"><span class="u2">'+unit+'</span></div></label>'; }
  function sf(id,label,lo,hi,val,a,b){ return '<label class="f"><div class="eyebrow">'+label+'</div><div class="inp">'+scaleSel(id,lo,hi,val,a,b)+'</div></label>'; }
  return '<details class="more"'+(has?" open":"")+'><summary>More \u00b7 macros, recovery, notes</summary>'+
    '<div class="grid g3" style="gap:8px;margin-top:10px">'+nf("in-carbs","Carbs",rec.carbs,"g")+nf("in-fat","Fat",rec.fat,"g")+nf("in-fiber","Fiber",rec.fiber,"g")+'</div>'+
    '<div class="grid g2" style="gap:8px">'+
      sf("rc-energy","Energy",1,5,r.energy,"very low","great")+nf("rc-sleep","Sleep",r.sleepH,"h","0.25")+
      sf("rc-soreness","Muscle soreness",0,10,r.soreness,"none","worst")+sf("rc-recovered","Feel recovered",1,5,r.recovered,"not at all","fully")+
      sf("rc-foot","Foot / plantar fascia",0,10,r.foot,"none","worst")+sf("rc-knee","Knee",0,10,r.knee,"none","worst")+
    '</div>'+
    '<label class="f"><div class="eyebrow">Notes \u00b7 symptoms, how the day went</div><textarea id="in-notes" rows="3" '+
      'style="font-family:var(--sans);font-size:16px;background:#fff">'+esc(rec.notes||"")+'</textarea></label>'+
    '<p class="fine">All optional. For your own tracking \u2014 not diagnosis or exercise clearance.</p></details>';
}
function woList(){
  if(!entryWorkouts.length) return "";
  return entryWorkouts.map(function(w,i){
    var wc=Calc.workoutCategory(w,S.categoryMap);
    var row='<div class="row"><input class="nm wo-n" data-i="'+i+'" value="'+esc(w.name||"")+'" placeholder="Workout">'+
      '<input class="sm wo-m" data-i="'+i+'" type="number" inputmode="numeric" value="'+esc(w.minutes===null||w.minutes===undefined?"":w.minutes)+'" placeholder="min">'+
      '<input class="md wo-k" data-i="'+i+'" type="number" inputmode="numeric" value="'+esc(w.kcal===null||w.kcal===undefined?"":w.kcal)+'" placeholder="kcal">'+
      '<button class="x" data-act="wo-del" data-v="'+i+'">\u00d7</button></div>'+
      '<div style="display:flex;justify-content:space-between;align-items:center;margin:-3px 0 8px">'+
        '<span class="fine">'+esc(catLabel(wc.cat))+(wc.source==="suggested"?' \u00b7 suggested':'')+'</span>'+
        '<button class="x" data-act="wo-more" data-v="'+i+'" style="font-size:10.5px;font-family:var(--mono);letter-spacing:.1em">'+(w._open?"HIDE DETAILS":"DETAILS")+'</button></div>';
    if(!w._open) return row;
    var f=function(k){ return w[k]===null||w[k]===undefined?"":w[k]; }, z=w.zoneMin||[], j;
    var det='<div style="border-left:2px solid var(--line);padding:4px 0 6px 10px;margin:0 0 12px">'+
      '<label class="f"><div class="eyebrow">Category</div><div class="inp"><select class="wo-f" data-i="'+i+'" data-f="category">'+
        catOptions(w.category||"",true,Calc.workoutCategory({name:w.name},S.categoryMap).cat)+'</select></div></label>'+
      '<div class="grid g2" style="gap:8px">'+WO_FIELDS.map(function(x){
        return '<label class="f" style="margin:0"><div class="eyebrow">'+x[1]+'</div><div class="inp"><input class="wo-f" data-i="'+i+'" data-f="'+x[0]+'" '+
          (x[3]==="text"? 'type="text" placeholder="mm:ss"' : 'type="number" step="'+x[3]+'" inputmode="decimal"')+' value="'+esc(f(x[0]))+'"><span class="u2">'+x[2]+'</span></div></label>'; }).join("")+
        '<label class="f" style="margin:0"><div class="eyebrow">Effort (1\u201310)</div><div class="inp"><select class="wo-f" data-i="'+i+'" data-f="rpe"><option value="">\u2014</option>'+
          [1,2,3,4,5,6,7,8,9,10].map(function(n){ return '<option value="'+n+'"'+(+f("rpe")===n?" selected":"")+'>'+n+'</option>'; }).join("")+'</select></div></label>'+
      '</div>'+
      '<div class="eyebrow" style="margin:10px 0 4px">Heart-rate zone minutes</div><div class="row">';
    for(j=0;j<5;j++) det+='<input class="sm wo-z" data-i="'+i+'" data-z="'+j+'" type="number" inputmode="numeric" placeholder="Z'+(j+1)+'" value="'+esc(z[j]===null||z[j]===undefined?"":z[j])+'" style="width:0;flex:1">';
    det+='</div><label class="f"><div class="eyebrow">Notes</div><div class="inp"><input class="wo-f" data-i="'+i+'" data-f="notes" type="text" value="'+esc(f("notes"))+'" style="font-family:var(--sans);font-size:16px"></div></label></div>';
    return row+det;
  }).join("");
}

function viewDash(){
  var sg=num(S.goals.steps)||0, bg=num(S.goals.burn)||0;
  var cp=calPace(), sp=pace("steps",sg), nc=Calc.nextChange(S.plan,TODAY), tt=cp.todayTarget;
  var wNow=trailingWeight(fromKey(TODAY)), wPrev=trailingWeight(addDays(fromKey(TODAY),-7));
  var wk=cp.weekKeys, burnTotal=wk.reduce(function(t,k){ return t+(dayBurn(S.days[k])||0); },0);
  var sess=wk.reduce(function(t,k){ return t+((S.days[k]&&S.days[k].workouts)?S.days[k].workouts.length:0); },0);
  var out='<div class="grid g2 g4">';
  out+=card("Weight \u00b7 7-day avg",null, big(fmt(wNow,1),"lb")+'<div class="sub '+
        ((wNow!==null&&wPrev!==null)?(wNow-wPrev<0?"good":"bad"):"")+'">'+
        ((wNow!==null&&wPrev!==null)? signed(wNow-wPrev,1)+" lb vs last week":"no prior week")+'</div>');
  out+=card("Diet phase \u00b7 today",null, phaseChip(TODAY).replace('margin-bottom:12px','')+
        big(tt===null?"\u2014":fmt(tt),"kcal target")+
        '<div class="sub">'+(nc? TYPE_LABEL[typeKey(nc.type)]+' from '+esc(longDate(nc.key)):'no change planned')+'</div>');
  out+=card("Intake \u00b7 week to date",null, big(fmt(cp.wtdAvg),"kcal/day",
        cp.wtdAvg===null?"":(cp.wtdAvg<=cp.wtdTargetAvg?"good":"bad"))+
        '<div class="sub">planned '+fmt(cp.wtdTargetAvg)+' \u00b7 '+cp.wtdCount+' day'+(cp.wtdCount===1?"":"s")+'</div>'+
        (function(){ var pr=agg(cp.weekKeys.filter(function(k){ return k<=TODAY; }),"protein"), pgl=num(S.goals.proteinG);
          return '<div class="sub">protein '+(pr.count? fmt(pr.avg)+' g/day ('+pr.count+' d)' : 'not logged')+(pgl?' \u00b7 goal '+fmt(pgl)+' g':'')+'</div>'; })());
  out+=card("Steps \u00b7 week to date",null, big(fmt(sp.wtdAvg),"/day",
        sp.wtdAvg===null?"":(sp.wtdAvg>=sg?"good":"bad"))+'<div class="sub">goal '+fmt(sg)+'</div>');
  var xt=exTotals(cp.weekKeys), rg=goalVal("resistancePerWk"), ag=goalVal("aerobicPerWk"), mg=goalVal("aerobicMinPerWk");
  var vS=Calc.measureSummary(S.measures,"vo2"), rS=Calc.measureSummary(S.measures,"rhr");
  out+=card("Fitness \u00b7 latest",null,
        '<div class="sub" style="margin-top:0">VO\u2082 MAX \u00b7 ESTIMATE</div>'+big(vS? fmt(vS.last.value,1):"\u2014","ml/kg/min")+
        '<div class="sub">'+(vS? esc(vS.last.date)+(vS.changeFirst!==null?' \u00b7 '+signed(vS.changeFirst,1)+' since first':''):'not recorded')+
          ' \u00b7 goal '+fmt(num(S.goals.vo2Goal),1)+'</div>'+
        '<div class="sub">RESTING HR</div>'+big(rS? fmt(rS.last.value):"\u2014","bpm")+
        '<div class="sub">'+(rS? esc(rS.last.date):'not recorded')+'</div>');
  out+=card("Training \u00b7 this week",null,
        '<div class="sub" style="margin-top:0">RESISTANCE</div>'+big(xt.resistance+(rg?' / '+rg:''),"sessions",vsGoal(xt.resistance,rg))+
        '<div class="sub">AEROBIC</div>'+big(xt.aerobic+(ag?' / '+ag:''),"sessions",vsGoal(xt.aerobic,ag))+
        '<div class="sub">'+fmt(xt.aerobicMin)+(mg?' / '+fmt(mg):'')+' aerobic min \u00b7 '+fmt(burnTotal)+' workout kcal</div>');
  out+='</div>';

  out+=maintenanceCard();

  var pw=wm().window;
  if(pw && pw.quality==="good" && pw.lbPerWeek!==null){
    var target=num(S.goals.lossRate)||0, rate=-pw.lbPerWeek, diff=rate-target, kc=diff*kcalPerLb(), kps=kcalPerStep();
    var txt;
    if(diff>0.15) txt="You're dropping about "+fmt(rate,2)+" lb/wk against a "+fmt(target,1)+
      " lb/wk target. That's roughly "+fmt(Math.round(Math.abs(kc)/50)*50)+
      " kcal of slack across the week \u2014 a bigger dinner or a rest day fits without moving the trend.";
    else if(diff<-0.15) txt="You're running about "+fmt(Math.abs(diff),2)+" lb/wk behind target. Closing it takes roughly "+
      fmt(Math.round(Math.abs(kc)/7/25)*25)+" kcal/day \u2014 either off the plate, or about "+
      fmt(Math.round(Math.abs(kc)/7/kps/500)*500)+" more steps a day.";
    else txt="You're tracking within a rounding error of your "+fmt(target,1)+
      " lb/wk target. Nothing to change \u2014 keep the inputs where they are.";
    out+=card("Where that leaves you",null,
      big((kc>0?"+":"")+fmt(Math.round(kc/50)*50),"kcal of room this week",kc>0?"good":"bad")+
      '<p>'+txt+'</p><div class="sub">Based on the '+pw.n+'-day weight trend. Step conversion assumes \u2248'+
      kps.toFixed(3)+' kcal/step at '+fmt(wNow,0)+' lb.</div>');
  }

  var s=seriesFor(RANGE), charts;
  if(!s) charts='<div class="fine">Nothing logged yet.</div>';
  else charts=
    '<div class="eyebrow">Weight \u00b7 lb</div>'+
      chart({id:"d1",labels:s.labels,bands:Calc.eventBands(S.events,s.keys),h:150,dp:1,series:[
        {name:"daily",data:s.weight,color:"#cbd5e1",width:1},
        {name:"7-day",data:s.wAvg,color:"#0f172a",width:2.4}]})+
    '<div class="eyebrow" style="margin-top:14px">Intake \u00b7 kcal</div>'+
      chart({id:"d2",labels:s.labels,bands:Calc.eventBands(S.events,s.keys),h:150,series:[
        {name:"target",data:targetSeries(s.labels.length),color:"#94a3b8",width:1.2,gap:null},
        {name:"7-day",data:s.cAvg,color:"#0f766e",width:2.4}]})+
    '<div class="eyebrow" style="margin-top:14px">Steps</div>'+
      chart({id:"d3",labels:s.labels,bands:Calc.eventBands(S.events,s.keys),h:150,ref:num(S.goals.steps),series:[
        {name:"7-day",data:s.sAvg,color:"#b45309",width:2.4}]})+
    '<div class="eyebrow" style="margin-top:14px">Workout kcal</div>'+
      chart({id:"d4",labels:s.labels,bands:Calc.eventBands(S.events,s.keys),h:150,zero:true,series:[
        {name:"burned",data:s.burn,color:"#9f1239",type:"bar"}]});
  out+=card("Everything on one timeline",seg("range",RANGES,RANGE),charts);

  var lg=ledger(), rows=lg.slice(0,26).map(function(r){
    return '<tr><td>'+r.label+'</td><td>'+fmt(r.weight,1)+'</td>'+
      '<td class="'+(r.dW===null?"":(r.dW<0?"good":"bad"))+'">'+signed(r.dW,1)+'</td>'+
      '<td>'+fmt(r.cal)+'</td><td>'+fmt(r.steps)+'</td><td>'+fmt(r.burn)+
      '</td><td style="color:var(--slate)">'+fmt(r.est)+'</td></tr>'; }).join("");
  out+=card("Week by week",null,
    '<div class="scroll"><table><thead><tr>'+
    ["Week of","Avg wt","\u0394 wt","Avg kcal","Avg steps","Workout kcal","Est. maint."]
      .map(function(h){return '<th>'+h+'</th>';}).join("")+'</tr></thead><tbody>'+
    (rows||'<tr><td colspan="7" class="fine">Log a few days and the weeks stack up here.</td></tr>')+
    '</tbody></table></div>'+
    '<p class="fine">A single week\u2019s estimated maintenance swings with water weight. Read the column as a trend '+
    'across several rows, not as a number for any one week.</p>');
  return out;
}

/* ---------- Phase 1: maintenance estimate ---------- */
function shortDate(k){ var d=fromKey(k); return (d.getMonth()+1)+"/"+d.getDate(); }
var QUALITY={ good:["Good","good"], low:["Rough","warn"], insufficient:["Not enough data","bad"] };
function maintenanceCard(){
  var res=tdeeResults(), wm=Calc.workingMaintenance(S.goals,res), k=kcalPerLb();
  var src = wm.source==="manual" ? "Manual override (set on the Data tab)."
    : wm.source==="estimated" ? "From the "+wm.window.n+"-day estimate \u2014 data quality "+QUALITY[wm.window.quality][0].toLowerCase()+
        (wm.window.ci!==null? ", \u00b1"+fmt(Math.round(wm.window.ci/10)*10)+" kcal (95% range)":"")+"."
    : wm.source==="initial" ? "Your starting setting. Neither the 28- nor the 42-day window has enough consistent logging for an estimate yet."
    : "No estimate yet.";
  var loss=num(S.goals.lossRate)||0;
  var top='<div class="grid g2">'+
    '<div><div class="eyebrow">Working maintenance</div>'+
      big(wm.kcal!==null? fmt(Math.round(wm.kcal/10)*10):"\u2014","kcal/day")+'<div class="sub">'+src+'</div></div>'+
    '<div><div class="eyebrow">To lose '+fmt(loss,1)+' lb/wk</div>'+
      big(wm.kcal!==null? fmt(Math.round((wm.kcal-loss*k/7)/10)*10):"\u2014","kcal/day")+
      '<div class="sub">your deficit-day target is '+fmt(num(S.goals.calories))+'</div></div></div>';
  var rows=res.map(function(r){
    var q=QUALITY[r.quality], ok=r.quality!=="insufficient";
    return '<tr><td>'+r.n+'d</td>'+
      '<td>'+(ok? fmt(Math.round(r.est/10)*10)+(r.ci!==null?'<span style="color:var(--mute)"> \u00b1'+fmt(Math.round(r.ci/10)*10)+'</span>':''):"\u2014")+'</td>'+
      '<td class="'+q[1]+'">'+q[0]+'</td>'+
      '<td>'+(r.lbPerWeek===null?"\u2014":signed(r.lbPerWeek,2))+'</td>'+
      '<td>'+fmt(r.intake)+'</td><td>'+Math.round(r.coverage*100)+'%</td><td>'+r.weighIns+'</td>'+
      '<td>'+shortDate(r.start)+'\u2013'+shortDate(r.end)+'</td></tr>';
  }).join("");
  var notes=res.filter(function(r){ return r.problems.length || r.quality==="low" || r.excludedDays; }).map(function(r){
    var bits=[];
    if(r.problems.length) bits.push(r.problems.join("; ")+(r.est!==null? " \u2014 raw calculation "+fmt(Math.round(r.est/10)*10)+" kcal, not reliable":""));
    if(r.quality==="low") bits.push(r.n<28? "short window: water and glycogen shifts can move this by several hundred kcal":"wide uncertainty range");
    if(r.excludedDays) bits.push(r.excludedDays+" day"+(r.excludedDays===1?"":"s")+" in left-out periods");
    return '<div><strong>'+r.n+'-day:</strong> '+esc(bits.join(". "))+'.</div>';
  }).join("");
  var end=res[0].end;
  var body=top+
    '<div class="scroll" style="margin-top:16px"><table><thead><tr>'+
    ["Window","Maint.","Quality","lb/wk","Avg kcal","Logged","Weigh-ins","Dates"].map(function(h){return '<th>'+h+'</th>';}).join("")+
    '</tr></thead><tbody>'+rows+'</tbody></table></div>'+
    (notes? '<div class="fine" style="margin-top:10px;line-height:1.6">'+notes+'</div>':'')+
    '<p class="fine">Calculated '+esc(TODAY)+' from days through '+esc(end)+
    (end!==TODAY? ' (today is left out until its calories are logged)':'')+
    '. Maintenance = average <em>logged</em> intake \u2212 weight trend \u00d7 '+fmt(k)+' kcal/lb, with the trend fitted by '+
    'regression across actual dates. Days without calories are skipped, never counted as zero. Workout calories are not '+
    'added \u2014 they\u2019re already reflected in what the scale did. The '+fmt(k)+' kcal/lb figure is an approximation: '+
    'early in a deficit, and around salty or high-carb days, water and glycogen move the scale more than fat does, and '+
    'under-logged intake pulls the estimate down. Rules and left-out periods are on the Data tab.</p>';
  return card("Maintenance calories \u00b7 estimate",null,body);
}

/* ---------- Phase 1: weight analytics ---------- */
function viewWeight(){
  var g=S.goals, wNow=trailingWeight(fromKey(TODAY)), a=allKeys().slice().reverse(), last=null, lastKey=null, i;
  for(i=0;i<a.length;i++){ if(GET.weight(S.days[a[i]])!==null){ last=GET.weight(S.days[a[i]]); lastKey=a[i]; break; } }
  var tgt=num(g.weightTarget), h=num(g.heightIn), start=num(g.startWeight), s=seriesFor(RANGE);
  var end=lastKey||TODAY, gapMax=num(g.tdeeMaxGap)||7,
      t14=Calc.weightTrend(S.days,end,14,null,gapMax), t28=Calc.weightTrend(S.days,end,28,null,gapMax);
  var bmiNow=Calc.bmi(wNow,h), bmiGoal=Calc.bmi(tgt,h), w30=Calc.weightAtBmi(30,h);
  var lost=(start!==null&&wNow!==null)? start-wNow : null;
  var ttg=Calc.timeToGoal(wNow,tgt,t28?t28.lbPerWeek:null,TODAY);
  function tile(label,kind,val,unit,sub,tone){
    return '<div><div class="eyebrow">'+label+' <span style="color:var(--mute)">\u00b7 '+kind+'</span></div>'+
      big(val,unit,tone)+(sub?'<div class="sub">'+sub+'</div>':'')+'</div>';
  }
  function trendTile(label,t){
    return tile(label,"calculated", t? signed(t.lbPerWeek,2):"\u2014","lb/wk",
      t? t.n+" weigh-ins, "+shortDate(t.start)+"\u2013"+shortDate(t.end) : "not enough weigh-ins, or a gap longer than "+gapMax+" days",
      t? (t.lbPerWeek<0?"good":"bad") : "");
  }
  var out='<div class="grid g3">'+
    card("7-day average",null,big(fmt(wNow,1),"lb")+'<div class="sub">calculated from recorded weights</div>')+
    card("Last entry",null,big(fmt(last,1),"lb")+'<div class="sub">recorded'+(lastKey?' '+esc(lastKey):'')+'</div>')+
    card("To target",null,big((tgt&&wNow)?fmt(wNow-tgt,1):"\u2014","lb")+'<div class="sub">goal '+fmt(tgt,1)+' lb</div>')+'</div>';

  out+=card("Progress",null,'<div class="grid g2">'+
    tile("Change since start","calculated", lost!==null? signed(-lost,1):"\u2014","lb",
      start!==null? "from "+fmt(start,1)+" lb on "+esc(g.startDate||"start")+(lost!==null? " \u00b7 "+signed(-lost/start*100,1)+"% of starting weight":"") : "set a starting weight on the Data tab",
      lost===null?"":(lost>0?"good":"bad"))+
    tile("BMI now","calculated", bmiNow!==null? fmt(bmiNow,1):"\u2014","",
      h? "7-day average at "+fmt(h,1)+" in" : "add your height on the Data tab", bmiNow===null?"":(bmiNow<30?"good":""))+
    tile("BMI below 30","calculated", w30!==null? fmt(w30,1):"\u2014","lb",
      (w30!==null&&wNow!==null)? (wNow>=w30? fmt(wNow-w30,1)+" lb to go" : fmt(w30-wNow,1)+" lb under") : "",
      "")+
    tile("BMI at goal","calculated", bmiGoal!==null? fmt(bmiGoal,1):"\u2014","",
      tgt? "at "+fmt(tgt,1)+" lb"+(bmiGoal!==null&&bmiGoal>=30?" \u2014 still \u2265 30":"") : "set a goal weight", bmiGoal!==null&&bmiGoal>=30?"warn":"")+
    trendTile("14-day trend",t14)+trendTile("28-day trend",t28)+
    tile("Time to goal","estimate", ttg&&ttg.weeks!==null? fmt(ttg.weeks,0):"\u2014", ttg&&ttg.weeks!==null?"weeks":"",
      ttg&&ttg.weeks!==null&&ttg.weeks>0? "around "+esc(ttg.date)+" if the 28-day trend held in a straight line" :
      ttg&&ttg.weeks===0? "at or below goal" :
      (ttg? "the 28-day trend isn\u2019t heading down" : "needs a 28-day trend and a goal weight"))+
    '</div><p class="fine">Recorded = what you entered. Calculated = arithmetic on your entries. Estimate = depends on assumptions '+
    'and is not a prediction. Trends are regression lines across actual dates, so a missing day isn\u2019t treated as a zero.</p>');

  out+=card("Trend",seg("range",RANGES,RANGE), s? chart({id:"w1",labels:s.labels,bands:Calc.eventBands(S.events,s.keys),h:210,dp:1,ref:tgt,
      refs:[{v:w30,label:"BMI 30",color:"#b45309",include:true}],series:[
      {name:"daily",data:s.weight,color:"#cbd5e1",width:1},
      {name:"7-day",data:s.wAvg,color:"#0f172a",width:2.6}]})+
      '<div class="fine">Lines break where there are more than 7 days without a weigh-in. Dashed black: goal. Dotted amber: BMI 30.</div>'
      : '<div class="fine">Nothing logged yet.</div>');

  var mrows=Calc.monthlyWeights(S.days).slice(0,18).map(function(r){
    var d=fromKey(r.month+"-01");
    return '<tr><td>'+d.toLocaleDateString(undefined,{month:"short",year:"numeric"})+'</td><td>'+fmt(r.avg,1)+'</td>'+
      '<td class="'+(r.change===null?"":(r.change<0?"good":"bad"))+'">'+signed(r.change,1)+'</td>'+
      '<td style="color:var(--mute)">'+r.count+'</td></tr>'; }).join("");
  out+=card("Month by month",null,'<div class="scroll"><table><thead><tr>'+
    ["Month","Avg wt","Change","Weigh-ins"].map(function(x){return '<th>'+x+'</th>';}).join("")+
    '</tr></thead><tbody>'+(mrows||'<tr><td colspan="4" class="fine">No weights yet.</td></tr>')+'</tbody></table></div>'+
    '<p class="fine">Averages of the weigh-ins in each calendar month. A month with only a few weigh-ins is a rough number.</p>');

  out+=card("Now vs then",null,compare("weight")+
    '<p class="fine">Both columns are 7-day averages, so a heavy-salt Saturday doesn\u2019t masquerade as progress.</p>');
  return out;
}
/* ---------- Phase 2: diet-phase plan & projection ---------- */
var CAL_MONTH = TODAY.slice(0,7), SEL_DAY = null;
var PATTERN_LABEL = { "3:1":"3 weeks deficit, 1 week maintenance", "3:2":"3 weeks deficit, 2 weeks maintenance",
                      "2:1":"2 weeks deficit, 1 week maintenance", "continuous":"Continuous deficit", "custom":"Custom" };
function shortK(t){ return t===null? "" : (t>=1000? fmt(t/1000,1)+"k" : fmt(t)); }
function typeOptions(sel,withFollow){
  return (withFollow? '<option value=""'+(!sel?" selected":"")+'>Follow the schedule</option>':'')+
    ["deficit","maintenance","custom","untracked"].map(function(t){
      return '<option value="'+t+'"'+(sel===t?" selected":"")+'>'+TYPE_LABEL[t]+'</option>'; }).join("");
}
function legend(){
  return '<div class="legend">'+["deficit","maintenance","custom","untracked"].map(function(t){
    return '<span class="t-'+t+'">'+TYPE_LABEL[t]+'</span>'; }).join("")+'<span class="t-none" style="border:1px solid var(--line)">No plan</span></div>';
}
function calendar(){
  var m=fromKey(CAL_MONTH+"-01"), ws=+S.goals.weekStart, first=startOfWeek(m,ws), i, out='<div class="cal">';
  for(i=0;i<7;i++) out+='<div class="h">'+DOW[(ws+i)%7]+'</div>';
  for(i=0;i<42;i++){
    var d=addDays(first,i), k=toKey(d);
    if(i%7===0 && i>0 && k.slice(0,7)>CAL_MONTH) break;
    var pd=planDay(k), t=targetFor(k), cls="t-"+typeKey(pd.type);
    if(k.slice(0,7)!==CAL_MONTH) cls+=" out";
    if(k===TODAY) cls+=" today";
    if(k===SEL_DAY) cls+=" sel";
    out+='<button class="'+cls+'" data-act="cal-day" data-v="'+k+'">'+
      (pd.source==="override"?'<span class="ov"></span>':'')+
      '<span class="dn">'+d.getDate()+'</span><span class="dk">'+(pd.type==="untracked"?"\u2014":shortK(t))+'</span></button>';
  }
  return out+'</div>';
}
function dayEditor(){
  if(!SEL_DAY) return '<p class="fine">Tap a day to change it \u2014 holidays, birthdays, travel.</p>';
  var pd=planDay(SEL_DAY), t=targetFor(SEL_DAY), ov=(S.plan.overrides||{})[SEL_DAY], c=GET.calories(S.days[SEL_DAY]);
  var src = pd.source==="override"? "changed for this day" : pd.source==="block"? "from a schedule block" :
            pd.source==="cycle"? "from the repeating cycle" : "nothing planned";
  return '<div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line2)">'+
    '<div class="eyebrow">'+esc(longDate(SEL_DAY))+'</div>'+
    '<div class="sub" style="margin-bottom:10px">'+TYPE_LABEL[typeKey(pd.type)]+(t!==null?' \u00b7 '+fmt(t)+' kcal':'')+' \u00b7 '+src+
      (c!==null? ' \u00b7 logged '+fmt(c)+' kcal':'')+'</div>'+
    '<div class="grid g3">'+
      '<label class="f"><div class="eyebrow">Day type</div><div class="inp"><select id="ov-type">'+typeOptions(ov&&ov.type,true)+'</select></div></label>'+
      '<label class="f"><div class="eyebrow">Custom target</div><div class="inp"><input id="ov-kcal" type="number" inputmode="numeric" value="'+
        esc(ov&&ov.kcal!==undefined&&ov.kcal!==null?ov.kcal:"")+'" placeholder="custom only"><span class="u2">kcal</span></div></label>'+
      '<label class="f"><div class="eyebrow">Note</div><div class="inp"><input id="ov-label" type="text" value="'+esc(ov&&ov.label||"")+
        '" placeholder="optional" style="font-family:var(--sans);font-size:16px"></div></label>'+
    '</div><button class="btn" data-act="ov-save">Save day</button> <button class="btn ghost" data-act="ov-close">Close</button></div>';
}
function scheduleCard(){
  var P=S.plan, c=P.cycle||{};
  var rows=(P.blocks||[]).map(function(b,i){ return {b:b,i:i}; }).sort(function(x,y){ return x.b.start<y.b.start?-1:1; })
    .map(function(o){ var b=o.b;
      return '<tr><td>'+esc(b.start)+' \u2192 '+esc(b.end||b.start)+'</td><td><span class="ph t-'+typeKey(b.type)+'" style="margin:0">'+
        TYPE_LABEL[typeKey(b.type)]+(b.type==="custom"&&b.kcal?' '+fmt(b.kcal):'')+'</span></td>'+
        '<td style="white-space:normal;text-align:left">'+esc(b.label||"")+'</td>'+
        '<td><button class="x" data-act="blk-del" data-v="'+o.i+'">\u00d7</button></td></tr>'; }).join("");
  var pat=c.pattern||"3:1";
  return card("Schedule",null,
    '<div class="eyebrow" style="margin-bottom:6px">Blocks</div>'+
    (rows? '<div class="scroll"><table><thead><tr>'+["Dates","Type","Note",""].map(function(h){return '<th>'+h+'</th>';}).join("")+
      '</tr></thead><tbody>'+rows+'</tbody></table></div>' : '<p class="fine" style="margin-top:0">No blocks.</p>')+
    '<div class="grid g2" style="margin-top:12px">'+
      '<label class="f"><div class="eyebrow">From</div><div class="inp"><input id="blk-start" type="date"></div></label>'+
      '<label class="f"><div class="eyebrow">To</div><div class="inp"><input id="blk-end" type="date"></div></label>'+
      '<label class="f"><div class="eyebrow">Type</div><div class="inp"><select id="blk-type">'+typeOptions("maintenance",false)+'</select></div></label>'+
      '<label class="f"><div class="eyebrow">Custom target</div><div class="inp"><input id="blk-kcal" type="number" inputmode="numeric" placeholder="custom only"><span class="u2">kcal</span></div></label>'+
    '</div>'+
    '<label class="f"><div class="eyebrow">Note</div><div class="inp"><input id="blk-label" type="text" placeholder="e.g. Vacation" style="font-family:var(--sans);font-size:16px"></div></label>'+
    '<button class="btn ghost" data-act="blk-add">Add block</button>'+
    '<div class="eyebrow" style="margin:22px 0 6px">Repeating cycle</div>'+
    '<div class="grid g2">'+
      '<label class="f"><div class="eyebrow">Pattern</div><div class="inp"><select id="cyc-pattern">'+
        Object.keys(PATTERN_LABEL).map(function(k){ return '<option value="'+k+'"'+(pat===k?" selected":"")+'>'+PATTERN_LABEL[k]+'</option>'; }).join("")+
      '</select></div></label>'+
      '<label class="f"><div class="eyebrow">Starts</div><div class="inp"><input id="cyc-anchor" type="date" value="'+esc(c.anchor||"")+'"></div></label>'+
      '<label class="f"><div class="eyebrow">Deficit weeks (custom)</div><div class="inp"><input id="cyc-d" type="number" min="0" inputmode="numeric" value="'+esc(c.deficitWeeks)+'"><span class="u2">wk</span></div></label>'+
      '<label class="f"><div class="eyebrow">Maintenance weeks (custom)</div><div class="inp"><input id="cyc-m" type="number" min="0" inputmode="numeric" value="'+esc(c.maintWeeks)+'"><span class="u2">wk</span></div></label>'+
    '</div><button class="btn ghost" data-act="cyc-save">Save cycle</button>'+
    '<p class="fine">Order of precedence: a single-day change, then a block (the most recently added wins if blocks overlap), '+
    'then the repeating cycle from its start date. Before the plan begins, days use the deficit-day target.</p>');
}
function trendWeight(){ return trailingWeight(fromKey(TODAY)); }
function runProjection(over){
  var g=S.goals, o={ today:TODAY, startWeight:trendWeight(), goal:num(g.weightTarget), maint0:wm().kcal,
    deficitKcal:num(g.calories), kcalPerLb:kcalPerLb(), adjust:g.projAdjust!==false, dropPerLb:num(g.projDropPerLb)||0,
    heightIn:num(g.heightIn), typeFor:planDay, horizonDays:730,
    minDays: g.eventDate&&g.eventDate>TODAY? Calc.daysBetween(TODAY,g.eventDate) : 0 }, k;
  for(k in (over||{})) o[k]=over[k];
  return Calc.project(o);
}
function patternFrom(pattern){
  var pr=Calc.PATTERNS[pattern];
  var P={ blocks:[], overrides:{}, cycle:{ pattern:pattern, deficitWeeks:pr[0], maintWeeks:pr[1], anchor:TODAY } };
  return function(k){ return Calc.plannedDay(P,k); };
}
function projectionCard(){
  var g=S.goals, w0=trendWeight(), W=wm(), goal=num(g.weightTarget), ev=g.eventDate, h=num(g.heightIn);
  if(w0===null || W.kcal===null || num(g.calories)===null)
    return card("Weight projection \u00b7 illustrative",null,'<p class="fine">Needs a recent 7-day average weight, a maintenance estimate and a deficit-day target.</p>');
  var base=runProjection();
  function when(k){ return k? esc(fromKey(k).toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"})) : "beyond 2 years"; }
  var evW = ev&&ev>TODAY? base.weightOn(ev) : null;
  var wk12 = base.series[83]? (base.series[83].w-w0)/12 : null;
  var tiles='<div class="grid g2">'+
    '<div><div class="eyebrow">Goal '+fmt(goal,1)+' lb \u00b7 estimate</div>'+big(base.goalDate?when(base.goalDate):"\u2014","")+
      '<div class="sub">'+(base.goalDate? Math.round(Calc.daysBetween(TODAY,base.goalDate)/7)+' weeks from now':'not reached within 2 years on this plan')+'</div></div>'+
    '<div><div class="eyebrow">BMI below 30 \u00b7 estimate</div>'+big(base.bmi30Date?when(base.bmi30Date):(w0<Calc.weightAtBmi(30,h)?"now":"\u2014"),"")+
      '<div class="sub">at '+fmt(Calc.weightAtBmi(30,h),1)+' lb</div></div>'+
    (evW!==null? '<div><div class="eyebrow">'+esc(g.eventName||"Event")+' \u00b7 estimate</div>'+big(fmt(evW,1),"lb")+
      '<div class="sub">'+when(ev)+' \u00b7 BMI '+fmt(Calc.bmi(evW,h),1)+'</div></div>':'')+
    '<div><div class="eyebrow">Next 12 weeks \u00b7 estimate</div>'+big(wk12===null?"\u2014":signed(wk12,2),"lb/wk avg")+
      '<div class="sub">starting from '+fmt(w0,1)+' lb (7-day average)</div></div></div>';
  /* chart: last 60 days of 7-day average, then the projection */
  var hist=keysBack(fromKey(TODAY),60), endIdx=base.series.length;
  if(base.goalDate){ endIdx=Math.min(endIdx, Calc.daysBetween(TODAY,base.goalDate)+21); }
  var labels=[], hs=[], ps=[];
  hist.forEach(function(k){ var d=fromKey(k); labels.push((d.getMonth()+1)+"/"+d.getDate());
    var a=agg(keysBack(d,7),"weight"); hs.push(a.count>=2? +a.avg.toFixed(2):null); ps.push(k===TODAY? w0:null); });
  base.series.slice(0,endIdx).forEach(function(p){ var d=fromKey(p.key); labels.push((d.getMonth()+1)+"/"+(d.getDate())+(d.getMonth()===0&&d.getDate()<8?"/"+String(d.getFullYear()).slice(2):""));
    hs.push(null); ps.push(+p.w.toFixed(2)); });
  var ch=chart({id:"p1",labels:labels,h:200,dp:1,ref:goal,refs:[{v:Calc.weightAtBmi(30,h),label:"BMI 30",color:"#b45309",include:true}],
    series:[{name:"7-day avg",data:hs,color:"#0f172a",width:2.4},{name:"projected",data:ps,color:"#3730a3",width:2,dash:"5 4",gap:null}]});
  /* milestones */
  var ms=[], d0=fromKey(TODAY), i;
  for(i=1;i<=8;i++){ var mk=toKey(new Date(d0.getFullYear(), d0.getMonth()+i, 1)); ms.push([mk, fromKey(mk).toLocaleDateString(undefined,{month:"short",day:"numeric",year:"2-digit"})]); }
  if(ev && ev>TODAY) ms.push([ev, esc(g.eventName||"Event")]);
  ms.sort(function(a,b){ return a[0]<b[0]?-1:1; });
  var full=runProjection({ goal:null, horizonDays: Calc.daysBetween(TODAY, ms[ms.length-1][0]) });
  var mrows=ms.map(function(m){ var w=full.weightOn(m[0]); return '<tr><td>'+m[1]+'</td><td>'+fmt(w,1)+'</td><td>'+fmt(Calc.bmi(w,h),1)+
    '</td><td>'+(w!==null? signed(w-w0,1):"\u2014")+'</td></tr>'; }).join("");
  /* schedule what-ifs (pattern applied from today, no special blocks) */
  var srows=[["Your plan",null]].concat(["continuous","3:1","3:2","2:1"].map(function(p){ return [PATTERN_LABEL[p],p]; })).map(function(r){
    var pr= r[1]? runProjection({ typeFor:patternFrom(r[1]) }) : base, ew= ev&&ev>TODAY? pr.weightOn(ev):null;
    return '<tr><td style="white-space:normal;text-align:left">'+r[0]+'</td><td>'+(pr.goalDate?when(pr.goalDate):"\u2014")+'</td><td>'+
      (pr.bmi30Date?when(pr.bmi30Date):"\u2014")+'</td><td>'+fmt(ew,1)+'</td></tr>'; }).join("");
  var dk=num(g.calories), crows=[-200,-100,0,100,200].map(function(dd){
    var pr=runProjection({ deficitKcal: dk+dd }), ew= ev&&ev>TODAY? pr.weightOn(ev):null;
    return '<tr><td>'+fmt(dk+dd)+(dd===0?' (yours)':'')+'</td><td>'+(pr.goalDate?when(pr.goalDate):"\u2014")+'</td><td>'+fmt(ew,1)+'</td></tr>'; }).join("");
  var th=function(a){ return '<thead><tr>'+a.map(function(x){return '<th>'+x+'</th>';}).join("")+'</tr></thead>'; };
  var srcTxt = W.source==="manual"? "your manual override" : W.source==="estimated"? "the "+W.window.n+"-day estimate" : "your initial setting (no reliable estimate yet)";
  return card("Weight projection \u00b7 illustrative",null, tiles+'<div style="margin-top:16px">'+ch+'</div>'+
    '<div class="fine">Solid: 7-day average (recorded). Dashed: projection (estimate). Dashed black: goal.</div>'+
    '<div class="eyebrow" style="margin:18px 0 6px">Milestones</div>'+
    '<div class="scroll"><table>'+th(["Date","Projected","BMI","Change"])+'<tbody>'+mrows+'</tbody></table></div>'+
    '<div class="eyebrow" style="margin:18px 0 6px">Different schedules</div>'+
    '<div class="scroll"><table>'+th(["Schedule","Goal","BMI < 30",(ev?"Race day":"")])+'<tbody>'+srows+'</tbody></table></div>'+
    '<div class="fine">Alternatives start today with no holiday or race-week blocks.</div>'+
    '<div class="eyebrow" style="margin:18px 0 6px">Different deficit-day targets</div>'+
    '<div class="scroll"><table>'+th(["Deficit kcal","Goal",(ev?"Race day":"")])+'<tbody>'+crows+'</tbody></table></div>'+
    '<div class="grid g2" style="margin-top:16px">'+
      gf("projDropPerLb","Maintenance drop per lb lost","kcal/lb","1")+
      '<label class="fine" style="display:flex;gap:8px;align-items:center"><input id="g-projAdjust" type="checkbox"'+(g.projAdjust!==false?" checked":"")+
        ' style="width:20px;height:20px"> Lower maintenance as weight comes off</label>'+
    '</div>'+
    '<p class="fine"><strong>This is an illustration, not a prediction.</strong> It starts from your 7-day average ('+fmt(w0,1)+' lb) and '+
    'maintenance of '+fmt(Math.round(W.kcal/10)*10)+' kcal/day from '+srcTxt+'. It assumes deficit days are eaten exactly at '+fmt(dk)+
    ' kcal, maintenance and untracked days exactly at maintenance, '+fmt(kcalPerLb())+' kcal per pound, and'+
    (g.projAdjust!==false? ' maintenance falling '+fmt(num(g.projDropPerLb)||0)+' kcal/day for each pound lost \u2014 an illustrative '+
      'assumption, not a measured response for you.' : ' no change in maintenance as weight comes off.')+
    ' Water-weight swings, logging error and changes in activity are not modeled.</p>');
}
function viewPlan(){
  var nc=Calc.nextChange(S.plan,TODAY), W=wm();
  var mDate=fromKey(CAL_MONTH+"-01");
  var out=card("Today",null, phaseChip(TODAY)+
    '<div class="grid g2"><div><div class="eyebrow">Deficit-day target</div>'+big(fmt(num(S.goals.calories)),"kcal")+
      '<div class="sub">change it on the Data tab</div></div>'+
    '<div><div class="eyebrow">Maintenance-day target</div>'+big(W.kcal===null?"\u2014":fmt(Math.round(W.kcal/10)*10),"kcal")+
      '<div class="sub">'+(W.source==="manual"?"manual override":W.source==="estimated"?W.window.n+"-day estimate":"initial setting")+
      ' \u00b7 follows the Dashboard estimate</div></div></div>'+
    (nc? '<div class="sub" style="margin-top:12px">Next: '+TYPE_LABEL[typeKey(nc.type)]+' from '+esc(longDate(nc.key))+' (in '+nc.inDays+' days).</div>':''));
  out+=card("Calendar",
    '<div class="seg"><button data-act="cal-mon" data-v="-1">\u2039</button><button class="on" data-act="cal-mon" data-v="0">'+
      esc(mDate.toLocaleDateString(undefined,{month:"short",year:"numeric"}))+'</button><button data-act="cal-mon" data-v="1">\u203a</button></div>',
    calendar()+legend()+dayEditor());
  out+=projectionCard();
  out+=scheduleCard();
  return out;
}
/* ---------- Phase 4: weekly review ---------- */
var REVIEW_WEEK = 0, REVIEW_SHOW = false;
function reviewStart(){ return toKey(addDays(startOfWeek(fromKey(TODAY),+S.goals.weekStart),7*REVIEW_WEEK)); }
function reviewMarkdown(){ return Report.weeklyMarkdown(S,reviewStart(),TODAY); }
function copyText(text,okMsg){
  function legacy(){
    var ta=document.createElement("textarea"); ta.value=text; ta.setAttribute("readonly","");
    ta.style.position="fixed"; ta.style.top="-1000px"; document.body.appendChild(ta);
    ta.select(); ta.setSelectionRange(0,text.length);
    var ok=false; try{ ok=document.execCommand("copy"); }catch(e){}
    document.body.removeChild(ta);
    if(ok) toast(okMsg); else { REVIEW_SHOW=true; render(true); toast("Select the text below and copy"); }
  }
  if(navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function(){ toast(okMsg); })["catch"](legacy);
  else legacy();
}
function viewReview(){
  var start=reviewStart(), C2=Report.weekWithComparisons(S,start,TODAY), w=C2.week, p=C2.prev, a=C2.avg4;
  var end=w.end, title=fromKey(start).toLocaleDateString(undefined,{month:"short",day:"numeric"})+" \u2013 "+
    fromKey(end).toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"});
  var nav='<div class="seg"><button data-act="rv-wk" data-v="-1">\u2039</button><button class="'+(REVIEW_WEEK===0?"on":"")+
    '" data-act="rv-wk" data-v="0">This week</button>'+(REVIEW_WEEK<0?'<button data-act="rv-wk" data-v="1">\u203a</button>':'')+'</div>';
  var out=card("Weekly review \u00b7 "+esc(title),nav,
    '<button class="btn" data-act="rv-copy" style="width:100%">Copy Weekly Review for AI</button>'+
    '<div style="display:flex;gap:6px;margin-top:8px"><button class="btn ghost" data-act="rv-file" style="flex:1">Save as file</button>'+
    '<button class="btn ghost" data-act="rv-show" style="flex:1">'+(REVIEW_SHOW?"Hide text":"Show text")+'</button></div>'+
    (REVIEW_SHOW? '<textarea id="rv-text" rows="16" readonly style="margin-top:10px">'+esc(reviewMarkdown())+'</textarea>':'')+
    '<p class="fine">Copies a self-contained Markdown summary to your clipboard to paste into ChatGPT or another tool. '+
    'Nothing is sent anywhere by the app. Missing data is labelled \u201cnot recorded\u201d.'+
    (w.complete?'':' This week is in progress ('+w.daysElapsed+' of 7 days).')+'</p>');
  function row(label,f2,d,unit,kind){
    var v=w[f2], pv= Report.hasData(p)? p[f2] : null, av=a[f2];
    return '<tr><td style="white-space:normal">'+label+(kind?' <span style="color:var(--mute)">\u00b7 '+kind+'</span>':'')+'</td><td>'+
      (v===null||v===undefined?"\u2014":fmt(v,d))+'</td><td style="color:var(--slate)">'+(pv===null||pv===undefined?"\u2014":fmt(pv,d))+
      '</td><td style="color:var(--slate)">'+(av===null||av===undefined?"\u2014":fmt(av,d))+'</td></tr>';
  }
  var rows=[
    row("Avg weight (lb)","avgWeight",1), row("Trend weight (lb)","trendEnd",1,"","calc"), row("Trend change (lb)","trendChange",1,"","calc"),
    row("Avg calories","avgCalories",0), row("Avg protein (g)","avgProtein",0), row("Avg planned target","avgTarget",0,"","calc"),
    row("Avg vs plan (kcal)","avgVsPlan",0,"","calc"), row("Maintenance","maintenance",0,"","est"), row("Avg deficit","estDeficit",0,"","est"),
    row("Avg steps","avgSteps",0), row("Resistance sessions","resistance",0), row("Aerobic sessions","aerobic",0),
    row("Aerobic minutes","aerobicMin",0), row("Running (mi)","runMi",1), row("Workout minutes","totalMin",0),
    row("Workout kcal (secondary)","workoutKcal",0)
  ].join("");
  out+=card("This week vs before",null,'<div class="scroll"><table><thead><tr>'+
    ["","This week","Last week","4-wk avg"].map(function(h){return '<th>'+h+'</th>';}).join("")+'</tr></thead><tbody>'+rows+'</tbody></table></div>'+
    '<div class="sub">Logged: weight '+w.weighIns+'/'+w.daysElapsed+' \u00b7 calories '+w.calDays+'/'+w.daysElapsed+' \u00b7 protein '+
      w.proteinDays+'/'+w.daysElapsed+' \u00b7 steps '+w.stepDays+'/'+w.daysElapsed+' days</div>'+
    '<p class="fine">Last week and the 4-week average are shown where those weeks have data (the 4-week average needs at least two). '+
    'calc = calculated from your entries; est = estimate.</p>');
  var nx=Report.nextWeekPlan(S,toKey(addDays(fromKey(start),7)),TODAY);
  out+=card("Following week",null,
    nx.phases.map(function(r){ return '<div style="margin-bottom:6px"><span class="ph t-'+r.type+'" style="margin:0">'+TYPE_LABEL[r.type]+
      (r.target!==null?' \u00b7 '+fmt(r.target)+' kcal':'')+'</span> <span class="fine">'+esc(longDate(r.start))+(r.end!==r.start?' \u2013 '+esc(longDate(r.end)):'')+'</span></div>'; }).join("")+
    (nx.training.length? '<div class="sub">'+nx.training.map(function(t){ return esc(longDate(t.date).split(",")[0])+' '+esc(t.label)+
      (t.minutes?' '+t.minutes+' min':''); }).join(" \u00b7 ")+'</div>':''));
  return out;
}
/* ---------- Phase 5: cardiovascular fitness ---------- */
var BM_ARMED=null;
var MK=Calc.MEASURE_KINDS, SOURCES=["Apple Watch","Home cuff","Clinic","Tape measure","Manual","Other"];
function newId(p){ return p+Date.now().toString(36)+Math.random().toString(36).slice(2,6); }
function mVal(m,kind){ return kind==="bp"? fmt(m.value)+"/"+(num(m.value2)===null?"?":fmt(m.value2)) : fmt(m.value,MK[kind].dp); }
function mdShort(k){ var d=fromKey(k); return (d.getMonth()+1)+"/"+d.getDate()+"/"+String(d.getFullYear()).slice(2); }
function fitnessTiles(){
  return '<div class="grid g2">'+Object.keys(MK).map(function(kind){
    var s=Calc.measureSummary(S.measures,kind), K=MK[kind];
    if(!s) return '<div><div class="eyebrow">'+K.label+'</div>'+big("\u2014",K.unit)+'<div class="sub">not recorded</div></div>';
    var ch=s.changePrev, good= ch===null? "" : ((K.better==="lower"? ch<0 : ch>0)? "good" : (ch===0?"":"bad"));
    return '<div><div class="eyebrow">'+K.label+(K.estimate?' <span style="color:var(--mute)">\u00b7 estimate</span>':'')+'</div>'+
      big(mVal(s.last,kind),K.unit)+'<div class="sub">'+esc(s.last.date)+(s.last.source?' \u00b7 '+esc(s.last.source):'')+
      (ch!==null? ' \u00b7 <span class="'+good+'">'+signed(ch,K.dp)+'</span> vs '+esc(s.prev.date):'')+'</div></div>';
  }).join("")+'</div>';
}
function addMeasureForm(){
  return '<div class="grid g2">'+
    '<label class="f"><div class="eyebrow">Date</div><div class="inp"><input id="ms-date" type="date" max="'+TODAY+'" value="'+TODAY+'"></div></label>'+
    '<label class="f"><div class="eyebrow">Measurement</div><div class="inp"><select id="ms-kind">'+
      Object.keys(MK).map(function(k){ return '<option value="'+k+'">'+MK[k].label+' ('+MK[k].unit+')</option>'; }).join("")+'</select></div></label>'+
    '<label class="f"><div class="eyebrow">Value (systolic for BP)</div><div class="inp"><input id="ms-val" type="number" step="0.1" inputmode="decimal"></div></label>'+
    '<label class="f"><div class="eyebrow">Diastolic (BP only)</div><div class="inp"><input id="ms-val2" type="number" inputmode="numeric"></div></label>'+
    '<label class="f"><div class="eyebrow">Source</div><div class="inp"><select id="ms-src">'+
      SOURCES.map(function(x){ return '<option>'+x+'</option>'; }).join("")+'</select></div></label>'+
    '<label class="f"><div class="eyebrow">Note</div><div class="inp"><input id="ms-note" type="text" placeholder="optional" style="font-family:var(--sans);font-size:16px"></div></label>'+
    '</div><button class="btn" data-act="ms-add">Add measurement</button>'+
    '<p class="fine">Weekly or monthly is plenty. Cardio recovery is the heart-rate drop one minute after a workout, as the Apple Watch reports it.</p>';
}
function vo2Card(){
  var rows=Calc.vo2Rows(S.days,S.measures), g=S.goals;
  if(!rows.length) return card("VO\u2082 max \u00b7 relative and absolute",null,
    '<p class="fine" style="margin-top:0">Add an Apple Watch VO\u2082 max reading and this fills in. Baseline '+fmt(num(g.vo2Baseline),1)+
    ', long-term goal '+fmt(num(g.vo2Goal),1)+' ml/kg/min.</p>');
  var labels=rows.map(function(r){ return mdShort(r.date); });
  var body=
    '<div class="eyebrow">Relative \u00b7 ml/kg/min (Apple Watch estimate)</div>'+
    chart({id:"v1",labels:labels,h:160,dp:1,ref:num(g.vo2Goal),refs:[{v:num(g.vo2Baseline),label:"baseline",color:"#94a3b8",include:true}],
      series:[{name:"relative",data:rows.map(function(r){ return r.rel; }),color:"#0f766e",width:2.4,gap:null}]})+
    '<div class="eyebrow" style="margin-top:14px">Implied absolute \u00b7 L/min (estimate)</div>'+
    chart({id:"v2",labels:labels,h:140,dp:2,series:[{name:"absolute",data:rows.map(function(r){ return r.absL===null?null:+r.absL.toFixed(3); }),color:"#3730a3",width:2.4,gap:null}]})+
    '<div class="scroll" style="margin-top:10px"><table><thead><tr>'+["Date","Relative","Weight used","Absolute","Source"].map(function(h){return '<th>'+h+'</th>';}).join("")+
    '</tr></thead><tbody>'+rows.slice().reverse().map(function(r){
      return '<tr><td>'+esc(r.date)+'</td><td>'+fmt(r.rel,1)+'</td><td>'+(r.weightLb===null?"\u2014":fmt(r.weightLb,1)+' lb')+'</td><td>'+
        (r.absL===null?"\u2014":fmt(r.absL,2)+' L/min')+'</td><td>'+esc(r.source)+'</td></tr>'; }).join("")+'</tbody></table></div>'+
    '<p class="fine">Apple Watch VO\u2082 max is an <strong>estimate</strong> from heart rate and movement, not a measured peak oxygen '+
    'uptake. Absolute VO\u2082 = relative \u00d7 body weight (kg) \u00f7 1,000, using your 7-day average weight on that date. Losing '+
    'weight raises relative VO\u2082 even if absolute capacity is unchanged; a rising absolute value suggests the engine itself '+
    'improved. Both remain estimates. Dashed line: goal; dotted grey: baseline.</p>';
  return card("VO\u2082 max \u00b7 relative and absolute",null,body);
}
function trendCards(){
  var out="";
  ["rhr","walkHr","hrv","cardioRecovery","bp","waist"].forEach(function(kind){
    var s=Calc.measureSeries(S.measures,kind); if(s.length<2) return;
    var labels=s.map(function(m){ return mdShort(m.date); }), ser=[{name:kind==="bp"?"systolic":"value",data:s.map(function(m){ return num(m.value); }),color:"#0f172a",width:2.2,gap:null}];
    if(kind==="bp") ser.push({name:"diastolic",data:s.map(function(m){ return num(m.value2); }),color:"#9f1239",width:2.2,gap:null});
    out+='<div class="eyebrow" style="margin-top:12px">'+MK[kind].label+' \u00b7 '+MK[kind].unit+'</div>'+
      chart({id:"m-"+kind,labels:labels,h:130,dp:MK[kind].dp,series:ser});
  });
  return out? card("Trends",null,out) : "";
}
function measureTable(){
  var list=(S.measures||[]).map(function(m,i){ return {m:m,i:i}; }).sort(function(a,b){ return a.m.date<b.m.date?1:-1; }).slice(0,40);
  if(!list.length) return "";
  return card("All measurements",null,'<div class="scroll"><table><thead><tr>'+["Date","Measure","Value","Source",""].map(function(h){return '<th>'+h+'</th>';}).join("")+
    '</tr></thead><tbody>'+list.map(function(o){ var m=o.m, K=MK[m.kind]||{label:m.kind,unit:"",dp:1};
      return '<tr><td>'+esc(m.date)+'</td><td style="white-space:normal;text-align:left">'+esc(K.label)+(m.note?'<div class="fine">'+esc(m.note)+'</div>':'')+
        '</td><td>'+(MK[m.kind]?mVal(m,m.kind):esc(m.value))+' '+esc(K.unit)+'</td><td>'+esc(m.source||"")+
        '</td><td><button class="x" data-act="ms-del" data-v="'+o.i+'">\u00d7</button></td></tr>'; }).join("")+'</tbody></table></div>');
}
function protocolText(b){
  var P=b.protocol||{}, bits=[];
  if(num(P.warmupMin)) bits.push(fmt(P.warmupMin)+"-min warm-up");
  if(num(P.speedMph)) bits.push(fmt(P.speedMph,1)+" mph");
  if(num(P.inclinePct)!==null && P.inclinePct!=="") bits.push(fmt(P.inclinePct,1)+"% incline");
  if(num(P.durationMin)) bits.push(fmt(P.durationMin)+" min");
  if(num(P.distanceMi)) bits.push(fmt(P.distanceMi,2)+" mi");
  if(num(P.elevFt)) bits.push(fmt(P.elevFt)+" ft gain");
  return bits.join(" \u00b7 ")+(P.outcome?'<div class="fine">Outcome: '+esc(P.outcome)+'</div>':'');
}
function benchmarkCards(){
  return (S.benchmarks||[]).map(function(b,bi){
    var rows=Calc.benchmarkRows(b), route=b.type==="route";
    var base=b.baseline? '<tr><td>baseline</td><td>'+fmt(b.baseline.durationMin)+'</td><td>'+fmt(b.baseline.avgHr)+'</td><td>\u2014</td>'+
      (route?'<td>'+(num(b.protocol.distanceMi)&&num(b.baseline.durationMin)? fmt(b.protocol.distanceMi/(b.baseline.durationMin/60),2):"\u2014")+'</td>':'')+'<td></td><td></td></tr>' : '';
    var tbl='<div class="scroll"><table><thead><tr>'+["Date","Min","Avg HR","RPE"].concat(route?["mph"]:[]).concat(["\u0394 HR","\u0394 time",""])
      .map(function(h){return '<th>'+h+'</th>';}).join("")+'</tr></thead><tbody>'+base+
      rows.slice().reverse().map(function(r){
        var ri=(b.results||[]).findIndex(function(x){ return x.date===r.date && num(x.avgHr)===r.avgHr && num(x.durationMin)===r.durationMin; });
        return '<tr><td>'+esc(r.date)+(r.notes?'<div class="fine" style="white-space:normal">'+esc(r.notes)+'</div>':'')+'</td><td>'+fmt(r.durationMin)+'</td><td>'+fmt(r.avgHr)+'</td><td>'+fmt(r.rpe)+'</td>'+
          (route?'<td>'+fmt(r.mph,2)+'</td>':'')+
          '<td class="'+(r.dHrRef===null?"":(r.dHrRef<0?"good":r.dHrRef>0?"bad":""))+'">'+signed(r.dHrRef,0)+'</td>'+
          '<td class="'+(r.dDurRef===null?"":(r.dDurRef<0?"good":r.dDurRef>0?"bad":""))+'">'+signed(r.dDurRef,0)+'</td>'+
          '<td><button class="x" data-act="bm-rdel" data-v="'+bi+':'+ri+'">\u00d7</button></td></tr>'; }).join("")+
      '</tbody></table></div>';
    var form='<div class="grid g2" style="margin-top:12px">'+
      '<label class="f"><div class="eyebrow">Date</div><div class="inp"><input id="bm-date-'+bi+'" type="date" max="'+TODAY+'" value="'+TODAY+'"></div></label>'+
      '<label class="f"><div class="eyebrow">'+(route?"Time":"Duration")+'</div><div class="inp"><input id="bm-dur-'+bi+'" type="number" step="0.1" inputmode="decimal" value="'+
        (route?"":esc(b.protocol.durationMin||""))+'"><span class="u2">min</span></div></label>'+
      '<label class="f"><div class="eyebrow">'+(route?"Avg heart rate":"Avg HR, final 10 min")+'</div><div class="inp"><input id="bm-hr-'+bi+'" type="number" inputmode="numeric"><span class="u2">bpm</span></div></label>'+
      '<label class="f"><div class="eyebrow">Effort (1\u201310)</div><div class="inp"><input id="bm-rpe-'+bi+'" type="number" min="1" max="10" inputmode="numeric"></div></label>'+
      '</div><label class="f"><div class="eyebrow">Notes</div><div class="inp"><input id="bm-note-'+bi+'" type="text" placeholder="conditions, temperature, sleep\u2026" style="font-family:var(--sans);font-size:16px"></div></label>'+
      '<button class="btn ghost" data-act="bm-radd" data-v="'+bi+'">Add result</button>'+
      (rows.length? '' : ' <button class="btn ghost" data-act="bm-del" data-v="'+bi+'" style="color:var(--bad)">'+(BM_ARMED===bi?"Tap again to delete":"Delete benchmark")+'</button>');
    return card("Benchmark \u00b7 "+esc(b.name),null,'<div class="sub" style="margin-top:0">'+protocolText(b)+'</div>'+
      (rows.length||b.baseline? '<div style="margin-top:10px">'+tbl+'</div>' : '<p class="fine">No results yet.</p>')+form+
      '<p class="fine">\u0394 is change vs '+(b.baseline?'the baseline':'the first result')+'; lower heart rate at the same workload, or a faster '+
      'time at a similar heart rate, suggests improved fitness. Compare like with like (time of day, heat, sleep).</p>');
  }).join("");
}
function newBenchmarkCard(){
  return card("New benchmark",null,'<div class="grid g2">'+
    '<label class="f"><div class="eyebrow">Name</div><div class="inp"><input id="nb-name" type="text" style="font-family:var(--sans);font-size:16px"></div></label>'+
    '<label class="f"><div class="eyebrow">Type</div><div class="inp"><select id="nb-type"><option value="workload">Fixed workload (compare heart rate)</option>'+
      '<option value="route">Fixed route (compare time and heart rate)</option></select></div></label>'+
    [["nb-speed","Speed","mph"],["nb-incline","Incline","%"],["nb-dur","Duration","min"],["nb-warm","Warm-up","min"],["nb-dist","Distance","mi"],["nb-elev","Elevation gain","ft"]]
      .map(function(x){ return '<label class="f"><div class="eyebrow">'+x[1]+'</div><div class="inp"><input id="'+x[0]+'" type="number" step="0.01" inputmode="decimal"><span class="u2">'+x[2]+'</span></div></label>'; }).join("")+
    '</div><label class="f"><div class="eyebrow">Outcome to record</div><div class="inp"><input id="nb-out" type="text" placeholder="e.g. average HR, final 10 minutes" style="font-family:var(--sans);font-size:16px"></div></label>'+
    '<button class="btn ghost" data-act="bm-new">Add benchmark</button>'+
    '<p class="fine">Benchmarks are for tracking a standard, repeatable submaximal effort over time \u2014 not maximal testing.</p>');
}
function enduranceCard(){
  var g=S.goals, e=Calc.enduranceStats(S.days,S.categoryMap,TODAY,g.weekStart,g.eventDate,g.eventDistanceMi), b=e.best;
  function t(label,o,fmtv,unit){ return '<div><div class="eyebrow">'+label+'</div>'+big(o? fmtv(o.v):"\u2014",unit)+
    '<div class="sub">'+(o? esc(o.date)+(o.name?' \u00b7 '+esc(o.name):'') : 'none logged')+'</div></div>'; }
  var ev=e.event, evTxt = ev? (ev.daysTo>=0? esc(g.eventName||"Event")+' in '+fmt(ev.weeksTo,1)+' weeks ('+esc(longDate(ev.date))+')' :
    esc(g.eventName||"Event")+' was '+esc(longDate(ev.date))) : 'No target event set (Data tab).';
  var w=e.weeks, labels=w.map(function(x){ var d=fromKey(x.start); return (d.getMonth()+1)+"/"+d.getDate(); });
  return card("Running & endurance progression",null,
    '<div class="sub" style="margin-top:0">'+evTxt+(ev&&ev.distanceMi? ' \u00b7 '+fmt(ev.distanceMi,2)+' mi':'')+
      (ev&&ev.longestRunPct!==null? ' \u00b7 longest run so far is '+Math.round(ev.longestRunPct*100)+'% of race distance':'')+'</div>'+
    '<div class="grid g2" style="margin-top:12px">'+
      t("Longest run \u00b7 distance",b.runMi,function(v){ return fmt(v,2); },"mi")+
      t("Longest continuous running",b.contRunMin,function(v){ return fmt(v); },"min")+
      t("Longest run \u00b7 duration",b.runMin,function(v){ return fmt(v); },"min")+
      t("Longest walk or hike",b.walkMi,function(v){ return fmt(v,2); },"mi")+
      t("Longest aerobic session",b.aerobicMin,function(v){ return fmt(v); },"min")+
      '<div><div class="eyebrow">Average run pace \u00b7 4 weeks</div>'+big(Calc.paceText(e.pace4wk)||"\u2014","min/mi")+
        '<div class="sub">'+(e.paceMiles? fmt(e.paceMiles,1)+' mi with distance logged':'needs runs with distance')+'</div></div>'+
    '</div>'+
    '<div class="eyebrow" style="margin-top:14px">Running distance by week \u00b7 mi</div>'+
    chart({id:"r1",labels:labels,h:140,zero:true,dp:1,series:[{name:"run mi",data:w.map(function(x){ return x.runMi||0; }),color:"#3730a3",type:"bar"}]})+
    '<div class="scroll"><table><thead><tr>'+["Week of","Runs","Run mi","Aerobic min"].map(function(h){return '<th>'+h+'</th>';}).join("")+'</tr></thead><tbody>'+
      w.slice().reverse().slice(0,8).map(function(x){ return '<tr><td>'+esc(shortDate(x.start))+'</td><td>'+x.runs+'</td><td>'+(x.runMi?fmt(x.runMi,1):"\u2014")+
        '</td><td>'+fmt(x.aerobicMin)+'</td></tr>'; }).join("")+'</tbody></table></div>'+
    '<p class="fine">Built from workouts in a running category with distance entered (Check in \u2192 Details). \u201cContinuous running\u201d uses '+
    'the value you enter for run/walk sessions, otherwise the workout\u2019s duration. This section only shows progress \u2014 it '+
    'doesn\u2019t suggest how much to run next; that\u2019s your prescription to set.</p>');
}
function viewFitness(){
  return card("Latest measurements",null,fitnessTiles())+card("Add a measurement",null,addMeasureForm())+
    enduranceCard()+vo2Card()+trendCards()+measureTable()+benchmarkCards()+newBenchmarkCard()+
    '<p class="fine">For personal tracking only \u2014 not diagnosis or exercise clearance.</p>';
}
function viewIntake(){
  var p=calPace(), s=seriesFor(RANGE), left=0;
  p.weekKeys.slice(p.idx).forEach(function(k){ if(p.targets[k]!==null) left+=p.targets[k]; });
  left+=p.carry;
  var out=card("This week",null,
    phaseChip(TODAY)+
    '<div class="grid g3">'+
      '<div><div class="eyebrow">Week to date</div>'+big(fmt(p.wtdAvg),"kcal/day",
        p.wtdAvg===null?"":(p.wtdAvg<=p.wtdTargetAvg?"good":"bad"))+
        '<div class="sub">planned '+fmt(p.wtdTargetAvg)+'</div></div>'+
      '<div><div class="eyebrow">Today, to stay on plan</div>'+big(p.evenSplit===null?"\u2014":fmt(Math.max(0,Math.round(p.evenSplit))),"kcal")+'</div>'+
      '<div><div class="eyebrow">Budget left this week</div>'+big(fmt(Math.round(left)),"kcal")+
        '<div class="sub">'+p.remaining+' planned day'+(p.remaining===1?"":"s")+' incl. today</div></div></div>'+
    '<div style="margin-top:14px">'+strip(p,"calories",targetFor,"under",function(v){return fmt(v);})+'</div>'+
    '<p class="fine">Each day is judged against its own planned target, so maintenance days aren\u2019t counted as misses. '+
    'Untracked days are left out.</p>');
  out+=card("Daily intake",seg("range",RANGES,RANGE), s? chart({id:"i1",labels:s.labels,bands:Calc.eventBands(S.events,s.keys),h:200,zero:true,series:[
      {name:"daily",data:s.cal,color:"#99f6e4",type:"bar"},
      {name:"target",data:targetSeries(s.labels.length),color:"#64748b",width:1.2,gap:null},
      {name:"7-day",data:s.cAvg,color:"#0f766e",width:2.4}]})+
      '<div class="fine">Grey line: the planned target for each day.</div>' : '<div class="fine">Nothing logged yet.</div>');
  out+=card("Averages",null,compare("calories",targetFor,"under",0)+
    '<p class="fine">\u201cvs plan\u201d averages each logged day against that day\u2019s own target.</p>');
  return out;
}
function viewSteps(){
  var g=num(S.goals.steps)||0, p=pace("steps",g), s=seriesFor(RANGE);
  var out=card("This week",null,
    '<div class="grid g3">'+
      '<div><div class="eyebrow">Week to date</div>'+big(fmt(p.wtdAvg),"/day",
        p.wtdAvg===null?"":(p.wtdAvg>=g?"good":"bad"))+'</div>'+
      '<div><div class="eyebrow">Need per remaining day</div>'+big(fmt(Math.max(0,Math.round(p.evenSplit))),"steps")+'</div>'+
      '<div><div class="eyebrow">Worth roughly</div>'+big(fmt(Math.round((p.wtdAvg||0)*kcalPerStep())),"kcal/day")+'</div></div>'+
    '<div style="margin-top:14px">'+strip(p,"steps",g,"over",function(v){return fmt(v/1000,1)+"k";})+'</div>');
  out+=card("Daily steps",seg("range",RANGES,RANGE), s? chart({id:"s1",labels:s.labels,bands:Calc.eventBands(S.events,s.keys),h:200,ref:g,zero:true,series:[
      {name:"daily",data:s.steps,color:"#fde68a",type:"bar"},
      {name:"7-day",data:s.sAvg,color:"#b45309",width:2.4}]}) : '<div class="fine">Nothing logged yet.</div>');
  out+=card("Averages",null,compare("steps",g,"over",0));
  return out;
}
/* ---------- Phase 3: exercise ---------- */
var TRAIN_WEEK = 0;
function catLabel(c){ return Calc.CAT[c]? Calc.CAT[c].label : (Calc.GROUP_LABEL[c]||c); }
function itemLabel(it){ return it.label || (it.cat==="aerobic"? "Aerobic session" : catLabel(it.cat)); }
function weekKeysAt(offset){
  var ws=addDays(startOfWeek(fromKey(TODAY),+S.goals.weekStart),7*offset), out=[], i;
  for(i=0;i<7;i++) out.push(toKey(addDays(ws,i)));
  return out;
}
function exTotals(keys){ return Calc.exerciseTotals(S.days,keys,S.categoryMap); }
function catOptions(sel,withSuggested,suggested){
  return (withSuggested? '<option value="">Suggested: '+esc(catLabel(suggested))+'</option>':'')+
    Calc.CATEGORIES.map(function(c){ return '<option value="'+c[0]+'"'+(sel===c[0]?" selected":"")+'>'+c[1]+'</option>'; }).join("");
}
function planCatOptions(sel){
  var opts=[["resistance","Resistance training"],["aerobic","Aerobic (any)"]]
    .concat(Calc.CATEGORIES.filter(function(c){ return c[2]==="aerobic"; }).map(function(c){ return [c[0],"\u2003"+c[1]]; }))
    .concat([["mobility","Mobility or rehabilitation"],["activity","Recreational / functional"],["rest","Rest"]]);
  return opts.map(function(o){ return '<option value="'+o[0]+'"'+(sel===o[0]?" selected":"")+'>'+o[1]+'</option>'; }).join("");
}
var STATUS_LABEL={ done:"Done", modified:"Modified", skipped:"Skipped", moved:"Moved", logged:"Logged", open:"Planned",
                   "not logged":"Not logged", rest:"Rest" };
var STATUS_TONE={ done:"good", logged:"good", modified:"warn", skipped:"bad", moved:"", open:"", "not logged":"bad", rest:"" };
function trainingToday(){
  var items=Calc.plannedTraining(S.schedule,S.days,S.categoryMap,TODAY,TODAY);
  if(!items.length) return "";
  return '<div class="sub">Training today: '+items.map(function(x){
    return esc(itemLabel(x.item))+(x.item.minutes? ' '+esc(x.item.minutes)+' min':'')+' <span class="'+STATUS_TONE[x.status]+'">('+
      STATUS_LABEL[x.status].toLowerCase()+')</span>'; }).join(", ")+'</div>';
}
function goalVal(k){ return num(S.goals[k]); }
function vsGoal(v,g){ return g? (v>=g?"good":"") : ""; }
function trainingCard(){
  var keys=weekKeysAt(TRAIN_WEEK), t=exTotals(keys), lab=fromKey(keys[0]).toLocaleDateString(undefined,{month:"short",day:"numeric"});
  var rows=keys.map(function(k){
    var items=Calc.plannedTraining(S.schedule,S.days,S.categoryMap,k,TODAY), d=fromKey(k);
    var logged=((S.days[k]||{}).workouts||[]).map(function(w){ return esc(w.name||"Workout")+(num(w.minutes)!==null?' '+fmt(w.minutes)+'m':''); }).join(", ");
    var body=items.map(function(x){
      var moveOpts=[], i; for(i=-3;i<=7;i++){ if(!i) continue; var mk=toKey(addDays(d,i)); if(mk<TODAY && x.status!=="moved") continue;
        moveOpts.push('<option value="move:'+mk+'"'+(x.status==="moved"&&x.movedTo===mk?" selected":"")+'>Move to '+esc(longDate(mk))+'</option>'); }
      var sel = x.group==="rest" ? '' :
        '<select class="inline-inp tr-st" data-k="'+k+'" data-id="'+x.id+'" style="min-height:40px;padding:6px;font-size:16px;width:auto;max-width:100%">'+
        '<option value="">'+(x.status==="logged"?"Logged (auto)":x.status==="open"?"Planned":x.status==="not logged"?"Not logged":"Auto")+'</option>'+
        ["done","modified","skipped"].map(function(s2){ return '<option value="'+s2+'"'+(x.status===s2?" selected":"")+'>'+STATUS_LABEL[s2]+'</option>'; }).join("")+
        (x.movedIn? '' : moveOpts.join(""))+'</select>';
      return '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center;margin-top:4px;flex-wrap:wrap">'+
        '<span>'+esc(itemLabel(x.item))+(x.item.minutes?' \u00b7 '+esc(x.item.minutes)+' min':'')+(x.item.intensity?' \u00b7 '+esc(x.item.intensity):'')+
        (x.movedIn?' <span class="fine">(moved from '+esc(longDate(x.from))+')</span>':'')+
        ' <span class="'+STATUS_TONE[x.status]+'" style="font-family:var(--mono);font-size:11px">'+
          (x.status==="moved"? "moved to "+esc(longDate(x.movedTo)) : STATUS_LABEL[x.status])+'</span></span>'+sel+'</div>';
    }).join("");
    return '<div style="padding:9px 0;border-bottom:1px solid var(--line2)'+(k===TODAY?';background:#f8fafc':'')+'">'+
      '<div class="eyebrow">'+esc(longDate(k))+'</div>'+(body||'<div class="fine">Nothing planned.</div>')+
      (logged? '<div class="sub">Logged: '+logged+'</div>':'')+'</div>';
  }).join("");
  var rg=goalVal("resistancePerWk"), ag=goalVal("aerobicPerWk"), mg=goalVal("aerobicMinPerWk");
  return card("Training \u00b7 week of "+esc(lab),
    '<div class="seg"><button data-act="tr-wk" data-v="-1">\u2039</button><button class="'+(TRAIN_WEEK===0?"on":"")+'" data-act="tr-wk" data-v="0">This week</button><button data-act="tr-wk" data-v="1">\u203a</button></div>',
    '<div class="grid g3">'+
      '<div><div class="eyebrow">Resistance</div>'+big(t.resistance+(rg?' / '+fmt(rg):''),"sessions",vsGoal(t.resistance,rg))+'</div>'+
      '<div><div class="eyebrow">Aerobic</div>'+big(t.aerobic+(ag?' / '+fmt(ag):''),"sessions",vsGoal(t.aerobic,ag))+'</div>'+
      '<div><div class="eyebrow">Aerobic minutes</div>'+big(fmt(t.aerobicMin)+(mg?' / '+fmt(mg):''),"min",vsGoal(t.aerobicMin,mg))+'</div>'+
    '</div>'+rows+
    '<p class="fine">A planned session shows as logged automatically when a workout in the same group (resistance, aerobic\u2026) '+
    'is recorded that day. Use the menu to mark it done, modified, skipped or moved. The app never changes your plan or '+
    'raises intensity on its own.</p>');
}
function templateCard(){
  var ws=+S.goals.weekStart, i, out='';
  for(i=0;i<7;i++){
    var dw=String((ws+i)%7), items=(S.schedule.template[dw]||[]);
    out+='<div style="padding:9px 0;border-bottom:1px solid var(--line2)"><div class="ch" style="padding:0;border:0">'+
      '<div class="eyebrow">'+["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][+dw]+'</div>'+
      '<button class="x" data-act="tp-add" data-v="'+dw+'" style="font-size:11px;font-family:var(--mono);letter-spacing:.1em">+ ADD</button></div>'+
      items.map(function(it,j){
        return '<div class="grid g2" style="gap:6px;margin-top:6px">'+
          '<select class="inline-inp tp-f" data-d="'+dw+'" data-i="'+j+'" data-f="cat">'+planCatOptions(it.cat)+'</select>'+
          '<div class="row" style="margin:0"><input class="sm tp-f" data-d="'+dw+'" data-i="'+j+'" data-f="minutes" type="number" inputmode="numeric" placeholder="min" value="'+esc(it.minutes||"")+'">'+
          '<input class="nm tp-f" data-d="'+dw+'" data-i="'+j+'" data-f="intensity" placeholder="intensity" value="'+esc(it.intensity||"")+'">'+
          '<button class="x" data-act="tp-del" data-v="'+dw+':'+j+'">\u00d7</button></div>'+
          '<input class="inline-inp tp-f" data-d="'+dw+'" data-i="'+j+'" data-f="label" placeholder="Name / notes (optional)" value="'+esc(it.label||"")+'" style="font-family:var(--sans);grid-column:1/-1">'+
        '</div>'; }).join("")+'</div>';
  }
  return card("Weekly plan template",null,out+
    '<p class="fine">Repeats every week. Minutes and intensity are whatever you set \u2014 the app doesn\u2019t prescribe them.</p>');
}
function viewWorkouts(){
  var out=trainingCard();
  /* week by week */
  var weeks=[], i; for(i=0;i>-12;i--) weeks.push({ k:weekKeysAt(i) });
  weeks.forEach(function(w){ w.t=exTotals(w.k); });
  var mg=goalVal("aerobicMinPerWk"), anyVig=weeks.some(function(w){ return w.t.vigorousKnown; });
  out+=card("Week by week",null,
    chart({id:"x1",h:170,zero:true,ref:mg,labels:weeks.slice().reverse().map(function(w){ var d=fromKey(w.k[0]); return (d.getMonth()+1)+"/"+d.getDate(); }),
      series:[{name:"aerobic min",data:weeks.slice().reverse().map(function(w){ return w.t.aerobicMin; }),color:"#0f766e",type:"bar"}]})+
    '<div class="fine">Aerobic minutes per week; dashed line is your goal.</div>'+
    '<div class="scroll" style="margin-top:10px"><table><thead><tr>'+
      ["Week of","Resist.","Aerobic","Aer. min"].concat(anyVig?["Vig. min","Mod-eq"]:[]).concat(["Run mi","Total min","kcal"])
      .map(function(h){return '<th>'+h+'</th>';}).join("")+'</tr></thead><tbody>'+
    weeks.map(function(w){ var t=w.t, d=fromKey(w.k[0]);
      return '<tr><td>'+(d.getMonth()+1)+'/'+d.getDate()+'</td><td>'+t.resistance+'</td><td>'+t.aerobic+'</td><td>'+fmt(t.aerobicMin)+'</td>'+
        (anyVig? '<td>'+(t.vigorousKnown?fmt(t.vigorousMin):"\u2014")+'</td><td>'+(t.moderateEquivalent===null?"\u2014":fmt(t.moderateEquivalent))+'</td>':'')+
        '<td>'+(t.runMi?fmt(t.runMi,1):"\u2014")+'</td><td>'+fmt(t.totalMin)+'</td><td style="color:var(--slate)">'+(t.kcalKnown?fmt(t.kcal):"\u2014")+'</td></tr>'; }).join("")+
    '</tbody></table></div>'+
    '<p class="fine">Each workout counts once, in its category\u2019s group. Recreational sports and yardwork count as activity, '+
    'not aerobic sessions. Vigorous minutes come from heart-rate zone 4 + 5 minutes when you enter them; moderate-equivalent '+
    'minutes = moderate + 2 \u00d7 vigorous and are shown separately from actual minutes. Calories are kept as a secondary number.</p>');
  /* by category, 90 days */
  var t90=exTotals(keysBack(fromKey(TODAY),90)), cats=Object.keys(t90.byCat).sort(function(a,b){ return t90.byCat[b].n-t90.byCat[a].n; });
  out+=card("By category \u00b7 last 90 days",null, cats.length? '<div class="scroll"><table><thead><tr>'+
    ["Category","Group","Sessions","Minutes"].map(function(h){return '<th>'+h+'</th>';}).join("")+'</tr></thead><tbody>'+
    cats.map(function(c){ return '<tr><td>'+esc(catLabel(c))+'</td><td>'+esc(Calc.GROUP_LABEL[Calc.groupOf(c)])+'</td><td>'+
      t90.byCat[c].n+'</td><td>'+fmt(t90.byCat[c].min)+'</td></tr>'; }).join("")+'</tbody></table></div>'
    : '<div class="fine">No workouts logged in the last 90 days.</div>');
  /* name \u2192 category corrections */
  var names={}, order=[];
  allKeys().forEach(function(k){ ((S.days[k]||{}).workouts||[]).forEach(function(w){
    var nk=Calc.nameKey(w.name); if(!nk) return;
    if(!names[nk]){ names[nk]={ name:String(w.name).trim(), n:0 }; order.push(nk); } names[nk].n++; }); });
  order.sort(function(a,b){ return names[b].n-names[a].n; });
  out+=card("Workout names",null, order.length? '<div class="scroll"><table><thead><tr>'+
    ["Name","Times","Category"].map(function(h){return '<th>'+h+'</th>';}).join("")+'</tr></thead><tbody>'+
    order.map(function(nk){ var sug=Calc.inferCategory(names[nk].name);
      return '<tr><td>'+esc(names[nk].name)+'</td><td>'+names[nk].n+'</td><td><select class="inline-inp cm-f" data-n="'+esc(nk)+
        '" style="min-height:40px;padding:5px;font-size:16px;width:auto;max-width:190px">'+catOptions(S.categoryMap[nk]||"",true,sug)+'</select></td></tr>'; }).join("")+
    '</tbody></table></div><p class="fine">Categories are suggested from the name. Pick one here to apply it to every workout with '+
    'that name, past and future; your original names are never changed. A category set on a single workout (Check in \u2192 Details) wins.</p>'
    : '<div class="fine">No workouts yet.</div>');
  out+=templateCard();
  /* calories, secondary */
  var bg=num(S.goals.burn)||0, lg=ledger().slice(0,26).reverse();
  out+=card("Workout calories by week \u00b7 secondary",null, lg.length? chart({id:"k1",h:160,zero:true,ref:bg,
      labels:lg.map(function(r){return r.label;}),
      series:[{name:"week total",data:lg.map(function(r){return r.burn;}),color:"#9f1239",type:"bar"}]})+
      '<div class="fine">Watch estimates. Not added to the maintenance estimate.</div>'
      : '<div class="fine">Nothing logged yet.</div>');
  return out;
}
function viewData(){
  var a=allKeys();
  var out=card("Goals",null,
    '<div class="grid g2">'+
    gf("calories","Deficit-day calories","kcal","1")+gf("steps","Daily steps","steps","1")+
    gf("burn","Weekly workout calories (secondary)","kcal","1")+gf("lossRate","Target loss rate","lb/wk","0.25")+
    gf("weightTarget","Goal weight","lb","0.5")+
    '<label class="f"><div class="eyebrow">Week starts</div><div class="inp">'+
      '<select id="g-weekStart"><option value="0"'+(+S.goals.weekStart===0?" selected":"")+'>Sunday</option>'+
      '<option value="1"'+(+S.goals.weekStart===1?" selected":"")+'>Monday</option></select></div></label>'+
    '</div>');

  out+=card("Weekly exercise goals",null,
    '<div class="grid g2">'+
    gf("resistancePerWk","Resistance sessions","per wk","1")+gf("aerobicPerWk","Aerobic sessions","per wk","1")+
    gf("aerobicMinPerWk","Aerobic minutes","min/wk","5")+gf("vigorousMinPerWk","Vigorous minutes (optional)","min/wk","5")+
    gf("proteinG","Daily protein","g","5")+
    '</div><p class="fine">Daily steps are in the goals above. Session and minute goals drive the Workouts tab and Dashboard; '+
    'workout calories are kept as a secondary number.</p>');

  out+=card("Body, fitness & event",null,
    '<div class="grid g2">'+
    gf("heightIn","Height","in","0.5")+gf("startWeight","Starting weight","lb","0.1")+
    gf("vo2Baseline","Baseline VO\u2082 max (estimate)","ml/kg/min","0.1")+gf("vo2Goal","VO\u2082 max goal","ml/kg/min","0.1")+
    '<label class="f"><div class="eyebrow">Target event</div><div class="inp"><input id="g-eventName" type="text" value="'+esc(S.goals.eventName||"")+'" style="font-family:var(--sans);font-size:16px"></div></label>'+
    '<label class="f"><div class="eyebrow">Event date</div><div class="inp"><input id="g-eventDate" type="date" value="'+esc(S.goals.eventDate||"")+'"></div></label>'+
    gf("eventDistanceMi","Event distance","mi","0.01")+
    '<label class="f"><div class="eyebrow">Start date</div><div class="inp">'+
      '<input id="g-startDate" type="date" value="'+esc(S.goals.startDate)+'"></div></label>'+
    '</div>');

  out+=card("Maintenance estimate",null,
    '<div class="grid g2">'+
    gf("maintenanceKcal","Initial maintenance estimate","kcal","10")+
    gf("maintenanceOverride","Manual override (blank = automatic)","kcal","10")+
    '<label class="f"><div class="eyebrow">Preferred window</div><div class="inp">'+
      '<select id="g-tdeePreferredWindow"><option value="28"'+(+S.goals.tdeePreferredWindow!==42?" selected":"")+'>28 days, then 42</option>'+
      '<option value="42"'+(+S.goals.tdeePreferredWindow===42?" selected":"")+'>42 days, then 28</option></select></div></label>'+
    gf("kcalPerLb","Energy per pound","kcal/lb","50")+
    gf("tdeeMinDays","Minimum usable days","days","1")+
    gfPct("tdeeMinCoverage","Minimum calorie logging")+
    gf("tdeeMinWeighInRate","Minimum weigh-ins per day","/day","0.05")+
    gf("tdeeMaxGap","Longest allowed gap","days","1")+
    '</div><p class="fine">An estimate is only used when its window meets every rule. 0.3 weigh-ins per day is about two '+
    'a week. The initial estimate is used until the 28- or 42-day window qualifies; a manual override always wins.</p>');

  var evs=(S.events||[]).map(function(e,i){ return {e:e,i:i}; })
    .sort(function(x,y){ return x.e.start<y.e.start?1:-1; });
  out+=card("Marked periods \u00b7 procedures, illness, travel",null,
    (evs.length? '<div class="scroll"><table><thead><tr>'+["Dates","Type","Note","Left out",""].map(function(x){return '<th>'+x+'</th>';}).join("")+
      '</tr></thead><tbody>'+evs.map(function(o){ var e=o.e;
        return '<tr><td>'+esc(e.start)+(e.end&&e.end!==e.start?' \u2192 '+esc(e.end):'')+'</td><td>'+esc(EVENT_KINDS[e.kind]||e.kind||"")+
          '</td><td style="white-space:normal;text-align:left">'+esc(e.label||"")+'</td><td>'+(e.excludeFromTdee===false?"no":"yes")+
          '</td><td><button class="x" data-act="ev-del" data-v="'+o.i+'">\u00d7</button></td></tr>'; }).join("")+
      '</tbody></table></div>' : '<p class="fine" style="margin-top:0">None yet.</p>')+
    '<div class="grid g2" style="margin-top:12px">'+
      '<label class="f"><div class="eyebrow">From</div><div class="inp"><input id="ev-start" type="date" max="'+TODAY+'"></div></label>'+
      '<label class="f"><div class="eyebrow">To</div><div class="inp"><input id="ev-end" type="date"></div></label>'+
      '<label class="f"><div class="eyebrow">Type</div><div class="inp"><select id="ev-kind">'+
        Object.keys(EVENT_KINDS).map(function(k){ return '<option value="'+k+'">'+EVENT_KINDS[k]+'</option>'; }).join("")+
      '</select></div></label>'+
      '<label class="f"><div class="eyebrow">Note</div><div class="inp"><input id="ev-label" type="text" placeholder="optional" style="font-family:var(--sans);font-size:16px"></div></label>'+
    '</div>'+
    '<label class="fine" style="display:flex;gap:8px;align-items:center;margin-bottom:12px">'+
      '<input id="ev-excl" type="checkbox" checked style="width:20px;height:20px"> Leave these days out of maintenance estimates</label>'+
    '<button class="btn ghost" data-act="ev-add">Add period</button>'+
    '<p class="fine">Marked periods are shaded on the timeline charts. With the box ticked, their days are also removed from '+
    'intake and weight when estimating maintenance (useful for illness, procedures or big fluid shifts); untick it to just '+
    'annotate. Your entries themselves are always kept.</p>');

  var first=a.length? a[0] : TODAY;
  var buttons='<button class="btn ghost" data-act="exp-json">Export backup</button> '+
    '<button class="btn ghost" data-act="imp">Restore backup</button> '+
    (a.length? '<button class="btn danger'+(armed?" armed":"")+'" data-act="erase">'+
      (armed?"Tap again to erase":"Erase all entries")+'</button>'
     : '<button class="btn ghost warn" data-act="sample">Load 120 sample days</button>')+
    '<input type="file" id="file-in" accept="application/json,.json" style="display:none">';
  var expArea = exportBuf ? '<div style="margin-top:14px"><div class="ch" style="padding:0 0 6px;border:0">'+
      '<div class="eyebrow">'+esc(exportBuf.name)+'</div><div>'+
      '<button class="x" data-act="share" style="font-size:11px;font-family:var(--mono);letter-spacing:.1em">SHARE</button>'+
      '<button class="x" data-act="dl" style="font-size:11px;font-family:var(--mono);letter-spacing:.1em">SAVE FILE</button>'+
      '<button class="x" data-act="copy" style="font-size:11px;font-family:var(--mono);letter-spacing:.1em">COPY</button>'+
      '<button class="x" data-act="exp-close" style="font-size:11px;font-family:var(--mono);letter-spacing:.1em">CLOSE</button>'+
      '</div></div><textarea id="exp-text" rows="7" readonly>'+esc(exportBuf.body)+'</textarea>'+
      '<div class="fine" style="margin-top:6px">On a phone, Share is the one that works \u2014 send it to Files, '+
      'Mail, or your cloud drive.</div></div>' : '';
  var more='<div class="eyebrow" style="margin:18px 0 6px">Other exports</div>'+
    '<div class="grid g2"><label class="f"><div class="eyebrow">From</div><div class="inp"><input id="x-from" type="date" value="'+esc(first)+'"></div></label>'+
    '<label class="f"><div class="eyebrow">To</div><div class="inp"><input id="x-to" type="date" value="'+esc(TODAY)+'"></div></label></div>'+
    '<div style="display:flex;flex-wrap:wrap;gap:6px">'+
    [["x-range","Date range (JSON)"],["x-daily","Daily (CSV)"],["x-workouts","Workouts (CSV)"],["x-weekly","Weekly (CSV)"],["x-measures","Measurements (CSV)"],["x-md","This week (Markdown)"]]
      .map(function(b){ return '<button class="btn ghost" data-act="'+b[0]+'" style="padding:11px 12px">'+b[1]+'</button>'; }).join("")+'</div>'+
    '<p class="fine">CSV columns starting <code>calc_</code> are calculated by the app; the rest are what you entered. A date-range '+
    'JSON can be restored like a backup (it brings back those days only). Only the full backup counts as your last backup.</p>';
  out+=card("Your log",null, buttons+expArea+more+
    '<p class="fine" id="persist-label">'+persistLabel()+'</p>'+
    '<p class="fine"><strong id="export-line">'+exportLineText()+'</strong> Entries live in this browser\u2019s storage '+
    'on this device \u2014 an export is the only copy that travels. Take one before a new phone, and before you ever '+
    'change the app\u2019s web address.</p>');

  var rows=a.slice().reverse().slice(0,30).map(function(k){
    return '<tr><td>'+k+'</td><td>'+fmt(GET.weight(S.days[k]),1)+'</td><td>'+fmt(GET.calories(S.days[k]))+
      '</td><td>'+fmt(GET.steps(S.days[k]))+'</td><td>'+fmt(dayBurn(S.days[k]))+
      '</td><td><button class="x" data-act="edit" data-v="'+k+'" style="font-size:10px;letter-spacing:.1em">EDIT</button></td></tr>';
  }).join("");
  out+=card("Recent entries",null,'<div class="scroll"><table><thead><tr>'+
    ["Date","Weight","Calories","Steps","Workout kcal",""].map(function(h){return '<th>'+h+'</th>';}).join("")+
    '</tr></thead><tbody>'+(rows||'<tr><td colspan="6" class="fine">Nothing logged yet.</td></tr>')+
    '</tbody></table></div>');
  return out;
}
var EVENT_KINDS={ procedure:"Procedure", illness:"Illness", injury:"Injury", travel:"Travel / vacation",
                  fluid:"Fluid shift", other:"Other" };
var PCT_KEYS={ tdeeMinCoverage:1 };
function gfPct(key,label){
  var v=num(S.goals[key]);
  return '<label class="f"><div class="eyebrow">'+label+'</div><div class="inp">'+
    '<input id="g-'+key+'" type="number" step="5" inputmode="decimal" value="'+(v===null?"":Math.round(v*100))+
    '"><span class="u2">% of days</span></div></label>';
}
function gf(key,label,unit,step){
  return '<label class="f"><div class="eyebrow">'+label+'</div><div class="inp">'+
    '<input id="g-'+key+'" type="number" step="'+step+'" inputmode="decimal" value="'+esc(S.goals[key])+
    '"><span class="u2">'+unit+'</span></div></label>';
}

/* ================= render ================= */
var TABS=[["checkin","Check in"],["dash","Dashboard"],["review","Review"],["plan","Plan"],["workouts","Workouts"],["fitness","Fitness"],
          ["weight","Weight"],["intake","Intake"],["steps","Steps"],["data","Data"]];
function renderBanners(){
  var h="";
  if(!storageOK) h+='<div class="banner red">This browser is blocking local storage, so nothing will be saved. '+
    'Try opening the file from a normal (non-private) window.</div>';
  if(S.demo) h+='<div class="banner amber">Sample data loaded \u2014 erase it on the Data tab before you log for real.</div>';
  var dse=daysSinceExport();
  if(allKeys().length>=30 && (dse===null || dse>60))
    h+='<div class="banner amber">'+(dse===null? "No backup taken yet" : "Last backup was "+dse+" days ago")+
       ' \u2014 grab one on the Data tab.</div>';
  document.getElementById("banners").innerHTML=h;
}
function render(keepScroll){
  CACHE={};
  var y=window.scrollY||0;
  var d=fromKey(TODAY);
  document.getElementById("today-label").textContent =
    d.toLocaleDateString(undefined,{weekday:"long",month:"long",day:"numeric"});
  var a=allKeys();
  document.getElementById("count-label").textContent = a.length+" days logged";
  document.getElementById("since-label").textContent = a.length? "since "+a[0] : "no entries yet";
  document.getElementById("tabs").innerHTML = TABS.map(function(t){
    return '<button data-act="tab" data-v="'+t[0]+'" class="'+(TAB===t[0]?"on":"")+'">'+t[1]+'</button>'; }).join("");
  var v = TAB==="checkin"?viewCheckin(): TAB==="dash"?viewDash(): TAB==="plan"?viewPlan(): TAB==="review"?viewReview(): TAB==="fitness"?viewFitness(): TAB==="weight"?viewWeight():
          TAB==="intake"?viewIntake(): TAB==="steps"?viewSteps(): TAB==="workouts"?viewWorkouts(): viewData();
  document.getElementById("app").innerHTML=v;
  renderBanners();
  wireCharts();
  wireInputs();
  window.scrollTo(0, keepScroll? y : 0);
  var on=document.querySelector("#tabs button.on");
  if(on && on.scrollIntoView && !keepScroll){ try{ on.scrollIntoView({block:"nearest",inline:"center"}); }catch(e){} }
}
function wireInputs(){
  var de=document.getElementById("entry-date");
  if(de) de.addEventListener("change",function(){ entryDate=this.value||TODAY; loadEntry(); render(); });
  ["calories","steps","burn","lossRate","weightTarget","heightIn","startWeight","maintenanceKcal","maintenanceOverride",
   "kcalPerLb","tdeeMinDays","tdeeMinCoverage","tdeeMinWeighInRate","tdeeMaxGap","projDropPerLb",
   "resistancePerWk","aerobicPerWk","aerobicMinPerWk","vigorousMinPerWk","proteinG","vo2Baseline","vo2Goal","eventDistanceMi"].forEach(function(k){
    var el=document.getElementById("g-"+k);
    if(el) el.addEventListener("change",function(){
      var v=num(this.value);
      if(v!==null && PCT_KEYS[k]) v=v/100;
      if(v!==null && v<0) v=null;
      S.goals[k] = (k==="weightTarget"||k==="maintenanceOverride"||k==="vigorousMinPerWk") ? (v===null?"":v) : (v===null?DEFAULTS[k]:v);
      saveState("Saved");
      if(TAB==="plan") render(true);
    });
  });
  var ws=document.getElementById("g-weekStart");
  if(ws) ws.addEventListener("change",function(){ S.goals.weekStart=+this.value; saveState("Goal saved"); render(); });
  Array.prototype.forEach.call(document.querySelectorAll(".tr-st"),function(el){
    el.addEventListener("change",function(){
      var k=this.getAttribute("data-k"), id=this.getAttribute("data-id"), val=this.value;
      if(!S.schedule.log[k]) S.schedule.log[k]={};
      if(!val) delete S.schedule.log[k][id];
      else if(val.indexOf("move:")===0) S.schedule.log[k][id]={ status:"moved", movedTo:val.slice(5) };
      else S.schedule.log[k][id]={ status:val };
      if(!Object.keys(S.schedule.log[k]).length) delete S.schedule.log[k];
      saveState("Saved"); render(true);
    });
  });
  Array.prototype.forEach.call(document.querySelectorAll(".tp-f"),function(el){
    el.addEventListener("change",function(){
      var it=(S.schedule.template[this.getAttribute("data-d")]||[])[+this.getAttribute("data-i")]; if(!it) return;
      var f=this.getAttribute("data-f"), val=this.value.trim();
      if(f==="minutes"){ var n2=num(val); if(n2===null) delete it.minutes; else it.minutes=n2; }
      else if(val) it[f]=val; else delete it[f];
      saveState("Saved");
    });
  });
  Array.prototype.forEach.call(document.querySelectorAll(".cm-f"),function(el){
    el.addEventListener("change",function(){
      var nk=this.getAttribute("data-n");
      if(this.value) S.categoryMap[nk]=this.value; else delete S.categoryMap[nk];
      saveState("Saved"); render(true);
    });
  });
  var pa=document.getElementById("g-projAdjust");
  if(pa) pa.addEventListener("change",function(){ S.goals.projAdjust=this.checked; saveState("Saved"); render(true); });
  var pw=document.getElementById("g-tdeePreferredWindow");
  if(pw) pw.addEventListener("change",function(){ S.goals.tdeePreferredWindow=+this.value; saveState("Saved"); });
  ["eventName","eventDate"].forEach(function(k){ var el=document.getElementById("g-"+k);
    if(el) el.addEventListener("change",function(){ S.goals[k]=this.value.trim(); saveState("Saved"); }); });
  var sd=document.getElementById("g-startDate");
  if(sd) sd.addEventListener("change",function(){ S.goals.startDate=this.value||DEFAULTS.startDate; saveState("Saved"); });
  var fi=document.getElementById("file-in");
  if(fi) fi.addEventListener("change",function(){
    var f=this.files&&this.files[0]; if(!f) return;
    var r=new FileReader();
    r.onload=function(){ importJSON(r.result); };
    r.readAsText(f);
  });
}
function loadEntry(){
  var rec=S.days[entryDate]||{};
  /* copy every field so details entered elsewhere (or by a newer version) are never dropped */
  entryWorkouts = (rec.workouts||[]).map(function(w){ var c={}, k; for(k in w) c[k]=w[k];
    if(w.zoneMin) c.zoneMin=w.zoneMin.slice(); return c; });
}
/* Normalize a workout from the form. Unknown fields are kept; empty optional fields are left out. */
function cleanWorkout(x){
  var o={}, k;
  for(k in x) if(k.charAt(0)!=="_" && ["name","minutes","kcal"].indexOf(k)<0) o[k]=x[k];
  var out={ name:x.name||"Workout", minutes:num(x.minutes), kcal:num(x.kcal) };
  ["distanceMi","avgHr","maxHr","elevFt","rpe","contRunMin"].forEach(function(f){ var v=num(o[f]); delete o[f]; if(v!==null) out[f]=v; });
  ["paceMinMi","notes","category"].forEach(function(f){ var v=o[f]; delete o[f]; v=(v===null||v===undefined)?"":String(v).trim(); if(v) out[f]=v; });
  if(o.zoneMin){ var z=o.zoneMin.map(num); delete o.zoneMin; if(z.some(function(v){ return v!==null; })) out.zoneMin=z; }
  for(k in o) out[k]=o[k];
  return out;
}
function readWorkoutInputs(){
  var ns=document.querySelectorAll(".wo-n"), ms=document.querySelectorAll(".wo-m"), ks=document.querySelectorAll(".wo-k"), i;
  for(i=0;i<ns.length;i++){
    var idx=+ns[i].getAttribute("data-i");
    if(entryWorkouts[idx]){ entryWorkouts[idx].name=ns[i].value; entryWorkouts[idx].minutes=ms[i].value; entryWorkouts[idx].kcal=ks[i].value; }
  }
  var fs=document.querySelectorAll(".wo-f");
  for(i=0;i<fs.length;i++){ var w=entryWorkouts[+fs[i].getAttribute("data-i")]; if(w) w[fs[i].getAttribute("data-f")]=fs[i].value; }
  var zs=document.querySelectorAll(".wo-z");
  for(i=0;i<zs.length;i++){ var w2=entryWorkouts[+zs[i].getAttribute("data-i")]; if(!w2) continue;
    if(!w2.zoneMin) w2.zoneMin=[null,null,null,null,null];
    w2.zoneMin[+zs[i].getAttribute("data-z")]=zs[i].value; }
}
function importJSON(text){
  try{
    Store.mergeImport(S, text);
    saveState("Restored"); loadEntry(); render();
  }catch(e){ toast("Not a valid backup"); }
}

/* ================= actions ================= */
document.addEventListener("click",function(ev){
  var t=ev.target.closest ? ev.target.closest("[data-act]") : null;
  if(!t) return;
  var act=t.getAttribute("data-act"), v=t.getAttribute("data-v");
  if(act!=="erase") armed=false;

  if(act==="tab"){ TAB=v; if(v==="checkin"){ entryDate=TODAY; loadEntry(); } render(); }
  else if(act==="range"){ RANGE = v==="null"? null : +v; render(); }
  else if(act==="wo-add"){
    readWorkoutInputs();
    var n=document.getElementById("d-name").value, m=document.getElementById("d-min").value,
        k=document.getElementById("d-kcal").value;
    if(!n && !k) return;
    entryWorkouts.push({name:n,minutes:m,kcal:k});
    document.getElementById("d-name").value=""; document.getElementById("d-min").value="";
    document.getElementById("d-kcal").value="";
    document.getElementById("wo-list").innerHTML=woList();
  }
  else if(act==="wo-more"){ readWorkoutInputs(); var wm2=entryWorkouts[+v]; if(wm2) wm2._open=!wm2._open;
    document.getElementById("wo-list").innerHTML=woList(); }
  else if(act==="tr-wk"){ TRAIN_WEEK = +v===0 ? 0 : TRAIN_WEEK+(+v); render(true); }
  else if(act==="tp-add"){ var tl=S.schedule.template[v]||(S.schedule.template[v]=[]); tl.push({ cat:"aerobic" }); saveState("Added"); render(true); }
  else if(act==="tp-del"){ var pr2=v.split(":"); S.schedule.template[pr2[0]].splice(+pr2[1],1); saveState("Removed"); render(true); }
  else if(act==="wo-del"){ readWorkoutInputs(); entryWorkouts.splice(+v,1);
    document.getElementById("wo-list").innerHTML=woList(); }
  else if(act==="wo-name"){ document.getElementById("d-name").value=v; }
  else if(act==="save-day"){
    readWorkoutInputs();
    var dn=document.getElementById("d-name").value, dk=document.getElementById("d-kcal").value;
    if(dn||dk) entryWorkouts.push({name:dn,minutes:document.getElementById("d-min").value,kcal:dk});
    /* start from the existing record so fields this form doesn't show (added by other screens
       or a newer version) are never dropped */
    var rec={}, old=S.days[entryDate]||{}, kx;
    for(kx in old) if(["weight","calories","steps","protein","workouts","carbs","fat","fiber","recovery","notes"].indexOf(kx)<0) rec[kx]=old[kx];
    var w=num(document.getElementById("in-weight").value),
        c=num(document.getElementById("in-cal").value), st=num(document.getElementById("in-steps").value),
        pg=num(document.getElementById("in-protein").value);
    if(w!==null) rec.weight=w; if(c!==null) rec.calories=c; if(st!==null) rec.steps=st; if(pg!==null) rec.protein=pg;
    [["in-carbs","carbs"],["in-fat","fat"],["in-fiber","fiber"]].forEach(function(x){ var el=document.getElementById(x[0]), v2=el? num(el.value) : null; if(v2!==null) rec[x[1]]=v2; });
    var rcv={};
    [["rc-energy","energy"],["rc-sleep","sleepH"],["rc-soreness","soreness"],["rc-recovered","recovered"],["rc-foot","foot"],["rc-knee","knee"]]
      .forEach(function(x){ var el=document.getElementById(x[0]), v2=el? num(el.value) : null; if(v2!==null) rcv[x[1]]=v2; });
    if(Object.keys(rcv).length) rec.recovery=rcv;
    var nel=document.getElementById("in-notes"), nt=nel? nel.value.trim() : ""; if(nt) rec.notes=nt;
    var wo=entryWorkouts.filter(function(x){ return x.name || num(x.kcal)!==null; }).map(cleanWorkout);
    if(wo.length) rec.workouts=wo;
    var has=false, kk; for(kk in rec){ has=true; break; }
    if(has) S.days[entryDate]=rec; else delete S.days[entryDate];
    saveState(); loadEntry(); render();
  }
  else if(act==="cal-mon"){
    if(+v===0){ CAL_MONTH=TODAY.slice(0,7); }
    else { var cm=fromKey(CAL_MONTH+"-01"); CAL_MONTH=toKey(new Date(cm.getFullYear(),cm.getMonth()+(+v),1)).slice(0,7); }
    SEL_DAY=null; render(true);
  }
  else if(act==="cal-day"){ SEL_DAY=(SEL_DAY===v?null:v); render(true); }
  else if(act==="ov-close"){ SEL_DAY=null; render(true); }
  else if(act==="ov-save"){
    var ot=document.getElementById("ov-type").value, ok2=num(document.getElementById("ov-kcal").value),
        ol=document.getElementById("ov-label").value.trim();
    if(!S.plan.overrides) S.plan.overrides={};
    if(!ot) delete S.plan.overrides[SEL_DAY];
    else {
      if(ot==="custom" && ok2===null){ toast("Enter a custom target"); return; }
      S.plan.overrides[SEL_DAY]={ type:ot, kcal: ot==="custom"? ok2 : null, label:ol };
    }
    saveState("Day saved"); render(true);
  }
  else if(act==="blk-add"){
    var bs=document.getElementById("blk-start").value, be=document.getElementById("blk-end").value||bs,
        bt=document.getElementById("blk-type").value, bk=num(document.getElementById("blk-kcal").value);
    if(!bs){ toast("Pick a start date"); return; }
    if(be<bs){ var sw=bs; bs=be; be=sw; }
    if(bt==="custom" && bk===null){ toast("Enter a custom target"); return; }
    S.plan.blocks.push({ start:bs, end:be, type:bt, kcal: bt==="custom"? bk : null,
                         label:document.getElementById("blk-label").value.trim() });
    saveState("Block added"); render(true);
  }
  else if(act==="blk-del"){ S.plan.blocks.splice(+v,1); saveState("Removed"); render(true); }
  else if(act==="cyc-save"){
    var cpat=document.getElementById("cyc-pattern").value, pr=Calc.PATTERNS[cpat];
    var cd= pr? pr[0] : num(document.getElementById("cyc-d").value), cmw= pr? pr[1] : num(document.getElementById("cyc-m").value);
    if(cd===null||cmw===null||cd<0||cmw<0||cd+cmw===0){ toast("Check the week counts"); return; }
    S.plan.cycle={ pattern:cpat, deficitWeeks:cd, maintWeeks:cmw, anchor:document.getElementById("cyc-anchor").value||TODAY };
    saveState("Cycle saved"); render(true);
  }
  else if(act==="ev-add"){
    var es=document.getElementById("ev-start").value, ee=document.getElementById("ev-end").value||es;
    if(!es){ toast("Pick a start date"); return; }
    if(ee<es){ var tmp=es; es=ee; ee=tmp; }
    if(!S.events) S.events=[];
    S.events.push({ start:es, end:ee, kind:document.getElementById("ev-kind").value,
                    label:document.getElementById("ev-label").value.trim(),
                    excludeFromTdee:document.getElementById("ev-excl").checked });
    saveState("Period added"); render();
  }
  else if(act==="ev-del"){ S.events.splice(+v,1); saveState("Removed"); render(); }
  else if(act==="edit"){ entryDate=v; loadEntry(); TAB="checkin"; render(); }
  else if(act==="ms-add"){
    var mk2=document.getElementById("ms-kind").value, mv=num(document.getElementById("ms-val").value), mv2=num(document.getElementById("ms-val2").value);
    var md=document.getElementById("ms-date").value||TODAY;
    if(mv===null){ toast("Enter a value"); return; }
    if(mk2==="bp" && mv2===null){ toast("Enter the diastolic too"); return; }
    var mrec={ id:newId("m"), date:md, kind:mk2, value:mv, unit:Calc.MEASURE_KINDS[mk2].unit,
               source:document.getElementById("ms-src").value };
    if(mk2==="bp") mrec.value2=mv2;
    var mn=document.getElementById("ms-note").value.trim(); if(mn) mrec.note=mn;
    S.measures.push(mrec); saveState("Measurement added"); render(true);
  }
  else if(act==="ms-del"){ S.measures.splice(+v,1); saveState("Removed"); render(true); }
  else if(act==="bm-radd"){
    var bi=+v, bm=S.benchmarks[bi];
    var rr={ date:document.getElementById("bm-date-"+bi).value||TODAY, durationMin:num(document.getElementById("bm-dur-"+bi).value),
             avgHr:num(document.getElementById("bm-hr-"+bi).value), rpe:num(document.getElementById("bm-rpe-"+bi).value),
             notes:document.getElementById("bm-note-"+bi).value.trim() };
    if(rr.avgHr===null && rr.durationMin===null){ toast("Enter time or heart rate"); return; }
    if(rr.rpe===null) delete rr.rpe; if(!rr.notes) delete rr.notes;
    bm.results.push(rr); saveState("Result added"); render(true);
  }
  else if(act==="bm-rdel"){ var bp2=v.split(":"); if(+bp2[1]>=0){ S.benchmarks[+bp2[0]].results.splice(+bp2[1],1); saveState("Removed"); render(true); } }
  else if(act==="bm-del"){
    if(BM_ARMED!==+v){ BM_ARMED=+v; render(true); setTimeout(function(){ if(BM_ARMED!==null){ BM_ARMED=null; if(TAB==="fitness") render(true); } },5000); return; }
    BM_ARMED=null;
    if(!S.benchmarks[+v].results.length){ S.benchmarks.splice(+v,1); saveState("Removed"); render(true); } }
  else if(act==="bm-new"){
    var nbn=document.getElementById("nb-name").value.trim(); if(!nbn){ toast("Give it a name"); return; }
    var P={}, pv;
    [["nb-speed","speedMph"],["nb-incline","inclinePct"],["nb-dur","durationMin"],["nb-warm","warmupMin"],["nb-dist","distanceMi"],["nb-elev","elevFt"]]
      .forEach(function(x){ pv=num(document.getElementById(x[0]).value); if(pv!==null) P[x[1]]=pv; });
    var no=document.getElementById("nb-out").value.trim(); if(no) P.outcome=no;
    S.benchmarks.push({ id:newId("bm"), name:nbn, type:document.getElementById("nb-type").value, protocol:P, baseline:null, results:[] });
    saveState("Benchmark added"); render(true);
  }
  else if(act==="rv-wk"){ REVIEW_WEEK = +v===0 ? 0 : Math.min(0,REVIEW_WEEK+(+v)); render(true); }
  else if(act==="rv-copy"){ copyText(reviewMarkdown(),"Copied \u2014 paste it into your AI chat"); }
  else if(act==="rv-show"){ REVIEW_SHOW=!REVIEW_SHOW; render(true); }
  else if(act==="rv-file"){ exportBuf={name:"weekly-review-"+reviewStart()+".md",body:reviewMarkdown(),type:"text/markdown"}; TAB="data"; render(); }
  else if(act.indexOf("x-")===0){
    var xf=document.getElementById("x-from").value||allKeys()[0]||TODAY, xt=document.getElementById("x-to").value||TODAY;
    if(xt<xf){ var xs=xf; xf=xt; xt=xs; }
    var tag=xf+"_to_"+xt;
    if(act==="x-range") exportBuf={name:"flowsheet-"+tag+".json",body:Report.rangeJson(S,xf,xt,TODAY),type:"application/json"};
    else if(act==="x-daily") exportBuf={name:"flowsheet-daily-"+tag+".csv",body:Report.dailyCsv(S,xf,xt,TODAY),type:"text/csv"};
    else if(act==="x-workouts") exportBuf={name:"flowsheet-workouts-"+tag+".csv",body:Report.workoutsCsv(S,xf,xt),type:"text/csv"};
    else if(act==="x-weekly") exportBuf={name:"flowsheet-weekly-"+tag+".csv",body:Report.weeklyCsv(S,xf,xt,TODAY),type:"text/csv"};
    else if(act==="x-measures") exportBuf={name:"flowsheet-measurements-"+tag+".csv",body:Report.measuresCsv(S,xf,xt),type:"text/csv"};
    else if(act==="x-md"){ REVIEW_WEEK=0; exportBuf={name:"weekly-review-"+reviewStart()+".md",body:reviewMarkdown(),type:"text/markdown"}; }
    render();
  }
  else if(act==="exp-csv"){
    var rows=[["date","weight","calories","steps","workout_kcal","workouts"].join(",")];
    allKeys().forEach(function(k){
      var r=S.days[k];
      rows.push([k, r.weight===undefined?"":r.weight, r.calories===undefined?"":r.calories,
        r.steps===undefined?"":r.steps, dayBurn(r)===null?"":dayBurn(r),
        '"'+(r.workouts||[]).map(function(x){ return x.name+":"+(x.minutes||"")+"m:"+(x.kcal===null||x.kcal===undefined?"":x.kcal); }).join("|")+'"'].join(","));
    });
    exportBuf={name:"checkin-"+TODAY+".csv",body:rows.join("\n"),type:"text/csv"}; render();
  }
  else if(act==="exp-json"){
    exportBuf={name:"checkin-backup-"+TODAY+".json",body:Store.backupText(S),type:"application/json",full:true}; render();
  }
  else if(act==="exp-close"){ exportBuf=null; render(); }
  else if(act==="share"){
    var blob=new Blob([exportBuf.body],{type:exportBuf.type}), file=null;
    try{ file=new File([blob],exportBuf.name,{type:exportBuf.type}); }catch(e){}
    if(navigator.share && file && navigator.canShare && navigator.canShare({files:[file]})){
      navigator.share({files:[file],title:exportBuf.name}).then(exportDone)["catch"](function(){});
    } else if(navigator.share){
      navigator.share({title:exportBuf.name,text:exportBuf.body}).then(exportDone)["catch"](function(){});
    } else { toast("Use Save file or Copy"); }
  }
  else if(act==="dl"){
    try{
      var a2=document.createElement("a");
      a2.href=URL.createObjectURL(new Blob([exportBuf.body],{type:exportBuf.type}));
      a2.download=exportBuf.name; document.body.appendChild(a2); a2.click(); document.body.removeChild(a2);
      exportDone();
    }catch(e){ toast("Try Share instead"); }
  }
  else if(act==="copy"){
    var ta=document.getElementById("exp-text");
    ta.select(); ta.setSelectionRange(0,999999);
    var done=function(){ exportDone(); toast("Copied"); };
    var legacy=function(){
      try{ if(document.execCommand("copy")) done(); else toast("Select and copy"); }
      catch(e){ toast("Select and copy"); }
    };
    if(navigator.clipboard && navigator.clipboard.writeText)
      navigator.clipboard.writeText(exportBuf.body).then(done)["catch"](legacy);
    else legacy();
  }
  else if(act==="imp"){ document.getElementById("file-in").click(); }
  else if(act==="erase"){
    if(armed){
      try{ localStorage.setItem(Store.ERASE_SNAPSHOT_KEY, Store.serialize(S)); }catch(e){}
      S.days={}; S.events=[]; S.demo=false; armed=false; saveState("Erased"); loadEntry(); render(); }
    else { armed=true; render(); setTimeout(function(){ if(armed){ armed=false; if(TAB==="data") render(); } },5000); }
  }
  else if(act==="sample"){ loadSample(); }
});
document.addEventListener("change",function(ev){
  var t=ev.target;
  if(t && t.classList && t.classList.contains("wo-f") && t.getAttribute("data-f")==="category"){
    readWorkoutInputs(); document.getElementById("wo-list").innerHTML=woList();
  }
});
function loadSample(){
  var d={}, w=252, i;
  for(i=119;i>=0;i--){
    var k=toKey(addDays(fromKey(TODAY),-i)), dow=fromKey(k).getDay();
    var cal=Math.round(2400+((dow===5||dow===6)?500:0)+(Math.random()-0.5)*400);
    var st=Math.round(9000+(dow===0?-2500:0)+(Math.random()-0.5)*4000);
    w += (2650-cal)/-3500 + (Math.random()-0.5)*0.9;
    var rec={weight:+w.toFixed(1),calories:cal,steps:st};
    if(dow===1||dow===3||dow===5) rec.workouts=[{name:"Lift",minutes:50,kcal:300+Math.round(Math.random()*120)}];
    if(dow===6) rec.workouts=[{name:"Long walk",minutes:70,kcal:400}];
    d[k]=rec;
  }
  S.days=d; S.demo=true; saveState("Sample loaded"); loadEntry(); render();
}

/* ================= boot ================= */
loadState();
loadEntry();
render();
requestPersist();
