/* Daily Flowsheet — weekly summaries and exports (Markdown, CSV, JSON).
   Pure functions over the app state; no DOM. Depends on Calc.
   Loaded in the browser as window.Report, and in Node (tests) via require(). */
(function (root) {
  "use strict";
  var C = (typeof require === "function" && typeof module !== "undefined") ? require("./calc.js") : root.Calc;
  var num = C.num, toKey = C.toKey, fromKey = C.fromKey, addDays = C.addDays, keysBack = C.keysBack;

  var SCHEMA_VERSION = 2;
  var UNITS = { weight:"lb", calories:"kcal/day", protein:"g/day", steps:"steps/day", minutes:"min", distance:"mi",
                heartRate:"bpm", height:"in", rate:"lb/week" };

  function ctxRules(g){
    return { minDays:g.tdeeMinDays, minCalCoverage:g.tdeeMinCoverage, minWeighInRate:g.tdeeMinWeighInRate,
             maxGapDays:g.tdeeMaxGap, kcalPerLb:g.kcalPerLb };
  }
  function weekKeys(startKey){ var out=[], i; for(i=0;i<7;i++) out.push(toKey(addDays(fromKey(startKey),i))); return out; }
  function avgOf(keys,days,f){
    var s=0, n=0; keys.forEach(function(k){ var v=num((days[k]||{})[f]); if(v!==null){ s+=v; n++; } });
    return { avg:n? s/n : null, n:n };
  }

  /* Working maintenance as it stood at the end of a given day. */
  function maintenanceAt(S,endKey){
    var res=C.tdeeAll(S.days,S.events,endKey,ctxRules(S.goals));
    return C.workingMaintenance(S.goals,res);
  }
  function targetFn(S,maintKcal){
    return function(k){ return C.dayTarget(C.plannedDay(S.plan,k),S.goals,maintKcal); };
  }

  /* Summary of one week. Only days up to `today` count toward completeness. */
  function weekSummary(S,startKey,today){
    var days=S.days, keys=weekKeys(startKey), end=keys[6];
    var elapsed=keys.filter(function(k){ return k<=today; }), lastDay=elapsed.length? elapsed[elapsed.length-1] : null;
    var wDays=avgOf(elapsed,days,"weight"), cal=avgOf(elapsed,days,"calories"), pro=avgOf(elapsed,days,"protein"),
        st=avgOf(elapsed,days,"steps");
    var trendStart=C.trailingWeight(days,addDays(fromKey(startKey),-1)),
        trendEnd= lastDay? C.trailingWeight(days,fromKey(lastDay)) : null;
    var wm = lastDay? maintenanceAt(S,lastDay) : { kcal:null, source:"none" };
    var tf=targetFn(S,wm.kcal), tracked=0, tSum=0, diffSum=0, diffN=0, atOrUnder=0, types={};
    elapsed.forEach(function(k){
      var pd=C.plannedDay(S.plan,k), t=tf(k), ty=pd.type||"none";
      types[ty]=(types[ty]||0)+1;
      if(t===null) return;
      tracked++; tSum+=t;
      var c=num((days[k]||{}).calories);
      if(c!==null){ diffSum+=c-t; diffN++; if(c<=t) atOrUnder++; }
    });
    var ex=C.exerciseTotals(days,elapsed,S.categoryMap);
    var training={ planned:0, done:0, skipped:0, moved:0, notLogged:0 };
    elapsed.forEach(function(k){ C.plannedTraining(S.schedule,days,S.categoryMap,k,today).forEach(function(x){
      if(x.group==="rest") return;
      training.planned++;
      if(x.status==="done"||x.status==="logged"||x.status==="modified") training.done++;
      else if(x.status==="skipped") training.skipped++;
      else if(x.status==="moved") training.moved++;
      else if(x.status==="not logged") training.notLogged++;
    }); });
    var events=(S.events||[]).filter(function(e){ return e.start<=end && (e.end||e.start)>=startKey; });
    var measures=(S.measures||[]).filter(function(m){ return m && m.date>=startKey && m.date<=end; });
    var notes=[];
    elapsed.forEach(function(k){ var r=days[k]||{};
      if(r.notes) notes.push(k+": "+r.notes);
      (r.workouts||[]).forEach(function(w){ if(w.notes) notes.push(k+" ("+(w.name||"workout")+"): "+w.notes); });
    });
    var t28 = lastDay? C.weightTrend(days,lastDay,28,null,num(S.goals.tdeeMaxGap)||7) : null;
    return {
      start:startKey, end:end, daysElapsed:elapsed.length, complete:elapsed.length===7,
      weighIns:wDays.n, avgWeight:wDays.avg, trendStart:trendStart, trendEnd:trendEnd,
      trendChange:(trendStart!==null&&trendEnd!==null)? trendEnd-trendStart : null,
      trend28:t28? t28.lbPerWeek : null,
      calDays:cal.n, avgCalories:cal.avg, proteinDays:pro.n, avgProtein:pro.avg, stepDays:st.n, avgSteps:st.avg,
      avgCarbs:avgOf(elapsed,days,"carbs").avg, avgFat:avgOf(elapsed,days,"fat").avg, avgFiber:avgOf(elapsed,days,"fiber").avg,
      maintenance:wm.kcal, maintenanceSource:wm.source, maintenanceWindow: wm.window? wm.window.n : null,
      estDeficit:(wm.kcal!==null&&wm.kcal!==undefined&&cal.avg!==null)? wm.kcal-cal.avg : null,
      dietTypes:types, trackedDays:tracked, avgTarget: tracked? tSum/tracked : null,
      avgVsPlan: diffN? diffSum/diffN : null, planLoggedDays:diffN, atOrUnderTarget:atOrUnder,
      resistance:ex.resistance, aerobic:ex.aerobic, aerobicMin:ex.aerobicMin, vigorousMin: ex.vigorousKnown? ex.vigorousMin : null,
      moderateEquivalent:ex.moderateEquivalent, runMi: ex.runMi? ex.runMi : null, totalMin:ex.totalMin,
      workoutKcal: ex.kcalKnown? ex.kcal : null, longestAerobic: ex.longestAerobic||null, sessions:ex.sessions,
      training:training, events:events, measures:measures, notes:notes
    };
  }

  var COMPARE_FIELDS=["avgWeight","trendChange","avgCalories","avgProtein","avgSteps","resistance","aerobic","aerobicMin","runMi","totalMin"];
  /* This week, last week, and the average of the four weeks before this one (only weeks with data). */
  function weekWithComparisons(S,startKey,today){
    var cur=weekSummary(S,startKey,today), prev=weekSummary(S,toKey(addDays(fromKey(startKey),-7)),today), four=[], i;
    for(i=1;i<=4;i++) four.push(weekSummary(S,toKey(addDays(fromKey(startKey),-7*i)),today));
    var avg4={};
    COMPARE_FIELDS.forEach(function(f){
      var v=four.map(function(w){ return w[f]; }).filter(function(x,j){
        if(x===null||x===undefined) return false;
        /* exercise counts are only meaningful for weeks with any logging */
        return four[j].calDays+four[j].weighIns+four[j].stepDays+four[j].sessions>0;
      });
      avg4[f]= v.length>=2 ? v.reduce(function(a,b){ return a+b; },0)/v.length : null;
    });
    return { week:cur, prev:prev, avg4:avg4 };
  }

  /* Next week's diet phases and planned training. */
  function nextWeekPlan(S,startKey,today){
    var keys=weekKeys(startKey), wm=maintenanceAt(S,today), tf=targetFn(S,wm.kcal), runs=[];
    keys.forEach(function(k){
      var ty=C.plannedDay(S.plan,k).type||"none", t=tf(k), last=runs[runs.length-1];
      if(last && last.type===ty && last.target===t) last.end=k; else runs.push({ type:ty, target:t, start:k, end:k });
    });
    var training=[];
    keys.forEach(function(k){ C.plannedTraining(S.schedule,S.days,S.categoryMap,k,today).forEach(function(x){
      if(x.group!=="rest") training.push({ date:k, label: x.item.label || labelForCat(x.item.cat),
        minutes:x.item.minutes||null, intensity:x.item.intensity||"" });
    }); });
    return { start:keys[0], end:keys[6], phases:runs, training:training, maintenance:wm };
  }
  function labelForCat(c){ return C.CAT[c]? C.CAT[c].label : (c==="aerobic"? "Aerobic session" : (C.GROUP_LABEL[c]||c)); }

  /* ---------- formatting ---------- */
  function f(v,d){ if(v===null||v===undefined||!isFinite(v)) return null;
    return Number(v).toLocaleString("en-US",{minimumFractionDigits:d||0,maximumFractionDigits:d||0}); }
  function sg(v,d){ var s=f(v,d); return s===null? null : (v>0?"+":"")+s; }
  function dateLong(k){ return fromKey(k).toLocaleDateString("en-US",{weekday:"short",month:"short",day:"numeric",year:"numeric"}); }
  function dateShort(k){ return fromKey(k).toLocaleDateString("en-US",{weekday:"short",month:"short",day:"numeric"}); }
  var TYPE={ deficit:"Deficit", maintenance:"Maintenance", custom:"Custom", untracked:"Untracked", none:"No plan" };
  var MISSING="not recorded";

  function hasData(w){ return w.calDays+w.weighIns+w.stepDays+w.sessions>0; }
  function cmpTxt(v,prev,avg4,d,unit,prevOk){
    var bits=[];
    if(prevOk!==false && prev!==null&&prev!==undefined&&v!==null) bits.push("last week "+f(prev,d)+(unit||""));
    if(avg4!==null&&avg4!==undefined&&v!==null) bits.push("4-wk avg "+f(avg4,d===0&&Math.abs(avg4)<20?1:d)+(unit||""));
    return bits.length? " ("+bits.join("; ")+")" : "";
  }

  /* Self-contained Markdown for pasting into an AI chat. Missing data is stated, never invented. */
  function weeklyMarkdown(S,startKey,today){
    var W=weekWithComparisons(S,startKey,today), w=W.week, p=W.prev, a=W.avg4, g=S.goals;
    var nx=nextWeekPlan(S,toKey(addDays(fromKey(startKey),7)),today);
    var L=[], h=num(g.heightIn), pOk=hasData(p);
    function line(label,val,suffix){ L.push("- "+label+": "+(val===null||val===undefined? MISSING : val+(suffix||""))); }
    function calcLine(label,val,suffix){ L.push("- "+label+": "+(val===null||val===undefined? "not enough data" : val+(suffix||""))); }
    function cmp(field,d,unit){ return cmpTxt(w[field],p[field],a[field],d,unit,pOk); }
    L.push("# Weekly Health Review");
    L.push("");
    L.push("Date range: "+dateLong(w.start)+" – "+dateLong(w.end)+(w.complete? "" : " (in progress: "+w.daysElapsed+" of 7 days so far)"));
    L.push("Generated: "+dateLong(today)+" by Daily Flowsheet (schema v"+SCHEMA_VERSION+").");
    L.push("Units: weight lb, energy kcal, protein g, distance mi, time min. *(calc)* = calculated from entries; *(est)* = estimate that depends on assumptions; everything else is as recorded. \""+MISSING+"\" means no entry, not zero.");
    L.push("");
    L.push("## Weight and nutrition");
    line("Average weight", f(w.avgWeight,1), " lb from "+w.weighIns+" weigh-in"+(w.weighIns===1?"":"s")+cmp("avgWeight",1," lb"));
    calcLine("Seven-day trend weight *(calc)*", f(w.trendEnd,1), w.trendChange!==null? " lb ("+sg(w.trendChange,1)+" lb vs the prior week's)" : " lb");
    calcLine("Twenty-eight-day weight trend *(calc)*", w.trend28===null? null : sg(w.trend28,2), " lb/week (regression)");
    if(h && w.trendEnd!==null) line("BMI *(calc)*", f(703*w.trendEnd/(h*h),1), " at "+f(h,1)+" in");
    line("Average calories", f(w.avgCalories,0), " kcal/day on "+w.calDays+" logged day"+(w.calDays===1?"":"s")+cmp("avgCalories",0));
    line("Average protein", f(w.avgProtein,0), w.avgProtein===null? "" : " g/day on "+w.proteinDays+" day"+(w.proteinDays===1?"":"s")+
      (num(g.proteinG)? " (goal "+f(num(g.proteinG),0)+" g)" : ""));
    var mac=[]; if(w.avgCarbs!==null) mac.push("carbs "+f(w.avgCarbs,0)+" g"); if(w.avgFat!==null) mac.push("fat "+f(w.avgFat,0)+" g");
    if(w.avgFiber!==null) mac.push("fiber "+f(w.avgFiber,0)+" g");
    if(mac.length) line("Other macronutrients (avg of logged days)", mac.join(", "));
    var msrc = w.maintenanceSource==="manual"? "manual setting" : w.maintenanceSource==="estimated"? w.maintenanceWindow+"-day empirical estimate *(est)*" :
               w.maintenanceSource==="initial"? "initial setting — not enough consistent logging for an empirical estimate" : "";
    line("Current maintenance estimate", f(w.maintenance,0), " kcal/day ("+msrc+")");
    var types=Object.keys(w.dietTypes).map(function(t){ return TYPE[t]+" "+w.dietTypes[t]+" d"; }).join(", ");
    line("Planned diet phase", types||null, w.avgTarget!==null? "; average planned target "+f(w.avgTarget,0)+" kcal/day" : "");
    calcLine("Estimated calorie deficit *(est)*", w.estDeficit===null? null : f(w.estDeficit,0), " kcal/day (maintenance above − average intake)");
    line("Diet plan adherence *(calc)*", w.planLoggedDays? sg(w.avgVsPlan,0)+" kcal/day vs each day's planned target; "+w.atOrUnderTarget+" of "+w.planLoggedDays+" logged days at or under target" : null);
    line("Logging completeness", w.daysElapsed? "weight "+w.weighIns+"/"+w.daysElapsed+", calories "+w.calDays+"/"+w.daysElapsed+
      ", protein "+w.proteinDays+"/"+w.daysElapsed+", steps "+w.stepDays+"/"+w.daysElapsed+" days" : null);
    L.push("");
    L.push("## Exercise");
    line("Average daily steps", f(w.avgSteps,0), w.avgSteps===null? "" : " ("+w.stepDays+" days)"+cmp("avgSteps",0));
    line("Resistance workouts", w.resistance, (num(g.resistancePerWk)? " (goal "+num(g.resistancePerWk)+")" : "")+cmp("resistance",0));
    line("Aerobic workouts", w.aerobic, (num(g.aerobicPerWk)? " (goal "+num(g.aerobicPerWk)+")" : "")+cmp("aerobic",0));
    line("Aerobic minutes", f(w.aerobicMin,0), " min"+(num(g.aerobicMinPerWk)? " (goal "+num(g.aerobicMinPerWk)+")" : "")+cmp("aerobicMin",0," min"));
    if(w.vigorousMin!==null) line("Vigorous minutes (HR zones 4–5)", f(w.vigorousMin,0), " min; moderate-equivalent *(calc)* "+f(w.moderateEquivalent,0)+" min (moderate + 2 × vigorous)");
    line("Running distance", w.runMi? f(w.runMi,1) : null, " mi");
    line("Longest endurance workout", w.longestAerobic? f(w.longestAerobic,0) : null, " min");
    var en=C.enduranceStats(S.days,S.categoryMap,today,S.goals.weekStart,S.goals.eventDate,S.goals.eventDistanceMi), eb=en.best, bits=[];
    if(eb.runMi) bits.push("longest run "+f(eb.runMi.v,2)+" mi ("+eb.runMi.date+")");
    if(eb.contRunMin) bits.push("longest continuous running "+f(eb.contRunMin.v,0)+" min ("+eb.contRunMin.date+")");
    if(en.pace4wk!==null) bits.push("4-week average run pace "+C.paceText(en.pace4wk)+" min/mi");
    if(eb.walkMi) bits.push("longest walk/hike "+f(eb.walkMi.v,2)+" mi ("+eb.walkMi.date+")");
    line("Running progression (all-time bests)", bits.length? bits.join("; ") : null);
    line("Total workout duration", w.sessions? f(w.totalMin,0) : null, " min across "+w.sessions+" session"+(w.sessions===1?"":"s"));
    line("Planned training sessions", w.training.planned? w.training.done+" of "+w.training.planned+" done"+
      (w.training.skipped? ", "+w.training.skipped+" skipped":"")+(w.training.moved? ", "+w.training.moved+" moved":"")+
      (w.training.notLogged? ", "+w.training.notLogged+" not logged":"") : null);
    line("Workout calories (watch estimate, secondary)", w.workoutKcal===null? null : f(w.workoutKcal,0), " kcal");
    L.push("");
    L.push("## Cardiovascular fitness");
    var mk=function(kind){ var m=w.measures.filter(function(x){ return x.kind===kind; }).sort(function(x,y){ return x.date<y.date?-1:1; });
      return m.length? m[m.length-1] : null; };
    var before=function(kind,date){ var m=C.measureSeries(S.measures,kind).filter(function(x){ return x.date<date; }); return m.length? m[m.length-1] : null; };
    [["rhr","Resting heart rate"," bpm"],["vo2","Estimated VO₂ max (Apple Watch estimate)"," ml/kg/min"],
     ["walkHr","Walking heart rate"," bpm"],["cardioRecovery","Cardio recovery"," bpm"]].forEach(function(r){
      var m=mk(r[0]), pr=m? before(r[0],m.date) : null;
      line(r[1], m? f(m.value,r[0]==="vo2"?1:0) : null, m? r[2]+" ("+m.date+(m.source?", "+m.source:"")+
        (pr? "; previous "+f(pr.value,r[0]==="vo2"?1:0)+" on "+pr.date : "")+")" : "");
      if(r[0]==="vo2" && m){ var wl=C.trailingWeight(S.days,fromKey(m.date)), ab=C.vo2Absolute(m.value,wl);
        if(ab!==null) line("Implied absolute VO₂ *(est)*", f(ab,2), " L/min (relative estimate × "+f(wl,1)+" lb body weight)"); }
    });
    var oth=[];
    var bpM=mk("bp"); if(bpM) oth.push("BP "+f(bpM.value,0)+"/"+(f(bpM.value2,0)||"?")+" mmHg ("+bpM.date+")");
    var hrvM=mk("hrv"); if(hrvM) oth.push("HRV "+f(hrvM.value,0)+" ms ("+hrvM.date+")");
    var wsM=mk("waist"); if(wsM) oth.push("waist "+f(wsM.value,1)+" in ("+wsM.date+")");
    if(oth.length) line("Other measurements", oth.join("; "));
    var bres=[];
    (S.benchmarks||[]).forEach(function(b){ C.benchmarkRows(b).forEach(function(r){
      if(r.date>=w.start && r.date<=w.end) bres.push(b.name+" on "+r.date+": "+
        [r.durationMin!==null? f(r.durationMin,0)+" min":null, r.avgHr!==null? "avg HR "+f(r.avgHr,0)+" bpm":null,
         r.rpe!==null? "RPE "+r.rpe:null, r.dHrRef!==null? "HR "+sg(r.dHrRef,0)+" vs baseline":null,
         r.dDurRef!==null? "time "+sg(r.dDurRef,0)+" min vs baseline":null].filter(Boolean).join(", "));
    }); });
    if(bres.length) line("Fitness benchmarks", bres.join("; "));
    L.push("");
    L.push("## Recovery");
    var rec=function(f2,unit){ var v=[]; weekKeys(w.start).forEach(function(k){ var r=(S.days[k]||{}).recovery; if(r&&num(r[f2])!==null) v.push(num(r[f2])); });
      return v.length? f(v.reduce(function(x,y){ return x+y; },0)/v.length,1)+(unit||"")+" avg ("+v.length+" day"+(v.length===1?"":"s")+")" : null; };
    line("Energy (1–5, 5 = great)", rec("energy"));
    line("Sleep", rec("sleepH"," h/night"));
    line("General muscle soreness (0–10)", rec("soreness"));
    line("Foot / plantar fascia symptoms (0–10)", rec("foot"));
    line("Knee symptoms (0–10)", rec("knee"));
    line("Perceived recovery (1–5, 5 = fully recovered)", rec("recovered"));
    var ev=w.events.map(function(e){ return e.start+(e.end&&e.end!==e.start?"→"+e.end:"")+" "+(e.kind||"event")+(e.label?" ("+e.label+")":"")+
      (e.excludeFromTdee!==false? ", left out of maintenance estimate":""); });
    line("Other notes", (ev.concat(w.notes)).join("; ")||null);
    L.push("");
    L.push("## Upcoming week ("+dateShort(nx.start)+" – "+dateShort(nx.end)+")");
    line("Planned diet phase", nx.phases.map(function(r){ return TYPE[r.type]+" "+dateShort(r.start)+(r.end!==r.start?"–"+dateShort(r.end):""); }).join(", "));
    line("Calorie target", nx.phases.map(function(r){ return r.target===null? TYPE[r.type]+": none" : f(r.target,0)+" kcal ("+TYPE[r.type].toLowerCase()+")"; })
      .filter(function(x,i,arr){ return arr.indexOf(x)===i; }).join("; "));
    line("Resistance training goal", num(g.resistancePerWk)? num(g.resistancePerWk)+" sessions" : null);
    line("Aerobic training goal", num(g.aerobicPerWk)? num(g.aerobicPerWk)+" sessions, "+(num(g.aerobicMinPerWk)||"—")+" min" : null);
    line("Other planned activities", nx.training.length? nx.training.map(function(t){ return dateShort(t.date).split(",")[0]+" "+t.label+
      (t.minutes? " "+t.minutes+" min":"")+(t.intensity? " ("+t.intensity+")":""); }).join("; ") : null);
    if(g.eventDate && g.eventDate>today) line("Target event", (g.eventName||"Event")+" on "+dateLong(g.eventDate)+
      (num(g.eventDistanceMi)? " ("+f(num(g.eventDistanceMi),2)+" mi)":""));
    L.push("");
    L.push("Goals for context: goal weight "+(f(num(g.weightTarget),1)||MISSING)+" lb; deficit-day calories "+(f(num(g.calories),0)||MISSING)+
      " kcal; target loss rate "+(f(num(g.lossRate),1)||MISSING)+" lb/week. Estimates are for personal tracking, not clinical measurements.");
    return L.join("\n");
  }

  /* ---------- CSV ---------- */
  function cell(v){
    if(v===null||v===undefined) return "";
    if(typeof v==="number") return isFinite(v)? String(Math.round(v*1000)/1000) : "";
    var s=String(v);
    return /[",\n\r]/.test(s)? '"'+s.replace(/"/g,'""')+'"' : s;
  }
  function csv(rows){ return rows.map(function(r){ return r.map(cell).join(","); }).join("\n")+"\n"; }
  function keysInRange(S,from,to){ return C.allKeys(S.days).filter(function(k){ return k>=from && k<=to; }); }
  function dateSpan(from,to){ var out=[], d=fromKey(from); while(toKey(d)<=to){ out.push(toKey(d)); d=addDays(d,1); } return out; }

  /* Recorded columns first; calc_ columns are derived by the app. */
  function dailyCsv(S,from,to,today){
    var wm=maintenanceAt(S,today), tf=targetFn(S,wm.kcal);
    var rows=[["date","weight_lb","calories_kcal","protein_g","carbs_g","fat_g","fiber_g","steps","workouts","workout_min","workout_kcal",
               "energy_1_5","sleep_h","soreness_0_10","foot_0_10","knee_0_10","recovered_1_5","notes",
               "calc_weight_7d_avg_lb","calc_planned_day_type","calc_target_kcal","calc_excluded_from_maintenance"]];
    dateSpan(from,to).forEach(function(k){
      var r=S.days[k]; if(!r) return;
      var wo=r.workouts||[], mins=null, kc=null;
      wo.forEach(function(w){ if(num(w.minutes)!==null) mins=(mins||0)+num(w.minutes); if(num(w.kcal)!==null) kc=(kc||0)+num(w.kcal); });
      var a=C.agg(S.days,keysBack(fromKey(k),7),"weight");
      var rc=r.recovery||{};
      rows.push([k,num(r.weight),num(r.calories),num(r.protein),num(r.carbs),num(r.fat),num(r.fiber),num(r.steps),wo.length||null,mins,kc,
        num(rc.energy),num(rc.sleepH),num(rc.soreness),num(rc.foot),num(rc.knee),num(rc.recovered),r.notes||"",
        a.count>=2? Math.round(a.avg*100)/100 : null, C.plannedDay(S.plan,k).type||"none", tf(k), C.isExcluded(S.events,k)? "yes":"no"]);
    });
    return csv(rows);
  }
  function workoutsCsv(S,from,to){
    var rows=[["date","name","category","calc_category_source","calc_group","minutes","kcal","distance_mi","avg_hr_bpm","max_hr_bpm",
               "avg_pace_min_per_mi","elevation_gain_ft","effort_1_10","z1_min","z2_min","z3_min","z4_min","z5_min","notes"]];
    dateSpan(from,to).forEach(function(k){ ((S.days[k]||{}).workouts||[]).forEach(function(w){
      var wc=C.workoutCategory(w,S.categoryMap), z=w.zoneMin||[];
      rows.push([k,w.name,wc.cat,wc.source,C.groupOf(wc.cat),num(w.minutes),num(w.kcal),num(w.distanceMi),num(w.avgHr),num(w.maxHr),
        w.paceMinMi||"",num(w.elevFt),num(w.rpe),num(z[0]),num(z[1]),num(z[2]),num(z[3]),num(z[4]),w.notes||""]);
    }); });
    return csv(rows);
  }
  function weeklyCsv(S,from,to,today){
    var ws=+S.goals.weekStart, start=toKey(C.startOfWeek(fromKey(from),ws)), rows=[["week_start","week_end","days_elapsed",
      "weigh_ins","avg_weight_lb","calc_trend_start_lb","calc_trend_end_lb","calc_trend_change_lb","calories_days","avg_calories_kcal",
      "protein_days","avg_protein_g","calc_avg_target_kcal","calc_avg_vs_plan_kcal","est_maintenance_kcal","est_maintenance_source",
      "est_deficit_kcal","step_days","avg_steps","resistance_sessions","aerobic_sessions","aerobic_min","run_mi","total_workout_min","workout_kcal",
      "avg_carbs_g","avg_fat_g","avg_fiber_g"]];
    for(var k=start; k<=to && k<=today; k=toKey(addDays(fromKey(k),7))){
      var w=weekSummary(S,k,today);
      rows.push([w.start,w.end,w.daysElapsed,w.weighIns,w.avgWeight,w.trendStart,w.trendEnd,w.trendChange,w.calDays,w.avgCalories,
        w.proteinDays,w.avgProtein,w.avgTarget,w.avgVsPlan,w.maintenance,w.maintenanceSource,w.estDeficit,w.stepDays,w.avgSteps,
        w.resistance,w.aerobic,w.aerobicMin,w.runMi||null,w.totalMin||null,w.workoutKcal,w.avgCarbs,w.avgFat,w.avgFiber]);
    }
    return csv(rows);
  }

  /* Date-range JSON. Recorded days sit under top-level "days" so Restore can import the file;
     derived values are kept separately under "derived". */
  function rangeJson(S,from,to,today){
    var days={}, k;
    keysInRange(S,from,to).forEach(function(k2){ days[k2]=S.days[k2]; });
    var wm=maintenanceAt(S,today), tf=targetFn(S,wm.kcal), daily=[];
    dateSpan(from,to).forEach(function(k2){
      var a=C.agg(S.days,keysBack(fromKey(k2),7),"weight");
      daily.push({ date:k2, weight7dAvgLb: a.count>=2? Math.round(a.avg*100)/100 : null,
                   plannedDayType: C.plannedDay(S.plan,k2).type||"none", targetKcal: tf(k2), excludedFromMaintenance: C.isExcluded(S.events,k2) });
    });
    var out={
      schemaVersion:SCHEMA_VERSION, kind:"daily-flowsheet-range", exportedAt:today, range:{ start:from, end:to },
      units:{ weight:"lb", calories:"kcal", protein:"g", carbs:"g", fat:"g", fiber:"g", steps:"steps", minutes:"min",
              distanceMi:"mi", heartRate:"bpm", elevFt:"ft", height:"in" },
      about:"'days' and 'events' are recorded entries. 'derived' values are calculated by the app; maintenance is an estimate. Missing fields mean no entry, not zero.",
      days:days,
      events:(S.events||[]).filter(function(e){ return e.start<=to && (e.end||e.start)>=from; }),
      measures:(S.measures||[]).filter(function(m){ return m.date>=from && m.date<=to; }),
      benchmarks:(S.benchmarks||[]).map(function(b){ var c={}, k2; for(k2 in b) c[k2]=b[k2];
        c.results=(b.results||[]).filter(function(r){ return r.date>=from && r.date<=to; }); return c; }),
      goalsAtExport:S.goals,
      derived:{ maintenance:{ kcal:wm.kcal, source:wm.source, window: wm.window? wm.window.n : null, asOf:today }, daily:daily }
    };
    for(k in out) if(out[k]===undefined) delete out[k];
    return JSON.stringify(out,null,2);
  }

  function measuresCsv(S,from,to){
    var rows=[["date","measure","value","value2","unit","source","note","calc_weight_7d_avg_lb","calc_vo2_absolute_l_min"]];
    (S.measures||[]).filter(function(m){ return m.date>=from && m.date<=to; }).sort(function(a,b){ return a.date<b.date?-1:1; })
      .forEach(function(m){
        var K=C.MEASURE_KINDS[m.kind]||{}, wl= m.kind==="vo2"? C.trailingWeight(S.days,fromKey(m.date)) : null;
        rows.push([m.date,m.kind,num(m.value),num(m.value2),K.unit||"",m.source||"",m.note||"",wl,
                   m.kind==="vo2"? C.vo2Absolute(m.value,wl) : null]);
      });
    (S.benchmarks||[]).forEach(function(b){ C.benchmarkRows(b).forEach(function(r){
      if(r.date<from||r.date>to) return;
      rows.push([r.date,"benchmark: "+b.name,r.avgHr,r.durationMin,"avg_hr_bpm / duration_min","benchmark",
        (r.rpe!==null?"RPE "+r.rpe+" ":"")+r.notes,null,null]);
    }); });
    return csv(rows);
  }

  var Report = { measuresCsv:measuresCsv, hasData:hasData, SCHEMA_VERSION:SCHEMA_VERSION, UNITS:UNITS, weekKeys:weekKeys, weekSummary:weekSummary,
                 weekWithComparisons:weekWithComparisons, nextWeekPlan:nextWeekPlan, weeklyMarkdown:weeklyMarkdown,
                 dailyCsv:dailyCsv, workoutsCsv:workoutsCsv, weeklyCsv:weeklyCsv, rangeJson:rangeJson, csvCell:cell,
                 maintenanceAt:maintenanceAt };
  if(typeof module!=="undefined" && module.exports) module.exports=Report; else root.Report=Report;
})(this);
