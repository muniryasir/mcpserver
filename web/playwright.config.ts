import { defineConfig, devices } from '@playwright/test';

const port = 3199;

/** Build the back end and the app first. Set CHROME to use a browser that is already installed. */
export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    timezoneId: 'Asia/Karachi', // Away from UTC, so that mixed-up time zones show.
    baseURL: `http://127.0.0.1:${port}`,
    launchOptions: { executablePath: process.env['CHROME'] },
  },
  webServer: {
    command: 'node e2e/start.mjs',
    url: `http://127.0.0.1:${port}/sign-in`,
    env: {
      PORT: String(port),
      ANTHROPIC_API_KEY: '', // Always demo mode: the tests never cost anything.
      DATABASE_URL: process.env['TEST_DATABASE_URL'] ?? 'postgres://countersign:countersign@localhost:5432/countersign_test',
    },
  },
});
