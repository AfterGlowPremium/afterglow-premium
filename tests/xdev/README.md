# Afterglow cross-device tests

Playwright suite + GitHub Actions workflow (`.github/workflows/cross-device.yml`) that loads
`/index.html?spot=oldpoint&mode=sunset` (Fort Monroe – Old Point Comfort) in a grid of browser/device
emulations and checks the app. The app is served statically (`python3 -m http.server`).

## Grid

| Project | Engine | What it emulates |
|---|---|---|
| `desktop-chrome` | Chromium | Desktop Chrome 1280×720, mouse |
| `android-chrome-pixel7` | Chromium | Pixel 7 viewport/UA, `hasTouch`, real CDP touch events |
| `iphone-15-pro` | WebKit | iPhone 15 Pro viewport/UA/touch (Safari engine, **not** real iOS) |
| `iphone-se` | WebKit | iPhone SE (older/smaller phone) |
| `ipad` | WebKit | iPad (gen 11) |

**What this cannot cover:** real iOS versions or devices (e.g. iOS 27.2.1, iOS 26 Safari) and real Android hardware.
Playwright's WebKit is a Linux build of the engine, not iOS Safari; iOS-version-specific WebKit/canvas/touch bugs
(like an iOS update regression) will not necessarily reproduce. Real devices need a paid device farm
(BrowserStack App/Automate or Sauce Labs). `playwright.config.ts` has a commented BrowserStack project and
the secret names to use: `BROWSERSTACK_USERNAME`, `BROWSERSTACK_ACCESS_KEY`. Nothing is signed up.

## Checks (per project)

| id | check | passes when |
|---|---|---|
| `1-sky` | 3D scene renders | within `XDEV_SKY_TIMEOUT_MS` (60 s) no "Reading the sky" text remains, `#pv` scene canvas is laid out, and a screenshot of it is not blank/flat/white |
| `2a-map-tap` | map tap | the tap point is not covered by another element (`elementFromPoint` is inside `#map`) and pointer/touch events reach the map |
| `2b-map-pan` | map pan | map centre (`__agMap.getCenter()`) changes after a drag |
| `2c-map-pinch` | map pinch-zoom | zoom level changes |
| `3-location` | spot selection | tapping another spot row sets `__agSpot`, opens the detail sheet, shows a 0–100 score, and the address bar gets `spot=<id>` |
| `4-waves` | waves | pixels in the lower (water) part of the scene change across 4 frames over ~4.5 s |
| `5-console` | console | no `pageerror`, no WebGL context loss, no first-party HTTP 4xx/5xx other than the optional files below |
| `6-long-tasks` | stalls | records main-thread stalls ≥ 200 ms (Long Tasks API where present, timer-gap heartbeat everywhere, since WebKit lacks the API). ⚠️ if any, ❌ if one is ≥ `XDEV_FREEZE_MS` (10 s) or a frame never answers |

The page is loaded **once** per project (it takes a long time on CI's software GPU); every check is recorded
separately so one failure doesn't mask the rest. If the page's main thread stops answering, each page call
is raced against a deadline so you get "page unresponsive: …" for that check rather than a job timeout; later checks
then probe liveness for `XDEV_LIVENESS_MS` (120 s) and fail fast if it is still frozen.

### How touch is simulated

* **Chromium + touch (Pixel 7):** CDP `Input.dispatchTouchEvent`: a real touch pipeline for tap, pan and a two-finger pinch.
* **Chromium desktop:** mouse click, mouse drag, and Ctrl+wheel (what a trackpad pinch generates).
* **WebKit (iPhone/iPad):** tap uses Playwright's native `touchscreen.tap()`. Playwright has **no native
  drag or multi-touch on WebKit**, so pan and pinch are `TouchEvent`s (constructed with real `Touch` objects, a
  moving finger or two) dispatched in-page onto the element under the finger. That exercises the app's/Leaflet's
  touch handlers and hit-testing, but not iOS's own gesture recogniser or compositor. Treat WebKit pan/pinch
  results as "the app's handlers work", not "iOS touch works".

### Ignored console noise (still listed in the report)

Third-party/optional failures are recorded, counted and shown under "Ignored console noise", never silently dropped:
HTTP 429/403/5xx and `net::ERR_*` from tile servers (Esri, Iowa Mesonet), Open-Meteo, NOAA/NWS and other third-party hosts
(full list in `specs/helpers.ts`); CORS rejections when served from 127.0.0.1; 404s for the optional first-party files
`calib.json`, `buoys.json`, `marine-history.json`, `feedback-history.json` and `/api/health`; geolocation / autoplay / AudioContext
gesture warnings. A 4xx/5xx on any *other* first-party URL (a missing script, image or data file) is critical.

## Running

CI (automatic): every push to any branch that contains the workflow (data-only commits and `*.md` are skipped).

CI (any branch, tests from the branch you dispatch on):

```sh
gh workflow run cross-device.yml --ref ci/cross-device -f ref=main
gh workflow run cross-device.yml --ref ci/cross-device -f ref=rollback/last-good -f projects=desktop-chrome,iphone-15-pro
gh run watch
```

Each environment is its own matrix job. A final `summary` job builds the environment × check table in the
run summary and fails the run if anything failed. Screenshots (`results/shots`), traces (`test-results/**/trace.zip`,
open with `npx playwright show-trace`), per-project JSON, console and long-task logs are uploaded as `xdev-<project>` artifacts.

Locally:

```sh
cd tests/xdev
npm ci
npx playwright install chromium webkit
npx playwright test --project=android-chrome-pixel7        # serves ../.. on :4173
XDEV_APP_DIR=/path/to/other/checkout npx playwright test   # test a different checkout
XDEV_BASE_URL=https://example.test npx playwright test     # test a deployed URL (no local server)
node summarize.mjs results                                 # markdown table
```

Environment knobs: `XDEV_APP_DIR`, `XDEV_PORT`, `XDEV_BASE_URL`, `XDEV_SKY_TIMEOUT_MS`, `XDEV_FREEZE_MS`,
`XDEV_CALL_TIMEOUT_MS`, `XDEV_LIVENESS_MS`, `XDEV_CHROME_PATH`, `XDEV_CHROMIUM_ARGS`, `XDEV_LABEL`, `XDEV_WORKERS`.

## Posting failures into a chat

A workflow can't message a chat by itself (and this one deliberately has no tokens or webhooks). To get failures
posted, add a GitHub-event-triggered routine/bot (on `workflow_run` completed for `cross-device`, or a failed check) that reads
the `xdev-summary` artifact (`summary.md` / `summary.json`) and posts it, or add a Slack/Teams webhook step with your own secret.

## Known limits / notes

* The app calls live third-party services (Open-Meteo, tile servers). From shared CI IPs they sometimes rate-limit
  (429). If the app shows "Forecast unavailable", check 1 says so explicitly rather than blaming rendering.
* Software GL is slow: a healthy build still takes tens of seconds to boot on CI; 60 s is generous but bounded. Re-run once before trusting a timeout that sits right at the limit.
