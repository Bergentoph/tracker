"use strict";
/* Missing data, TDEE sign, date boundaries, weekly pacing and aggregation.
   Run with TZ=America/Chicago (npm test does) so DST transitions are exercised. */
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../lib/calc.js");

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);
function series(start, n, fn) {
  const days = {};
  for (let i = 0; i < n; i++) days[C.toKey(C.addDays(C.fromKey(start), i))] = fn(i);
  return days;
}

/* ---------- dates ---------- */
test("keysBack: consecutive unique keys across DST start, DST end, month and year ends", () => {
  for (const end of ["2026-03-10", "2026-11-03", "2026-12-31", "2027-01-02", "2028-03-01"]) {
    const ks = C.keysBack(C.fromKey(end), 400);
    assert.equal(ks.length, 400);
    assert.equal(new Set(ks).size, 400);
    assert.equal(ks[ks.length - 1], end);
    for (let i = 1; i < ks.length; i++)
      assert.equal(C.toKey(C.addDays(C.fromKey(ks[i - 1]), 1)), ks[i]);
  }
});

test("startOfWeek: Monday and Sunday weeks, including on the start day itself", () => {
  const sun = C.fromKey("2026-12-06"), mon = C.fromKey("2026-11-30");
  assert.equal(C.toKey(C.startOfWeek(sun, 1)), "2026-11-30");
  assert.equal(C.toKey(C.startOfWeek(mon, 1)), "2026-11-30");
  assert.equal(C.toKey(C.startOfWeek(sun, 0)), "2026-12-06");
  assert.equal(C.toKey(C.startOfWeek(C.fromKey("2026-12-05"), 0)), "2026-11-29");
});

test("spanDays counts both ends", () => {
  assert.equal(C.spanDays({ "2026-12-01": {} }, "2026-12-06"), 6);
  assert.equal(C.spanDays({}, "2026-12-06"), 0);
});

/* ---------- missing data ---------- */
test("num: blanks and junk are null, zero stays zero", () => {
  assert.equal(C.num(""), null);
  assert.equal(C.num(undefined), null);
  assert.equal(C.num(null), null);
  assert.equal(C.num("abc"), null);
  assert.equal(C.num(0), 0);
  assert.equal(C.num("2450"), 2450);
});

test("agg: missing calorie and weight days are skipped, never counted as zero", () => {
  const days = { "2026-12-01": { calories: 2000, weight: 260 }, "2026-12-02": { steps: 5000 },
                 "2026-12-04": { calories: 3000 } };
  const keys = C.keysBack(C.fromKey("2026-12-04"), 4);
  const cal = C.agg(days, keys, "calories");
  assert.equal(cal.avg, 2500);
  assert.equal(cal.count, 2);
  assert.equal(cal.span, 4);
  const w = C.agg(days, keys, "weight");
  assert.equal(w.avg, 260);
  assert.equal(w.count, 1);
  assert.equal(C.agg({}, keys, "weight").avg, null);
});

test("dayBurn: no workouts is null; a workout with blank kcal counts as 0 (legacy behavior)", () => {
  assert.equal(C.dayBurn({ calories: 2000 }), null);
  assert.equal(C.dayBurn({ workouts: [{ name: "Walk", kcal: "" }, { name: "Legs", kcal: 300 }] }), 300);
});

test("trailingWeight widens to 14 days when the last 7 are empty, else null", () => {
  const days = { "2026-11-25": { weight: 250 } };
  assert.equal(C.trailingWeight(days, C.fromKey("2026-12-06")), 250);   // 11 days back
  assert.equal(C.trailingWeight(days, C.fromKey("2026-12-10")), null);  // 15 days back
});

/* ---------- TDEE sign ---------- */
test("tdee: losing weight puts maintenance ABOVE intake", () => {
  const days = series("2026-10-01", 60, (i) => ({ calories: 2000, weight: 260 - i / 7 })); // −1 lb/wk
  const t = C.tdee(days, "2026-11-29", 28);
  assert.ok(t.est > t.intake);
  near(t.delta, 27 / 7, 1e-9);
  near(t.est, 2000 + (27 / 7) * 3500 / 28, 1e-6);
  near(t.rate, (27 / 7) / 28 * 7, 1e-9);
});

