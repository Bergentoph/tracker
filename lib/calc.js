/* Daily Flowsheet \u2014 pure calculations.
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
    if(n===null||n===undefined||!isFinite(n)) return "\u2014";
    return n.toLocaleString(undefined,{minimumFractionDigits:d,maximumFractionDigits:d}); }
  function signed(v,d){ if(v===null||v===undefined||!isFinite(v)) return "\u2014";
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
    protein:function(r){ return r?num(r.protein):null; },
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
    var o={labels:[],keys:keys,weight:[],wAvg:[],cal:[],cAvg:[],steps:[],sAvg:[],burn:[],bAvg:[]};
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
  /* Legacy (v1) maintenance estimate: intake + weight lost \u00d7 3500 / days.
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

  /* ================= Phase 1: weight analytics & empirical TDEE ================= */

  /* Whole days since 1970-01-01 for a date key, DST-safe. */
  function dayIndex(k){ var d=fromKey(k); return Math.round(Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000); }
  function daysBetween(a,b){ return dayIndex(b)-dayIndex(a); }

  /* Ordinary least squares. pts: [{x,y}]. slope is y-units per x-unit.
     se = standard error of the slope (null with fewer than 3 points). */
  function linreg(pts){
    var n=pts.length, i, sx=0, sy=0;
    if(n<2) return null;
    for(i=0;i<n;i++){ sx+=pts[i].x; sy+=pts[i].y; }
    var mx=sx/n, my=sy/n, sxx=0, sxy=0, syy=0;
    for(i=0;i<n;i++){ var dx=pts[i].x-mx, dy=pts[i].y-my; sxx+=dx*dx; sxy+=dx*dy; syy+=dy*dy; }
    if(sxx===0) return null;
    var slope=sxy/sxx, intercept=my-slope*mx, sse=0;
    for(i=0;i<n;i++){ var r=pts[i].y-(intercept+slope*pts[i].x); sse+=r*r; }
    var se = n>2 ? Math.sqrt(sse/(n-2)/sxx) : null;
    return { slope:slope, intercept:intercept, n:n, se:se, r2: syy>0 ? 1-sse/syy : 1 };
  }

  /* Periods the user marked to leave out of maintenance estimates. */
  function isExcluded(events,k){
    if(!events) return false;
    for(var i=0;i<events.length;i++){
      var e=events[i];
      if(e && e.excludeFromTdee!==false && e.start && k>=e.start && k<=(e.end||e.start)) return true;
    }
    return false;
  }

  /* Weight trend by linear regression over the last n days ending endKey.
     Returns lb/week (negative = losing) or null with too few weigh-ins. */
  function weightTrend(days,endKey,n,minPts,maxGap){
    minPts=minPts||Math.max(3,Math.ceil(n/5));
    maxGap=maxGap||7;
    var keys=keysBack(fromKey(endKey),n), pts=[], i, w;
    for(i=0;i<keys.length;i++){ w=GET.weight(days[keys[i]]); if(w!==null) pts.push({x:dayIndex(keys[i]),y:w}); }
    if(pts.length<minPts) return null;
    var span=pts[pts.length-1].x-pts[0].x;
    if(span < n/2) return null;               // weigh-ins bunched at one end: no trend
    for(i=1;i<pts.length;i++) if(pts[i].x-pts[i-1].x-1>maxGap) return null;   // never bridge a long gap
    var r=linreg(pts); if(!r) return null;
    return { lbPerWeek:r.slope*7, n:pts.length, start:keys[0], end:endKey, se:r.se };
  }

  /* Default rules for trusting a maintenance estimate (all editable in Settings). */
  var TDEE_RULES = { minDays:14, minCalCoverage:0.8, minWeighInRate:0.3, maxGapDays:7, kcalPerLb:3500 };

  /* Empirical maintenance estimate for one window.
     TDEE = average logged intake \u2212 (regression weight slope, lb/day \u00d7 kcal per lb).
     Missing calorie days are left out (never zero); excluded periods are removed
     from both intake and weight. Exercise calories are NOT added: they are
     already inside the observed energy balance. */
  function tdeeWindow(days,events,endKey,n,rules){
    var R={}, k; for(k in TDEE_RULES) R[k]=TDEE_RULES[k];
    if(rules) for(k in rules) if(rules[k]!==null && rules[k]!==undefined && rules[k]!=="" && isFinite(+rules[k])) R[k]=+rules[k];
    var keys=keysBack(fromKey(endKey),n), eligible=[], excluded=0, i;
    for(i=0;i<keys.length;i++){ if(isExcluded(events,keys[i])) excluded++; else eligible.push(keys[i]); }
    var calSum=0, calN=0, pts=[], calRun=0, calGap=0, lastW=null, wGap=0;
    for(i=0;i<eligible.length;i++){
      var r=days[eligible[i]], c=GET.calories(r), w=GET.weight(r);
      if(c!==null){ calSum+=c; calN++; calRun=0; } else { calRun++; if(calRun>calGap) calGap=calRun; }
      if(w!==null){
        /* gaps are counted in usable days, so an excluded period isn't a "gap" */
        wGap=Math.max(wGap, lastW===null ? i : i-lastW-1);
        lastW=i; pts.push({x:dayIndex(eligible[i]),y:w});
      }
    }
    wGap = lastW===null ? eligible.length : Math.max(wGap, eligible.length-1-lastW);
    var reg=linreg(pts);
    var out = { n:n, start:keys[0], end:endKey, eligibleDays:eligible.length, excludedDays:excluded,
                calDays:calN, coverage: eligible.length? calN/eligible.length : 0,
                intake: calN? calSum/calN : null, weighIns:pts.length,
                lbPerDay: reg? reg.slope : null, lbPerWeek: reg? reg.slope*7 : null,
                est:null, ci:null, longestCalGap:calGap, longestWeightGap:wGap, rules:R, problems:[] };
    if(out.intake!==null && reg){
      out.est = out.intake - reg.slope*R.kcalPerLb;
      if(reg.se!==null) out.ci = 1.96*reg.se*R.kcalPerLb;
    }
    var P=out.problems, needW=Math.max(3,Math.ceil(R.minWeighInRate*eligible.length));
    if(eligible.length<R.minDays) P.push("only "+eligible.length+" usable days (need "+R.minDays+")");
    if(out.coverage<R.minCalCoverage) P.push("calories logged on "+Math.round(out.coverage*100)+"% of days (need "+Math.round(R.minCalCoverage*100)+"%)");
    if(pts.length<needW) P.push(pts.length+" weigh-ins (need "+needW+")");
    if(calGap>R.maxGapDays) P.push(calGap+"-day stretch without calories");
    if(wGap>R.maxGapDays) P.push(wGap+"-day stretch without a weigh-in");
    if(out.est===null) P.push("not enough data to calculate");
    if(P.length) out.quality="insufficient";
    else if(n<28 || (out.ci!==null && out.ci>300)) out.quality="low";
    else out.quality="good";
    return out;
  }

  /* Windows end yesterday unless today's calories are already logged. */
  function tdeeEndKey(days,today){
    return GET.calories(days[today])!==null ? today : toKey(addDays(fromKey(today),-1));
  }
  var TDEE_WINDOWS=[14,28,42,90];
  function tdeeAll(days,events,today,rules){
    var end=tdeeEndKey(days,today);
    return TDEE_WINDOWS.map(function(n){ return tdeeWindow(days,events,end,n,rules); });
  }
  /* Working maintenance: manual override, else the 28- or 42-day estimate
     (preferred first) when its data quality is adequate, else the initial setting. */
  function workingMaintenance(goals,results){
    var ov=num(goals.maintenanceOverride);
    if(ov!==null) return { kcal:ov, source:"manual", window:null };
    var pref=+goals.tdeePreferredWindow===42 ? [42,28] : [28,42], i, j;
    for(i=0;i<pref.length;i++) for(j=0;j<results.length;j++)
      if(results[j].n===pref[i] && results[j].quality!=="insufficient")
        return { kcal:results[j].est, source:"estimated", window:results[j] };
    var init=num(goals.maintenanceKcal);
    return { kcal:init, source: init!==null ? "initial" : "none", window:null };
  }

  /* ---------- body size ---------- */
  function bmi(weightLb,heightIn){ var w=num(weightLb), h=num(heightIn);
    return (w===null||!h) ? null : 703*w/(h*h); }
  function weightAtBmi(b,heightIn){ var h=num(heightIn); return h? b*h*h/703 : null; }

  /* Calendar-month average weights, newest first. */
  function monthlyWeights(days){
    var m={}, order=[], k, w;
    allKeys(days).forEach(function(k){ w=GET.weight(days[k]); if(w===null) return;
      var key=k.slice(0,7); if(!m[key]){ m[key]={month:key,sum:0,count:0}; order.push(key); }
      m[key].sum+=w; m[key].count++; });
    var prev=null;
    var rows=order.map(function(key){ var r=m[key], avg=r.sum/r.count;
      var o={month:key, avg:avg, count:r.count, change: prev===null?null:avg-prev}; prev=avg; return o; });
    return rows.reverse();
  }

  /* Straight-line time to goal from a weekly rate. Null unless moving toward it. */
  function timeToGoal(current,goal,lbPerWeek,today){
    var c=num(current), g=num(goal); if(c===null||g===null||lbPerWeek===null||lbPerWeek===undefined) return null;
    var remaining=c-g;
    if(remaining<=0) return { remaining:remaining, weeks:0, date:today };
    if(lbPerWeek>=0) return { remaining:remaining, weeks:null, date:null };
    var weeks=remaining/(-lbPerWeek);
    return { remaining:remaining, weeks:weeks, date:toKey(addDays(fromKey(today),Math.round(weeks*7))) };
  }

  /* ================= Phase 2: diet-phase plan, per-day targets, projection ================= */

  var PATTERNS = { "3:1":[3,1], "3:2":[3,2], "2:1":[2,1], "continuous":[1,0] };

  /* Joe's initial schedule (all editable in the app). */
  function defaultPlan(){
    return {
      blocks:[
        { start:"2026-12-04", end:"2026-12-23", type:"deficit" },
        { start:"2026-12-24", end:"2027-01-03", type:"maintenance", label:"Holidays" },
        { start:"2027-01-04", end:"2027-01-21", type:"deficit" },
        { start:"2027-01-22", end:"2027-01-28", type:"maintenance" },
        { start:"2027-04-17", end:"2027-04-24", type:"maintenance", label:"Race week" }
      ],
      cycle:{ pattern:"3:1", deficitWeeks:3, maintWeeks:1, anchor:"2027-01-29" },
      overrides:{}
    };
  }

  /* What the plan says for one day. Precedence: single-day override > block
     (later-added wins) > repeating cycle from its start date > nothing planned. */
  function plannedDay(plan,k){
    if(!plan) return { type:null, source:"none" };
    var o=plan.overrides && plan.overrides[k];
    if(o && o.type) return { type:o.type, kcal:num(o.kcal), label:o.label||"", source:"override" };
    var b=plan.blocks||[], i;
    for(i=b.length-1;i>=0;i--) if(b[i] && b[i].start && k>=b[i].start && k<=(b[i].end||b[i].start))
      return { type:b[i].type, kcal:num(b[i].kcal), label:b[i].label||"", source:"block", block:i };
    var c=plan.cycle;
    if(c && c.anchor && k>=c.anchor){
      var d=Math.max(0,+c.deficitWeeks||0), m=Math.max(0,+c.maintWeeks||0);
      if(c.pattern==="continuous" || m===0) return { type:"deficit", source:"cycle" };
      if(d===0) return { type:"maintenance", source:"cycle" };
      var pos=daysBetween(c.anchor,k) % ((d+m)*7);
      return { type: pos < d*7 ? "deficit" : "maintenance", source:"cycle" };
    }
    return { type:null, source:"none" };
  }

  /* Calorie target for a planned day. Deficit days use the deficit-calorie goal,
     maintenance days the working maintenance, custom days their own number,
     untracked days have no target. Unplanned days fall back to the calorie goal. */
  function dayTarget(pd,goals,maintKcal){
    var def=num(goals.calories);
    switch(pd.type){
      case "deficit": return def;
      case "maintenance": return maintKcal===null||maintKcal===undefined ? null : Math.round(maintKcal/10)*10;
      case "custom": return pd.kcal!==null&&pd.kcal!==undefined ? pd.kcal : def;
      case "untracked": return null;
      default: return def;
    }
  }

  /* First date after `from` where the planned type changes (looks ahead up to a year). */
  function nextChange(plan,from){
    var t0=plannedDay(plan,from).type, d=fromKey(from), i;
    for(i=1;i<=366;i++){ var k=toKey(addDays(d,i)), t=plannedDay(plan,k).type; if(t!==t0) return { key:k, type:t, inDays:i }; }
    return null;
  }

  /* Weekly calorie pacing against per-day targets. targetFor(key) → kcal or null (untracked).
     Suggested today = today's target + (targets − intake) over earlier logged days in the week,
     spread across the tracked days left. With a constant target this is the v1 formula. */
  function paceTargets(days,weekStart,today,targetFor){
    var ws=startOfWeek(fromKey(today),+weekStart), wk=[], i;
    for(i=0;i<7;i++) wk.push(toKey(addDays(ws,i)));
    var idx=wk.indexOf(today), targets={};
    wk.forEach(function(k){ targets[k]=targetFor(k); });
    var before=wk.slice(0,idx), bank=0, logged=[], missed=0;
    before.forEach(function(k){
      if(targets[k]===null) return;
      var c=GET.calories(days[k]);
      if(c===null){ missed++; return; }
      bank+=targets[k]-c; logged.push(k);
    });
    var rest=wk.slice(idx).filter(function(k){ return targets[k]!==null; });
    var tToday=targets[today];
    var wtd=logged.slice(); if(tToday!==null && GET.calories(days[today])!==null) wtd.push(today);
    var sumI=0, sumT=0; wtd.forEach(function(k){ sumI+=GET.calories(days[k]); sumT+=targets[k]; });
    var tracked=wk.filter(function(k){ return targets[k]!==null; }), wkT=0;
    tracked.forEach(function(k){ wkT+=targets[k]; });
    return { weekKeys:wk, idx:idx, targets:targets, todayTarget:tToday, carry:bank,
             remaining:rest.length, loggedBefore:logged.length, missed:missed,
             evenSplit: tToday===null||!rest.length ? null : tToday + bank/rest.length,
             todayOnly: tToday===null ? null : tToday + bank,
             wtdAvg: wtd.length? sumI/wtd.length : null, wtdTargetAvg: wtd.length? sumT/wtd.length : null,
             wtdCount:wtd.length, weekTargetAvg: tracked.length? wkT/tracked.length : null };
  }

  /* Illustrative day-by-day weight projection.
     opts: { today, startWeight, goal, maint0, kcalPerLb, dropPerLb, adjust, heightIn, horizonDays,
             typeFor(key)→{type,kcal}, deficitKcal }
     Each day: maintenance now = maint0 − dropPerLb × pounds lost so far (if adjust);
     intake = deficit kcal on deficit days, custom kcal on custom days, and the then-current
     maintenance on maintenance and untracked days; weight changes by (intake − maintenance) / kcalPerLb. */
  function project(o){
    var w=+o.startWeight, k=+o.kcalPerLb||KCAL_PER_LB, drop=o.adjust? (+o.dropPerLb||0) : 0;
    var start=fromKey(o.today), out=[], goalDate=null, bmi30Date=null, i;
    var w30=o.heightIn? weightAtBmi(30,o.heightIn) : null, goal=num(o.goal);
    var horizon=o.horizonDays||730;
    for(i=1;i<=horizon;i++){
      var key=toKey(addDays(start,i)), maint=o.maint0 - drop*(o.startWeight-w);
      var pd=o.typeFor(key), intake;
      if(pd.type==="deficit" || !pd.type) intake=o.deficitKcal;
      else if(pd.type==="custom" && pd.kcal!==null && pd.kcal!==undefined) intake=pd.kcal;
      else intake=maint;
      w += (intake-maint)/k;
      out.push({ key:key, w:w });
      if(goalDate===null && goal!==null && w<=goal) goalDate=key;
      if(bmi30Date===null && w30!==null && w<w30) bmi30Date=key;
      if(goalDate!==null && (w30===null || bmi30Date!==null) && i>=(o.minDays||0)) break;
    }
    return { series:out, goalDate:goalDate, bmi30Date:bmi30Date,
             weightOn:function(key){ for(var j=0;j<out.length;j++) if(out[j].key===key) return out[j].w; return null; } };
  }

  /* ================= Phase 3: workout categories, weekly exercise, schedule ================= */

  /* Each category belongs to exactly one group, so a workout is never counted twice. */
  var CATEGORIES = [
    ["resistance","Resistance training","resistance"],
    ["walk_out","Outdoor walking","aerobic"], ["walk_tread","Treadmill walking","aerobic"], ["hike","Hiking","aerobic"],
    ["run_out","Outdoor running","aerobic"], ["run_tread","Treadmill running","aerobic"],
    ["cycle_in","Indoor cycling","aerobic"], ["cycle_out","Outdoor cycling","aerobic"], ["intervals","Interval training","aerobic"],
    ["sports","Recreational sports","activity"], ["mobility","Mobility or rehabilitation","mobility"],
    ["functional","Functional activity or yardwork","activity"], ["other","Other","other"]
  ];
  var CAT={}, GROUP_LABEL={ resistance:"Resistance", aerobic:"Aerobic", activity:"Activity", mobility:"Mobility", other:"Other", rest:"Rest" };
  CATEGORIES.forEach(function(c){ CAT[c[0]]={ key:c[0], label:c[1], group:c[2] }; });
  function groupOf(cat){ return CAT[cat]? CAT[cat].group : (GROUP_LABEL[cat]? cat : "other"); }
  function isRun(cat){ return cat==="run_out"||cat==="run_tread"; }

  /* Suggest a category from a workout name. Order matters (treadmill before walk/run). */
  var INFER=[
    [/treadmill.*(run|jog)|(run|jog).*treadmill/i,"run_tread"],
    [/treadmill/i,"walk_tread"],
    [/interval|hiit|sprint|tempo|fartlek/i,"intervals"],
    [/\b(run|running|jog|jogging|5k|8k|10k)\b/i,"run_out"],
    [/hike|hiking/i,"hike"],
    [/\b(walk|walking|ruck)\b/i,"walk_out"],
    [/outdoor.*(cycl|bike|ride)|road (bike|ride)|\bride\b|gravel/i,"cycle_out"],
    [/cycl|bike|spin|peloton|zwift/i,"cycle_in"],
    [/lift|weights?|strength|resistance|trainwell|upper|lower|legs?\b|chest|back|tricep|bicep|shoulder|arms?\b|full body|whole body|push|pull|squat|deadlift|bench|core/i,"resistance"],
    [/mobility|stretch|yoga|rehab|physical therapy|\bpt\b|foam roll/i,"mobility"],
    [/yard|mow|shovel|snow|garden|rake|moving|project|chores?/i,"functional"],
    [/basketball|soccer|tennis|pickleball|golf|volleyball|hockey|ski|skat|swim|kayak|paddle|frisbee|football|baseball|softball/i,"sports"]
  ];
  function inferCategory(name){
    var n=String(name||""), i; for(i=0;i<INFER.length;i++) if(INFER[i][0].test(n)) return INFER[i][1];
    return "other";
  }
  function nameKey(name){ return String(name||"").trim().toLowerCase(); }
  /* Category for a workout: set on the workout > set for every workout with that name > suggested from the name. */
  function workoutCategory(w,map){
    if(w && w.category && CAT[w.category]) return { cat:w.category, source:"workout" };
    var m=map && map[nameKey(w&&w.name)];
    if(m && CAT[m]) return { cat:m, source:"name" };
    return { cat:inferCategory(w&&w.name), source:"suggested" };
  }

  /* Exercise totals over a set of days. Every workout lands in exactly one group.
     Vigorous minutes come from heart-rate zone 4+5 minutes when recorded.
     Moderate-equivalent minutes = moderate + 2 × vigorous (shown separately from actual minutes). */
  function exerciseTotals(days,keys,map){
    var t={ resistance:0, aerobic:0, activity:0, mobility:0, other:0, aerobicMin:0, vigorousMin:0, vigorousKnown:0,
            totalMin:0, kcal:0, kcalKnown:0, runMi:0, sessions:0, byCat:{}, longestAerobic:0 };
    keys.forEach(function(k){
      var r=days[k]; if(!r||!r.workouts) return;
      r.workouts.forEach(function(w){
        var c=workoutCategory(w,map).cat, g=groupOf(c), m=num(w.minutes), kc=num(w.kcal);
        t[g]++; t.sessions++;
        if(!t.byCat[c]) t.byCat[c]={ n:0, min:0 };
        t.byCat[c].n++;
        if(m!==null){ t.totalMin+=m; t.byCat[c].min+=m; if(g==="aerobic"){ t.aerobicMin+=m; if(m>t.longestAerobic) t.longestAerobic=m; } }
        if(kc!==null){ t.kcal+=kc; t.kcalKnown++; }
        if(isRun(c) && num(w.distanceMi)!==null) t.runMi+=num(w.distanceMi);
        if(w.zoneMin && (num(w.zoneMin[3])!==null || num(w.zoneMin[4])!==null)){
          t.vigorousMin+=(num(w.zoneMin[3])||0)+(num(w.zoneMin[4])||0); t.vigorousKnown++;
        }
      });
    });
    t.moderateEquivalent = t.vigorousKnown ? (t.aerobicMin - t.vigorousMin) + 2*t.vigorousMin : null;
    return t;
  }

  /* Starting weekly template (0=Sun … 6=Sat). Minutes and intensity are left blank on purpose:
     the prescription is set by the user, not the app. */
  function defaultSchedule(){
    return {
      template:{
        "1":[{ cat:"resistance" }], "2":[{ cat:"aerobic", label:"Aerobic foundation" }],
        "3":[{ cat:"resistance" }], "4":[{ cat:"aerobic", label:"Aerobic or running development" }],
        "5":[{ cat:"resistance" }], "6":[{ cat:"aerobic", label:"Longer endurance session" }],
        "0":[{ cat:"rest", label:"Rest or recreational activity" }]
      },
      log:{}
    };
  }
  /* Planned items for a date with their status. log[date][id] = {status, movedTo, note}
     where id is "t<i>" for the i-th template item that weekday, or "m:<fromDate>:<i>" for an item moved in.
     Status: explicit (done/modified/skipped/moved) > "logged" when a workout of the same group is
     recorded that day > "open" (today/future) or "not logged" (past). */
  function plannedTraining(sched,days,map,k,today){
    if(!sched) return [];
    var tpl=sched.template||{}, log=sched.log||{}, items=[];
    (tpl[String(fromKey(k).getDay())]||[]).forEach(function(it,i){ items.push({ item:it, id:"t"+i, from:k }); });
    Object.keys(log).sort().forEach(function(d){
      if(d===k) return;
      var L=log[d]||{};
      Object.keys(L).forEach(function(id){
        var e=L[id]; if(!e || e.status!=="moved" || e.movedTo!==k || id.charAt(0)!=="t") return;
        var src=(tpl[String(fromKey(d).getDay())]||[])[+id.slice(1)];
        if(src) items.push({ item:src, id:"m:"+d+":"+id.slice(1), from:d, movedIn:true });
      });
    });
    var groupsDone={};
    ((days[k]||{}).workouts||[]).forEach(function(w){ groupsDone[groupOf(workoutCategory(w,map).cat)]=true; });
    var L=log[k]||{};
    return items.map(function(x){
      var g=groupOf(x.item.cat), e=L[x.id], st;
      if(e && e.status) st=e.status;
      else if(g==="rest") st="rest";
      else if(groupsDone[g]) st="logged";
      else st = k>=today ? "open" : "not logged";
      return { item:x.item, id:x.id, group:g, from:x.from, movedIn:!!x.movedIn, status:st,
               movedTo:e&&e.movedTo, note:(e&&e.note)||"" };
    });
  }

  /* ================= Phase 5: cardiovascular measurements & benchmarks ================= */

  var MEASURE_KINDS = {
    rhr:{ label:"Resting heart rate", unit:"bpm", better:"lower", dp:0 },
    walkHr:{ label:"Walking heart rate average", unit:"bpm", better:"lower", dp:0 },
    vo2:{ label:"Estimated VO₂ max (Apple Watch)", unit:"ml/kg/min", better:"higher", dp:1, estimate:true },
    cardioRecovery:{ label:"Cardio recovery", unit:"bpm", better:"higher", dp:0 },
    hrv:{ label:"Heart rate variability", unit:"ms", better:"higher", dp:0 },
    bp:{ label:"Blood pressure", unit:"mmHg", better:"lower", dp:0, pair:true },
    waist:{ label:"Waist circumference", unit:"in", better:"lower", dp:1 }
  };
  function measureSeries(measures,kind){
    return (measures||[]).filter(function(m){ return m && m.kind===kind && m.date && num(m.value)!==null; })
      .slice().sort(function(a,b){ return a.date<b.date?-1:a.date>b.date?1:0; });
  }
  /* Latest value, the one before it, and the first ever, with changes. */
  function measureSummary(measures,kind){
    var s=measureSeries(measures,kind); if(!s.length) return null;
    var last=s[s.length-1], prev=s.length>1? s[s.length-2] : null, first=s[0];
    return { kind:kind, n:s.length, last:last, prev:prev, first:first,
             changePrev: prev? num(last.value)-num(prev.value) : null,
             changeFirst: s.length>1? num(last.value)-num(first.value) : null };
  }
  /* Implied absolute VO2 (L/min) = relative (ml/kg/min) × body mass (kg) / 1000.
     Body weight = 7-day average weight ending on the measurement date (widened to 14 days if needed). */
  var LB_PER_KG = 2.20462;
  function vo2Absolute(rel,weightLb){ var r=num(rel), w=num(weightLb); return (r===null||w===null)? null : r*(w/LB_PER_KG)/1000; }
  function vo2Rows(days,measures){
    return measureSeries(measures,"vo2").map(function(m){
      var w=trailingWeight(days,fromKey(m.date));
      return { date:m.date, rel:num(m.value), weightLb:w, absL:vo2Absolute(m.value,w), source:m.source||"" };
    });
  }

  /* Starting benchmarks from Joe's spec (editable). */
  function defaultBenchmarks(){
    return [
      { id:"bm-treadmill", name:"Treadmill aerobic efficiency test", type:"workload",
        protocol:{ speedMph:3.5, inclinePct:1, durationMin:20, warmupMin:5,
                   outcome:"Average heart rate during the final 10 minutes, plus perceived exertion" },
        baseline:null, results:[] },
      { id:"bm-hill", name:"Neighborhood hill walk", type:"route",
        protocol:{ distanceMi:3.54, elevFt:384, outcome:"Time and average heart rate for the route" },
        baseline:{ durationMin:56, avgHr:110 }, results:[] }
    ];
  }
  /* Results oldest → newest with derived pace/speed and changes vs the baseline (or first result) and the previous one. */
  function benchmarkRows(b){
    var P=b.protocol||{}, rows=(b.results||[]).slice().sort(function(a,c){ return a.date<c.date?-1:1; });
    var ref=b.baseline? { durationMin:num(b.baseline.durationMin), avgHr:num(b.baseline.avgHr) } : (rows[0]? { durationMin:num(rows[0].durationMin), avgHr:num(rows[0].avgHr) } : null);
    var prev=null;
    return rows.map(function(r){
      var d=num(r.durationMin), hr=num(r.avgHr), mph=(num(P.distanceMi)&&d)? num(P.distanceMi)/(d/60) : null;
      var o={ date:r.date, durationMin:d, avgHr:hr, rpe:num(r.rpe), notes:r.notes||"", mph:mph,
              dHrRef: (ref&&ref.avgHr!==null&&hr!==null)? hr-ref.avgHr : null,
              dDurRef: (ref&&ref.durationMin!==null&&d!==null&&b.type==="route")? d-ref.durationMin : null,
              dHrPrev: (prev&&prev.avgHr!==null&&hr!==null)? hr-prev.avgHr : null };
      prev={ avgHr:hr }; return o;
    });
  }

  /* ================= Phase 6: endurance progression, chart annotations ================= */

  function isWalk(cat){ return cat==="walk_out"||cat==="walk_tread"||cat==="hike"; }
  /* Bests and recent running numbers from logged workouts. Purely descriptive:
     nothing here suggests how much to run next. */
  function enduranceStats(days,map,today,weekStart,eventDate,eventMi){
    var best={ runMin:null, contRunMin:null, runMi:null, walkMi:null, aerobicMin:null };
    function better(slot,v,k,extra){ if(v!==null && (best[slot]===null || v>best[slot].v)) best[slot]={ v:v, date:k, name:extra }; }
    var from4=toKey(addDays(fromKey(today),-27)), paceMin=0, paceMi=0;
    allKeys(days).forEach(function(k){ if(k>today) return;
      ((days[k]||{}).workouts||[]).forEach(function(w){
        var c=workoutCategory(w,map).cat, m=num(w.minutes), mi=num(w.distanceMi);
        if(groupOf(c)==="aerobic") better("aerobicMin",m,k,w.name);
        if(isRun(c)){
          better("runMin",m,k,w.name); better("runMi",mi,k,w.name);
          better("contRunMin", num(w.contRunMin)!==null? num(w.contRunMin) : m, k, w.name);
          if(k>=from4 && m!==null && mi) { paceMin+=m; paceMi+=mi; }
        }
        if(isWalk(c)) better("walkMi",mi,k,w.name);
      });
    });
    var weeks=[], ws=startOfWeek(fromKey(today),+weekStart), i;
    for(i=11;i>=0;i--){
      var s=addDays(ws,-7*i), keys=[], j; for(j=0;j<7;j++) keys.push(toKey(addDays(s,j)));
      var t=exerciseTotals(days,keys.filter(function(k){ return k<=today; }),map);
      weeks.push({ start:keys[0], runMi:t.runMi, aerobicMin:t.aerobicMin, runs:(t.byCat.run_out||{n:0}).n+(t.byCat.run_tread||{n:0}).n });
    }
    var ev=null;
    if(eventDate){
      var d=daysBetween(today,eventDate), emi=num(eventMi);
      ev={ date:eventDate, daysTo:d, weeksTo:d/7, distanceMi:emi,
           longestRunPct: (emi && best.runMi)? best.runMi.v/emi : null };
    }
    return { best:best, pace4wk: paceMi? paceMin/paceMi : null, paceMiles:paceMi, weeks:weeks, event:ev };
  }
  function paceText(minPerMi){
    if(minPerMi===null||minPerMi===undefined||!isFinite(minPerMi)) return null;
    var m=Math.floor(minPerMi), s=Math.round((minPerMi-m)*60); if(s===60){ m++; s=0; }
    return m+":"+(s<10?"0":"")+s;
  }
  /* Index ranges of user-marked periods within a run of date keys, for shading on charts. */
  function eventBands(events,keys){
    if(!events||!keys.length) return [];
    var first=keys[0], last=keys[keys.length-1], out=[];
    events.forEach(function(e){
      var s=e.start, en=e.end||e.start; if(!s || en<first || s>last) return;
      var a=keys.indexOf(s<first?first:s), b=keys.indexOf(en>last?last:en);
      if(a<0||b<0) return;
      out.push({ from:a, to:b, label:e.label||e.kind||"" , kind:e.kind });
    });
    return out;
  }

  var Calc = {
    KCAL_PER_LB:KCAL_PER_LB,
    enduranceStats:enduranceStats, paceText:paceText, eventBands:eventBands,
    MEASURE_KINDS:MEASURE_KINDS, measureSeries:measureSeries, measureSummary:measureSummary, LB_PER_KG:LB_PER_KG,
    vo2Absolute:vo2Absolute, vo2Rows:vo2Rows, defaultBenchmarks:defaultBenchmarks, benchmarkRows:benchmarkRows,
    CATEGORIES:CATEGORIES, CAT:CAT, GROUP_LABEL:GROUP_LABEL, groupOf:groupOf, inferCategory:inferCategory, nameKey:nameKey,
    workoutCategory:workoutCategory, exerciseTotals:exerciseTotals, defaultSchedule:defaultSchedule, plannedTraining:plannedTraining,
    PATTERNS:PATTERNS, defaultPlan:defaultPlan, plannedDay:plannedDay, dayTarget:dayTarget, nextChange:nextChange,
    paceTargets:paceTargets, project:project,
    dayIndex:dayIndex, daysBetween:daysBetween, linreg:linreg, isExcluded:isExcluded, weightTrend:weightTrend,
    TDEE_RULES:TDEE_RULES, TDEE_WINDOWS:TDEE_WINDOWS, tdeeWindow:tdeeWindow, tdeeEndKey:tdeeEndKey, tdeeAll:tdeeAll,
    workingMaintenance:workingMaintenance, bmi:bmi, weightAtBmi:weightAtBmi, monthlyWeights:monthlyWeights,
    timeToGoal:timeToGoal,
    pad:pad, toKey:toKey, fromKey:fromKey, addDays:addDays, startOfWeek:startOfWeek, keysBack:keysBack,
    num:num, fmt:fmt, signed:signed, esc:esc,
    dayBurn:dayBurn, GET:GET, agg:agg, trailingWeight:trailingWeight, pace:pace,
    allKeys:allKeys, spanDays:spanDays, seriesFor:seriesFor, tdee:tdee, ledger:ledger, kcalPerStep:kcalPerStep
  };
  if(typeof module!=="undefined" && module.exports) module.exports=Calc; else root.Calc=Calc;
})(this);
