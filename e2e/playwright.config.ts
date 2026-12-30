import { defineConfig, devices } from '@playwright/test';
import { env } from './utils/env';

/**
 * Projects split by file suffix: *.api.spec.ts, *.ui.spec.ts, *.e2e.spec.ts.
 * Reports: list (console), HTML, JSON and JUnit, plus the traceability report by sheet Test ID.
 */
export default defineConfig({
  testDir: './tests',
  globalSetup: require.resolve('./global-setup'),
  fullyParallel: false,
  workers: process.env.CI ? 2 : 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  outputDir: 'test-results',
  reporter: [
    ['list'],
    ['html', { outputFolder: 'reports/html', open: 'never' }],
    ['json', { outputFile: 'reports/results.json' }],
    ['junit', { outputFile: 'reports/junit.xml' }],
    ['./reporters/traceability-reporter.ts', { outputDir: 'reports' }],
  ],
  use: {
    baseURL: env.baseUrl,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Video needs Playwright's ffmpeg (npx playwright install ffmpeg); opt in with PW_VIDEO=on
    video: process.env.PW_VIDEO === 'on' ? 'retain-on-failure' : 'off',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: [
    { name: 'api', testMatch: /.*\.api\.spec\.ts/ },
    { name: 'ui', testMatch: /.*\.ui\.spec\.ts/, use: { ...devices['Desktop Chrome'], channel: env.browserChannel } },
    { name: 'e2e', testMatch: /.*\.e2e\.spec\.ts/, use: { ...devices['Desktop Chrome'], channel: env.browserChannel } },
  ],
});