test("tdee: gaining weight puts maintenance BELOW intake; stable weight equals intake", () => {
  const gain = series("2026-10-01", 60, (i) => ({ calories: 3000, weight: 250 + i / 14 }));
  const t = C.tdee(gain, "2026-11-29", 28);
  assert.ok(t.est < t.intake);
  const flat = series("2026-10-01", 60, () => ({ calories: 2700, weight: 255 }));
  near(C.tdee(flat, "2026-11-29", 28).est, 2700);
});

test("tdee: missing calorie days lower coverage, not intake", () => {
  const days = series("2026-10-01", 60, (i) => (i % 2 ? { weight: 255 } : { calories: 2600, weight: 255 }));
  const t = C.tdee(days, "2026-11-29", 28);
  assert.equal(t.intake, 2600);
  assert.equal(t.coverage, 0.5);
});

test("tdee: no weights or no intake → no estimate", () => {
  assert.equal(C.tdee(series("2026-10-01", 40, () => ({ calories: 2000 })), "2026-11-09", 28), null);
  assert.equal(C.tdee(series("2026-10-01", 40, () => ({ weight: 250 })), "2026-11-09", 28), null);
});

/* ---------- weekly pacing ---------- */
test("pace: Sunday with prior six days averaging 2600 vs 2500 goal → 1900 today", () => {
  const days = series("2026-11-30", 6, () => ({ calories: 2600 }));
  const p = C.pace(days, 1, "2026-12-06", "calories", 2500);
  assert.equal(p.remaining, 1);
  near(p.evenSplit, 1900);
  assert.equal(p.missed, 0);
});

test("pace: unlogged earlier days are reported and excluded, not zero-filled", () => {
  const days = { "2026-11-30": { calories: 2000 }, "2026-12-02": { calories: 2000 } };
  const p = C.pace(days, 1, "2026-12-03", "calories", 2500);  // Thursday
  assert.equal(p.loggedBefore, 2);
  assert.equal(p.missed, 1);
  assert.equal(p.remaining, 4);
  near(p.evenSplit, (2500 * 6 - 4000) / 4);
});

/* ---------- weekly aggregation ---------- */
test("ledger: weeks bucket on the configured start day; boundaries are exact", () => {
  const days = { "2026-11-29": { weight: 270 }, "2026-11-30": { weight: 268 }, "2026-12-06": { weight: 266 },
                 "2026-12-07": { weight: 264, calories: 2000 } };
  const rows = C.ledger(days, 1, "2026-12-07");
  assert.deepEqual(rows.map((r) => r.start), ["2026-12-07", "2026-11-30", "2026-11-23"]);
  assert.equal(rows[1].weight, 267);    // Mon 11/30 + Sun 12/6 only
  assert.equal(rows[2].weight, 270);    // Sun 11/29 belongs to the prior week
  assert.equal(rows[1].dW, -3);
  assert.equal(rows[0].sessions, 0);
});

test("seriesFor: 7-day average needs at least two weigh-ins", () => {
  const s = C.seriesFor({ "2026-12-01": { weight: 260 }, "2026-12-03": { weight: 258 } }, "2026-12-03", 30);
  assert.equal(s.labels.length, 7);
  assert.deepEqual(s.wAvg.slice(-3), [null, null, 259]);
});

/* ================= Phase 1 ================= */
test("linreg: exact line, slope sign, too few points", () => {
  const r = C.linreg([{ x: 0, y: 10 }, { x: 1, y: 8 }, { x: 2, y: 6 }]);
  near(r.slope, -2); near(r.intercept, 10); near(r.se, 0);
  assert.equal(C.linreg([{ x: 0, y: 1 }]), null);
  assert.equal(C.linreg([{ x: 3, y: 1 }, { x: 3, y: 2 }]), null);
});

test("dayIndex is DST-safe and daysBetween spans transitions", () => {
  assert.equal(C.daysBetween("2026-03-07", "2026-03-09"), 2);
  assert.equal(C.daysBetween("2026-10-31", "2026-11-02"), 2);
  assert.equal(C.daysBetween("2026-12-31", "2027-01-01"), 1);
});

