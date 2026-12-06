/* Daily Flowsheet — pure calculations.
   No DOM, no storage, no globals: every function takes the data it needs.
   Loaded in the browser as window.Calc, and in Node (tests) via require(). */
(function (root) {
  "use strict";

  var KCAL_PER_LB = 3500;

  /* ---------- dates (local time, keys are YYYY-MM-DD) ---------- */
  function pad(n){ return n<10 ? "0"+n : ""+n; }
  function toKey(d){ return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate()); }
  function fromKey(k){ var p=k.split("-"); return new Date(+p[0], +p[1]-1, +p[2]); }
  function addDays(d,n){ var x=new Date(d.getTime()); x.setDate(x.getDate()+n); x.setHours(0,0,0,0); return x; }
  function startOfWeek(d,ws){ var x=new Date(d.getTime()); x.setHours(0,0,0,0); return addDays(x, -(((x.getDay()-ws)+7)%7)); }
  function keysBack(end,n){ var out=[],i; for(i=n-1;i>=0;i--) out.push(toKey(addDays(end,-i))); return out; }

  /* ---------- numbers & formatting ---------- */
  function num(v){ if(v===null||v===undefined||v==="") return null; var n=Number(v); return isFinite(n)?n:null; }
  function fmt(v,d){ d=d||0; var n=(typeof v==="string")?Number(v):v;
    if(n===null||n===undefined||!isFinite(n)) return "—";
    return n.toLocaleString(undefined,{minimumFractionDigits:d,maximumFractionDigits:d}); }
  function signed(v,d){ if(v===null||v===undefined||!isFinite(v)) return "—";
    return (v>0?"+":"")+fmt(v,d===undefined?1:d); }
  function esc(s){ return String(s===null||s===undefined?"":s).replace(/[&<>"']/g,function(c){
    return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]; }); }

  /* ---------- field access: missing values are null, never zero ---------- */
  function dayBurn(r){
    if(!r||!r.workouts||!r.workouts.length) return null;
    var s=0,i; for(i=0;i<r.workouts.length;i++) s += (num(r.workouts[i].kcal)||0);
    return s;
  }
  var GET = {
    weight:function(r){ return r?num(r.weight):null; },
    calories:function(r){ return r?num(r.calories):null; },
    steps:function(r){ return r?num(r.steps):null; },
    burn:dayBurn
  };

  /* Average of the logged values only; count tells how many days had data. */
  function agg(days,keys,field){
    var g=GET[field], s=0, c=0, i, v;
    for(i=0;i<keys.length;i++){ v=g(days[keys[i]]); if(v!==null){ s+=v; c++; } }
    return { avg: c? s/c : null, sum:s, count:c, span:keys.length };
  }
  /* 7-day average weight ending on `end`; widens by `slack` days if the window is empty. */
  function trailingWeight(days,end,win,slack){
    win=win||7; slack=slack===undefined?7:slack;
    var a=agg(days,keysBack(end,win),"weight");
    if(a.count) return a.avg;
    var b=agg(days,keysBack(end,win+slack),"weight");
    return b.count? b.avg : null;
  }
  /* Weekly pacing: what today / the remaining days need to land the week on `goal`. */
  function pace(days,weekStart,today,field,goal){
    var ws=startOfWeek(fromKey(today),+weekStart), wk=[], i;
    for(i=0;i<7;i++) wk.push(toKey(addDays(ws,i)));
    var idx=wk.indexOf(today), g=GET[field], before=wk.slice(0,idx);
    var logged=before.filter(function(k){ return g(days[k])!==null; });
    var sum=logged.reduce(function(a,k){ return a+g(days[k]); },0);
    var todayVal=g(days[today]);
    var remaining=7-idx;
    var evenSplit=(goal*(logged.length+remaining)-sum)/remaining;
    var todayOnly=goal*(logged.length+1)-sum;
    var wtd = todayVal!==null ? logged.concat([today]) : logged;
    var wsum = wtd.reduce(function(a,k){ return a+g(days[k]); },0);
    return { weekKeys:wk, idx:idx, remaining:remaining, loggedBefore:logged.length,
             missed:before.length-logged.length, evenSplit:evenSplit, todayOnly:todayOnly,
             wtdAvg: wtd.length? wsum/wtd.length : null, wtdCount:wtd.length, goal:goal };
  }

  function allKeys(days){ return Object.keys(days).sort(); }
  function spanDays(days,today){
    var a=allKeys(days); if(!a.length) return 0;
    return Math.round((fromKey(today)-fromKey(a[0]))/86400000)+1;
  }
  function seriesFor(days,today,range){
    var sp=spanDays(days,today); if(!sp) return null;
    var n = range===null ? Math.max(sp,7) : Math.min(range, Math.max(sp,7));
    var keys=keysBack(fromKey(today),n);
    var o={labels:[],weight:[],wAvg:[],cal:[],cAvg:[],steps:[],sAvg:[],burn:[],bAvg:[]};
    keys.forEach(function(k){
      var d=fromKey(k), r=days[k];
      o.labels.push((d.getMonth()+1)+"/"+d.getDate());
      o.weight.push(GET.weight(r));
      o.cal.push(GET.calories(r));
      o.steps.push(GET.steps(r));
      o.burn.push(GET.burn(r));
      var w=agg(days,keysBack(d,7),"weight"), c=agg(days,keysBack(d,7),"calories"),
          s=agg(days,keysBack(d,7),"steps"), b=agg(days,keysBack(d,7),"burn");
      o.wAvg.push(w.count>=2? +w.avg.toFixed(2):null);
      o.cAvg.push(c.count? Math.round(c.avg):null);
      o.sAvg.push(s.count? Math.round(s.avg):null);
      o.bAvg.push(b.count? Math.round(b.avg):null);
    });
    return o;
  }
  /* Legacy (v1) maintenance estimate: intake + weight lost × 3500 / days.
     Weight loss (delta > 0) raises the estimate above intake. */
  function tdee(days,today,n){
    var end=fromKey(today), start=addDays(end,-(n-1));
    var wEnd=trailingWeight(days,end), wStart=trailingWeight(days,start), intake=agg(days,keysBack(end,n),"calories");
    if(wEnd===null||wStart===null||!intake.count) return null;
    var delta=wStart-wEnd;
    return { est:intake.avg+(delta*KCAL_PER_LB)/n, delta:delta, intake:intake.avg,
             logged:intake.count, n:n, coverage:intake.count/n, rate:(delta/n)*7 };
  }
  function ledger(days,weekStart,today){
    var a=allKeys(days); if(!a.length) return [];
    var ws=startOfWeek(fromKey(today),+weekStart);
    var first=startOfWeek(fromKey(a[0]),+weekStart);
    var stack=[], rows=[], prev=null;
    while(ws>=first){ stack.push(new Date(ws.getTime())); ws=addDays(ws,-7); }
    stack.reverse();
    stack.forEach(function(s){
      var keys=[],i; for(i=0;i<7;i++) keys.push(toKey(addDays(s,i)));
      var w=agg(days,keys,"weight"), c=agg(days,keys,"calories"), st=agg(days,keys,"steps"), b=agg(days,keys,"burn");
      var avgW=w.count?w.avg:null, dW=(avgW!==null&&prev!==null)?avgW-prev:null;
      var est=(dW!==null&&c.count>=4)? c.avg-(dW*KCAL_PER_LB)/7 : null;
      var sess=keys.reduce(function(t,k){ return t+((days[k]&&days[k].workouts)?days[k].workouts.length:0); },0);
      rows.push({ start:toKey(s), label:(s.getMonth()+1)+"/"+s.getDate(), weight:avgW, dW:dW,
                  cal:c.count?c.avg:null, steps:st.count?st.avg:null, burn:b.sum||null, sessions:sess, est:est });
      if(avgW!==null) prev=avgW;
    });
    return rows.reverse();
  }
  function kcalPerStep(days,today){ var w=trailingWeight(days,fromKey(today)); return w? 0.00019*w : 0.045; }

  var Calc = {
    KCAL_PER_LB:KCAL_PER_LB,
    pad:pad, toKey:toKey, fromKey:fromKey, addDays:addDays, startOfWeek:startOfWeek, keysBack:keysBack,
    num:num, fmt:fmt, signed:signed, esc:esc,
    dayBurn:dayBurn, GET:GET, agg:agg, trailingWeight:trailingWeight, pace:pace,
    allKeys:allKeys, spanDays:spanDays, seriesFor:seriesFor, tdee:tdee, ledger:ledger, kcalPerStep:kcalPerStep
  };
  if(typeof module!=="undefined" && module.exports) module.exports=Calc; else root.Calc=Calc;
})(this);
