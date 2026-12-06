/* global CACHE, FILES */
const scope = new URL(self.registration.scope);
const shellFiles = new Set(FILES.map((file) => new URL(file, scope).href));
const index = new URL('index.html', scope).href;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(
    [...shellFiles].map((url) => new Request(url, { cache: 'reload' })),
  )));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith('pos-pro-shell-') && key !== CACHE)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const path = url.pathname.slice(scope.pathname.length);
  if (path === 'api' || path.startsWith('api/') ||
      path === 'auth' || path.startsWith('auth/')) return;

  if (request.mode === 'navigate' && !path.split('/').at(-1)?.includes('.')) {
    event.respondWith(caches.open(CACHE).then(async (cache) =>
      (await cache.match(index)) ?? fetch(request)));
  } else if (shellFiles.has(url.href)) {
    // These exact URLs are public build assets. Their bytes are identical for module and plain requests.
    event.respondWith(caches.open(CACHE).then(async (cache) =>
      (await cache.match(url.href, { ignoreVary: true })) ?? fetch(request)));
  }
});
