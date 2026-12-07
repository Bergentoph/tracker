"""Phone-sized smoke test of the current app (no baseline needed).

Seeds v1 data, then checks: every tab renders with no console errors; a one-time
pre-v2 snapshot equal to the original data is written; saving keeps all old days;
a left-out period can be added on the Data tab and survives reload; settings save;
a blank workout kcal is stored as blank. Saves full-page screenshots.

    python3 tests/ui_smoke.py                      # synthetic data
    FLOWSHEET_BACKUPS=/path python3 tests/ui_smoke.py   # real backups (kept outside the repo)
"""
import json, os, sys, glob, tempfile
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from ui_equivalence import serve, merged, ROOT, FIXED_NOW
TABS = ["checkin", "dash", "review", "plan", "workouts", "fitness", "weight", "intake", "steps", "data"]
LAYOUT_JS = """()=>{const W=document.documentElement.clientWidth, small=[], over=[];
  document.querySelectorAll('input,select,textarea').forEach(e=>{ if(e.type==='checkbox'||e.type==='file') return;
    if(parseFloat(getComputedStyle(e).fontSize)<16) small.push(e.id||e.className); });
  document.querySelectorAll('#app *').forEach(e=>{const r=e.getBoundingClientRect(); if(r.right>W+1 && !e.closest('.scroll')) over.push(e.tagName+'.'+e.className)});
  return {wide:document.documentElement.scrollWidth>W, small:small.slice(0,5), over:over.slice(0,3)}}"""

SHOTS = os.environ.get("SHOTS", os.path.join(tempfile.gettempdir(), "flowsheet-shots"))


def check(cond, msg, fails):
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond: fails.append(msg)


