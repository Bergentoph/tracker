# Daily Flowsheet

Personal health, weight and fitness tracker, live at track.drjoeberg.com.
A static site: no build step, no runtime dependencies, no server, no analytics in the app.
All data stays in the browser's localStorage on the device (key `dailyCheckin.v1`, schema v2 inside)
and leaves only through exports the user starts.

## Screens

| Tab | What it does |
|---|---|
| Check in | Weight, calories, steps, protein; optional macros, recovery, notes; workouts with optional details; today's calorie number against the diet plan |
| Dashboard | Weight trend, diet phase, intake vs plan, protein, training, fitness, maintenance estimate, timeline charts |
| Review | Weekly summary vs last week and 4-week average; **Copy Weekly Review for AI** (Markdown) |
| Plan | Diet-phase calendar (deficit / maintenance / custom / untracked), schedule blocks and repeating cycle, illustrative weight projection |
| Workouts | Weekly training plan and status, sessions and minutes by week, categories, workout-name corrections |
| Fitness | Cardio measurements, relative and absolute VO₂, running and endurance progression, fitness benchmarks |
| Weight / Intake / Steps | Detailed trends and averages |
| Data | Goals and settings, marked periods, backup/restore, exports |

## Files

| Path | What it is |
|---|---|
| `index.html` | Markup and styles |
| `app.js` | Screens, rendering, buttons |
| `lib/calc.js` | Pure calculations (trends, maintenance estimate, diet plan, projection, exercise, VO₂, endurance) |
| `lib/store.js` | Reading, upgrading, restoring and saving data |
| `lib/report.js` | Weekly summaries, AI Markdown review, CSV/JSON exports |
| `tests/` | Automated tests (not deployed) |

## Data safety

- Same storage key since v1, so an older version still finds the data.
- First launch of v2 copies the untouched v1 data to `dailyCheckin.v1.pre-v2`; "Erase all" first copies to `dailyCheckin.v1.before-erase`.
- Saving a day keeps any field the form doesn't show; restore merges, never deletes.
- Real backups are personal health data and must never be committed here (see `.gitignore`).

## Deploy (Cloudflare Pages, direct upload)

Upload a folder containing **only** `index.html`, `app.js` and `lib/`. Take a backup on the phone first.
To try a build without deploying, open `index.html` from that folder in Chrome and restore a backup there.
Bump the `?v=` on the `<script>` tags in `index.html` with every release so phones don't mix old and new files.
Cloudflare keeps earlier deployments; roll back from the project's Deployments list if needed.

## Tests

    npm test               # calculations, storage, reports (Node 18+)
    npm run test:ui        # phone-size browser smoke test (Playwright + Chrome)

To include real backups, keep them **outside** the repo and run
`FLOWSHEET_BACKUPS=/path/to/folder npm test` (and the same for `test:ui`).
