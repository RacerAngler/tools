// ==========================================================================
// PokéTrade Board v1.3.0 — Offline-First PWA Service Worker
// Cache-First App Shell + Stale-While-Revalidate Data/Libs + Sprite Auto-Cache
// Isolated per environment (prod vs proto) on same-origin GitHub Pages.
// ==========================================================================

const IS_PROTO = self.location.pathname.toLowerCase().includes('-proto');
const CACHE_PREFIX = IS_PROTO ? 'poketrade-proto' : 'poketrade-prod';
const SW_VERSION = 'v1.9.3-proto.24';
const APP_CACHE = `${CACHE_PREFIX}-app-${SW_VERSION}`;
const DATA_CACHE = `${CACHE_PREFIX}-data-${SW_VERSION}`;
const SPRITE_CACHE = 'poketrade-sprites-v1';
const RO_ASSET_CACHE = 'poketrade-ro-assets-v1';
const SILHOUETTE_CACHE = 'poketrade-silhouettes-v1';

const CORE_ASSETS = [
  './',
  './manifest.webmanifest',
  './css/design.css?v=1.9.3-proto.24',
  './js/i18n.js',
  './js/pokedex.js',
  './js/qr.js',
  './js/media-sync.js',
  './js/server-sync.js',
  './js/display-images.js',
  './js/catalog-sync.js',
  './js/store.js',
  './js/ui-board.js',
  './js/ui-help.js',
  './js/ui-cards.js',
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

// SPA fallbacks (e.g. Cloudflare Pages) return index.html with 200 for missing
// files; never precache HTML under a non-HTML asset URL.
function isHtmlContaminated(assetUrl, res) {
  const path = String(assetUrl).split('?')[0];
  if (path === './' || path.endsWith('.html')) return false;
  const type = (res.headers.get('content-type') || '').toLowerCase();
  return type.includes('text/html');
}

// Strip Response.redirected flag so Safari/WebKit never throws
// "Response served by service worker has redirections" on Cloudflare Pages Clean URLs.
async function cleanRedirectedResponse(res) {
  if (!res || !res.redirected) return res;
  const body = await res.arrayBuffer();
  const headers = new Headers(res.headers);
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      // First-time install (no active SW yet): reuse fresh browser HTTP cache from the current page load
      // to eliminate ~400KB double transfer for new QR guests. Updates keep 'reload' for strict version sync.
      const isFirstInstall = !self.registration?.active;
      const precacheMode = isFirstInstall ? 'default' : 'reload';

      const appCache = await caches.open(APP_CACHE);
      await Promise.all(
        CORE_ASSETS.map(async (assetUrl) => {
          const rawRes = await fetch(new Request(assetUrl, { cache: precacheMode, redirect: 'follow' }));
          if (!rawRes || !rawRes.ok || isHtmlContaminated(assetUrl, rawRes)) {
            throw new Error(`Failed to precache ${assetUrl}: ${rawRes?.status || 'network'}`);
          }
          const cleanRes = await cleanRedirectedResponse(rawRes);
          await appCache.put(assetUrl, cleanRes);
        })
      );

      const dataCache = await caches.open(DATA_CACHE);
      await Promise.allSettled(
        OPTIONAL_ASSETS.map(async (assetUrl) => {
          const rawRes = await fetch(new Request(assetUrl, { cache: precacheMode, redirect: 'follow' }));
          if (rawRes && rawRes.ok && !isHtmlContaminated(assetUrl, rawRes)) {
            const cleanRes = await cleanRedirectedResponse(rawRes);
            await dataCache.put(assetUrl, cleanRes);
          }
        })
      );
      // No skipWaiting here: updates wait for the in-page prompt (SKIP_WAITING
      // message). First install has no active SW and activates immediately.
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (key === APP_CACHE || key === DATA_CACHE || key === SPRITE_CACHE || key === RO_ASSET_CACHE || key === SILHOUETTE_CACHE) return null;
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

let cachedHostPushLang = '';
const PUSH_LANG_CACHE_KEY = './__poketrade_push_lang__';

async function saveHostPushLang(lang) {
  const clean = String(lang || '').trim();
  if (!clean) return;
  cachedHostPushLang = clean;
  try {
    const cache = await caches.open(DATA_CACHE);
    await cache.put(PUSH_LANG_CACHE_KEY, new Response(clean, { headers: { 'Content-Type': 'text/plain' } }));
  } catch {}
}

async function resolveHostPushLang() {
  if (cachedHostPushLang) return cachedHostPushLang;
  try {
    const cache = await caches.open(DATA_CACHE);
    const res = await cache.match(PUSH_LANG_CACHE_KEY);
    if (res) {
      const txt = (await res.text()).trim();
      if (txt) {
        cachedHostPushLang = txt;
        return txt;
      }
    }
  } catch {}
  return String(self.navigator?.language || 'en');
}

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (event.data.type === 'SET_PUSH_LANG' && event.data.lang) {
    event.waitUntil(saveHostPushLang(event.data.lang));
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

  // 1.4. Silhouette images: Cache-First so the default display is
  // reliable offline and never depends on a fresh network fetch.
  if (url.origin === 'https://silhouette.poketradeboard.workers.dev' && url.pathname.startsWith('/silhouette/')) {
    event.respondWith(
      caches.open(SILHOUETTE_CACHE).then(async (cache) => {
        const cached = await cache.match(request.url);
        if (cached) return cached;
        try {
          const res = await fetch(request.url, { mode: 'cors', credentials: 'omit' });
          if (res && res.ok) {
            cache.put(request.url, res.clone());
            return res;
          }
          return res;
        } catch {
          return new Response('', { status: 504, statusText: 'Offline' });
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

  // 2. Same-origin app navigations (?mode=guest / ?mode=deal / setup.html / setup):
  //    Cache-First from versioned APP_CACHE so HTML and ES module JS always match the same release,
  //    and strip redirected flags for Cloudflare Pages Clean URLs + Safari compatibility.
  if (url.origin === self.location.origin && request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const appCache = await caches.open(APP_CACHE);
        const cleanPath = url.pathname.replace(/\/+$/, '');
        const isSetup = cleanPath.endsWith('/setup.html') || cleanPath.endsWith('/setup');
        const targetAsset = isSetup ? './setup.html' : './';
        const cached =
          (await appCache.match(targetAsset, { ignoreSearch: true })) ||
          (!isSetup ? await appCache.match('./index.html', { ignoreSearch: true }) : null);
        if (cached) return cleanRedirectedResponse(cached);

        try {
          const netRes = await fetch(request.url, { cache: 'no-cache', redirect: 'follow' });
          if (netRes && netRes.ok) {
            const cleanNet = await cleanRedirectedResponse(netRes);
            await appCache.put(targetAsset, cleanNet.clone());
            return cleanNet;
          }
        } catch {
          // Offline fallback below
        }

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
          .then(async (res) => {
            if (res && res.ok) {
              const clean = await cleanRedirectedResponse(res);
              cache.put(request, clean.clone());
              return clean;
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkPromise);
          return cleanRedirectedResponse(cached);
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
        if (cached) return cleanRedirectedResponse(cached);
        try {
          const res = await fetch(request);
          if (res && res.ok) {
            const clean = await cleanRedirectedResponse(res);
            cache.put(request, clean.clone());
            return clean;
          }
          return res;
        } catch {
          return new Response('', { status: 504, statusText: 'Offline' });
        }
      })
    );
  }
});


// ============================================================================
// Web Push Notification, Subscription Change & Click Handlers (v1.8.2)
// Always displays a visible notification (required by Safari/iOS Web Push).
// ============================================================================
function getPushNotificationCopy(langCode) {
  const navLang = String(langCode || self.navigator?.language || 'en').toLowerCase();
  if (navLang.startsWith('ja')) {
    return { title: 'PokéTrade Board', body: '📥 新しい交換リクエストが届きました' };
  }
  if (navLang === 'zh-tw' || navLang === 'zh-hk' || navLang.includes('hant')) {
    return { title: 'PokéTrade Board', body: '📥 收到新的交換請求' };
  }
  if (navLang.startsWith('zh')) {
    return { title: 'PokéTrade Board', body: '📥 收到新的交换请求' };
  }
  if (navLang.startsWith('ko')) {
    return { title: 'PokéTrade Board', body: '📥 새로운 교환 요청이 도착했습니다' };
  }
  if (navLang.startsWith('th')) {
    return { title: 'PokéTrade Board', body: '📥 มีคำขอแลกเปลี่ยนใหม่เข้ามา' };
  }
  if (navLang.startsWith('de')) {
    return { title: 'PokéTrade Board', body: '📥 Neue Tauschanfrage eingegangen' };
  }
  return { title: 'PokéTrade Board', body: '📥 New trade request received' };
}

function isMainHostAppUrl(clientUrl) {
  try {
    const scopeUrl = new URL(self.registration.scope);
    const cUrl = new URL(clientUrl);
    if (cUrl.origin !== scopeUrl.origin) return false;
    const base = scopeUrl.pathname.endsWith('/') ? scopeUrl.pathname : `${scopeUrl.pathname}/`;
    const isMainPath = cUrl.pathname === base || cUrl.pathname === `${base}index.html`;
    if (!isMainPath) return false;
    const mode = cUrl.searchParams.get('mode');
    return mode !== 'guest' && mode !== 'deal';
  } catch {
    return false;
  }
}

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      const lang = await resolveHostPushLang();
      const copy = getPushNotificationCopy(lang);
      const targetUrl = new URL('./?tab=requests&checkInbox=1', self.registration.scope).href;
      const iconUrl = new URL('./icons/icon-192.png', self.registration.scope).href;

      // Show notification in parallel so badge/client errors or stalls never delay iOS Web Push display
      const showTask = self.registration.showNotification(copy.title, {
        body: copy.body,
        icon: iconUrl,
        badge: iconUrl,
        tag: 'poketrade-inbox',
        renotify: true,
        data: { url: targetUrl }
      });

      const badgeTask = (async () => {
        if (self.navigator && typeof self.navigator.setAppBadge === 'function') {
          await self.navigator.setAppBadge();
        }
      })();

      const notifyClientsTask = (async () => {
        const winClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of winClients) {
          if (isMainHostAppUrl(client.url)) {
            client.postMessage({ type: 'INBOX_PUSH_RECEIVED', at: Date.now() });
          }
        }
      })();

      await Promise.allSettled([showTask, badgeTask, notifyClientsTask]);
    })()
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      // Proactively renew browser subscription even when app is closed;
      // server re-registration runs immediately if a host window is open or on next launch.
      try {
        if (!event.newSubscription && self.registration?.pushManager) {
          const oldKey = event.oldSubscription?.options?.applicationServerKey;
          if (oldKey) {
            await self.registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: oldKey
            }).catch(() => {});
          }
        }
      } catch {}
      try {
        const winClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of winClients) {
          if (isMainHostAppUrl(client.url)) {
            client.postMessage({ type: 'PUSH_SUBSCRIPTION_CHANGED', at: Date.now() });
          }
        }
      } catch {}
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      try {
        if (self.navigator && typeof self.navigator.clearAppBadge === 'function') {
          await self.navigator.clearAppBadge();
        }
      } catch {}

      const targetUrl = (event.notification?.data && event.notification.data.url)
        || new URL('./?tab=requests&checkInbox=1', self.registration.scope).href;

      const winClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of winClients) {
        if (isMainHostAppUrl(client.url)) {
          if (typeof client.focus === 'function') await client.focus();
          client.postMessage({ type: 'OPEN_INBOX_FROM_PUSH', at: Date.now() });
          return;
        }
      }
      if (typeof self.clients.openWindow === 'function') {
        await self.clients.openWindow(targetUrl);
      }
    })()
  );
});