const steady = (lbPerWeek, intake, n = 120, start = "2026-08-01") =>
  series(start, n, (i) => ({ calories: intake, weight: 260 + (lbPerWeek / 7) * i }));

test("tdeeWindow: losing 1 lb/wk on 2000 kcal → 2500 kcal maintenance (TDEE = intake − slope×3500)", () => {
  const d = steady(-1, 2000);
  const r = C.tdeeWindow(d, [], "2026-11-28", 28);
  near(r.lbPerWeek, -1, 1e-9);
  near(r.est, 2500, 1e-6);
  assert.ok(r.est > r.intake);
  assert.equal(r.quality, "good");
  assert.equal(r.start, "2026-11-01");
  assert.equal(r.eligibleDays, 28);
});

test("tdeeWindow: gaining 0.5 lb/wk on 3000 kcal → 2750 (below intake)", () => {
  const r = C.tdeeWindow(steady(0.5, 3000), [], "2026-11-28", 42);
  near(r.est, 2750, 1e-6);
  assert.ok(r.est < r.intake);
});

test("tdeeWindow: missing calorie days are not zeros — intake stays at logged average", () => {
  const d = series("2026-10-01", 60, (i) => (i % 5 === 0 ? { weight: 255 } : { calories: 2400, weight: 255 }));
  const r = C.tdeeWindow(d, [], "2026-11-29", 28);
  assert.equal(r.intake, 2400);
  near(r.est, 2400);
  assert.ok(r.coverage >= 0.8 && r.coverage < 1);
});

test("tdeeWindow: incomplete logging → insufficient, with reasons", () => {
  const d = series("2026-10-01", 60, (i) => (i % 2 ? { weight: 255 } : { calories: 2400, weight: 255 }));
  const r = C.tdeeWindow(d, [], "2026-11-29", 28);
  assert.equal(r.quality, "insufficient");
  assert.ok(r.problems.some((p) => /calories logged on 50%/.test(p)));
});

test("tdeeWindow: a long gap is flagged, not bridged silently", () => {
  const d = steady(-1, 2000);
  for (let i = 0; i < 10; i++) delete d[C.toKey(C.addDays(C.fromKey("2026-11-10"), i))];
  const r = C.tdeeWindow(d, [], "2026-11-28", 28);
  assert.equal(r.quality, "insufficient");
  assert.ok(r.problems.some((p) => /10-day stretch without calories/.test(p)));
  assert.ok(r.problems.some((p) => /10-day stretch without a weigh-in/.test(p)));
});

test("tdeeWindow: excluded period is removed from intake and weight and isn't a gap", () => {
  const d = steady(-1, 2000);
  // a 'surgery week' with odd intake and a fluid spike
  for (let i = 0; i < 6; i++) d[C.toKey(C.addDays(C.fromKey("2026-11-10"), i))] = { calories: 900, weight: 275 };
  const ev = [{ start: "2026-11-10", end: "2026-11-15", kind: "procedure", excludeFromTdee: true }];
  const without = C.tdeeWindow(d, ev, "2026-11-28", 28);
  near(without.est, 2500, 1e-6);
  assert.equal(without.excludedDays, 6);
  assert.equal(without.quality, "good");
  const withIt = C.tdeeWindow(d, [], "2026-11-28", 28);
  assert.ok(Math.abs(withIt.est - 2500) > 100);
  // flagged-only events (excludeFromTdee:false) do not exclude
  assert.equal(C.tdeeWindow(d, [{ ...ev[0], excludeFromTdee: false }], "2026-11-28", 28).excludedDays, 0);
});

test("tdeeWindow: 14-day windows are capped at 'low' (water-weight noise)", () => {
  assert.equal(C.tdeeWindow(steady(-1, 2000), [], "2026-11-28", 14).quality, "low");
});

test("tdeeWindow: configurable rules and kcal per lb", () => {
  const r = C.tdeeWindow(steady(-1, 2000), [], "2026-11-28", 28, { kcalPerLb: 3000 });
  near(r.est, 2000 + 3000 / 7, 1e-6);
  const strict = C.tdeeWindow(steady(-1, 2000), [], "2026-11-28", 28, { minDays: 40 });
  assert.equal(strict.quality, "insufficient");
});

