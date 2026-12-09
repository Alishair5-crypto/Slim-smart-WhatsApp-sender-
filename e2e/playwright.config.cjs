const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
  testDir: '.',
  testMatch: 'staging.spec.cjs',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { outputFolder: '../artifacts/playwright-report', open: 'never' }]],
  outputDir: '../artifacts/test-results',
  use: {
    baseURL: process.env.BASE_URL,
    browserName: 'chromium',
    headless: true,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { 'x-vercel-protection-bypass': process.env.VERCEL_BYPASS_TOKEN || '' },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure'
  }
});
