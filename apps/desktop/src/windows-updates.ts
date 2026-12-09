import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import electronUpdater from 'electron-updater';
import { z } from 'zod';

const run = promisify(execFile);
const releaseSchema = z.object({
  publisher: z.string().min(1),
  url: z.url().refine((value) => {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
  }),
});

function packagedRelease() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    return releaseSchema.parse(JSON.parse(readFileSync(join(app.getAppPath(), 'dist', 'windows-update.json'), 'utf8')));
  } catch {
    return undefined;
  }
}

async function requireSignature(path: string, publisher: string) {
  // Pass the path as data, keeping the PowerShell command independent of the feed and local filename.
  const script = "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " +
    '$signature = Get-AuthenticodeSignature -LiteralPath $env:POS_PRO_UPDATE_FILE; ' +
    'if ($signature.Status -ne 0) { exit 1 }; [Console]::Out.Write($signature.SignerCertificate.Subject)';
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await run(powershell, [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64'),
  ], { env: { ...process.env, POS_PRO_UPDATE_FILE: path }, timeout: 25_000, windowsHide: true, encoding: 'buffer' });
  if (stdout.toString('utf8') !== publisher) throw new Error('The installer publisher did not match this release.');
}

export function registerWindowsUpdates(trustedSender: (event: IpcMainInvokeEvent) => boolean) {
  const release = packagedRelease();
  const updater = release && new electronUpdater.NsisUpdater({ provider: 'generic', url: release.url });
  let available: string | undefined;
  let installer: string | undefined;
  let busy = false;
  if (updater && release) {
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowDowngrade = false;
    updater.disableWebInstaller = true;
    updater.on('error', (error) => console.error('Windows update:', error.message));
    updater.verifyUpdateCodeSignature = async (_publishers, path) => {
      await requireSignature(path, release.publisher);
      return null;
    };
  }

  ipcMain.handle('pos:update:configuration', (event) => {
    if (!trustedSender(event)) throw new Error('Updates are available from the POS Pro window.');
    return updater ? { version: app.getVersion() } : null;
  });
  ipcMain.handle('pos:update:perform', async (event, action: unknown) => {
    if (!trustedSender(event) || !updater || !release) throw new Error('Updates are unavailable in this build.');
    if (busy) throw new Error('An update operation is already running.');
    busy = true;
    try {
      if (action === 'check') {
        const result = await updater.checkForUpdates();
        available = result?.isUpdateAvailable ? result.updateInfo.version : undefined;
        installer = undefined;
        return available ? { kind: 'available', version: available } : { kind: 'current' };
      }
      if (action === 'download' && available) {
        const [path] = await updater.downloadUpdate();
        if (!path) throw new Error('The update download did not contain an installer.');
        await requireSignature(path, release.publisher);
        installer = path;
        return { kind: 'ready', version: available };
      }
      if (action === 'install' && installer && available) {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!window) throw new Error('The POS Pro window has closed.');
        window.setEnabled(false);
        try {
          await requireSignature(installer, release.publisher);
          if (!updater.install(false, true)) throw new Error('Windows could not start the update installer.');
          setImmediate(() => app.quit());
          return { kind: 'restarting', version: available };
        } catch (error) {
          if (!window.isDestroyed()) window.setEnabled(true);
          throw error;
        }
      }
      throw new Error('Check for an update before downloading and installing it.');
    } finally {
      busy = false;
    }
  });
}