test("tdeeEndKey: ends yesterday until today's calories are logged", () => {
  assert.equal(C.tdeeEndKey({}, "2026-12-06"), "2026-12-05");
  assert.equal(C.tdeeEndKey({ "2026-12-06": { calories: 1 } }, "2026-12-06"), "2026-12-06");
});

test("workingMaintenance: manual override > 28-day > 42-day > initial setting", () => {
  const good = (n, est) => ({ n, est, quality: "good" });
  const bad = (n, est) => ({ n, est, quality: "insufficient" });
  assert.deepEqual(C.workingMaintenance({ maintenanceOverride: 2600 }, [good(28, 2500)]).kcal, 2600);
  assert.equal(C.workingMaintenance({ maintenanceOverride: "" }, [good(28, 2500), good(42, 2550)]).kcal, 2500);
  assert.equal(C.workingMaintenance({ tdeePreferredWindow: 42 }, [good(28, 2500), good(42, 2550)]).kcal, 2550);
  assert.equal(C.workingMaintenance({}, [bad(28, 2500), good(42, 2550)]).kcal, 2550);
  const w = C.workingMaintenance({ maintenanceKcal: 2800 }, [bad(28, 2500), bad(42, 2550), good(14, 9)]);
  assert.equal(w.kcal, 2800); assert.equal(w.source, "initial");
});

test("BMI: 264 lb at 74.5 in ≈ 33.4; BMI 30 ≈ 236.9 lb", () => {
  near(C.bmi(264, 74.5), 33.44, 0.01);
  near(C.weightAtBmi(30, 74.5), 236.85, 0.01);
  assert.equal(C.bmi(264, ""), null);
});

test("weightTrend: regression over the window; null when too few or bunched weigh-ins", () => {
  const t = C.weightTrend(steady(-1.5, 2000), "2026-11-28", 14);
  near(t.lbPerWeek, -1.5, 1e-9);
  assert.equal(C.weightTrend({ "2026-11-27": { weight: 1 }, "2026-11-28": { weight: 2 } }, "2026-11-28", 14), null);
});

test("monthlyWeights: calendar months, newest first, change vs previous month", () => {
  const rows = C.monthlyWeights({ "2026-10-30": { weight: 270 }, "2026-10-31": { weight: 268 },
                                  "2026-11-01": { weight: 266 }, "2026-11-02": { calories: 2000 } });
  assert.deepEqual(rows.map((r) => [r.month, r.avg, r.count, r.change]), [["2026-11", 266, 1, -3], ["2026-10", 269, 2, null]]);
});

test("timeToGoal: straight line from current rate; none when not losing", () => {
  const t = C.timeToGoal(265, 235, -1, "2026-12-06");
  assert.equal(t.weeks, 30); assert.equal(t.date, "2027-07-04");
  assert.equal(C.timeToGoal(265, 235, 0.2, "2026-12-06").weeks, null);
  assert.equal(C.timeToGoal(230, 235, -1, "2026-12-06").weeks, 0);
});

test("weightTrend never bridges a gap longer than maxGap", () => {
  const d = steady(-1, 2000);
  for (let i = 0; i < 9; i++) delete d[C.toKey(C.addDays(C.fromKey("2026-11-12"), i))];
  assert.equal(C.weightTrend(d, "2026-11-28", 28), null);
  assert.ok(C.weightTrend(d, "2026-11-28", 28, null, 10));
});

/* ================= Phase 2 ================= */
test("default plan: Joe's dates, then 3-week deficit / 1-week maintenance cycles from Jan 29", () => {
  const P = C.defaultPlan(), t = (k) => C.plannedDay(P, k).type;
  assert.equal(t("2026-12-03"), null);            // before the plan
  assert.equal(t("2026-12-04"), "deficit");
  assert.equal(t("2026-12-23"), "deficit");
  assert.equal(t("2026-12-24"), "maintenance");
  assert.equal(t("2027-01-03"), "maintenance");
  assert.equal(t("2027-01-04"), "deficit");
  assert.equal(t("2027-01-21"), "deficit");
  assert.equal(t("2027-01-22"), "maintenance");
  assert.equal(t("2027-01-28"), "maintenance");
  assert.equal(t("2027-01-29"), "deficit");        // cycle day 0
  assert.equal(t("2027-02-18"), "deficit");        // day 20
  assert.equal(t("2027-02-19"), "maintenance");    // day 21
  assert.equal(t("2027-02-25"), "maintenance");    // day 27
  assert.equal(t("2027-02-26"), "deficit");        // day 28 → next cycle
  assert.equal(t("2027-04-17"), "maintenance");    // race week block beats the cycle
  assert.equal(t("2027-04-24"), "maintenance");
  assert.equal(C.plannedDay(P, "2027-04-24").label, "Race week");
});

