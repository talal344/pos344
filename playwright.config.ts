import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

if (existsSync('.env')) process.loadEnvFile('.env');

export default defineConfig({
  testDir: './tests/e2e',
  use: {
    baseURL: 'http://localhost:5173',
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  reporter: [['list'], ['html', { open: 'never' }]],
  webServer: [
    {
      command: 'pnpm --filter @pos-pro/api build && pnpm --filter @pos-pro/api start',
      url: 'http://localhost:3000/api/health',
      reuseExistingServer: false,
      timeout: 90_000,
    },
    {
      command: 'pnpm --filter @pos-pro/web build && pnpm --filter @pos-pro/web preview',
      url: 'http://localhost:5173',
      reuseExistingServer: false,
      timeout: 90_000,
    },
  ],
});