def run(browser, url, name, state):
    fails = []
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, locale="en-US", timezone_id="America/Chicago",
                              permissions=["clipboard-read", "clipboard-write"])
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.clock.set_fixed_time(FIXED_NOW)
    state = json.loads(json.dumps(state))
    if state is not None:   # a field this version's form doesn't show must survive re-saving that day
        state["days"].setdefault("2026-12-06", {})["futureField"] = {"x": 1}
    raw = json.dumps(state)
    page.add_init_script("if(!sessionStorage.getItem('seeded')){localStorage.setItem('dailyCheckin.v1',%s);"
                         "sessionStorage.setItem('seeded','1');}" % json.dumps(raw))
    page.goto(url); page.wait_for_selector("#tabs button")
    print(f"[{name}]")
    snap = page.evaluate("()=>localStorage.getItem('dailyCheckin.v1.pre-v2')")
    check(snap == raw, "pre-v2 snapshot equals the original stored data", fails)
    for t in TABS:
        page.click(f'#tabs button[data-v="{t}"]')
        page.screenshot(path=os.path.join(SHOTS, f"{name}-p1-{t}.png"), full_page=True)
        lay = page.evaluate(LAYOUT_JS)
        check(not lay["wide"] and not lay["small"] and not lay["over"], f"{t}: fits a 390px phone, no zoom-triggering fields {lay if (lay['wide'] or lay['small'] or lay['over']) else ''}", fails)
    # fitness: measurements and a benchmark result
    page.click('#tabs button[data-v="fitness"]')
    for kind, val, val2 in [("vo2", "40.6", None), ("rhr", "62", None), ("bp", "126", "80")]:
        page.fill("#ms-date", "2026-12-05"); page.select_option("#ms-kind", kind); page.fill("#ms-val", val)
        if val2: page.fill("#ms-val2", val2)
        page.click('button[data-act="ms-add"]')
    page.fill("#ms-date", "2026-11-20"); page.select_option("#ms-kind", "vo2"); page.fill("#ms-val", "40.1"); page.click('button[data-act="ms-add"]')
    page.fill("#bm-date-1", "2026-12-05"); page.fill("#bm-dur-1", "55"); page.fill("#bm-hr-1", "108"); page.fill("#bm-rpe-1", "4")
    page.click('button[data-act="bm-radd"][data-v="1"]')
    page.screenshot(path=os.path.join(SHOTS, f"{name}-p5-fitness.png"), full_page=True)
    check("4.8" in page.text_content("#app") or "4.9" in page.text_content("#app"), "absolute VO2 shown (~4.8-4.9 L/min)", fails)
    # weekly review: copy for AI
    page.click('#tabs button[data-v="review"]')
    page.click('button[data-act="rv-copy"]')
    page.wait_for_timeout(300)
    clip = page.evaluate("()=>navigator.clipboard.readText()")
    check(clip.startswith("# Weekly Health Review") and "## Upcoming week" in clip and "NaN" not in clip and "undefined" not in clip,
          "Copy Weekly Review puts the Markdown on the clipboard", fails)
    open(os.path.join(SHOTS, f"{name}-weekly-review.md"), "w").write(clip)
    check("Estimated VO₂ max (Apple Watch estimate): 40.6" in clip and "Implied absolute VO₂" in clip and "BP 126/80" in clip
          and "Neighborhood hill walk on 2026-12-05" in clip, "review includes cardio measures and benchmark", fails)
    page.screenshot(path=os.path.join(SHOTS, f"{name}-p4-review.png"), full_page=True)
    # exports
    page.click('#tabs button[data-v="data"]')
    for act, head in [("x-daily", "date,weight_lb"), ("x-workouts", "date,name,category"), ("x-weekly", "week_start,week_end"), ("x-measures", "date,measure,value"),
                      ("x-range", '"schemaVersion": 2'), ("x-md", "# Weekly Health Review")]:
        page.click(f'button[data-act="{act}"]')
        check(head in page.input_value("#exp-text"), f"export {act} produced", fails)
        page.click('button[data-act="exp-close"]')
    # add a left-out period
    page.click('#tabs button[data-v="data"]')
    page.fill("#ev-start", "2026-11-10"); page.fill("#ev-end", "2026-11-14")
    page.select_option("#ev-kind", "procedure"); page.fill("#ev-label", "test period")
    page.click('button[data-act="ev-add"]')
    page.fill("#g-heightIn", "74.5"); page.dispatch_event("#g-heightIn", "change")
    page.fill("#g-maintenanceOverride", ""); page.dispatch_event("#g-maintenanceOverride", "change")
    page.fill("#g-tdeeMinCoverage", "75"); page.dispatch_event("#g-tdeeMinCoverage", "change")
    # plan tab: change Christmas to untracked, add a vacation block, change the cycle
    page.click('#tabs button[data-v="plan"]')
    check("Deficit day" in page.text_content("#app"), "plan tab shows today as a deficit day", fails)
    page.click('button[data-act="cal-day"][data-v="2026-12-25"]')
    page.select_option("#ov-type", "untracked"); page.fill("#ov-label", "Christmas")
    page.click('button[data-act="ov-save"]')
    page.fill("#blk-start", "2027-03-06"); page.fill("#blk-end", "2027-03-13")
    page.select_option("#blk-type", "custom"); page.fill("#blk-kcal", "2500"); page.fill("#blk-label", "Vacation")
    page.click('button[data-act="blk-add"]')
    page.select_option("#cyc-pattern", "3:2"); page.click('button[data-act="cyc-save"]')
    page.screenshot(path=os.path.join(SHOTS, f"{name}-p2-plan-edited.png"), full_page=True)
    # save a day with a workout that has no kcal
    page.click('#tabs button[data-v="checkin"]')
    page.fill("#in-weight", "263.8"); page.fill("#in-cal", "2050"); page.fill("#in-protein", "175")
    if not page.evaluate("()=>document.querySelector('details.more').open"): page.click("details.more summary")
    page.fill("#in-carbs", "180"); page.fill("#in-fiber", "32")
    page.select_option("#rc-energy", "4"); page.fill("#rc-sleep", "7.25"); page.select_option("#rc-foot", "2")
    page.fill("#in-notes", "Left heel sore after walk")
    page.fill("#d-name", "Walk"); page.fill("#d-min", "30")
    page.click('button[data-act="wo-add"]')
    page.fill("#d-name", "Easy jog"); page.fill("#d-min", "25")
    page.click('button[data-act="wo-add"]')
    page.click('button[data-act="wo-more"][data-v="1"]')
    page.fill('.wo-f[data-i="1"][data-f="distanceMi"]', "2.1")
    page.select_option('.wo-f[data-i="1"][data-f="rpe"]', "5")
    page.fill('.wo-z[data-i="1"][data-z="3"]', "4")
    page.select_option('.wo-f[data-i="1"][data-f="category"]', "run_tread")
    page.screenshot(path=os.path.join(SHOTS, f"{name}-p3-checkin-details.png"), full_page=True)
    page.click('button[data-act="save-day"]')
    # workouts tab: rename-category mapping, a status change, a template addition
    page.click('#tabs button[data-v="workouts"]')
    if page.query_selector('.cm-f[data-n="cycle"]'):
        page.select_option('.cm-f[data-n="cycle"]', "cycle_out")
    page.select_option('.tr-st[data-k="2026-12-01"][data-id="t0"]', "skipped")
    page.click('button[data-act="tp-add"][data-v="0"]')
    page.screenshot(path=os.path.join(SHOTS, f"{name}-p3-workouts.png"), full_page=True)
    page.reload(); page.wait_for_selector("#tabs button")
    S = json.loads(page.evaluate("()=>localStorage.getItem('dailyCheckin.v1')"))
    check(S.get("schemaVersion") == 2, "stored data is schema v2", fails)
    old_days = state["days"] if state else {}
    check(all(S["days"].get(k) == v for k, v in old_days.items() if k != "2026-12-06"), "every original day still stored unchanged", fails)
    wo = S["days"]["2026-12-06"]["workouts"]
    check(wo[0] == {"name": "Walk", "minutes": 30, "kcal": None}, "blank workout kcal stored as blank", fails)
    check(wo[1] == {"name": "Easy jog", "minutes": 25, "kcal": None, "distanceMi": 2.1, "rpe": 5, "category": "run_tread",
                    "zoneMin": [None, None, None, 4, None]}, "workout details saved (category, distance, effort, zones)", fails)
    check(S["schedule"]["log"].get("2026-12-01", {}).get("t0", {}).get("status") == "skipped", "training status saved", fails)
    check(len(S["schedule"]["template"]["0"]) == 2, "template item added", fails)
    if name == "real": check(S["categoryMap"].get("cycle") == "cycle_out", "name-level category saved", fails)
    check(S["days"]["2026-12-06"].get("protein") == 175, "protein saved", fails)
    d6 = S["days"]["2026-12-06"]
    check(d6.get("carbs") == 180 and d6.get("fiber") == 32 and "fat" not in d6, "macros saved (blank fat left out)", fails)
    check(d6.get("recovery", {}) == {"energy": 4, "sleepH": 7.25, "foot": 2}, "recovery saved", fails)
    check(d6.get("notes") == "Left heel sore after walk", "day notes saved", fails)
    page.click('#tabs button[data-v="weight"]')
    check(page.query_selector('#app svg rect[fill="#fde68a"]') is not None, "marked period shaded on the weight chart", fails)
    page.click('#tabs button[data-v="fitness"]')
    check("Running & endurance progression" in page.text_content("#app") and "Crazylegs" in page.text_content("#app"), "endurance card shown", fails)
    page.screenshot(path=os.path.join(SHOTS, f"{name}-p6-fitness.png"), full_page=True)
    check(len(S.get("measures", [])) == 4 and any(m["kind"] == "bp" and m.get("value2") == 80 for m in S["measures"]), "measurements saved", fails)
    check(S["benchmarks"][1]["results"] == [{"date": "2026-12-05", "durationMin": 55, "avgHr": 108, "rpe": 4}], "benchmark result saved", fails)
    if state: check(S["days"]["2026-12-06"].get("futureField") == {"x": 1}, "fields not on the form survive re-saving a day", fails)
    # full backup -> restore into a fresh browser profile
    page.click('#tabs button[data-v="data"]')
    page.click('button[data-act="exp-json"]')
    body = page.input_value("#exp-text")
    bpath = os.path.join(tempfile.gettempdir(), f"rt-{name}.json"); open(bpath, "w").write(body)
    ctx2 = browser.new_context(viewport={"width": 390, "height": 844}, locale="en-US", timezone_id="America/Chicago")
    p2 = ctx2.new_page(); p2.clock.set_fixed_time(FIXED_NOW); p2.goto(url); p2.wait_for_selector("#tabs button")
    p2.click('#tabs button[data-v="data"]'); p2.set_input_files("#file-in", bpath); p2.wait_for_timeout(400)
    S2 = json.loads(p2.evaluate("()=>localStorage.getItem('dailyCheckin.v1')"))
    for k in ["days", "events", "plan", "schedule", "categoryMap", "measures", "benchmarks"]:
        check(S2.get(k) == S.get(k), f"backup round trip: {k} identical", fails)
    ctx2.close()
    check(any(e.get("label") == "test period" and e.get("excludeFromTdee") for e in S.get("events", [])), "left-out period saved and survives reload", fails)
    check(S["goals"]["tdeeMinCoverage"] == 0.75, "percent setting stored as a fraction", fails)
    P = S.get("plan", {})
    check(P.get("overrides", {}).get("2026-12-25", {}).get("type") == "untracked", "day change saved (Christmas untracked)", fails)
    check(any(b.get("label") == "Vacation" and b.get("kcal") == 2500 for b in P.get("blocks", [])), "custom block saved", fails)
    check(P.get("cycle", {}).get("maintWeeks") == 2, "cycle pattern saved", fails)
    check(P.get("blocks", [{}])[0].get("start") == "2026-12-04", "seeded plan starts Dec 4", fails)
    if state: check(S["goals"]["calories"] == state["goals"].get("calories", 2500), "existing goals untouched", fails)
    page.click('#tabs button[data-v="dash"]')
    page.screenshot(path=os.path.join(SHOTS, f"{name}-p1-dash-after.png"), full_page=True)
    check(not errors, "no console errors" + (": " + "; ".join(errors[:3]) if errors else ""), fails)
    ctx.close()
    return fails


def main():
    os.makedirs(SHOTS, exist_ok=True)
    srv, url = serve(ROOT)
    fx = os.path.join(ROOT, "tests", "fixtures")
    sets = [("synthetic", merged(sorted(glob.glob(os.path.join(fx, "synthetic-backup-*.json")))))]
    if os.environ.get("FLOWSHEET_BACKUPS"):
        sets.append(("real", merged(sorted(glob.glob(os.path.join(os.environ["FLOWSHEET_BACKUPS"], "*.json"))))))
    fails = []
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"))
        for name, st in sets: fails += run(b, url, name, st)
        b.close()
    srv.shutdown()
    print("screenshots:", SHOTS); print("PASS" if not fails else "FAIL")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