test("cycle patterns: 3:2, 2:1, continuous; cycle crosses DST cleanly", () => {
  const mk = (pattern, d, m) => ({ blocks: [], overrides: {}, cycle: { pattern, deficitWeeks: d, maintWeeks: m, anchor: "2027-03-01" } });
  const count = (P, n) => { const c = { deficit: 0, maintenance: 0 };
    for (let i = 0; i < n; i++) c[C.plannedDay(P, C.toKey(C.addDays(C.fromKey("2027-03-01"), i))).type]++; return c; };
  assert.deepEqual(count(mk("3:2", 3, 2), 35), { deficit: 21, maintenance: 14 });
  assert.deepEqual(count(mk("2:1", 2, 1), 42), { deficit: 28, maintenance: 14 });
  assert.deepEqual(count(mk("continuous", 3, 1), 60), { deficit: 60, maintenance: 0 });
  assert.equal(C.plannedDay(mk("3:1", 3, 1), "2027-03-22").type, "maintenance"); // spans DST start 3/14
});

test("overrides beat blocks; later blocks beat earlier ones; untracked/custom carry through", () => {
  const P = C.defaultPlan();
  P.overrides["2026-12-25"] = { type: "untracked", label: "Christmas" };
  P.overrides["2026-12-10"] = { type: "custom", kcal: 2500, label: "Birthday" };
  P.blocks.push({ start: "2026-12-08", end: "2026-12-09", type: "maintenance" });
  assert.equal(C.plannedDay(P, "2026-12-25").type, "untracked");
  assert.equal(C.plannedDay(P, "2026-12-25").source, "override");
  assert.equal(C.plannedDay(P, "2026-12-10").kcal, 2500);
  assert.equal(C.plannedDay(P, "2026-12-08").type, "maintenance");
});

test("dayTarget: deficit uses calorie goal, maintenance uses working maintenance (rounded), untracked none", () => {
  const g = { calories: 2100 };
  assert.equal(C.dayTarget({ type: "deficit" }, g, 2800), 2100);
  assert.equal(C.dayTarget({ type: "maintenance" }, g, 2734), 2730);
  assert.equal(C.dayTarget({ type: "custom", kcal: 2500 }, g, 2800), 2500);
  assert.equal(C.dayTarget({ type: "untracked" }, g, 2800), null);
  assert.equal(C.dayTarget({ type: null }, g, 2800), 2100);
});

test("nextChange finds the next phase switch", () => {
  const n = C.nextChange(C.defaultPlan(), "2026-12-06");
  assert.deepEqual([n.key, n.type, n.inDays], ["2026-12-24", "maintenance", 18]);
});

test("paceTargets: constant target reproduces the v1 pace exactly", () => {
  const days = { "2026-11-30": { calories: 2000 }, "2026-12-02": { calories: 2700 }, "2026-12-03": { calories: 2400 } };
  for (const today of ["2026-11-30", "2026-12-03", "2026-12-06"]) {
    const a = C.pace(days, 1, today, "calories", 2500), b = C.paceTargets(days, 1, today, () => 2500);
    near(b.evenSplit, a.evenSplit); near(b.todayOnly, a.todayOnly);
    assert.equal(b.missed, a.missed); assert.equal(b.remaining, a.remaining);
    assert.equal(b.wtdAvg, a.wtdAvg);
  }
});

