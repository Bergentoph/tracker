/* Daily Flowsheet — reading, merging and serializing saved data.
   Pure functions: localStorage access stays in app.js.
   Loaded in the browser as window.Store, and in Node (tests) via require(). */
(function (root) {
  "use strict";

  var STORE_KEY = "dailyCheckin.v1";
  var DEFAULTS = { calories:2500, steps:10000, burn:1500, lossRate:1, weekStart:1, weightTarget:"" };

  function blankState(){
    var base = { goals:{}, days:{}, demo:false }, k;
    for(k in DEFAULTS) base.goals[k]=DEFAULTS[k];
    return base;
  }

  /* Turn the stored JSON string (or null) into app state. Throws on corrupt JSON. */
  function parseStored(raw){
    var S = blankState(), k;
    if(raw){
      var p = JSON.parse(raw);
      if(p && p.days) S.days = p.days;
      if(p && p.goals) for(k in p.goals) S.goals[k]=p.goals[k];
      if(p && p.lastExport) S.lastExport = p.lastExport;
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
    S.demo=false;
    return S;
  }

  function serialize(S){ return JSON.stringify(S); }
  function backupText(S){ return JSON.stringify(S,null,2); }

  var Store = { STORE_KEY:STORE_KEY, DEFAULTS:DEFAULTS, blankState:blankState,
                parseStored:parseStored, mergeImport:mergeImport, serialize:serialize, backupText:backupText };
  if(typeof module!=="undefined" && module.exports) module.exports=Store; else root.Store=Store;
})(this);
