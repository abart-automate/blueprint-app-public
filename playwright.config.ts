import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests (Phase 1 of the testing plan). Runs against the real
 * production build (`vite build` + `vite preview`) on localhost only.
 *
 * Data privacy:
 *  - Every test gets a fresh browser context, so a fresh, empty IndexedDB.
 *    Tests never open a real user profile or real plant data — all records
 *    come from the synthetic fixtures in e2e/fixtures/.
 *  - The preview server binds to 127.0.0.1 only (not the LAN).
 *  - Traces/screenshots are kept only for failed tests, written under
 *    test-results/ and playwright-report/ — both gitignored. Video is off.
 *  - The HTML report never auto-opens or uploads anywhere.
 */
const PORT = 4173;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],

  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // Service workers cache the app shell and would make tests depend on a
    // previous run's cache. Blocked by default; the boot smoke test and the
    // offline/PWA-update specs (Phase 3) opt back in with
    // test.use({ serviceWorkers: 'allow' }). Note: while blocked, index.html's
    // registration script throws on a stub registration — specs that assert
    // "no page errors" must allow service workers.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },

  // The app's three responsive tiers (see getLayoutMode in js/utils.ts).
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 } } },
    { name: 'tablet',  use: { ...devices['Desktop Chrome'], viewport: { width: 900,  height: 1100 } } },
    { name: 'mobile',  use: { ...devices['Pixel 7'] } },
  ],

  webServer: {
    command: `npm run build && npm run preview -- --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    // GITHUB_ACTIONS switches vite's base path to the Pages subpath
    // (vite.config.mjs); tests always serve from '/'.
    env: { GITHUB_ACTIONS: '' },
  },
});