test("paceTargets: maintenance days aren't failures; carry-over uses each day's own target", () => {
  // Mon–Wed deficit 2000, Thu–Sun maintenance 2800. Ate exactly target Mon, Tue; 2300 on Wed (300 over).
  const tf = (k) => (k < "2026-12-03" ? 2000 : 2800);
  const days = { "2026-11-30": { calories: 2000 }, "2026-12-01": { calories: 2000 }, "2026-12-02": { calories: 2300 } };
  const p = C.paceTargets(days, 1, "2026-12-03", tf);
  near(p.todayTarget, 2800); near(p.carry, -300);
  near(p.evenSplit, 2800 - 75);       // 300 spread over 4 days left
  near(p.todayOnly, 2500);
  near(p.weekTargetAvg, (3 * 2000 + 4 * 2800) / 7);
});

test("paceTargets: untracked days have no target and drop out of the math", () => {
  const tf = (k) => (k === "2026-12-01" ? null : 2000);
  const days = { "2026-11-30": { calories: 2100 }, "2026-12-01": { calories: 4000 } };
  const p = C.paceTargets(days, 1, "2026-12-02", tf);
  near(p.carry, -100);                 // the 4000-kcal untracked day is ignored
  assert.equal(p.loggedBefore, 1);
  assert.equal(C.paceTargets(days, 1, "2026-12-01", tf).evenSplit, null);
});

const typeFrom = (P) => (k) => C.plannedDay(P, k);
test("project: continuous 700-kcal deficit with no adaptation loses 1.4 lb/wk", () => {
  const r = C.project({ today: "2026-12-06", startWeight: 265, goal: 235, maint0: 2800, deficitKcal: 2100,
    kcalPerLb: 3500, adjust: false, typeFor: () => ({ type: "deficit" }), horizonDays: 70 });
  near(r.series[69].w, 265 - 1.4 * 10, 1e-9);
});

test("project: adaptation slows loss; maintenance weeks hold weight; goal and BMI-30 dates found", () => {
  const base = { today: "2026-12-06", startWeight: 265, goal: 235, maint0: 2800, deficitKcal: 2100, kcalPerLb: 3500,
    heightIn: 74.5, typeFor: () => ({ type: "deficit" }) };
  const noAdapt = C.project({ ...base, adjust: false }), adapt = C.project({ ...base, adjust: true, dropPerLb: 10 });
  assert.ok(adapt.goalDate > noAdapt.goalDate);
  assert.ok(noAdapt.bmi30Date < noAdapt.goalDate);
  const maintOnly = C.project({ ...base, adjust: true, dropPerLb: 10, typeFor: () => ({ type: "maintenance" }), horizonDays: 30 });
  near(maintOnly.series[29].w, 265);
  const plan = C.project({ ...base, adjust: true, dropPerLb: 10, typeFor: typeFrom(C.defaultPlan()) });
  assert.ok(plan.goalDate > adapt.goalDate);     // maintenance weeks push the date out
  // weight never drops on a maintenance day
  const ser = plan.series; for (let i = 1; i < ser.length; i++)
    if (C.plannedDay(C.defaultPlan(), ser[i].key).type === "maintenance") near(ser[i].w, ser[i - 1].w, 1e-9);
});

/* ================= Phase 3 ================= */
test("inferCategory: Joe's workout names and common ones", () => {
  const cases = { "Chest and biceps": "resistance", "Legs": "resistance", "Cycle": "cycle_in", "Cycle ": "cycle_in",
    "Indoor cycle": "cycle_in", "Back and triceps": "resistance", "Walk": "walk_out", "Full body": "resistance",
    "Whole body": "resistance", "Upper body": "resistance", "Lift": "resistance", "Long walk": "walk_out",
    "Treadmill walk": "walk_tread", "Treadmill run": "run_tread", "Easy run": "run_out", "Neighborhood hill walk": "walk_out",
    "Hike": "hike", "Outdoor ride": "cycle_out", "Intervals": "intervals", "Mobility": "mobility", "Shoveling snow": "functional",
    "Pickleball": "sports", "Workout": "other", "": "other" };
  for (const [n, c] of Object.entries(cases)) assert.equal(C.inferCategory(n), c, n);
});

test("workoutCategory: per-workout choice > per-name choice > suggestion; original name untouched", () => {
  const w = { name: "Cycle ", minutes: 12 };
  assert.deepEqual(C.workoutCategory(w, {}), { cat: "cycle_in", source: "suggested" });
  assert.deepEqual(C.workoutCategory(w, { cycle: "cycle_out" }), { cat: "cycle_out", source: "name" });
  assert.deepEqual(C.workoutCategory({ ...w, category: "intervals" }, { cycle: "cycle_out" }), { cat: "intervals", source: "workout" });
  assert.equal(w.name, "Cycle ");
});

