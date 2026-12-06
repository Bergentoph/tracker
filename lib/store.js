/* Daily Flowsheet \u2014 reading, merging and serializing saved data.
   Pure functions: localStorage access stays in app.js.
   Loaded in the browser as window.Store, and in Node (tests) via require(). */
(function (root) {
  "use strict";

  /* The storage key keeps its v1 name on purpose: a rollback to an older app
     version still finds the data. The schema version lives inside the data. */
  var STORE_KEY = "dailyCheckin.v1";
  var SNAPSHOT_KEY = "dailyCheckin.v1.pre-v2";
  var ERASE_SNAPSHOT_KEY = "dailyCheckin.v1.before-erase";
  var SCHEMA_VERSION = 2;
  var DEFAULTS = {
    /* v1 */
    calories:2500, steps:10000, burn:1500, lossRate:1, weekStart:1, weightTarget:"",
    /* v2 \u2014 added only where missing; existing values are never overwritten */
    heightIn:74.5, startWeight:264, startDate:"2026-12-04",
    maintenanceKcal:2800, maintenanceOverride:"", tdeePreferredWindow:28,
    tdeeMinDays:14, tdeeMinCoverage:0.8, tdeeMinWeighInRate:0.3, tdeeMaxGap:7, kcalPerLb:3500
  };

  function blankState(){
    var base = { schemaVersion:SCHEMA_VERSION, goals:{}, days:{}, events:[], demo:false }, k;
    for(k in DEFAULTS) base.goals[k]=DEFAULTS[k];
    return base;
  }

  /* True when stored data predates schema v2 and should be snapshotted once before upgrading. */
  function needsSnapshot(raw){
    if(!raw) return false;
    try{ var p=JSON.parse(raw); return !!(p && p.days && !p.schemaVersion); }catch(e){ return false; }
  }

  function sameEvent(a,b){ return a.start===b.start && (a.end||"")===(b.end||"") && (a.kind||"")===(b.kind||"") && (a.label||"")===(b.label||""); }
  function addEvents(S,list){
    if(!Array.isArray(list)) return;
    list.forEach(function(e){
      if(!e || typeof e.start!=="string") return;
      for(var i=0;i<S.events.length;i++) if(sameEvent(S.events[i],e)) return;
      S.events.push(e);
    });
  }

  /* Turn the stored JSON string (or null) into app state. Throws on corrupt JSON. */
  function parseStored(raw){
    var S = blankState(), k;
    if(raw){
      var p = JSON.parse(raw);
      if(p && p.days) S.days = p.days;
      if(p && p.goals) for(k in p.goals) S.goals[k]=p.goals[k];
      if(p && p.lastExport) S.lastExport = p.lastExport;
      if(p) addEvents(S, p.events);
      if(p) for(k in p) if(!(k in S) && k!=="schemaVersion") S[k]=p[k];   // keep unknown future keys
      S.demo = !!(p && p.demo);
    }
    return S;
  }

  /* Restore a backup into existing state: days merge by date (backup wins on the
     same date, other dates untouched); only known goal keys are taken.
     Mutates and returns S. Throws if the text isn't valid JSON. */
  function mergeImport(S, text){
    var p=JSON.parse(text), k;
    if(p.days) for(k in p.days) S.days[k]=p.days[k];
    if(p.goals) for(k in p.goals) if(DEFAULTS.hasOwnProperty(k)) S.goals[k]=p.goals[k];
    addEvents(S, p.events);
    S.demo=false;
    return S;
  }

  function serialize(S){ return JSON.stringify(S); }
  function backupText(S){ return JSON.stringify(S,null,2); }

  var Store = { STORE_KEY:STORE_KEY, SNAPSHOT_KEY:SNAPSHOT_KEY, ERASE_SNAPSHOT_KEY:ERASE_SNAPSHOT_KEY,
                SCHEMA_VERSION:SCHEMA_VERSION, DEFAULTS:DEFAULTS, blankState:blankState, needsSnapshot:needsSnapshot,
                parseStored:parseStored, mergeImport:mergeImport, serialize:serialize, backupText:backupText };
  if(typeof module!=="undefined" && module.exports) module.exports=Store; else root.Store=Store;
})(this);
