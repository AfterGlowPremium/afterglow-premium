// Cross-device grid for Afterglow. Serves the app checkout statically and runs the same
// scenario (tests/xdev/specs/afterglow.spec.ts) in every project below.
//
// Env knobs (all optional):
//   XDEV_APP_DIR           folder to serve (default: repo root, i.e. ../..)
//   XDEV_PORT              static server port (default 4173)
//   XDEV_BASE_URL          skip the built-in server and test this URL instead
//   XDEV_SKY_TIMEOUT_MS    how long "reading sky" may stay up (default 60000)
//   XDEV_CHROME_PATH       use a local Chrome/Chromium binary instead of Playwright's (local debugging)
//   XDEV_LABEL             label printed in summaries (e.g. the ref under test)
//   XDEV_PROJECTS          not read here; use `--project=<name>` on the CLI
import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';

const PORT = Number(process.env.XDEV_PORT || 4173);
const APP_DIR = path.resolve(process.env.XDEV_APP_DIR || path.join(__dirname, '..', '..'));
const BASE_URL = process.env.XDEV_BASE_URL || `http://127.0.0.1:${PORT}`;
const CHROME = process.env.XDEV_CHROME_PATH;

// CI runners have no GPU: force SwiftShader so WebGL exists at all (slow, but that is the point
// of the generous timeouts). Harmless where a real GPU exists.
const chromiumLaunch = {
  ...(CHROME ? { executablePath: CHROME } : {}),
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-dev-shm-usage',
    ...(process.env.XDEV_CHROMIUM_ARGS ? process.env.XDEV_CHROMIUM_ARGS.split(' ') : [])],   // e.g. XDEV_CHROMIUM_ARGS="--disable-gpu" for local debugging
};

export default defineConfig({
  testDir: './specs',
  outputDir: './test-results',
  // One long scenario per project (page is loaded once, then each check is recorded separately).
  timeout: 12 * 60 * 1000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: Number(process.env.XDEV_WORKERS || 1),
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['json', { outputFile: 'results/playwright-report.json' }]],
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
    // Pin the clock-independent bits: no geolocation prompts, English UI.
    locale: 'en-US',
    timezoneId: 'America/New_York',
  },
  webServer: process.env.XDEV_BASE_URL ? undefined : {
    command: `python3 -m http.server ${PORT} --bind 127.0.0.1 --directory "${APP_DIR}"`,
    url: `${BASE_URL}/index.html`,
    reuseExistingServer: !process.env.CI,
    stdout: 'ignore',
    stderr: 'pipe',
    timeout: 30_000,
  },
  projects: [
    // ---- Desktop -------------------------------------------------------------------------
    { name: 'desktop-chrome', use: { ...devices['Desktop Chrome'], launchOptions: chromiumLaunch } },
    // ---- Android (Pixel 7 emulation on Chromium: touch + mobile viewport/UA; NOT a real device)
    { name: 'android-chrome-pixel7', use: { ...devices['Pixel 7'], launchOptions: chromiumLaunch } },
    // ---- iOS Safari engine (Playwright WebKit with iOS device emulation; NOT real iOS) ----
    { name: 'iphone-15-pro', use: { ...devices['iPhone 15 Pro'] } },
    { name: 'iphone-se', use: { ...devices['iPhone SE'] } },   // older/smaller iPhone
    { name: 'ipad', use: { ...devices['iPad (gen 11)'] } },

    // ---- Real devices via BrowserStack (DISABLED: needs a paid account; nothing is signed up) ----
    // To enable: add repo secrets BROWSERSTACK_USERNAME and BROWSERSTACK_ACCESS_KEY, uncomment
    // the project(s) below, and add the project name(s) to the matrix in
    // .github/workflows/cross-device.yml. BrowserStack runs Playwright through its CDP endpoint
    // (Chromium family) or its own Playwright-compatible browser builds; see
    // https://www.browserstack.com/docs/automate/playwright. Real iOS Safari (e.g. iOS 27.2.1)
    // is only reachable through their Appium/"real device" products, not Playwright WebKit.
    //
    // {
    //   name: 'bs-ios-27-safari',
    //   use: {
    //     // Chromium-family/desktop example (Playwright connects over BrowserStack's CDP URL):
    //     connectOptions: {
    //       wsEndpoint: `wss://cdp.browserstack.com/playwright?caps=${encodeURIComponent(JSON.stringify({
    //         browser: 'chrome', os: 'android', os_version: '14.0', device: 'Google Pixel 8',
    //         real_mobile: 'true', 'browserstack.username': process.env.BROWSERSTACK_USERNAME,
    //         'browserstack.accessKey': process.env.BROWSERSTACK_ACCESS_KEY,
    //         project: 'afterglow', build: process.env.GITHUB_SHA, name: 'afterglow-xdev',
    //       }))}`,
    //     },
    //     // The built-in static server is NOT reachable from BrowserStack; set XDEV_BASE_URL to a
    //     // public URL (e.g. a raw.githack.com/<branch> URL or a BrowserStack Local tunnel).
    //   },
    // },
  ],
});
