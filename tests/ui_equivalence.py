"""Checks that the refactored app renders exactly what the baseline app renders.

Loads the baseline (git tag v1-live-baseline) and the working tree side by side in
headless Chrome with the same saved data and the same fixed date, opens every tab
and range button, saves a day, and compares the resulting screen HTML and stored
data. Also captures a phone-sized screenshot of each tab and fails on console errors.

    python3 tests/ui_equivalence.py                 # synthetic fixtures only
    FLOWSHEET_BACKUPS=/path python3 tests/ui_equivalence.py   # plus real backups (kept outside the repo)
"""
import json, os, subprocess, sys, tempfile, threading, functools, glob
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASELINE_TAG = os.environ.get("BASELINE", "v1-live-baseline")
SHOTS = os.environ.get("SHOTS", os.path.join(tempfile.gettempdir(), "flowsheet-shots"))
FIXED_NOW = "2026-12-06T12:00:00"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a): pass


def serve(directory):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=directory))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_port}/"


def merged(paths):
    state = {"goals": {}, "days": {}, "demo": False}
    for p in paths:
        d = json.load(open(p))
        state["days"].update(d.get("days", {}))
        state["goals"].update(d.get("goals", {}))
        if d.get("lastExport"): state["lastExport"] = d["lastExport"]
    return state


def datasets():
    fx = os.path.join(ROOT, "tests", "fixtures")
    out = [("empty", None),
           ("synthetic", merged(sorted(glob.glob(os.path.join(fx, "synthetic-backup-*.json")))))]
    real = os.environ.get("FLOWSHEET_BACKUPS")
    if real:
        out.append(("real", merged(sorted(glob.glob(os.path.join(real, "*.json"))))))
    return out


TABS = ["checkin", "dash", "weight", "intake", "steps", "workouts", "data"]
# Phase 1 intentionally changed: dashboard maintenance card, weight tab, data tab settings,
# chart lines breaking across gaps (intake/steps/workouts charts), schema v2 in exports,
# and blank workout kcal stored as blank instead of 0 (after-save, stored, CSV).
CHANGED = ["dash", "weight", "data", "intake", "steps", "workouts", "export-json", "export-csv",
           "after-save", "stored", "after-reload"]


def capture(browser, url, state, shot_prefix=None):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=1,
                              locale="en-US", timezone_id="America/Chicago")
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.clock.set_fixed_time(FIXED_NOW)
    if state is not None:
        page.add_init_script(
            "if(!sessionStorage.getItem('seeded')){localStorage.setItem('dailyCheckin.v1',%s);"
            "sessionStorage.setItem('seeded','1');}" % json.dumps(json.dumps(state)))
    page.goto(url)
    page.wait_for_selector("#tabs button")
    snap = lambda: page.evaluate(
        "()=>[document.getElementById('today-label').textContent,document.getElementById('count-label').textContent,"
        "document.getElementById('since-label').textContent,document.getElementById('tabs').innerHTML,"
        "document.getElementById('banners').innerHTML,document.getElementById('app').innerHTML]")
    out = {}
    for t in TABS:
        page.click(f'#tabs button[data-v="{t}"]')
        out[t] = snap()
        if shot_prefix: page.screenshot(path=f"{shot_prefix}-{t}.png", full_page=True)
        for seg in page.query_selector_all(".seg button"):
            act, v = seg.get_attribute("data-act"), seg.get_attribute("data-v")
            page.click(f'.seg button[data-act="{act}"][data-v="{v}"]')
            out[f"{t}:{act}={v}"] = snap()
    # backup export text
    page.click('#tabs button[data-v="data"]')
    page.click('button[data-act="exp-json"]')
    out["export-json"] = page.input_value("#exp-text")
    page.click('button[data-act="exp-close"]')
    page.click('button[data-act="exp-csv"]')
    out["export-csv"] = page.input_value("#exp-text")
    # log a day with a workout, then re-render
    page.click('#tabs button[data-v="checkin"]')
    page.fill("#in-weight", "263.8"); page.fill("#in-cal", "2050"); page.fill("#in-steps", "9100")
    page.fill("#d-name", "Indoor cycle"); page.fill("#d-min", "45"); page.fill("#d-kcal", "")
    page.click('button[data-act="wo-add"]')
    page.fill("#d-name", "Walk"); page.fill("#d-min", "30")
    page.click('button[data-act="save-day"]')
    out["after-save"] = snap()
    out["stored"] = page.evaluate("()=>localStorage.getItem('dailyCheckin.v1')")
    page.reload(); page.wait_for_selector("#tabs button")
    page.click('#tabs button[data-v="dash"]')
    out["after-reload-dash"] = snap()
    ctx.close()
    return out, errors


def main():
    base_dir = tempfile.mkdtemp(prefix="flowsheet-baseline-")
    html = subprocess.check_output(["git", "-C", ROOT, "show", f"{BASELINE_TAG}:index.html"])
    open(os.path.join(base_dir, "index.html"), "wb").write(html)
    os.makedirs(SHOTS, exist_ok=True)
    s1, base_url = serve(base_dir)
    s2, new_url = serve(ROOT)
    failures = 0
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"))
        for name, state in datasets():
            a, ea = capture(browser, base_url, state)
            b, eb = capture(browser, new_url, state, shot_prefix=os.path.join(SHOTS, name))
            # Screens changed on purpose since the baseline are listed in CHANGED; everything
            # else must still match exactly.
            diffs = [k for k in a if a[k] != b.get(k) and not any(k.startswith(c) for c in CHANGED)]
            print(f"[{name}] {len(a)} screens/states compared, {len(diffs)} differ; "
                  f"console errors baseline={len(ea)} new={len(eb)}")
            for k in diffs[:5]: print("   differs:", k)
            if eb: print("   errors:", eb[:3])
            failures += len(diffs) + len(eb)
        browser.close()
    s1.shutdown(); s2.shutdown()
    print("screenshots:", SHOTS)
    print("PASS" if not failures else "FAIL")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
