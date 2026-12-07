"use strict";
/* Importing legacy backups, preserving historical data, round-trip integrity. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Store = require("../lib/store.js");

const FIX = path.join(__dirname, "fixtures");
const read = (n) => fs.readFileSync(path.join(FIX, n), "utf8");

/* Real backups are personal health data and never live in this repo.
   To also test them: FLOWSHEET_BACKUPS=/path/to/folder npm test */
function backupSets() {
  const sets = [["synthetic", ["synthetic-backup-oldest.json", "synthetic-backup-a.json", "synthetic-backup-b.json"].map(read)]];
  const dir = process.env.FLOWSHEET_BACKUPS;
  if (dir) {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
    sets.push(["real", files.map((f) => fs.readFileSync(path.join(dir, f), "utf8"))]);
  }
  return sets;
}

test("empty storage gives defaults", () => {
  const S = Store.parseStored(null);
  assert.deepEqual(S.days, {});
  assert.equal(S.goals.calories, 2500);
  assert.equal(S.demo, false);
});

test("corrupt storage throws (app shows the storage banner instead of wiping)", () => {
  assert.throws(() => Store.parseStored("{not json"));
});

for (const [label, texts] of backupSets()) {
  test(`${label}: each backup restores every day and field exactly`, () => {
    for (const t of texts) {
      const src = JSON.parse(t);
      const S = Store.mergeImport(Store.blankState(), t);
      assert.deepEqual(S.days, src.days);
    }
  });

  test(`${label}: restoring backups in sequence keeps all history`, () => {
    let S = Store.blankState();
    const expected = {};
    for (const t of texts) {
      Object.assign(expected, JSON.parse(t).days);
      S = Store.mergeImport(S, t);
    }
    assert.deepEqual(Object.keys(S.days).sort(), Object.keys(expected).sort());
    assert.deepEqual(S.days, expected);
  });

  test(`${label}: save → reload round trip is lossless`, () => {
    for (const t of texts) {
      const S1 = Store.parseStored(t);           // a backup is the same shape as storage
      const S2 = Store.parseStored(Store.serialize(S1));
      assert.deepEqual(S2, S1);
      const S3 = Store.parseStored(Store.backupText(S1));
      assert.deepEqual(S3, S1);
      assert.deepEqual(S1.days, JSON.parse(t).days);
    }
  });
}

test("restore: backup wins on the same date, other dates untouched", () => {
  const S = Store.blankState();
  S.days = { "2026-01-01": { weight: 200 }, "2026-01-02": { weight: 201 } };
  Store.mergeImport(S, JSON.stringify({ days: { "2026-01-02": { weight: 199 } } }));
  assert.deepEqual(S.days, { "2026-01-01": { weight: 200 }, "2026-01-02": { weight: 199 } });
});

test("restore: unknown goal keys ignored, known ones taken, demo cleared", () => {
  const S = Store.blankState();
  S.demo = true;
  Store.mergeImport(S, JSON.stringify({ goals: { calories: 2100, bogus: 1 } }));
  assert.equal(S.goals.calories, 2100);
  assert.equal("bogus" in S.goals, false);
  assert.equal(S.demo, false);
});

test("restore: invalid file throws and leaves data alone", () => {
  const S = Store.blankState();
  S.days = { "2026-01-01": { weight: 200 } };
  assert.throws(() => Store.mergeImport(S, "not json"));
  assert.deepEqual(S.days, { "2026-01-01": { weight: 200 } });
});

test("lastExport is preserved from storage", () => {
  const S = Store.parseStored(read("synthetic-backup-a.json"));
  assert.equal(S.lastExport, "2026-10-28");
  const old = Store.parseStored(read("synthetic-backup-oldest.json"));
  assert.equal("lastExport" in old, false);
});

/* ================= schema v2 ================= */
test("v1 data upgrades to v2: user goals kept, new settings added, days untouched", () => {
  const raw = read("synthetic-backup-a.json");
  const src = JSON.parse(raw);
  assert.equal(Store.needsSnapshot(raw), true);
  const S = Store.parseStored(raw);
  assert.equal(S.schemaVersion, 2);
  assert.equal(S.goals.calories, 2000);        // user's value, not the default
  assert.equal(S.goals.weightTarget, 240);
  assert.equal(S.goals.heightIn, 74.5);        // new default filled in
  assert.equal(S.goals.maintenanceKcal, 2800);
  assert.deepEqual(S.events, []);
  assert.deepEqual(S.days, src.days);
  assert.equal(Store.needsSnapshot(Store.serialize(S)), false);  // only once
});

test("needsSnapshot ignores empty or corrupt storage", () => {
  assert.equal(Store.needsSnapshot(null), false);
  assert.equal(Store.needsSnapshot("{bad"), false);
});

test("v2 user settings survive save/reload, including a manual maintenance override", () => {
  const S = Store.parseStored(read("synthetic-backup-a.json"));
  S.goals.heightIn = 75; S.goals.maintenanceOverride = 2650;
  S.events.push({ start: "2026-11-10", end: "2026-11-14", kind: "procedure", label: "x", excludeFromTdee: true });
  const S2 = Store.parseStored(Store.serialize(S));
  assert.deepEqual(S2, S);
});

