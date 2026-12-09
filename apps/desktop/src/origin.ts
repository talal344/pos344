import { join } from 'node:path';

export const desktopScheme = 'pos-pro';
export const desktopUrl = 'pos-pro://app/';
const desktopAssets = new Set(['/index.html', '/sw.js', '/manifest.webmanifest', '/icon.svg']);
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isDesktopUrl(url: URL) {
  return url.protocol === `${desktopScheme}:` && url.host === 'app' && !url.username && !url.password;
}

export function resolveAsset(root: string, location: string) {
  const url = new URL(location);
  if (!isDesktopUrl(url)) return undefined;
  const path = url.pathname;
  if (desktopAssets.has(path) || /^\/assets\/[\w.-]+$/.test(path)) return join(root, path.slice(1));
  if (path === '/') return join(root, 'index.html');
  return undefined;
}

export function developmentUrl(value: string | undefined) {
  if (!value) return undefined;
  const url = new URL(value);
  if (url.protocol !== 'http:' || !loopback.has(url.hostname) || url.username || url.password) {
    throw new Error('The desktop development URL must be a loopback HTTP address.');
  }
  return url;
}

export function isTrustedNavigation(location: string, dev?: URL) {
  try {
    const url = new URL(location);
    return dev ? url.origin === dev.origin && !url.username && !url.password : isDesktopUrl(url);
  } catch {
    return false;
  }
}
