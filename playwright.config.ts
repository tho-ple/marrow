import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'test/e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  // A test that passes on its second try is reported as flaky instead of stopping a push or release.
  retries: 1,
  reporter: [['list']],
});
