// Vercel serverless entry for the NestJS API. The API has no websockets,
// cron jobs or long-running work, so it runs as a function for the pilot;
// the same build also runs as a long-lived server via src/main.ts (Docker).
// The compiled output is imported so decorator metadata from tsc is used.
import { createApp } from '../dist/app.js';

let serverPromise;

async function getServer() {
  if (!serverPromise) {
    serverPromise = (async () => {
      const app = await createApp();
      await app.init();
      return app.getHttpAdapter().getInstance();
    })();
  }
  return serverPromise;
}

export default async function handler(request, response) {
  const server = await getServer();
  server(request, response);
}
