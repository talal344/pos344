import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

if (existsSync('.env')) process.loadEnvFile('.env');

const webPort = Number(process.env.POS_E2E_WEB_PORT || 5173);
const apiPort = Number(process.env.POS_E2E_API_PORT || 3000);
const webUrl = `http://localhost:${webPort}`;
const apiUrl = `http://localhost:${apiPort}/api`;

export default defineConfig({
  testDir: './tests/e2e',
  use: {
    baseURL: webUrl,
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  reporter: [['list'], ['html', { open: 'never' }]],
  webServer: [
    {
      command: 'pnpm --filter @pos-pro/api build && pnpm --filter @pos-pro/api start',
      url: `${apiUrl}/health`,
      env: { PORT: String(apiPort), WEB_ORIGIN: webUrl },
      reuseExistingServer: false,
      timeout: 90_000,
    },
    {
      command: `pnpm --filter @pos-pro/web build && pnpm --filter @pos-pro/web exec vite preview --host 127.0.0.1 --port ${webPort} --strictPort`,
      url: webUrl,
      env: { VITE_API_URL: apiUrl },
      reuseExistingServer: false,
      timeout: 90_000,
    },
  ],
});