test("restore merges exclusion periods without duplicates and takes v2 goals", () => {
  const S = Store.blankState();
  const ev = { start: "2026-11-10", end: "2026-11-14", kind: "illness", label: "flu", excludeFromTdee: true };
  const backup = JSON.stringify({ schemaVersion: 2, goals: { heightIn: 75 }, days: {}, events: [ev] });
  Store.mergeImport(S, backup);
  Store.mergeImport(S, backup);
  assert.equal(S.events.length, 1);
  assert.equal(S.goals.heightIn, 75);
});

test("unknown future top-level keys are kept, not dropped", () => {
  const S = Store.parseStored(JSON.stringify({ schemaVersion: 3, days: {}, measures: [{ a: 1 }] }));
  assert.deepEqual(S.measures, [{ a: 1 }]);
});

/* ================= Phase 2 plan ================= */
test("upgrading v1 data seeds the starting diet plan; a saved plan is kept as-is", () => {
  const S = Store.parseStored(read("synthetic-backup-a.json"));
  assert.equal(S.plan.blocks[0].start, "2026-12-04");
  assert.equal(S.plan.cycle.anchor, "2027-01-29");
  assert.equal(S.goals.eventDate, "2027-04-24");
  S.plan.overrides["2026-12-25"] = { type: "untracked" };
  S.plan.blocks.splice(4, 1);
  const S2 = Store.parseStored(Store.serialize(S));
  assert.deepEqual(S2.plan, S.plan);
});

test("each blank state gets its own plan copy (no shared object)", () => {
  const a = Store.blankState(), b = Store.blankState();
  a.plan.overrides.x = 1;
  assert.equal(b.plan.overrides.x, undefined);
});

test("restoring a backup with a plan replaces the plan; without one keeps it", () => {
  const S = Store.blankState();
  S.plan.overrides["2026-12-25"] = { type: "untracked" };
  Store.mergeImport(S, read("synthetic-backup-b.json"));        // v1 backup, no plan
  assert.deepEqual(S.plan.overrides, { "2026-12-25": { type: "untracked" } });
  const other = Store.blankState(); other.plan.cycle.pattern = "2:1";
  Store.mergeImport(S, Store.serialize(other));
  assert.equal(S.plan.cycle.pattern, "2:1");
});

/* ================= Phase 3 ================= */
test("upgrade seeds the weekly exercise template, category map and exercise goals", () => {
  const S = Store.parseStored(read("synthetic-backup-a.json"));
  assert.equal(S.schedule.template["1"][0].cat, "resistance");
  assert.deepEqual(S.categoryMap, {});
  assert.equal(S.goals.resistancePerWk, 3);
  assert.equal(S.goals.aerobicMinPerWk, 120);
  S.categoryMap.cycle = "cycle_in";
  S.schedule.log["2026-12-08"] = { t0: { status: "skipped" } };
  const S2 = Store.parseStored(Store.serialize(S));
  assert.deepEqual(S2.schedule, S.schedule);
  assert.deepEqual(S2.categoryMap, S.categoryMap);
});

test("workouts with new optional fields survive save/reload and restore", () => {
  const S = Store.blankState();
  S.days["2026-12-09"] = { workouts: [{ name: "Easy run", minutes: 30, kcal: null, category: "run_out", distanceMi: 2.5,
    avgHr: 140, maxHr: 158, paceMinMi: "12:00", elevFt: 40, rpe: 5, zoneMin: [0, 10, 12, 6, 2], notes: "felt fine" }] };
  const back = Store.parseStored(Store.backupText(S));
  assert.deepEqual(back.days, S.days);
  const T = Store.mergeImport(Store.blankState(), Store.backupText(S));
  assert.deepEqual(T.days, S.days);
});

/* ================= Phase 5 ================= */
test("measures and benchmarks: seeded, saved, merged on restore without duplicates", () => {
  const S = Store.parseStored(read("synthetic-backup-a.json"));
  assert.deepEqual(S.measures, []);
  assert.equal(S.benchmarks.length, 2);
  assert.equal(S.goals.vo2Baseline, 40.6);
  S.measures.push({ id: "m1", date: "2026-12-05", kind: "vo2", value: 40.6, source: "Apple Watch" },
                  { id: "m2", date: "2026-12-05", kind: "bp", value: 128, value2: 82, source: "Home cuff" });
  S.benchmarks[1].results.push({ date: "2026-12-12", durationMin: 55, avgHr: 108 });
  assert.deepEqual(Store.parseStored(Store.serialize(S)), S);
  const T = Store.blankState();
  T.measures.push({ id: "m1", date: "2026-12-05", kind: "vo2", value: 40.6 });
  Store.mergeImport(T, Store.serialize(S)); Store.mergeImport(T, Store.serialize(S));
  assert.equal(T.measures.length, 2);
  assert.equal(T.benchmarks.length, 2);
  assert.equal(T.benchmarks[1].results.length, 1);
});
