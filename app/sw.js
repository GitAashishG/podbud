import { AUDIO_CACHE, respondToAudio } from '/app/offline.mjs';

// Bump this name whenever the app shell changes. A new worker waits until old
// clients close; activation removes only old shells, never deliberate downloads.
const SHELL_CACHE = 'podbud-shell-v8';
const SHELL_PATHS = [
  '/', '/app/index.html', '/app/player.mjs', '/app/layouts.mjs',
  '/app/icons.mjs', '/app/style.css', '/app/handheld.css', '/app/swipe.mjs', '/app/offline.mjs',
  '/designs/edition.html', '/designs/receiver.html', '/designs/index.html', '/designs/sleeve.html',
  '/assets/prototype.css', '/assets/prototype.js',
  '/assets/cars.svg', '/assets/morning.svg', '/assets/field.svg', '/assets/long.svg',
  '/app/icon.svg', '/app/icons/icon-192.png', '/app/icons/icon-512.png', '/app/icons/apple.png',
  '/manifest.webmanifest'
];
const SHELL = new Set(SHELL_PATHS);

self.addEventListener('install', event => {
  // addAll is atomic: one missing file prevents publishing an incomplete shell.
  // No skipWaiting: an already-open page keeps one coherent shell version.
  event.waitUntil(caches.open(SHELL_CACHE).then(cache => cache.addAll(
    SHELL_PATHS.map(path => new Request(path, { cache: 'reload', credentials: 'same-origin' }))
  )));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith('podbud-shell-') && name !== SHELL_CACHE).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'CLAIM_CLIENTS') event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/offline-audio/')) {
    event.respondWith(caches.open(AUDIO_CACHE).then(cache => respondToAudio(request, cache)));
    return;
  }
  // An explicit allow-list excludes every API route, mutation, and publisher
  // request. Query strings do not create unbounded shell-cache variants.
  if (request.method !== 'GET' || !SHELL.has(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const cached = await cache.match(url.origin + url.pathname);
    return cached || fetch(request);
  })());
});