test("exerciseTotals: sessions by group, aerobic minutes, no double counting, kcal secondary", () => {
  const days = {
    "2026-12-07": { workouts: [{ name: "Upper body", minutes: 48, kcal: 320 }, { name: "Indoor cycle", minutes: 20, kcal: 200 }] },
    "2026-12-08": { workouts: [{ name: "Walk", minutes: 40, kcal: null }] },
    "2026-12-09": { workouts: [{ name: "Easy run", minutes: 30, distanceMi: 2.5, zoneMin: [0, 10, 12, 6, 2] }] },
    "2026-12-10": { workouts: [{ name: "Mobility", minutes: 15 }] },
  };
  const t = C.exerciseTotals(days, Object.keys(days), {});
  assert.equal(t.resistance, 1); assert.equal(t.aerobic, 3); assert.equal(t.mobility, 1);
  assert.equal(t.sessions, 5);
  assert.equal(t.aerobicMin, 90); assert.equal(t.totalMin, 153);
  assert.equal(t.kcal, 520); assert.equal(t.kcalKnown, 2);
  assert.equal(t.runMi, 2.5);
  assert.equal(t.vigorousMin, 8);
  assert.equal(t.moderateEquivalent, 90 - 8 + 16);
  assert.equal(t.longestAerobic, 40);
  assert.equal(C.exerciseTotals({ x: { workouts: [{ name: "Walk", minutes: 30 }] } }, ["x"], {}).moderateEquivalent, null);
});

test("plannedTraining: default template, auto 'logged', explicit statuses, moves", () => {
  const sch = C.defaultSchedule();
  const days = { "2026-12-07": { workouts: [{ name: "Upper body", minutes: 48 }] } };   // Monday
  let p = C.plannedTraining(sch, days, {}, "2026-12-07", "2026-12-08");
  assert.equal(p.length, 1); assert.equal(p[0].group, "resistance"); assert.equal(p[0].status, "logged");
  assert.equal(C.plannedTraining(sch, {}, {}, "2026-12-08", "2026-12-08")[0].status, "open");        // Tue today
  assert.equal(C.plannedTraining(sch, {}, {}, "2026-12-08", "2026-12-09")[0].status, "not logged");  // Tue, past
  assert.equal(C.plannedTraining(sch, {}, {}, "2026-12-13", "2026-12-09")[0].status, "rest");        // Sunday
  sch.log["2026-12-08"] = { t0: { status: "moved", movedTo: "2026-12-10" } };
  sch.log["2026-12-09"] = { t0: { status: "skipped", note: "call night" } };
  assert.equal(C.plannedTraining(sch, {}, {}, "2026-12-08", "2026-12-11")[0].status, "moved");
  const thu = C.plannedTraining(sch, { "2026-12-10": { workouts: [{ name: "Walk", minutes: 40 }] } }, {}, "2026-12-10", "2026-12-11");
  assert.equal(thu.length, 2);
  assert.ok(thu[1].movedIn); assert.equal(thu[1].from, "2026-12-08");
  assert.equal(thu[1].status, "logged");
  assert.equal(C.plannedTraining(sch, {}, {}, "2026-12-09", "2026-12-11")[0].note, "call night");
});

/* ================= Phase 5 ================= */
test("absolute VO2 = relative × kg / 1000 (40.6 at 264 lb ≈ 4.86 L/min)", () => {
  near(C.vo2Absolute(40.6, 264), 40.6 * (264 / 2.20462) / 1000, 1e-12);
  near(C.vo2Absolute(40.6, 264), 4.862, 0.001);
  assert.equal(C.vo2Absolute(40.6, null), null);
  // same absolute capacity, lighter body → higher relative VO2
  near(4.862 / (235 / 2.20462) * 1000, 45.6, 0.1);
});

test("vo2Rows uses the 7-day average weight ending on the measurement date", () => {
  const days = { "2026-12-01": { weight: 266 }, "2026-12-03": { weight: 264 }, "2026-12-20": { weight: 250 } };
  const r = C.vo2Rows(days, [{ date: "2026-12-04", kind: "vo2", value: 40.6 }]);
  assert.equal(r[0].weightLb, 265);
  near(r[0].absL, C.vo2Absolute(40.6, 265));
});

