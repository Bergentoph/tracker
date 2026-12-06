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
