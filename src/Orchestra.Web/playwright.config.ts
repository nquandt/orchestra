import { defineConfig, devices } from '@playwright/test'

/**
 * Browser-level cover for the session view, against the local compose stack.
 *
 * These exist because four real bugs in the file explorer were invisible to unit tests AND to a
 * 25-assertion API-level end-to-end script, and showed up only on a real page: a multi-file patch
 * threw and took the whole page down, a fresh options object per render froze the tab, a beta tree
 * component rendered zero rows, and a pending read rendered a blank pane. Every one of those is a
 * rendering fact, so only a browser can see it.
 *
 * Setup:
 *   ./dev.sh                                  # compose stack, API on :5013
 *   cd src/Orchestra.Web && bun run e2e
 *
 * The dev server is started for you (`webServer` below) and proxies /api to the compose API, so
 * this runs against your working tree — no image build.
 */
// A dedicated port, not Vite's 5173: that default belongs to whichever project started first.
const PORT = process.env.E2E_PORT || '5199'

export default defineConfig({
  testDir: './e2e',
  // Session provisioning is a real Docker sandbox; the fixture waits on it.
  timeout: 180_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  // One worker: the tests provision sandboxes, and the point is a truthful signal, not throughput.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL || `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `bun run dev --port ${PORT} --strictPort`,
        url: `http://localhost:${PORT}`,
        // Never reuse: 5173 is the default for every Vite project on the machine, and a stray one
        // silently served a completely different app to this suite. --strictPort makes a clash
        // fail loudly instead of quietly moving to the next free port.
        reuseExistingServer: false,
        timeout: 120_000,
      },
})