test("measureSummary: latest, previous, first and changes; ignores other kinds and blanks", () => {
  const m = [{ date: "2026-12-01", kind: "rhr", value: 62 }, { date: "2026-11-01", kind: "rhr", value: 66 },
             { date: "2026-12-05", kind: "rhr", value: 60 }, { date: "2026-12-06", kind: "vo2", value: 41 },
             { date: "2026-12-07", kind: "rhr", value: "" }];
  const s = C.measureSummary(m, "rhr");
  assert.equal(s.n, 3); assert.equal(s.last.value, 60); assert.equal(s.changePrev, -2); assert.equal(s.changeFirst, -6);
  assert.equal(C.measureSummary(m, "hrv"), null);
});

test("benchmarks: hill walk compares to its baseline; speed derived; treadmill compares HR to first result", () => {
  const [tm, hill] = C.defaultBenchmarks();
  assert.equal(tm.protocol.speedMph, 3.5); assert.equal(hill.protocol.distanceMi, 3.54);
  hill.results.push({ date: "2027-01-10", durationMin: 54, avgHr: 106, rpe: 4 });
  const h = C.benchmarkRows(hill)[0];
  assert.equal(h.dDurRef, -2); assert.equal(h.dHrRef, -4); near(h.mph, 3.54 / (54 / 60));
  tm.results.push({ date: "2027-01-12", avgHr: 118 }, { date: "2027-01-05", avgHr: 121, rpe: 3 });
  const t = C.benchmarkRows(tm);
  assert.deepEqual(t.map((r) => r.date), ["2027-01-05", "2027-01-12"]);
  assert.equal(t[1].dHrRef, -3); assert.equal(t[1].dHrPrev, -3); assert.equal(t[1].dDurRef, null);
});

/* ================= Phase 6 ================= */
test("enduranceStats: bests, continuous-run override, 4-week pace, weekly run miles, event progress", () => {
  const days = {
    "2026-11-02": { workouts: [{ name: "Easy run", minutes: 20, distanceMi: 1.6 }] },
    "2026-11-20": { workouts: [{ name: "Run/walk intervals", category: "run_out", minutes: 40, distanceMi: 3.0, contRunMin: 8 }] },
    "2026-12-01": { workouts: [{ name: "Treadmill run", minutes: 24, distanceMi: 2.0 }, { name: "Hike", minutes: 90, distanceMi: 4.2 }] },
    "2026-12-03": { workouts: [{ name: "Walk", minutes: 56, distanceMi: 3.54 }] },
  };
  const e = C.enduranceStats(days, {}, "2026-12-06", 1, "2027-04-24", 4.97);
  assert.equal(e.best.runMi.v, 3.0); assert.equal(e.best.runMin.v, 40);
  assert.equal(e.best.contRunMin.v, 24);          // 8 (entered) for the interval run; 24 for the treadmill run
  assert.equal(e.best.walkMi.v, 4.2); assert.equal(e.best.aerobicMin.v, 90);
  near(e.pace4wk, (40 + 24) / (3.0 + 2.0));        // Nov 2 run is outside the 4-week window
  assert.equal(C.paceText(e.pace4wk), "12:48");
  assert.equal(e.weeks.length, 12); assert.equal(e.weeks[11].runMi, 2.0); assert.equal(e.weeks[11].runs, 1);
  assert.equal(e.event.daysTo, 139); near(e.event.longestRunPct, 3.0 / 4.97);
});

test("eventBands map marked periods onto chart positions and clip to the visible range", () => {
  const keys = C.keysBack(C.fromKey("2026-12-06"), 10);   // 11/27 .. 12/6
  const b = C.eventBands([{ start: "2026-11-20", end: "2026-11-28", kind: "procedure", label: "ASD closure" },
                          { start: "2026-12-04", kind: "illness" }, { start: "2026-12-10", kind: "travel" }], keys);
  assert.deepEqual(b.map((x) => [x.from, x.to, x.label]), [[0, 1, "ASD closure"], [7, 7, "illness"]]);
});
