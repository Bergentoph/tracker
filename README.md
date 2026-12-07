# Daily Flowsheet

Personal weight, intake, steps and workout tracker, live at track.drjoeberg.com.
A static site: no build step, no runtime dependencies, no server. All data stays in
the browser's localStorage on the device (key `dailyCheckin.v1`) and leaves only
through user-initiated export.

## Files

| Path | What it is |
|---|---|
| `index.html` | Markup and styles |
| `app.js` | Screens, rendering, buttons |
| `lib/calc.js` | Pure calculations (trends, maintenance estimate, diet plan, projection, exercise) |
| `lib/store.js` | Reading, restoring and saving data |
| `lib/report.js` | Weekly summaries, AI Markdown review, CSV/JSON exports |
| `tests/` | Automated tests (not deployed) |

## Deploy (Cloudflare Pages, direct upload)

Upload a folder containing **only** `index.html`, `app.js` and `lib/`.
Upload as a *preview* first and check it; then upload the same folder to production.
Bump the `?v=` on the three `<script>` tags in `index.html` with every release so
phones don't mix old and new files.

## Tests

    npm test               # calculations + import/restore (Node 18+)
    npm run test:ui        # unchanged screens vs v1-live-baseline, plus phone-size smoke test (Playwright + Chrome)

To include real backups, keep them **outside** the repo and run
`FLOWSHEET_BACKUPS=/path/to/folder npm test`.
