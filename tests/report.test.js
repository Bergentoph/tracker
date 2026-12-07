"use strict";
/* Weekly aggregation, AI Markdown, exports and export→import round trips. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const C = require("../lib/calc.js");
const Store = require("../lib/store.js");
const R = require("../lib/report.js");

const FIX = path.join(__dirname, "fixtures");
function synthetic() {
  let S = Store.blankState();
  for (const f of ["synthetic-backup-oldest.json", "synthetic-backup-a.json", "synthetic-backup-b.json"])
    S = Store.mergeImport(S, fs.readFileSync(path.join(FIX, f), "utf8"));
  return S;
}
function realOrNull() {
  const dir = process.env.FLOWSHEET_BACKUPS; if (!dir) return null;
  let S = Store.blankState();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort())
    S = Store.mergeImport(S, fs.readFileSync(path.join(dir, f), "utf8"));
  return S;
}

test("weekSummary: hand-checked week (Mon Dec 7 – Sun Dec 13 2026)", () => {
  const S = Store.blankState();
  S.goals.calories = 2000; S.goals.maintenanceKcal = 2800;
  S.days = {
    "2026-12-06": { weight: 266 },
    "2026-12-07": { weight: 265, calories: 1900, protein: 170, steps: 9000, workouts: [{ name: "Upper body", minutes: 48, kcal: 320 }] },
    "2026-12-08": { weight: 264, calories: 2100, steps: 7000, workouts: [{ name: "Walk", minutes: 40 }] },
    "2026-12-09": { calories: 2000, protein: 190, workouts: [{ name: "Legs", minutes: 45 }] },
    "2026-12-10": { weight: 263, workouts: [{ name: "Indoor cycle", minutes: 50, kcal: 500 }] },
  };
  const w = R.weekSummary(S, "2026-12-07", "2026-12-10");
  assert.equal(w.daysElapsed, 4); assert.equal(w.complete, false);
  assert.equal(w.weighIns, 3); assert.equal(w.avgWeight, 264);
  assert.equal(w.trendStart, 266);
  assert.equal(w.trendEnd, (266 + 265 + 264 + 263) / 4);
  assert.equal(w.calDays, 3); assert.equal(w.avgCalories, 2000);       // missing calories not zero
  assert.equal(w.avgProtein, 180); assert.equal(w.proteinDays, 2);
  assert.equal(w.avgSteps, 8000);
  assert.equal(w.maintenance, 2800); assert.equal(w.maintenanceSource, "initial");
  assert.equal(w.estDeficit, 800);
  assert.equal(w.avgTarget, 2000); assert.equal(w.avgVsPlan, 0); assert.equal(w.atOrUnderTarget, 2);
  assert.equal(w.resistance, 2); assert.equal(w.aerobic, 2); assert.equal(w.aerobicMin, 90);
  assert.equal(w.totalMin, 183); assert.equal(w.workoutKcal, 820);
  assert.deepEqual(w.dietTypes, { deficit: 4 });
  assert.equal(w.training.planned, 4);    // Mon R, Tue A, Wed R, Thu A
  assert.equal(w.training.done, 4);
});

test("weekSummary: an empty week reports nothing, not zeros", () => {
  const w = R.weekSummary(Store.blankState(), "2026-12-07", "2026-12-13");
  assert.equal(w.avgWeight, null); assert.equal(w.avgCalories, null); assert.equal(w.avgSteps, null);
  assert.equal(w.estDeficit, null); assert.equal(w.workoutKcal, null);
});

test("weekWithComparisons: 4-week average uses only weeks with data", () => {
  const S = Store.blankState();
  [["2026-11-16", 2400], ["2026-11-23", 2600], ["2026-11-30", 2200]].forEach(([wk, cal]) => {
    for (let i = 0; i < 7; i++) S.days[C.toKey(C.addDays(C.fromKey(wk), i))] = { calories: cal };
  });
  const c = R.weekWithComparisons(S, "2026-12-07", "2026-12-13");
  assert.equal(c.prev.avgCalories, 2200);
  assert.equal(c.avg4.avgCalories, (2400 + 2600 + 2200) / 3);
});

test("weeklyMarkdown: spec sections, missing data stated, no NaN/undefined/null", () => {
  for (const S of [synthetic(), realOrNull(), Store.blankState()].filter(Boolean)) {
    const md = R.weeklyMarkdown(S, "2026-11-30", "2026-12-06");
    for (const h of ["# Weekly Health Review", "## Weight and nutrition", "## Exercise", "## Cardiovascular fitness", "## Recovery", "## Upcoming week"])
      assert.ok(md.includes(h), h);
    assert.ok(!/NaN|undefined|\bnull\b|Infinity/.test(md), md);
    assert.ok(md.includes("not recorded"));
    assert.ok(md.includes("Date range: Mon, Nov 30, 2026 – Sun, Dec 6, 2026"));
  }
  const md = R.weeklyMarkdown(synthetic(), "2026-11-30", "2026-12-06");
  assert.ok(/Resting heart rate: not recorded/.test(md));
  assert.ok(/Upcoming week \(Mon, Dec 7 – Sun, Dec 13\)/.test(md));
  assert.ok(/Planned diet phase: Deficit Mon, Dec 7–Sun, Dec 13/.test(md));
});

test("CSV: escaping of commas, quotes and newlines; numbers rounded", () => {
  assert.equal(R.csvCell('Hill walk, "big" one'), '"Hill walk, ""big"" one"');
  assert.equal(R.csvCell("a\nb"), '"a\nb"');
  assert.equal(R.csvCell(null), "");
  assert.equal(R.csvCell(264.12345), "264.123");
});

test("daily/workout/weekly CSV: one row per logged day / workout / week; recorded values exact", () => {
  const S = synthetic();
  const keys = C.allKeys(S.days), from = keys[0], to = "2026-12-06";
  const daily = R.dailyCsv(S, from, to, to).trim().split("\n");
  assert.equal(daily.length - 1, keys.length);
  const row = daily.find((l) => l.startsWith("2026-12-01,")).split(",");
  assert.equal(+row[1], S.days["2026-12-01"].weight);
  assert.equal(+row[2], S.days["2026-12-01"].calories);
  const nW = keys.reduce((t, k) => t + (S.days[k].workouts || []).length, 0);
  assert.equal(R.workoutsCsv(S, from, to).trim().split("\n").length - 1, nW);
  const weeks = R.weeklyCsv(S, from, to, to).trim().split("\n");
  assert.ok(weeks.length > 10);
  assert.ok(weeks[0].startsWith("week_start,week_end"));
});

test("range JSON: schema version, units, derived separate; restoring it brings back exactly those days", () => {
  const S = synthetic();
  const txt = R.rangeJson(S, "2026-10-01", "2026-10-31", "2026-12-06"), j = JSON.parse(txt);
  assert.equal(j.schemaVersion, 2); assert.equal(j.units.weight, "lb");
  assert.deepEqual(j.range, { start: "2026-10-01", end: "2026-10-31" });
  assert.ok(Object.keys(j.days).every((k) => k >= "2026-10-01" && k <= "2026-10-31"));
  assert.equal(j.derived.daily.length, 31);
  const T = Store.mergeImport(Store.blankState(), txt);
  const expect = {}; Object.keys(S.days).filter((k) => k >= "2026-10-01" && k <= "2026-10-31").forEach((k) => (expect[k] = S.days[k]));
  assert.deepEqual(T.days, expect);
  assert.equal(T.goals.calories, Store.DEFAULTS.calories);   // a range file doesn't overwrite settings
});

test("full backup → restore round trip is lossless (all v2 sections)", () => {
  const S = synthetic();
  S.events.push({ start: "2026-11-10", end: "2026-11-12", kind: "illness", label: "flu", excludeFromTdee: true });
  S.plan.overrides["2026-12-25"] = { type: "untracked", label: "Christmas" };
  S.schedule.log["2026-12-01"] = { t0: { status: "skipped" } };
  S.categoryMap.cycle = "cycle_in";
  S.days["2026-12-06"] = { weight: 264, protein: 175, workouts: [{ name: "Run", minutes: 20, distanceMi: 1.8, zoneMin: [0, 5, 10, 5, 0] }] };
  const back = Store.backupText(S);
  assert.equal(JSON.parse(back).schemaVersion, 2);
  assert.deepEqual(Store.parseStored(back), S);
  const T = Store.mergeImport(Store.blankState(), back);
  for (const k of ["days", "events", "plan", "schedule", "categoryMap"]) assert.deepEqual(T[k], S[k], k);
});

test("review and exports include cardio measures, absolute VO2 and benchmark results", () => {
  const S = synthetic();
  S.measures.push({ id: "a", date: "2026-12-02", kind: "vo2", value: 40.6, source: "Apple Watch" },
                  { id: "b", date: "2026-11-20", kind: "vo2", value: 40.1, source: "Apple Watch" },
                  { id: "c", date: "2026-12-03", kind: "rhr", value: 61, source: "Apple Watch" },
                  { id: "d", date: "2026-12-04", kind: "bp", value: 126, value2: 80, source: "Home cuff" });
  S.benchmarks[1].results.push({ date: "2026-12-05", durationMin: 55, avgHr: 108, rpe: 4 });
  const md = R.weeklyMarkdown(S, "2026-11-30", "2026-12-06");
  assert.match(md, /Estimated VO₂ max \(Apple Watch estimate\): 40\.6 ml\/kg\/min \(2026-12-02, Apple Watch; previous 40\.1 on 2026-11-20\)/);
  assert.match(md, /Implied absolute VO₂ \*\(est\)\*: \d\.\d\d L\/min/);
  assert.match(md, /Resting heart rate: 61 bpm/);
  assert.match(md, /BP 126\/80 mmHg/);
  assert.match(md, /Neighborhood hill walk on 2026-12-05: 55 min, avg HR 108 bpm, RPE 4, HR -2 vs baseline, time -1 min vs baseline/);
  const csv = R.measuresCsv(S, "2026-11-01", "2026-12-31");
  assert.equal(csv.trim().split("\n").length, 6);
  const j = JSON.parse(R.rangeJson(S, "2026-12-01", "2026-12-06", "2026-12-06"));
  assert.equal(j.measures.length, 3);
  assert.equal(j.benchmarks[1].results.length, 1);
  const T = Store.mergeImport(Store.blankState(), JSON.stringify(j));
  assert.equal(T.measures.length, 3);
  assert.equal(T.benchmarks[1].results.length, 1);
});

test("recovery, macros and running progression appear in the review and daily CSV", () => {
  const S = synthetic();
  S.days["2026-12-04"] = Object.assign({}, S.days["2026-12-04"], { carbs: 180, fat: 70, fiber: 30, notes: "slept badly, call night",
    recovery: { energy: 2, sleepH: 5.5, soreness: 4, foot: 3, knee: 1, recovered: 2 } });
  S.days["2026-12-05"] = Object.assign({}, S.days["2026-12-05"], { recovery: { energy: 4, sleepH: 7.5, foot: 1 },
    workouts: [{ name: "Easy run", minutes: 25, distanceMi: 2.2, contRunMin: 10 }] });
  const md = R.weeklyMarkdown(S, "2026-11-30", "2026-12-06");
  assert.match(md, /Energy \(1–5, 5 = great\): 3\.0 avg \(2 days\)/);
  assert.match(md, /Sleep: 6\.5 h\/night avg \(2 days\)/);
  assert.match(md, /Foot \/ plantar fascia symptoms \(0–10\): 2\.0 avg \(2 days\)/);
  assert.match(md, /Other notes: .*2026-12-04: slept badly, call night/);
  assert.match(md, /Other macronutrients .*carbs 180 g, fat 70 g, fiber 30 g/);
  assert.match(md, /longest run 2\.20 mi \(2026-12-05\); longest continuous running 10 min/);
  const row = R.dailyCsv(S, "2026-12-04", "2026-12-04", "2026-12-06").trim().split("\n")[1];
  assert.ok(row.includes(',2,5.5,4,3,1,2,"slept badly, call night",'), row);
});
