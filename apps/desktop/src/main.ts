import { app, BrowserWindow, ipcMain, net, protocol, session, type IpcMainInvokeEvent } from 'electron';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { desktopScheme, desktopUrl, developmentUrl, isTrustedNavigation, resolveAsset } from './origin.js';
import { registerOutboxIpc } from './outbox-ipc.js';
import { SqliteOutbox } from './sqlite-outbox.js';
import { registerWindowsUpdates } from './windows-updates.js';

protocol.registerSchemesAsPrivileged([{
  scheme: desktopScheme,
  privileges: { standard: true, secure: true, supportFetchAPI: true, allowServiceWorkers: true, corsEnabled: true },
}]);

const development = app.isPackaged ? undefined : developmentUrl(process.env.POS_DESKTOP_DEV_URL);
const csp = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:", "connect-src 'self' https: http://localhost:* http://127.0.0.1:* http://[::1]:*",
  "base-uri 'self'", "frame-ancestors 'none'", "object-src 'none'",
].join('; ');
let window: BrowserWindow | undefined;
let checkout: SqliteOutbox | undefined;

function trustedSender(event: IpcMainInvokeEvent) {
  const contents = window?.webContents;
  const frame = event.senderFrame;
  return !!contents && !!frame && frame === contents.mainFrame && event.sender === contents && isTrustedNavigation(frame.url, development);
}

function checkoutDatabase() {
  if (!checkout) {
    const directory = join(app.getPath('userData'), 'checkout');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    checkout = new SqliteOutbox(join(directory, 'outbox.sqlite'));
  }
  return checkout;
}

function createWindow() {
  const created = new BrowserWindow({
    width: 1360, height: 900, minWidth: 390, show: false, autoHideMenuBar: true,
    webPreferences: {
      preload: join(app.getAppPath(), 'dist', 'preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  window = created;
  created.once('ready-to-show', () => created.show());
  created.on('closed', () => { if (window === created) window = undefined; });
  const contents = created.webContents;
  contents.on('will-navigate', (event) => { if (!isTrustedNavigation(event.url, development)) event.preventDefault(); });
  contents.on('will-redirect', (event) => { if (!isTrustedNavigation(event.url, development)) event.preventDefault(); });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  return created.loadURL(development?.href ?? desktopUrl);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('activate', () => { if (!window) void createWindow().catch(() => app.quit()); });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => checkout?.close());
  void app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    const webRoot = join(app.getAppPath(), 'dist', 'web');
    protocol.handle(desktopScheme, async (request) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
      const path = resolveAsset(webRoot, request.url);
      if (!path) return new Response(null, { status: 404 });
      try {
        const response = await net.fetch(pathToFileURL(path).href, { method: request.method });
        const headers = new Headers(response.headers);
        headers.set('Content-Security-Policy', csp);
        headers.set('X-Content-Type-Options', 'nosniff');
        return new Response(response.body, { status: response.status, headers });
      } catch {
        return new Response(null, { status: 404 });
      }
    });
    registerOutboxIpc(checkoutDatabase, trustedSender);
    registerWindowsUpdates(trustedSender);
    ipcMain.handle('pos:print-document', (event) => {
      if (!trustedSender(event)) {
        throw new Error('Printing is available from the POS Pro window.');
      }
      return new Promise<{ ok: boolean; error?: string }>((resolve) => {
        event.sender.print({ printBackground: true }, (ok, reason) => {
          resolve(ok || reason.toLowerCase().includes('cancel') ? { ok } : { ok, error: reason || 'The printer could not complete the job.' });
        });
      });
    });
    await createWindow();
  }).catch((error: unknown) => { console.error(error); app.exit(1); });
}
