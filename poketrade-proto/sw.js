// ==========================================================================
// PokéTrade Board v1.3.0 — Offline-First PWA Service Worker
// Cache-First App Shell + Stale-While-Revalidate Data/Libs + Sprite Auto-Cache
// Isolated per environment (prod vs proto) on same-origin GitHub Pages.
// ==========================================================================

const IS_PROTO = self.location.pathname.toLowerCase().includes('-proto');
const CACHE_PREFIX = IS_PROTO ? 'poketrade-proto' : 'poketrade-prod';
const SW_VERSION = 'v1.6.0-proto.4';
const APP_CACHE = `${CACHE_PREFIX}-app-${SW_VERSION}`;
const DATA_CACHE = `${CACHE_PREFIX}-data-${SW_VERSION}`;
const SPRITE_CACHE = 'poketrade-sprites-v1';
const RO_ASSET_CACHE = 'poketrade-ro-assets-v1';

const CORE_ASSETS = [
  './',
  './index.html',
  './setup.html',
  './manifest.webmanifest',
  './css/design.css?v=1.6.0-proto.4',
  './js/i18n.js',
  './js/pokedex.js',
  './js/qr.js',
  './js/media-sync.js',
  './js/catalog-sync.js',
  './js/store.js',
  './js/ui-board.js',
  './js/ui-help.js',
  './js/ui-cards.js',
  './js/ui-catalog.js',
  './js/ui-guest.js',
  './js/ui-host.js',
  './js/ui-requests.js',
  './js/ui-export.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './data/forms-artwork.json'
];

// Optional offline-bundled assets (populated by GitHub Actions; never fail install if missing)
const OPTIONAL_ASSETS = [
  './lib/qrcode.min.js',
  './lib/jsQR.min.js',
  './data/pokedex-bundle.json',
  './data/pokedex-th.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const appCache = await caches.open(APP_CACHE);
      await Promise.all(
        CORE_ASSETS.map(async (assetUrl) => {
          const res = await fetch(new Request(assetUrl, { cache: 'reload' }));
          if (!res || !res.ok) {
            throw new Error(`Failed to precache ${assetUrl}: ${res?.status || 'network'}`);
          }
          await appCache.put(assetUrl, res);
        })
      );

      const dataCache = await caches.open(DATA_CACHE);
      await Promise.allSettled(
        OPTIONAL_ASSETS.map(async (assetUrl) => {
          const res = await fetch(assetUrl, { cache: 'reload' });
          if (res && res.ok) {
            await dataCache.put(assetUrl, res.clone());
          }
        })
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (key === APP_CACHE || key === DATA_CACHE || key === SPRITE_CACHE || key === RO_ASSET_CACHE) return null;
          if (key.startsWith(`${CACHE_PREFIX}-app-`) || key.startsWith(`${CACHE_PREFIX}-data-`)) {
            return caches.delete(key);
          }
          return null;
        })
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // 1. PokeAPI sprites & official artwork: Cache-First persistent sprite cache (CORS-safe)
  if (
    url.origin === 'https://raw.githubusercontent.com' &&
    url.pathname.startsWith('/PokeAPI/sprites/')
  ) {
    event.respondWith(
      caches.open(SPRITE_CACHE).then(async (cache) => {
        const isCorsReq = request.mode === 'cors';
        const cached = await cache.match(request.url);
        // Never serve an opaque response to a CORS request (breaks Canvas print/export)
        if (cached && (!isCorsReq || cached.type !== 'opaque')) {
          return cached;
        }
        try {
          const corsRes = await fetch(request.url, { mode: 'cors', credentials: 'omit' });
          if (corsRes && corsRes.ok) {
            cache.put(request.url, corsRes.clone());
            return corsRes;
          }
        } catch {
          // Fall through to original request if CORS fetch fails
        }
        if (cached && !isCorsReq) return cached;
        try {
          const fallbackRes = await fetch(request);
          if (fallbackRes && fallbackRes.ok) {
            cache.put(request.url, fallbackRes.clone());
          }
          return fallbackRes;
        } catch {
          return cached && !isCorsReq
            ? cached
            : new Response('', { status: 504, statusText: 'Offline' });
        }
      })
    );
    return;
  }

  // 1.5. version.json: always Network-Only so PWA update checks get fresh release info
  if (url.origin === self.location.origin && url.pathname.endsWith('/version.json')) {
    event.respondWith(
      fetch(request, { cache: 'no-store' }).catch(
        () => new Response('', { status: 503, statusText: 'Offline' })
      )
    );
    return;
  }

  // 2. Same-origin app navigations (?mode=guest / ?mode=deal):
  //    Network-First with 2.5s timeout so QR scans get the latest app shell when online,
  //    while falling back seamlessly to cached index.html when offline or on flaky venue networks.
  if (url.origin === self.location.origin && request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const appCache = await caches.open(APP_CACHE);
        const cached =
          (await appCache.match('./index.html', { ignoreSearch: true })) ||
          (await appCache.match('./', { ignoreSearch: true }));

        try {
          const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = setTimeout(() => {
            try { ctrl?.abort(); } catch {}
          }, 2500);
          const netRes = await fetch(request, { cache: 'no-cache', signal: ctrl?.signal });
          clearTimeout(timer);
          if (netRes && netRes.ok) {
            appCache.put('./index.html', netRes.clone());
            return netRes;
          }
        } catch {
          // Offline or timed out -> serve cached shell
        }

        if (cached) return cached;
        return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
      })()
    );
    return;
  }

  // 3. Same-origin bundled libs & Pokédex JSON: Stale-While-Revalidate (picks up Actions updates)
  if (
    url.origin === self.location.origin &&
    (url.pathname.includes('/lib/') || url.pathname.includes('/data/'))
  ) {
    event.respondWith(
      caches.open(DATA_CACHE).then(async (cache) => {
        const cached = await cache.match(request, { ignoreSearch: true });
        const networkPromise = fetch(request)
          .then((res) => {
            if (res && res.ok) cache.put(request, res.clone());
            return res;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        const net = await networkPromise;
        return net || new Response('', { status: 404, statusText: 'Not Found' });
      })
    );
    return;
  }

  // 4. Same-origin core app shell assets: Cache-First with network fallback
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(APP_CACHE).then(async (cache) => {
        const cached =
          (await cache.match(request)) ||
          (await cache.match(request, { ignoreSearch: true }));
        if (cached) return cached;
        try {
          const res = await fetch(request);
          if (res && res.ok) cache.put(request, res.clone());
          return res;
        } catch {
          return new Response('', { status: 504, statusText: 'Offline' });
        }
      })
    );
  }
});
