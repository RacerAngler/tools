// ==========================================================================
// PokéTrade Board — Cloudflare Worker v1.8.8
// Modules:
//   1. Personal Media Relay, One-Way QR Inbox & Cloud Board Share (MEDIA_KV + UPLOAD_KEY + 401 rate limit)
//   2. Read-Only Shared Asset Catalog (CATALOG_KV || MEDIA_KV, no listing endpoint,
//      /catalog/ -> 404, versioned X-Catalog-Key, IP rate limit 300 req/min & 15 misses/min,
//      10-char random alnum asset keys, single GET & batch POST /catalog/assets)
//   3. Isolated Smartphone Admin Write API (/catalog/admin/* + ADMIN_KEY + IP & 401 rate limit
//      + batch POST /catalog/admin/assets for admin thumbnail previews)
//
// Bindings & Secrets:
//   - KV Namespace binding: MEDIA_KV (required for Relay/Inbox; also trial fallback for Catalog)
//   - KV Namespace binding: CATALOG_KV (optional; bind when separating RO Catalog KV)
//   - Secret: UPLOAD_KEY   (Host personal media & inbox write passphrase)
//   - Secret: ADMIN_KEY    (Catalog admin write passphrase for ro-catalog-admin WebUI)
//   - Var/Secret (optional): CATALOG_KEYS (comma-separated allowed X-Catalog-Key values,
//     e.g. "v1:ptb_cat_pub_v1_9k4m2x8p1q,v2:..." — defaults to v1 trial key if unset)
//   - Var (optional):    CF_ACCOUNT_ID       (Cloudflare Account ID for GET /catalog/admin/quota)
//   - Secret (optional): CF_API_TOKEN        (Read-only token with "Account Analytics: Read" for quota)
//   - Var (optional):    CF_KV_NAMESPACE_ID  (If set, scopes quota to one KV namespace; default = account-wide)
//   - Var (optional):    ALLOWED_ORIGINS     (Comma-separated allowed Origin list for public /catalog/*; unset = '*')
// ==========================================================================

const WORKER_VERSION = 'v1.8.8';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key, X-Catalog-Key, X-Admin-Key, X-Backup-Label, X-PT-Owner, If-None-Match',
  'Access-Control-Expose-Headers': 'X-Backup-Updated-At, X-Backup-Label',
  'Access-Control-Max-Age': '86400'
};

function checkPublicCatalogOrigin(request, env) {
  const rawAllowed = String(env.ALLOWED_ORIGINS || '').trim();
  if (!rawAllowed) return { ok: true, corsOverride: {} };
  const allowedList = rawAllowed.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
  if (!allowedList.length || allowedList.includes('*')) return { ok: true, corsOverride: {} };
  const reqOrigin = String(request.headers.get('Origin') || '').trim().replace(/\/+$/, '');
  if (!reqOrigin || !allowedList.includes(reqOrigin)) {
    return {
      ok: false,
      resp: new Response(JSON.stringify({ error: 'Origin forbidden' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json', Vary: 'Origin' }
      })
    };
  }
  return {
    ok: true,
    corsOverride: {
      'Access-Control-Allow-Origin': reqOrigin,
      Vary: 'Origin'
    }
  };
}

function applyOriginCors(resp, corsOverride) {
  if (!resp || !corsOverride || !corsOverride['Access-Control-Allow-Origin']) return resp;
  const headers = new Headers(resp.headers);
  headers.set('Access-Control-Allow-Origin', corsOverride['Access-Control-Allow-Origin']);
  const curVary = headers.get('Vary') || '';
  if (!curVary.toLowerCase().split(',').map((s) => s.trim()).includes('origin')) {
    headers.set('Vary', curVary ? `${curVary}, Origin` : 'Origin');
  }
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers
  });
}

const WORKER_SUBREQ_SAFE_CAP = 46; // Safety ceiling below Cloudflare Workers 50-subrequest limit
const IMPORT_VERIFY_RECEIPT_TTL_MS = 60 * 1000; // 60 seconds short-lived verify receipt TTL
const REBUILD_RECEIPT_TTL_MS = 15 * 60 * 1000; // 15 minutes validity for signed pack build receipts
const CLEANUP_TOKEN_TTL_MS = 10 * 60 * 1000;   // 10 minutes validity for signed cleanup/scan tokens
const LIVE_PACK_DIRECT_VERIFY_MAX = 200;       // Direct KV list live-pack check threshold on non-dryRun

const MAX_JSON_BYTES = 5_000_000; // ~5MB limit for personal media bundles
const MAX_ADMIN_UPSERT_BYTES = 3_000_000; // ~3MB per single admin item upsert
const MAX_ADMIN_BATCH_BYTES = 8_000_000; // ~8MB per chunked admin upsert-batch request
const MAX_ADMIN_BATCH_ITEMS = 12;        // Max items per upsert-batch chunk
const MAX_ADMIN_BATCH_KV_OPS = 30;       // Leave subrequest headroom for manifest + inline thumb-pack updates (<50)
const MAX_ADMIN_IMPORT_BYTES = 20_000_000; // ~20MB for migration bundle
const MAX_BATCH_REQ_BYTES = 8_192; // 8KB limit for batch asset key requests
const MAX_BATCH_ASSET_KEYS = 30;
const MAX_RESOLVE_IDS = 30;
const RESOLVE_TOKEN_RE = /^([a-z0-9_-]{2,48})(:s)?$/;
const MAX_INBOX_SUBMIT_BYTES = 16_384; // 16KB limit per guest submission
const MAX_INBOX_ITEMS = 30;
const MIN_TTL_SECONDS = 60;
const DEFAULT_TTL_SECONDS = 86400; // 24 hours
const MAX_TTL_SECONDS = 2592000; // 30 days
const BOARD_KEY_PREFIX = 'brd_';
const BOARD_ID_RE = /^[a-zA-Z0-9_-]{8,32}$/;
const MAX_BOARD_BYTES = 512_000; // 512KB limit for cloud board payload
const DEFAULT_BOARD_TTL_SECONDS = 2592000; // 30 days
const MAX_BOARD_TTL_SECONDS = 7776000; // 90 days
const BACKUP_KEY_PREFIX = 'bak_';
const BACKUP_SLOT_PREFIX = 'bak_slot_';
const BACKUP_SLOT_COUNT = 5;
const MAX_BACKUP_BYTES = 5_000_000; // 5MB max for personal JSON backup

const CATALOG_MANIFEST_KEY = 'cat_manifest_v1';
const CATALOG_CLEANUP_EPOCH_KEY = 'cat_cleanup_epoch_v1';
const CATALOG_CITY_ALIASES_KEY = 'cat_city_aliases_v1';
const MAX_CITY_ALIASES_BYTES = 250_000;
const MAX_CITY_ALIAS_ENTRIES = 2000;
const MAX_CITY_ALIAS_TERMS_PER_ENTRY = 16;
const DEFAULT_CATALOG_KEY_V1 = 'v1:ptb_cat_pub_v1_9k4m2x8p1q';

// Asset key format: cat_{c|b}_{slug}_{8-12 char random alnum}_{t|s}[_sh]
const ASSET_KEY_RE = /^cat_[cb]_[a-z0-9_]{1,42}_[a-z0-9]{8,12}_[ts](?:_sh)?$/;
const TPACK_KEY_RE = /^cat_tp_(?:bg|cn|cs)_[0-9]{2,3}_[a-z0-9]{8,12}$/;
const TPACK_ID_RE = /^(?:bg|cn|cs)_[0-9]{2,3}$/;
const TPACK_BUCKET_SIZE = 36; // Fixed bucket size (<=36 kv.get + 1 kv.put stays safely below Workers 50-subrequest cap)
const ITEM_ID_RE = /^[a-z0-9_-]{2,48}$/;
const OP_ID_RE = /^[a-zA-Z0-9_-]{8,48}$/;

// Per-isolate IP sliding-window rate limiters
const RATE_WINDOW_MS = 60_000;
const MAX_CAT_REQ_PER_MIN = 300;    // Legitimate catalog fetches (hits)
const MAX_CAT_404_PER_MIN = 15;     // Strict anti-enumeration cap on 404/403 misses
const MAX_ADMIN_REQ_PER_MIN = 120;  // Admin API request cap
const MAX_AUTH_FAIL_PER_MIN = 5;    // Strict anti-brute-force cap on 401 auth failures

const ipRateMap = new Map();
const ipAdminRateMap = new Map();
const ipAuthFailMap = new Map();

function getClientIp(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function pruneMapIfLarge(map, now) {
  if (map.size <= 4000) return;
  for (const [k, v] of map.entries()) {
    if (now - v.winStart >= RATE_WINDOW_MS) map.delete(k);
  }
}

function checkRateLimit(ip, { recordMiss = false, missDelta = 1 } = {}) {
  const now = Date.now();
  let bucket = ipRateMap.get(ip);
  if (!bucket || now - bucket.winStart >= RATE_WINDOW_MS) {
    bucket = { winStart: now, reqs: 0, misses: 0 };
    pruneMapIfLarge(ipRateMap, now);
    ipRateMap.set(ip, bucket);
  }
  if (recordMiss) {
    bucket.misses += missDelta;
    return bucket.misses <= MAX_CAT_404_PER_MIN;
  }
  bucket.reqs += 1;
  return bucket.reqs <= MAX_CAT_REQ_PER_MIN && bucket.misses <= MAX_CAT_404_PER_MIN;
}

function checkAdminRateLimit(ip) {
  const now = Date.now();
  let bucket = ipAdminRateMap.get(ip);
  if (!bucket || now - bucket.winStart >= RATE_WINDOW_MS) {
    bucket = { winStart: now, reqs: 0 };
    pruneMapIfLarge(ipAdminRateMap, now);
    ipAdminRateMap.set(ip, bucket);
  }
  bucket.reqs += 1;
  return bucket.reqs <= MAX_ADMIN_REQ_PER_MIN;
}

function isAuthBlocked(ip, scope) {
  const now = Date.now();
  const key = `${scope}:${ip}`;
  const bucket = ipAuthFailMap.get(key);
  if (!bucket) return false;
  if (now - bucket.winStart >= RATE_WINDOW_MS) {
    ipAuthFailMap.delete(key);
    return false;
  }
  return bucket.fails >= MAX_AUTH_FAIL_PER_MIN;
}

function recordAuthFailure(ip, scope) {
  const now = Date.now();
  const key = `${scope}:${ip}`;
  let bucket = ipAuthFailMap.get(key);
  if (!bucket || now - bucket.winStart >= RATE_WINDOW_MS) {
    bucket = { winStart: now, fails: 0 };
    pruneMapIfLarge(ipAuthFailMap, now);
    ipAuthFailMap.set(key, bucket);
  }
  bucket.fails += 1;
  return bucket.fails >= MAX_AUTH_FAIL_PER_MIN;
}

function randomId(len = 7) {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[arr[i] % chars.length];
  }
  return out;
}

function randomAlnum(len = 10) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[arr[i] % chars.length];
  }
  return out;
}

function jsonResp(obj, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', ...extraHeaders }
  });
}

function checkHostAuth(request, env) {
  const ip = getClientIp(request);
  if (isAuthBlocked(ip, 'host')) {
    return { ok: false, resp: jsonResp({ error: 'Too many failed attempts' }, 429, { 'Retry-After': '60' }) };
  }
  const requiredKey = String(env.UPLOAD_KEY || '');
  if (!requiredKey) return { ok: false, resp: jsonResp({ error: 'UPLOAD_KEY not configured' }, 500) };
  if (!env.MEDIA_KV) return { ok: false, resp: jsonResp({ error: 'MEDIA_KV binding is not configured' }, 500) };
  const sentKey = request.headers.get('X-API-Key') || '';
  if (sentKey !== requiredKey) {
    const blocked = recordAuthFailure(ip, 'host');
    return {
      ok: false,
      resp: blocked
        ? jsonResp({ error: 'Too many failed attempts' }, 429, { 'Retry-After': '60' })
        : jsonResp({ error: 'Unauthorized' }, 401)
    };
  }
  return { ok: true };
}

function checkAdminAuth(request, env) {
  const ip = getClientIp(request);
  if (isAuthBlocked(ip, 'admin')) {
    return { ok: false, resp: jsonResp({ error: 'Too many failed attempts' }, 429, { 'Retry-After': '60' }) };
  }
  const requiredKey = String(env.ADMIN_KEY || '');
  if (!requiredKey) return { ok: false, resp: jsonResp({ error: 'ADMIN_KEY not configured' }, 500) };
  const sentKey = request.headers.get('X-Admin-Key') || '';
  if (sentKey !== requiredKey) {
    const blocked = recordAuthFailure(ip, 'admin');
    return {
      ok: false,
      resp: blocked
        ? jsonResp({ error: 'Too many failed attempts' }, 429, { 'Retry-After': '60' })
        : jsonResp({ error: 'Unauthorized' }, 401)
    };
  }
  return { ok: true };
}

function checkCatalogClientKey(request, env) {
  const rawAllowed = String(env.CATALOG_KEYS || DEFAULT_CATALOG_KEY_V1).trim();
  const allowedSet = new Set(
    rawAllowed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const sent = String(request.headers.get('X-Catalog-Key') || '').trim();
  if (!sent || !allowedSet.has(sent)) {
    return { ok: false, resp: jsonResp({ error: 'Forbidden' }, 403) };
  }
  return { ok: true };
}

function getCatalogKv(env) {
  return env.CATALOG_KV || env.MEDIA_KV || null;
}

function normalizeSlug(raw, fallback = 'item') {
  const clean = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  return clean || fallback;
}

function buildManifestVersion() {
  const d = new Date();
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}${m}${day}.${randomAlnum(6)}`;
}

// Per-isolate in-memory read cache to reduce Cloudflare KV Read consumption
// (warm isolate cache hit = 0 KV Reads; admin writes immediately refresh/invalidate this isolate)
const MEM_MANIFEST_TTL_MS = 10 * 60 * 1000;    // 10 minutes for public manifest reads (invalidated immediately on admin write)
const MEM_THUMB_TTL_MS = 10 * 60 * 1000;       // 10 minutes max cross-isolate retention for thumbs
const MEM_THUMB_MAX_ENTRIES = 800;             // Up to 800 lightweight thumbs
const MEM_THUMB_MAX_BYTES = 120_000;           // Never hold large std assets in isolate RAM
const MEM_THUMB_TOTAL_MAX_BYTES = 16_000_000;  // 16MB total RAM cap for thumb cache
const MEM_PACK_TTL_MS = 10 * 60 * 1000;        // 10 minutes max cross-isolate retention for bundled thumbnail packs
const MEM_PACK_MAX_ENTRIES = 40;               // Up to 40 packs (holds full 35+ live pack set without LRU thrashing)
const MEM_PACK_MAX_BYTES = 3_000_000;          // 3MB safety cap per pack in isolate RAM
const MEM_PACK_TOTAL_MAX_BYTES = 32_000_000;   // 32MB total RAM cap for pack cache (safe inside 128MB isolate)
const MEM_CITY_ALIASES_TTL_MS = 10 * 60 * 1000; // 10 minutes for public city-alias dictionary reads

const memManifestCache = new Map();    // kvMode -> { manifest, expiresAt }
const memCityAliasesCache = new Map(); // kvMode -> { doc, rawJson, etag, expiresAt }
const memThumbCache = new Map();       // `${kvMode}:${assetKey}` -> { raw, expiresAt }
const memPackCache = new Map();        // `${kvMode}:${packKey}` -> { raw, expiresAt }
const memCacheEpoch = new Map();       // kvMode -> integer generation counter (prevents stale concurrent re-caching)

function getMemEpoch(kvMode = 'DEFAULT') {
  return memCacheEpoch.get(kvMode) || 0;
}

function bumpMemEpoch(kvMode = '') {
  if (kvMode) {
    memCacheEpoch.set(kvMode, (memCacheEpoch.get(kvMode) || 0) + 1);
  } else {
    for (const k of Array.from(memCacheEpoch.keys())) {
      memCacheEpoch.set(k, (memCacheEpoch.get(k) || 0) + 1);
    }
    if (!memCacheEpoch.size) {
      memCacheEpoch.set('DEFAULT', 1);
      memCacheEpoch.set('CATALOG_KV', 1);
      memCacheEpoch.set('MEDIA_KV_TRIAL', 1);
    }
  }
}

function cloneManifestForCache(manifest) {
  const cleanPacks = {};
  if (manifest?.thumbPacks && typeof manifest.thumbPacks === 'object') {
    for (const [pid, meta] of Object.entries(manifest.thumbPacks)) {
      if (meta && typeof meta === 'object') {
        cleanPacks[pid] = { key: meta.key, v: meta.v, count: meta.count };
      }
    }
  }
  const clonedItems = Array.isArray(manifest?.items)
    ? manifest.items.map((it) => (it && typeof it === 'object'
        ? { ...it, aliases: Array.isArray(it.aliases) ? [...it.aliases] : [] }
        : it))
    : [];
  const aliasesVersion = typeof manifest?.aliasesVersion === 'string' ? manifest.aliasesVersion.trim() : '';
  return {
    schema: 1,
    version: String(manifest?.version || '0'),
    updatedAt: String(manifest?.updatedAt || ''),
    ...(aliasesVersion ? { aliasesVersion } : {}),
    items: clonedItems,
    ...(Object.keys(cleanPacks).length > 0 ? { thumbPacks: cleanPacks } : {})
  };
}

function toPublicManifest(manifest) {
  const clean = cloneManifestForCache(manifest);
  clean.items = clean.items.map((it) => {
    if (!it || typeof it !== 'object') return it;
    if (!Object.prototype.hasOwnProperty.call(it, 'lastOpId') && !Object.prototype.hasOwnProperty.call(it, 'lastOpRev')) {
      return it;
    }
    const { lastOpId, lastOpRev, ...rest } = it;
    return rest;
  });
  return clean;
}

function isThumbAssetKey(assetKey) {
  return /_t(?:_sh)?$/.test(String(assetKey || ''));
}

function sanitizeThumbPacksMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [packId, meta] of Object.entries(raw)) {
    if (!TPACK_ID_RE.test(packId)) continue;
    const key = String(meta?.key || '').trim();
    const count = Math.max(0, parseInt(meta?.count, 10) || 0);
    const v = Math.max(1, parseInt(meta?.v, 10) || 1);
    if (!TPACK_KEY_RE.test(key) || count <= 0) continue;
    out[packId] = { key, v, count };
  }
  return out;
}

function inspectThumbPacksIntegrity(rawThumbPacks, items) {
  const rawThumbPacksInvalidType =
    rawThumbPacks !== undefined &&
    rawThumbPacks !== null &&
    (typeof rawThumbPacks !== 'object' || Array.isArray(rawThumbPacks));
  const cleanPacks = sanitizeThumbPacksMap(rawThumbPacks);
  const invalidThumbPackIds = [];
  if (!rawThumbPacksInvalidType && rawThumbPacks && typeof rawThumbPacks === 'object') {
    for (const pid of Object.keys(rawThumbPacks)) {
      if (!Object.prototype.hasOwnProperty.call(cleanPacks, pid)) {
        invalidThumbPackIds.push(String(pid).slice(0, 64));
      }
    }
  }
  const list = Array.isArray(items) ? items : [];
  const danglingSet = new Set();
  const refCountByPackId = new Map();
  let totalThumbRefs = 0;
  let packedThumbRefs = 0;
  for (const it of list) {
    if (!it || typeof it !== 'object') continue;
    if (it.thumbKey && ASSET_KEY_RE.test(it.thumbKey)) {
      totalThumbRefs++;
      const tpId = typeof it.tpId === 'string' ? it.tpId.trim() : '';
      if (tpId) {
        if (Object.prototype.hasOwnProperty.call(cleanPacks, tpId)) {
          packedThumbRefs++;
          refCountByPackId.set(tpId, (refCountByPackId.get(tpId) || 0) + 1);
        } else {
          danglingSet.add(tpId);
        }
      }
    } else if (typeof it.tpId === 'string' && it.tpId.trim()) {
      const tpId = it.tpId.trim();
      if (!Object.prototype.hasOwnProperty.call(cleanPacks, tpId)) {
        danglingSet.add(tpId);
      }
    }
    if (it.kind !== 'bg') {
      if (it.shinyThumbKey && ASSET_KEY_RE.test(it.shinyThumbKey)) {
        totalThumbRefs++;
        const stpId = typeof it.stpId === 'string' ? it.stpId.trim() : '';
        if (stpId) {
          if (Object.prototype.hasOwnProperty.call(cleanPacks, stpId)) {
            packedThumbRefs++;
            refCountByPackId.set(stpId, (refCountByPackId.get(stpId) || 0) + 1);
          } else {
            danglingSet.add(stpId);
          }
        }
      } else if (typeof it.stpId === 'string' && it.stpId.trim()) {
        const stpId = it.stpId.trim();
        if (!Object.prototype.hasOwnProperty.call(cleanPacks, stpId)) {
          danglingSet.add(stpId);
        }
      }
    }
  }
  const countMismatchPackIds = [];
  for (const [pid, meta] of Object.entries(cleanPacks)) {
    const actualRefs = refCountByPackId.get(pid) || 0;
    if (actualRefs !== Number(meta.count)) {
      countMismatchPackIds.push(pid);
    }
  }
  const danglingPackIds = Array.from(danglingSet).sort();
  const unpackedThumbRefs = Math.max(0, totalThumbRefs - packedThumbRefs);
  const hasIntegrityError =
    rawThumbPacksInvalidType ||
    invalidThumbPackIds.length > 0 ||
    danglingPackIds.length > 0 ||
    countMismatchPackIds.length > 0;
  const hasPartialCoverage = totalThumbRefs > 0 && unpackedThumbRefs > 0;
  return {
    rawThumbPacksInvalidType,
    invalidThumbPackIds,
    danglingPackIds,
    countMismatchPackIds,
    totalThumbRefs,
    packedThumbRefs,
    unpackedThumbRefs,
    hasIntegrityError,
    hasPartialCoverage
  };
}

function invalidateMemAssetKeys(keys, kvMode = '') {
  if (!Array.isArray(keys) || !keys.length) return;
  bumpMemEpoch(kvMode);
  for (const k of keys) {
    if (!k) continue;
    if (kvMode) {
      memThumbCache.delete(`${kvMode}:${k}`);
    } else {
      for (const mk of Array.from(memThumbCache.keys())) {
        if (mk.endsWith(`:${k}`)) memThumbCache.delete(mk);
      }
    }
  }
}

function invalidateMemPackKeys(keys, kvMode = '') {
  if (!Array.isArray(keys) || !keys.length) return;
  bumpMemEpoch(kvMode);
  for (const k of keys) {
    if (!k) continue;
    if (kvMode) {
      memPackCache.delete(`${kvMode}:${k}`);
    } else {
      for (const mk of Array.from(memPackCache.keys())) {
        if (mk.endsWith(`:${k}`)) memPackCache.delete(mk);
      }
    }
  }
}

function getMemMapRawBytes(cacheMap) {
  let total = 0;
  for (const v of cacheMap.values()) {
    if (v && typeof v.raw === 'string') total += v.raw.length;
  }
  return total;
}

function getMemThumbHit(assetKey, kvMode = 'DEFAULT') {
  if (!assetKey || !isThumbAssetKey(assetKey)) return null;
  const cacheKey = `${kvMode}:${assetKey}`;
  const hit = memThumbCache.get(cacheKey);
  if (!hit) return null;
  if (hit.expiresAt > Date.now()) {
    memThumbCache.delete(cacheKey);
    memThumbCache.set(cacheKey, hit);
    return hit;
  }
  memThumbCache.delete(cacheKey);
  return null;
}

function setMemThumbRaw(assetKey, raw, kvMode = 'DEFAULT', etag = '') {
  if (!assetKey || !isThumbAssetKey(assetKey) || typeof raw !== 'string' || raw.length > MEM_THUMB_MAX_BYTES) return;
  const cacheKey = `${kvMode}:${assetKey}`;
  if (memThumbCache.has(cacheKey)) memThumbCache.delete(cacheKey);
  let totalBytes = getMemMapRawBytes(memThumbCache);
  while (
    memThumbCache.size >= MEM_THUMB_MAX_ENTRIES ||
    (memThumbCache.size > 0 && totalBytes + raw.length > MEM_THUMB_TOTAL_MAX_BYTES)
  ) {
    const oldestKey = memThumbCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldEntry = memThumbCache.get(oldestKey);
    totalBytes -= oldEntry && typeof oldEntry.raw === 'string' ? oldEntry.raw.length : 0;
    memThumbCache.delete(oldestKey);
  }
  memThumbCache.set(cacheKey, { raw, etag, expiresAt: Date.now() + MEM_THUMB_TTL_MS });
}

function getMemPackHit(packKey, kvMode = 'DEFAULT') {
  if (!packKey) return null;
  const cacheKey = `${kvMode}:${packKey}`;
  const hit = memPackCache.get(cacheKey);
  if (!hit) return null;
  if (hit.expiresAt > Date.now()) {
    memPackCache.delete(cacheKey);
    memPackCache.set(cacheKey, hit);
    return hit;
  }
  memPackCache.delete(cacheKey);
  return null;
}

function setMemPackRaw(packKey, raw, kvMode = 'DEFAULT') {
  if (!packKey || typeof raw !== 'string' || raw.length > MEM_PACK_MAX_BYTES) return;
  const cacheKey = `${kvMode}:${packKey}`;
  if (memPackCache.has(cacheKey)) memPackCache.delete(cacheKey);
  let totalBytes = getMemMapRawBytes(memPackCache);
  while (
    memPackCache.size >= MEM_PACK_MAX_ENTRIES ||
    (memPackCache.size > 0 && totalBytes + raw.length > MEM_PACK_TOTAL_MAX_BYTES)
  ) {
    const oldestKey = memPackCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldEntry = memPackCache.get(oldestKey);
    totalBytes -= oldEntry && typeof oldEntry.raw === 'string' ? oldEntry.raw.length : 0;
    memPackCache.delete(oldestKey);
  }
  memPackCache.set(cacheKey, { raw, expiresAt: Date.now() + MEM_PACK_TTL_MS });
}

function clearMemCatalogCache(kvMode = '') {
  bumpMemEpoch(kvMode);
  if (kvMode) {
    memManifestCache.delete(kvMode);
    memCityAliasesCache.delete(kvMode);
    const prefix = `${kvMode}:`;
    for (const mk of Array.from(memThumbCache.keys())) {
      if (mk.startsWith(prefix)) memThumbCache.delete(mk);
    }
    for (const mk of Array.from(memPackCache.keys())) {
      if (mk.startsWith(prefix)) memPackCache.delete(mk);
    }
  } else {
    memManifestCache.clear();
    memCityAliasesCache.clear();
    memThumbCache.clear();
    memPackCache.clear();
  }
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(str || '')));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256ShortHex(str) {
  return (await sha256Hex(str)).slice(0, 32);
}

function etagMatchesHeader(headerVal, etag) {
  if (!headerVal || !etag) return false;
  const raw = String(headerVal).trim();
  if (raw === '*') return true;
  const norm = (t) => t.trim().replace(/^W\//i, '');
  const target = norm(etag);
  return raw.split(',').some((part) => norm(part) === target);
}

async function getAssetEntryCached(kv, assetKey, { kvMode = 'DEFAULT', useCache = true, withEtag = false } = {}) {
  const cacheable = Boolean(useCache && isThumbAssetKey(assetKey));
  const cacheKey = `${kvMode}:${assetKey}`;
  const now = Date.now();
  if (cacheable) {
    const hit = memThumbCache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      memThumbCache.delete(cacheKey);
      if (withEtag && !hit.etag) {
        hit.etag = `"a:${await sha256ShortHex(hit.raw)}"`;
      }
      memThumbCache.set(cacheKey, hit);
      return { raw: hit.raw, etag: hit.etag || '' };
    }
    if (hit) memThumbCache.delete(cacheKey);
  }
  const epochBefore = getMemEpoch(kvMode);
  const raw = await kv.get(assetKey);
  if (!raw) return { raw: null, etag: '' };
  const etag = withEtag ? `"a:${await sha256ShortHex(raw)}"` : '';
  if (cacheable && raw.length <= MEM_THUMB_MAX_BYTES && getMemEpoch(kvMode) === epochBefore) {
    setMemThumbRaw(assetKey, raw, kvMode, etag);
  }
  return { raw, etag };
}

async function getAssetRawCached(kv, assetKey, { kvMode = 'DEFAULT', useCache = true } = {}) {
  const res = await getAssetEntryCached(kv, assetKey, { kvMode, useCache, withEtag: false });
  return res.raw;
}

async function getThumbPackEntryCached(kv, packKey, { kvMode = 'DEFAULT', useCache = true, withEtag = false } = {}) {
  const cacheKey = `${kvMode}:${packKey}`;
  const now = Date.now();
  if (useCache) {
    const hit = memPackCache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      memPackCache.delete(cacheKey);
      if (withEtag && !hit.etag) {
        hit.etag = `"tp:${await sha256ShortHex(hit.raw)}"`;
      }
      memPackCache.set(cacheKey, hit);
      return { raw: hit.raw, etag: hit.etag || '' };
    }
    if (hit) memPackCache.delete(cacheKey);
  }
  const epochBefore = getMemEpoch(kvMode);
  const raw = await kv.get(packKey);
  if (!raw) return { raw: null, etag: '' };
  const etag = withEtag ? `"tp:${await sha256ShortHex(raw)}"` : '';
  if (useCache && getMemEpoch(kvMode) === epochBefore) {
    setMemPackRaw(packKey, raw, kvMode);
    if (etag) {
      const stored = memPackCache.get(cacheKey);
      if (stored) stored.etag = etag;
    }
  }
  return { raw, etag };
}

async function getThumbPackRawCached(kv, packKey, { kvMode = 'DEFAULT', useCache = true } = {}) {
  const res = await getThumbPackEntryCached(kv, packKey, { kvMode, useCache, withEtag: false });
  return res.raw;
}

// Allocate or reuse the latest fixed bucket for a category ('bg' | 'cn' | 'cs')
// New items always go into the latest bucket so older buckets never shift!
function allocateThumbPackId(thumbPacks, category, virtualCounts) {
  let maxIdx = -1;
  let latestId = '';
  for (const packId of Object.keys(thumbPacks)) {
    if (!packId.startsWith(`${category}_`)) continue;
    const num = parseInt(packId.slice(category.length + 1), 10);
    if (Number.isFinite(num) && num > maxIdx) {
      maxIdx = num;
      latestId = packId;
    }
  }
  if (latestId) {
    const curCount = virtualCounts.has(latestId)
      ? virtualCounts.get(latestId)
      : (Number(thumbPacks[latestId]?.count) || 0);
    if (curCount < TPACK_BUCKET_SIZE) {
      virtualCounts.set(latestId, curCount + 1);
      return latestId;
    }
  }
  const nextIdx = maxIdx + 1;
  const nn = String(nextIdx).padStart(2, '0');
  const newPackId = `${category}_${nn}`;
  thumbPacks[newPackId] = {
    key: `cat_tp_${category}_${nn}_${randomAlnum(10)}`,
    v: 0,
    count: 0
  };
  virtualCounts.set(newPackId, 1);
  return newPackId;
}

function ensurePackPatchBucket(patchesMap, packId) {
  if (!patchesMap.has(packId)) {
    patchesMap.set(packId, { adds: new Map(), removes: new Set() });
  }
  return patchesMap.get(packId);
}

// Incrementally patch only the touched thumb packs in KV (never shifts other buckets).
// ALWAYS reads existing pack directly from KV (useCache: false) and records rollbackEntries for atomic undo on partial failure.
async function applyThumbPackPatches(kv, thumbPacks, patchesMap, { kvMode = 'DEFAULT', maxPacks = 4 } = {}) {
  let writes = 0;
  let ops = 0;
  const updatedPackIds = [];
  const skippedPackIds = [];
  const failedPacks = [];
  const rollbackEntries = [];
  if (!patchesMap || !patchesMap.size) {
    return { writes, ops, updatedPackIds, skippedPackIds, failedPacks, rollbackEntries };
  }

  const entries = Array.from(patchesMap.entries());
  for (let i = 0; i < entries.length; i++) {
    const [packId, patch] = entries[i];
    const hasRemoves = Boolean(patch?.removes && patch.removes.size > 0);
    if (i >= maxPacks) {
      skippedPackIds.push({ packId, hasRemoves });
      continue;
    }
    const meta = thumbPacks[packId];
    if (!meta || !TPACK_KEY_RE.test(meta.key)) continue;

    const prevMeta = { key: meta.key, v: Number(meta.v) || 0, count: Number(meta.count) || 0 };
    try {
      let existingRaw = null;
      let assetsObj = {};
      if (prevMeta.v > 0) {
        existingRaw = await getThumbPackRawCached(kv, prevMeta.key, { kvMode, useCache: false });
        ops++;
        if (existingRaw) {
          try {
            const parsed = JSON.parse(existingRaw);
            if (parsed?.assets && typeof parsed.assets === 'object') {
              assetsObj = parsed.assets;
            }
          } catch {}
        }
      }

      for (const rk of patch.removes) {
        delete assetsObj[rk];
      }
      for (const [ak, val] of patch.adds.entries()) {
        assetsObj[ak] = val;
      }

      const nextCount = Object.keys(assetsObj).length;
      if (nextCount === 0) {
        invalidateMemPackKeys([prevMeta.key], kvMode);
        if (prevMeta.v > 0) {
          await kv.delete(prevMeta.key);
          ops++;
        }
        delete thumbPacks[packId];
        updatedPackIds.push(packId);
        rollbackEntries.push({ packId, prevMeta, prevRaw: existingRaw });
      } else {
        const nextV = prevMeta.v + 1;
        const packRaw = JSON.stringify({
          schema: 1,
          packId,
          v: nextV,
          updatedAt: new Date().toISOString(),
          assets: assetsObj
        });
        await kv.put(prevMeta.key, packRaw);
        bumpMemEpoch(kvMode);
        setMemPackRaw(prevMeta.key, packRaw, kvMode);
        thumbPacks[packId] = { key: prevMeta.key, v: nextV, count: nextCount };
        writes++;
        ops++;
        updatedPackIds.push(packId);
        rollbackEntries.push({ packId, prevMeta, prevRaw: existingRaw });
      }
    } catch (err) {
      failedPacks.push({
        packId,
        key: prevMeta.key,
        hasRemoves,
        error: String(err?.message || 'pack_write_failed')
      });
    }
  }
  return { writes, ops, updatedPackIds, skippedPackIds, failedPacks, rollbackEntries };
}

async function rollbackThumbPackPatches(kv, thumbPacks, rollbackEntries, { kvMode = 'DEFAULT' } = {}) {
  const errors = [];
  const failedPackIds = [];
  const failedPackKeys = [];
  let ops = 0;
  if (!Array.isArray(rollbackEntries) || !rollbackEntries.length) {
    return { errors, failedPackIds, failedPackKeys, ops };
  }
  for (let i = rollbackEntries.length - 1; i >= 0; i--) {
    const rb = rollbackEntries[i];
    if (!rb?.packId || !rb?.prevMeta?.key) continue;
    let restored = false;
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      try {
        if (rb.prevMeta.v > 0 && typeof rb.prevRaw === 'string') {
          await kv.put(rb.prevMeta.key, rb.prevRaw);
          ops++;
          bumpMemEpoch(kvMode);
          setMemPackRaw(rb.prevMeta.key, rb.prevRaw, kvMode);
          if (thumbPacks) thumbPacks[rb.packId] = { ...rb.prevMeta };
        } else {
          invalidateMemPackKeys([rb.prevMeta.key], kvMode);
          await kv.delete(rb.prevMeta.key);
          ops++;
          if (thumbPacks) delete thumbPacks[rb.packId];
        }
        restored = true;
        break;
      } catch (err) {
        ops++;
        lastErr = err;
      }
    }
    if (!restored) {
      errors.push(`${rb.packId}: ${String(lastErr?.message || 'rollback_failed')}`);
      failedPackIds.push(rb.packId);
      if (TPACK_KEY_RE.test(rb.prevMeta.key)) {
        failedPackKeys.push(rb.prevMeta.key);
      }
    }
  }
  return { errors, failedPackIds, failedPackKeys, ops };
}

async function detachDesyncedPacksFromManifest(kv, liveItems, liveThumbPacks, desyncPackIds, { kvMode = 'DEFAULT', aliasesVersion = '' } = {}) {
  const ids = Array.from(new Set((Array.isArray(desyncPackIds) ? desyncPackIds : []).filter((pid) => TPACK_ID_RE.test(pid))));
  if (!ids.length) return { detached: false, detachedPackIds: [], remainingOrphanPackKeys: [] };
  const nextPacks = { ...sanitizeThumbPacksMap(liveThumbPacks) };
  const nextItems = (Array.isArray(liveItems) ? liveItems : []).map((it) => (it && typeof it === 'object' ? { ...it } : it));
  const keysToDrop = [];
  for (const pid of ids) {
    if (nextPacks[pid]?.key && TPACK_KEY_RE.test(nextPacks[pid].key)) {
      keysToDrop.push(nextPacks[pid].key);
    }
    delete nextPacks[pid];
    for (const it of nextItems) {
      if (!it || typeof it !== 'object') continue;
      if (it.tpId === pid) delete it.tpId;
      if (it.stpId === pid) delete it.stpId;
    }
  }
  try {
    const saved = await saveManifest(kv, nextItems, { kvMode, thumbPacks: nextPacks, aliasesVersion });
    const delRes = await deletePackKeysTracked(kv, keysToDrop, { kvMode, maxDeletes: 6 });
    return {
      detached: true,
      detachedPackIds: ids,
      manifestVersion: saved.version,
      remainingOrphanPackKeys: delRes.remainingKeys
    };
  } catch (err) {
    return {
      detached: false,
      detachedPackIds: [],
      error: String(err?.message || 'detach_manifest_save_failed'),
      remainingOrphanPackKeys: keysToDrop
    };
  }
}

function collectAssetKeysFromItems(items, excludeItemId = '') {
  const set = new Set();
  for (const it of items || []) {
    if (!it || (excludeItemId && it.id === excludeItemId)) continue;
    if (it.thumbKey) set.add(it.thumbKey);
    if (it.stdKey) set.add(it.stdKey);
    if (it.shinyThumbKey) set.add(it.shinyThumbKey);
    if (it.shinyStdKey) set.add(it.shinyStdKey);
  }
  return set;
}

async function getCleanupEpoch(kv) {
  try {
    const raw = await kv.get(CATALOG_CLEANUP_EPOCH_KEY);
    return raw ? String(raw).trim() : '0';
  } catch {
    return '0';
  }
}

async function bumpCleanupEpoch(kv) {
  const next = `${Date.now().toString(36)}.${randomAlnum(6)}`;
  try {
    await kv.put(CATALOG_CLEANUP_EPOCH_KEY, next);
  } catch {}
  return next;
}

function generateFreshImportAssetKeys(cleanItem, forbiddenKeys) {
  const prefix = cleanItem.kind === 'costume' ? 'cat_c' : 'cat_b';
  const slug = cleanItem.kind === 'costume'
    ? `${String(cleanItem.dex).padStart(4, '0')}_${normalizeSlug(cleanItem.label || cleanItem.aliases?.[0], 'c')}`
    : `${cleanItem.bgKind === 'special' ? 'sp' : 'loc'}_${normalizeSlug(cleanItem.label || cleanItem.aliases?.[0], 'bg')}`;
  const hasNorm = Boolean(cleanItem.thumbKey && cleanItem.stdKey);
  const hasSh = Boolean(cleanItem.shinyThumbKey && cleanItem.shinyStdKey);
  for (let attempt = 0; attempt < 16; attempt++) {
    const rand = randomAlnum(10);
    const cand = {};
    const generated = [];
    if (hasNorm) {
      cand.thumbKey = `${prefix}_${slug}_${rand}_t`;
      cand.stdKey = `${prefix}_${slug}_${rand}_s`;
      generated.push(cand.thumbKey, cand.stdKey);
    }
    if (hasSh) {
      cand.shinyThumbKey = `${prefix}_${slug}_${rand}_t_sh`;
      cand.shinyStdKey = `${prefix}_${slug}_${rand}_s_sh`;
      generated.push(cand.shinyThumbKey, cand.shinyStdKey);
    }
    const allValid = generated.every((k) => ASSET_KEY_RE.test(k) && !forbiddenKeys.has(k));
    if (allValid) {
      for (const k of generated) forbiddenKeys.add(k);
      return cand;
    }
  }
  throw new Error(`Failed to allocate collision-free asset keys for item '${cleanItem.id}'`);
}

async function deleteAssetKeysTracked(kv, keys, { kvMode = 'DEFAULT', maxDeletes = 35 } = {}) {
  const unique = Array.from(new Set((Array.isArray(keys) ? keys : []).filter((k) => k && ASSET_KEY_RE.test(k))));
  if (!unique.length) {
    return { deletedCount: 0, failedKeys: [], errors: [], skippedKeys: [], remainingKeys: [], ops: 0 };
  }
  invalidateMemAssetKeys(unique, kvMode);
  const budget = Math.max(0, Number(maxDeletes) || 0);
  const toDelete = unique.slice(0, budget);
  const skippedKeys = unique.slice(budget);
  const failedKeys = [];
  const errors = [];
  let deletedCount = 0;
  let ops = 0;
  for (const dk of toDelete) {
    try {
      await kv.delete(dk);
      deletedCount++;
      ops++;
    } catch (err) {
      failedKeys.push(dk);
      errors.push({ key: dk, error: String(err?.message || err || 'kv_delete_failed').slice(0, 120) });
      ops++;
    }
  }
  return {
    deletedCount,
    failedKeys,
    errors,
    skippedKeys,
    remainingKeys: [...failedKeys, ...skippedKeys],
    ops
  };
}

async function deletePackKeysTracked(kv, keys, { kvMode = 'DEFAULT', maxDeletes = 20 } = {}) {
  const unique = Array.from(new Set((Array.isArray(keys) ? keys : []).filter((k) => k && TPACK_KEY_RE.test(k))));
  if (!unique.length) {
    return { deletedCount: 0, failedKeys: [], errors: [], skippedKeys: [], remainingKeys: [], ops: 0 };
  }
  invalidateMemPackKeys(unique, kvMode);
  const budget = Math.max(0, Number(maxDeletes) || 0);
  const toDelete = unique.slice(0, budget);
  const skippedKeys = unique.slice(budget);
  const failedKeys = [];
  const errors = [];
  let deletedCount = 0;
  let ops = 0;
  for (const dk of toDelete) {
    try {
      await kv.delete(dk);
      deletedCount++;
      ops++;
    } catch (err) {
      failedKeys.push(dk);
      errors.push({ key: dk, error: String(err?.message || err || 'kv_delete_failed').slice(0, 120) });
      ops++;
    }
  }
  return {
    deletedCount,
    failedKeys,
    errors,
    skippedKeys,
    remainingKeys: [...failedKeys, ...skippedKeys],
    ops
  };
}

function validateImportItem(it) {
  if (!it || typeof it !== 'object') {
    return { ok: false, error: 'Item must be an object' };
  }
  const id = typeof it.id === 'string' ? it.id.trim() : '';
  if (!ITEM_ID_RE.test(id)) {
    return { ok: false, error: `Invalid item id '${id || '(empty)'}'` };
  }
  if (it.kind !== 'bg' && it.kind !== 'costume') {
    return { ok: false, error: `Item '${id}' has invalid kind '${String(it.kind || '')}'` };
  }
  const kind = it.kind;
  const dex = kind === 'costume' ? parseInt(it.dex, 10) : 0;
  if (kind === 'costume' && (!Number.isFinite(dex) || dex <= 0 || dex > 2000)) {
    return { ok: false, error: `Costume item '${id}' has invalid dex` };
  }
  const bgKind = kind === 'bg' ? String(it.bgKind || '').trim() : '';
  if (kind === 'bg' && bgKind !== 'location' && bgKind !== 'special') {
    return { ok: false, error: `Background item '${id}' has invalid bgKind '${bgKind}'` };
  }
  const label = String(it.label || '').trim().slice(0, 48);
  const aliases = sanitizeAliases(it.aliases);
  if (label && !aliases.some((a) => a.toLowerCase() === label.toLowerCase())) {
    aliases.unshift(label);
  }
  if (aliases.length === 0) {
    return { ok: false, error: `Item '${id}' requires at least one label/alias` };
  }

  const thumbKey = it.thumbKey == null ? '' : String(it.thumbKey).trim();
  const stdKey = it.stdKey == null ? '' : String(it.stdKey).trim();
  const shinyThumbKey = it.shinyThumbKey == null ? '' : String(it.shinyThumbKey).trim();
  const shinyStdKey = it.shinyStdKey == null ? '' : String(it.shinyStdKey).trim();

  if ((thumbKey && !ASSET_KEY_RE.test(thumbKey)) || (stdKey && !ASSET_KEY_RE.test(stdKey))) {
    return { ok: false, error: `Item '${id}' has invalid normal asset key format` };
  }
  if ((shinyThumbKey && !ASSET_KEY_RE.test(shinyThumbKey)) || (shinyStdKey && !ASSET_KEY_RE.test(shinyStdKey))) {
    return { ok: false, error: `Item '${id}' has invalid shiny asset key format` };
  }
  if (Boolean(thumbKey) !== Boolean(stdKey)) {
    return { ok: false, error: `Item '${id}' must provide both thumbKey and stdKey together` };
  }
  if (Boolean(shinyThumbKey) !== Boolean(shinyStdKey)) {
    return { ok: false, error: `Item '${id}' must provide both shinyThumbKey and shinyStdKey together` };
  }
  if (kind === 'bg' && (shinyThumbKey || shinyStdKey)) {
    return { ok: false, error: `Background item '${id}' cannot have shiny asset keys` };
  }
  const hasNorm = Boolean(thumbKey && stdKey);
  const hasSh = Boolean(shinyThumbKey && shinyStdKey);
  if (!hasNorm && !hasSh) {
    return { ok: false, error: `Item '${id}' has no valid asset key pair` };
  }

  const assetKeys = [thumbKey, stdKey, shinyThumbKey, shinyStdKey].filter(Boolean);
  const cleanItem = {
    id,
    kind,
    ...(kind === 'costume' ? { dex } : { bgKind }),
    label: label || aliases[0],
    aliases,
    v: Math.max(1, parseInt(it.v, 10) || 1),
    ...(hasNorm ? { thumbKey, stdKey } : {}),
    ...(hasSh ? { shinyThumbKey, shinyStdKey } : {}),
    updatedAt: typeof it.updatedAt === 'string' && it.updatedAt ? it.updatedAt : new Date().toISOString()
  };
  return { ok: true, item: cleanItem, assetKeys };
}

async function importReceiptHmacKey(secret, usages) {
  const enc = new TextEncoder();
  return crypto.subtle.importKey(
    'raw',
    enc.encode(`ptb_import_receipt_v1:${String(secret || '')}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages
  );
}

async function signSignedReceipt(secret, payloadObj) {
  const key = await importReceiptHmacKey(secret, ['sign']);
  const payloadB64 = btoa(JSON.stringify(payloadObj));
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  const sigHex = Array.from(new Uint8Array(sigBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${payloadB64}.${sigHex}`;
}

async function verifySignedReceipt(secret, token) {
  if (typeof token !== 'string') return { ok: false, error: 'Receipt must be a string' };
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) {
    return { ok: false, error: 'Malformed receipt' };
  }
  const payloadB64 = token.slice(0, dot);
  const sigHex = token.slice(dot + 1);
  if (!/^[0-9a-f]{64}$/.test(sigHex)) {
    return { ok: false, error: 'Invalid receipt signature format' };
  }
  const sigBytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    sigBytes[i] = parseInt(sigHex.slice(i * 2, i * 2 + 2), 16);
  }
  const key = await importReceiptHmacKey(secret, ['verify']);
  const sigOk = await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(payloadB64));
  if (!sigOk) {
    return { ok: false, error: 'Receipt signature verification failed' };
  }
  let payload;
  try {
    payload = JSON.parse(atob(payloadB64));
  } catch {
    return { ok: false, error: 'Receipt payload parse failed' };
  }
  if (!payload || typeof payload !== 'object' || !Number.isFinite(payload.exp) || payload.exp < Date.now()) {
    return { ok: false, error: 'Receipt expired or invalid' };
  }
  return { ok: true, payload };
}

async function loadManifestWithStatus(kv, { kvMode = 'DEFAULT', useCache = false } = {}) {
  const now = Date.now();
  if (useCache) {
    const hit = memManifestCache.get(kvMode);
    if (hit && hit.expiresAt > now) {
      const cloned = cloneManifestForCache(hit.manifest);
      return {
        manifest: cloned,
        status: 'ok',
        parseError: '',
        packIntegrity: inspectThumbPacksIntegrity(cloned.thumbPacks, cloned.items)
      };
    }
    if (hit) memManifestCache.delete(kvMode);
  }
  const epochBefore = getMemEpoch(kvMode);
  const raw = await kv.get(CATALOG_MANIFEST_KEY);
  let manifest;
  let status = 'ok';
  let parseError = '';
  let packIntegrity = inspectThumbPacksIntegrity({}, []);
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    status = 'missing';
    manifest = { schema: 1, version: '0', updatedAt: '', aliasesVersion: '', items: [], thumbPacks: {} };
  } else {
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) {
        status = 'corrupt';
        parseError = 'manifest_items_not_array';
        manifest = { schema: 1, version: '0', updatedAt: '', aliasesVersion: '', items: [], thumbPacks: {} };
      } else {
        packIntegrity = inspectThumbPacksIntegrity(parsed.thumbPacks, parsed.items);
        manifest = {
          schema: 1,
          version: String(parsed.version || '1'),
          updatedAt: String(parsed.updatedAt || ''),
          aliasesVersion: typeof parsed.aliasesVersion === 'string' ? parsed.aliasesVersion.trim() : '',
          items: parsed.items,
          thumbPacks: sanitizeThumbPacksMap(parsed.thumbPacks)
        };
      }
    } catch (err) {
      status = 'corrupt';
      parseError = String(err?.message || 'json_parse_failed').slice(0, 120);
      manifest = { schema: 1, version: '0', updatedAt: '', aliasesVersion: '', items: [], thumbPacks: {} };
    }
  }
  // Only cache valid parsed manifests
  if (useCache && status === 'ok' && getMemEpoch(kvMode) === epochBefore) {
    memManifestCache.set(kvMode, {
      manifest: cloneManifestForCache(manifest),
      expiresAt: Date.now() + MEM_MANIFEST_TTL_MS
    });
  }
  return { manifest, status, parseError, packIntegrity };
}

async function loadManifest(kv, opts = {}) {
  const { manifest } = await loadManifestWithStatus(kv, opts);
  return manifest;
}

async function saveManifest(kv, items, { kvMode = 'DEFAULT', thumbPacks = null, aliasesVersion = '' } = {}) {
  const cleanPacks = sanitizeThumbPacksMap(thumbPacks);
  const cleanAliasesVer = typeof aliasesVersion === 'string' ? aliasesVersion.trim() : '';
  const manifest = {
    schema: 1,
    version: buildManifestVersion(),
    updatedAt: new Date().toISOString(),
    ...(cleanAliasesVer ? { aliasesVersion: cleanAliasesVer } : {}),
    items,
    ...(Object.keys(cleanPacks).length > 0 ? { thumbPacks: cleanPacks } : {})
  };
  await kv.put(CATALOG_MANIFEST_KEY, JSON.stringify(manifest));
  bumpMemEpoch(kvMode);
  memManifestCache.set(kvMode, {
    manifest: cloneManifestForCache({ ...manifest, thumbPacks: cleanPacks, aliasesVersion: cleanAliasesVer }),
    expiresAt: Date.now() + MEM_MANIFEST_TTL_MS
  });
  return manifest;
}

const WORKER_THAI_PUA_MAP = {
  '\uf700': '\u0e10', '\uf701': '\u0e34', '\uf702': '\u0e35', '\uf703': '\u0e36', '\uf704': '\u0e37',
  '\uf705': '\u0e48', '\uf706': '\u0e49', '\uf707': '\u0e4a', '\uf708': '\u0e4b', '\uf709': '\u0e4c',
  '\uf70a': '\u0e48', '\uf70b': '\u0e49', '\uf70c': '\u0e4a', '\uf70d': '\u0e4b', '\uf70e': '\u0e4c',
  '\uf70f': '\u0e0d', '\uf710': '\u0e31', '\uf711': '\u0e4d', '\uf712': '\u0e47',
  '\uf713': '\u0e48', '\uf714': '\u0e49', '\uf715': '\u0e4a', '\uf716': '\u0e4b', '\uf717': '\u0e4c',
  '\uf718': '\u0e38', '\uf719': '\u0e39', '\uf71a': '\u0e3a'
};

function normalizeThaiPuaWorker(raw) {
  return String(raw || '').replace(/[\uf700-\uf71a]/g, (ch) => WORKER_THAI_PUA_MAP[ch] || ch);
}

function sanitizeCityAliasTerm(raw) {
  return normalizeThaiPuaWorker(raw)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 48);
}

function sanitizeCityAliasEntries(rawEntries) {
  if (!Array.isArray(rawEntries)) return [];
  const out = [];
  const seenPrimary = new Map();
  for (const row of rawEntries) {
    if (!Array.isArray(row)) continue;
    const cleaned = [];
    const seenLow = new Set();
    for (let i = 0; i < row.length && cleaned.length < MAX_CITY_ALIAS_TERMS_PER_ENTRY; i++) {
      const term = sanitizeCityAliasTerm(row[i]);
      if (!term) continue;
      const low = term.toLowerCase();
      // Preserve positional slots 0..5 for [en, ja, zh-TW, ko, th, de], deduplicate extras (>=6)
      if (cleaned.length >= 6 && seenLow.has(low)) continue;
      seenLow.add(low);
      cleaned.push(term);
    }
    if (seenLow.size < 2) continue;
    const primaryKey = cleaned[0].toLowerCase();
    if (!primaryKey) continue;
    if (seenPrimary.has(primaryKey)) {
      const prev = out[seenPrimary.get(primaryKey)];
      const prevSet = new Set(prev.map((x) => x.toLowerCase()));
      for (const t of cleaned) {
        if (prev.length >= MAX_CITY_ALIAS_TERMS_PER_ENTRY) break;
        if (!prevSet.has(t.toLowerCase())) {
          prevSet.add(t.toLowerCase());
          prev.push(t);
        }
      }
      continue;
    }
    seenPrimary.set(primaryKey, out.length);
    out.push(cleaned);
    if (out.length >= MAX_CITY_ALIAS_ENTRIES) break;
  }
  return out;
}

function mergeCityAliasEntries(existingEntries, incomingEntries) {
  const result = existingEntries.map((row) => [...row]);
  const indexByKey = new Map();
  result.forEach((row, idx) => {
    const k = String(row[0] || '').trim().toLowerCase();
    if (k && !indexByKey.has(k)) indexByKey.set(k, idx);
  });
  for (const row of incomingEntries) {
    const k = String(row[0] || '').trim().toLowerCase();
    if (!k) continue;
    if (!indexByKey.has(k)) {
      if (result.length >= MAX_CITY_ALIAS_ENTRIES) break;
      indexByKey.set(k, result.length);
      result.push([...row]);
    } else {
      const target = result[indexByKey.get(k)];
      const existingSet = new Set(target.map((x) => x.toLowerCase()));
      for (const term of row) {
        if (target.length >= MAX_CITY_ALIAS_TERMS_PER_ENTRY) break;
        const low = term.toLowerCase();
        if (!existingSet.has(low)) {
          existingSet.add(low);
          target.push(term);
        }
      }
    }
  }
  result.sort((a, b) => String(a[0] || '').toLowerCase().localeCompare(String(b[0] || '').toLowerCase()));
  return result;
}

function addNewCityAliasEntries(existingEntries, incomingEntries) {
  const result = existingEntries.map((row) => [...row]);
  const existingPrimary = new Set();
  const existingJa = new Set();
  for (const row of result) {
    const p0 = String(row[0] || '').trim().toLowerCase();
    if (p0) existingPrimary.add(p0);
    const p1 = String(row[1] || '').trim().toLowerCase();
    if (p1 && p1.length >= 2 && p1 !== p0) existingJa.add(p1);
  }
  const addedCities = [];
  const skippedCities = [];
  for (const row of incomingEntries) {
    const p0 = String(row[0] || '').trim().toLowerCase();
    const p1 = String(row[1] || '').trim().toLowerCase();
    if (!p0) continue;
    const dupByPrimary = existingPrimary.has(p0) || row.some((t) => existingPrimary.has(String(t || '').trim().toLowerCase()));
    const dupByJa = Boolean(p1 && p1.length >= 2 && p1 !== p0 && existingJa.has(p1));
    if (dupByPrimary || dupByJa) {
      skippedCities.push(row[0]);
      continue;
    }
    if (result.length >= MAX_CITY_ALIAS_ENTRIES) {
      skippedCities.push(row[0]);
      continue;
    }
    result.push([...row]);
    existingPrimary.add(p0);
    if (p1 && p1.length >= 2 && p1 !== p0) existingJa.add(p1);
    addedCities.push(row[0]);
  }
  if (addedCities.length > 0) {
    result.sort((a, b) => String(a[0] || '').toLowerCase().localeCompare(String(b[0] || '').toLowerCase()));
  }
  return {
    entries: result,
    addedCount: addedCities.length,
    skippedCount: skippedCities.length,
    addedCities,
    skippedCities
  };
}

async function loadCityAliases(kv, { kvMode = 'DEFAULT', useCache = false } = {}) {
  const now = Date.now();
  if (useCache) {
    const hit = memCityAliasesCache.get(kvMode);
    if (hit && hit.expiresAt > now) {
      return { doc: hit.doc, rawJson: hit.rawJson, etag: hit.etag, status: 'ok', parseError: '' };
    }
    if (hit) memCityAliasesCache.delete(kvMode);
  }
  const epochBefore = getMemEpoch(kvMode);
  const raw = await kv.get(CATALOG_CITY_ALIASES_KEY);
  let doc;
  let status = 'ok';
  let parseError = '';
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    status = 'missing';
    doc = { schema: 1, version: '0', updatedAt: '', entries: [] };
  } else {
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.entries)) {
        status = 'corrupt';
        parseError = 'city_aliases_entries_not_array';
        doc = { schema: 1, version: '0', updatedAt: '', entries: [] };
      } else {
        doc = {
          schema: 1,
          version: String(parsed.version || '1'),
          updatedAt: String(parsed.updatedAt || ''),
          entries: sanitizeCityAliasEntries(parsed.entries)
        };
      }
    } catch (err) {
      status = 'corrupt';
      parseError = String(err?.message || 'json_parse_failed').slice(0, 120);
      doc = { schema: 1, version: '0', updatedAt: '', entries: [] };
    }
  }
  const rawJson = JSON.stringify(doc);
  const etag = `"${doc.version}"`;
  if (useCache && status === 'ok' && getMemEpoch(kvMode) === epochBefore) {
    memCityAliasesCache.set(kvMode, {
      doc,
      rawJson,
      etag,
      expiresAt: Date.now() + MEM_CITY_ALIASES_TTL_MS
    });
  }
  return { doc, rawJson, etag, status, parseError };
}

async function saveCityAliases(kv, entries, { kvMode = 'DEFAULT' } = {}) {
  const cleanEntries = sanitizeCityAliasEntries(entries);
  const doc = {
    schema: 1,
    version: buildManifestVersion(),
    updatedAt: new Date().toISOString(),
    entries: cleanEntries
  };
  const rawJson = JSON.stringify(doc);
  const byteLength = new TextEncoder().encode(rawJson).length;
  if (byteLength > MAX_CITY_ALIASES_BYTES) {
    const err = new Error(`City aliases payload exceeds ${MAX_CITY_ALIASES_BYTES} bytes (got ${byteLength})`);
    err.status = 413;
    throw err;
  }
  await kv.put(CATALOG_CITY_ALIASES_KEY, rawJson);
  bumpMemEpoch(kvMode);
  const etag = `"${doc.version}"`;
  memCityAliasesCache.set(kvMode, {
    doc,
    rawJson,
    etag,
    expiresAt: Date.now() + MEM_CITY_ALIASES_TTL_MS
  });
  return { doc, rawJson, etag, byteLength };
}

function sanitizeAliases(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : String(raw || '')
        .split(/[,、\n]+/)
        .map((s) => s.trim());
  const out = [];
  const seen = new Set();
  for (const a of arr) {
    const s = String(a || '').trim().slice(0, 48);
    if (!s) continue;
    const low = s.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(s);
    if (out.length >= 24) break;
  }
  return out;
}

function isValidDataUrl(s) {
  return typeof s === 'string' && s.startsWith('data:image/') && s.length <= 1_800_000;
}


// Cloudflare Workers KV Free-Tier Daily Limits (resets daily at 00:00 UTC / 09:00 JST)
const CF_KV_FREE_LIMITS = {
  read: 100000,
  write: 1000,
  delete: 1000,
  list: 1000,
  storageBytes: 1073741824 // 1 GiB
};

async function queryCloudflareKvQuota(env, kvMode) {
  const accountId = String(env.CF_ACCOUNT_ID || '').trim();
  const apiToken = String(env.CF_API_TOKEN || '').trim();
  const namespaceId = String(env.CF_KV_NAMESPACE_ID || '').trim();

  const now = new Date();
  const todayUtc = now.toISOString().slice(0, 10);
  const nextUtcMidnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));

  if (!accountId || !apiToken) {
    return {
      status: 200,
      payload: {
        ok: true,
        configured: false,
        kvMode,
        dateUtc: todayUtc,
        resetAtUtc: nextUtcMidnight.toISOString(),
        limits: CF_KV_FREE_LIMITS
      }
    };
  }

  const runGraphQl = async (storageDimField) => {
    const filterExpr = namespaceId
      ? '{ date_geq: $today, date_leq: $today, namespaceId: $nsId }'
      : '{ date_geq: $today, date_leq: $today }';
    const varDecl = namespaceId
      ? '$accountTag: string!, $today: Date!, $nsId: string!'
      : '$accountTag: string!, $today: Date!';
    const query = `query KvDailyQuota(${varDecl}) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          ops: kvOperationsAdaptiveGroups(filter: ${filterExpr}, limit: 1000) {
            sum { requests }
            dimensions { actionType }
          }
          storage: kvStorageAdaptiveGroups(filter: ${filterExpr}, limit: 1000) {
            max { keyCount byteCount }
            dimensions { ${storageDimField} }
          }
        }
      }
    }`;
    const variables = namespaceId
      ? { accountTag: accountId, today: todayUtc, nsId: namespaceId }
      : { accountTag: accountId, today: todayUtc };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const resp = await fetch('https://api.cloudflare.com/client/v4/graphql', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ query, variables }),
        signal: ctrl.signal
      });
      const json = await resp.json().catch(() => null);
      return { httpOk: resp.ok, status: resp.status, json };
    } finally {
      clearTimeout(timer);
    }
  };

  let gqlRes;
  try {
    // Group storage by namespaceId first so account-wide sum adds all namespaces accurately
    gqlRes = await runGraphQl('namespaceId');
    if (gqlRes.httpOk && Array.isArray(gqlRes.json?.errors) && gqlRes.json.errors.length > 0) {
      // Fallback to date dimension if namespaceId is not exposed on kvStorageAdaptiveGroups
      const fallbackRes = await runGraphQl('date');
      if (fallbackRes.httpOk && (!Array.isArray(fallbackRes.json?.errors) || fallbackRes.json.errors.length === 0)) {
        gqlRes = fallbackRes;
      }
    }
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return {
      status: 504,
      payload: {
        error: isTimeout
          ? 'Cloudflare Analytics API がタイムアウトしました'
          : `Cloudflare Analytics API への接続に失敗しました (${err?.message || 'network'})`
      }
    };
  }

  if (!gqlRes.httpOk || !gqlRes.json) {
    return {
      status: 502,
      payload: {
        error: `Cloudflare API エラー (HTTP ${gqlRes.status}) — CF_API_TOKEN / CF_ACCOUNT_ID を確認してください`
      }
    };
  }

  if (Array.isArray(gqlRes.json.errors) && gqlRes.json.errors.length > 0) {
    const firstMsg = gqlRes.json.errors[0]?.message || 'GraphQL error';
    return {
      status: 502,
      payload: {
        error: `Cloudflare Analytics クエリエラー: ${firstMsg}`
      }
    };
  }

  const acct = gqlRes.json?.data?.viewer?.accounts?.[0] || {};
  const opsRows = Array.isArray(acct.ops) ? acct.ops : [];
  const storageRows = Array.isArray(acct.storage) ? acct.storage : [];

  const used = { read: 0, write: 0, delete: 0, list: 0 };
  for (const row of opsRows) {
    const act = String(row?.dimensions?.actionType || '').toLowerCase();
    const reqs = Number(row?.sum?.requests) || 0;
    if (act === 'read') used.read += reqs;
    else if (act === 'write') used.write += reqs;
    else if (act === 'delete') used.delete += reqs;
    else if (act === 'list') used.list += reqs;
  }

  let keyCount = 0;
  let byteCount = 0;
  for (const row of storageRows) {
    keyCount += Number(row?.max?.keyCount) || 0;
    byteCount += Number(row?.max?.byteCount) || 0;
  }

  const remaining = {
    read: Math.max(0, CF_KV_FREE_LIMITS.read - used.read),
    write: Math.max(0, CF_KV_FREE_LIMITS.write - used.write),
    delete: Math.max(0, CF_KV_FREE_LIMITS.delete - used.delete),
    list: Math.max(0, CF_KV_FREE_LIMITS.list - used.list)
  };

  return {
    status: 200,
    payload: {
      ok: true,
      configured: true,
      kvMode,
      scope: namespaceId ? 'namespace' : 'account',
      namespaceId: namespaceId || undefined,
      dateUtc: todayUtc,
      resetAtUtc: nextUtcMidnight.toISOString(),
      fetchedAt: now.toISOString(),
      used,
      remaining,
      limits: CF_KV_FREE_LIMITS,
      storage: { keyCount, byteCount }
    }
  };
}



// Sharing mode (multiple people) (v1.8.8): members share one Worker/KV and
// UPLOAD_KEY. Each member has an owner id (X-PT-Owner header). The first
// registered member is the legacy owner and keeps the pre-sharing keys
// (bak_slot_*, owner-less inbox/board/push records). Later members get
// separate namespaces. Once sharing has started (registry exists), host
// routes require the owner header; a missing/invalid header is rejected
// instead of silently falling back to legacy-owner access. A registry that
// cannot be read or fails validation is fail-closed (503), never treated
// as "sharing not started", so a transient KV error cannot overwrite it.
const SHARED_MEMBERS_KEY = 'shared_members_v1';
const OWNER_ID_RE = /^[a-z0-9][a-z0-9-]{3,31}$/;

function getOwnerId(request) {
  const raw = String(request.headers.get('X-PT-Owner') || '').trim().toLowerCase();
  return OWNER_ID_RE.test(raw) ? raw : '';
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function parseSharedRegistry(raw) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.members)) return null;
  const legacyOwnerId = String(parsed.legacyOwnerId || '');
  if (!OWNER_ID_RE.test(legacyOwnerId)) return null;
  if (!Object.prototype.hasOwnProperty.call(parsed.members, legacyOwnerId)) return null;
  for (const [mid, m] of Object.entries(parsed.members)) {
    if (!OWNER_ID_RE.test(mid) || !isPlainObject(m) || typeof m.name !== 'string' || !m.name.trim()) return null;
  }
  return { legacyOwnerId, members: parsed.members };
}

// status: 'none' (key absent = sharing not started) | 'ok' | 'broken'
// (read error or invalid content: fail-closed, do not overwrite).
async function loadSharedRegistryState(env) {
  if (!env.MEDIA_KV) return { status: 'broken', registry: null };
  let raw;
  try {
    raw = await env.MEDIA_KV.get(SHARED_MEMBERS_KEY);
  } catch {
    return { status: 'broken', registry: null };
  }
  if (raw === null || raw === undefined || raw === '') return { status: 'none', registry: null };
  const registry = parseSharedRegistry(raw);
  return registry ? { status: 'ok', registry } : { status: 'broken', registry: null };
}

// Host personal routes that require an owner context once sharing started.
function isHostPersonalRoute(method, parts) {
  if (parts[0] === 'upload') return method === 'POST';
  if (parts[0] === 'inbox') {
    if (parts[1] === 'create') return method === 'POST';
    if (parts[2] === 'bans') return method === 'GET';
    if (parts[2] === 'unban') return method === 'POST';
    // __ping__ is the connection test (no data): exempt so a new member
    // can verify/save the connection before registering for sharing.
    if (parts[1] && !parts[2]) return method === 'GET' && parts[1] !== '__ping__';
    return false;
  }
  if (parts[0] === 'board') return method === 'POST' && parts[1] === 'publish';
  if (parts[0] === 'push') return true;
  if (parts[0] === 'backup') return true;
  return false;
}

async function requireOwnerContext(request, env) {
  const ownerId = getOwnerId(request);
  const state = await loadSharedRegistryState(env);
  if (state.status === 'broken') {
    return { ok: false, resp: jsonResp({ ok: false, error: 'shared_registry_unavailable' }, 503, { 'Cache-Control': 'no-store' }) };
  }
  if (state.status === 'ok' && !ownerId) {
    return { ok: false, resp: jsonResp({ ok: false, error: 'shared_owner_required' }, 403, { 'Cache-Control': 'no-store' }) };
  }
  return { ok: true, ownerId, registry: state.registry, shared: state.status === 'ok' };
}

function resolveBackupSlotPrefix(ownerId, registry) {
  if (!ownerId || !registry || registry.legacyOwnerId === ownerId) return BACKUP_SLOT_PREFIX;
  return `bak_${ownerId}_slot_`;
}

function isOwnerAllowed(recordOwnerId, requestOwnerId, registry) {
  const rec = String(recordOwnerId || '');
  if (rec) return rec === requestOwnerId;
  // Owner-less legacy record: only the legacy owner (or pre-sharing) may read it.
  if (!registry) return true;
  return registry.legacyOwnerId === requestOwnerId;
}

function isPushSubOwnedBy(sub, ownerId, registry) {
  const subOwner = String(sub?.ownerId || '');
  if (subOwner) return subOwner === ownerId;
  // Owner-less subscription: legacy owner (or pre-sharing) only.
  if (!registry) return true;
  return registry.legacyOwnerId === ownerId;
}

// ============================================================================
// Web Push (RFC 8292 VAPID Payloadless Wake-Up) & Media/Inbox Guards (v1.8.2)
// Zero extra Cloudflare Secrets required: ECDSA P-256 VAPID keypair auto-generated
// on first use and stored in MEDIA_KV (push_vapid_v1).
// Subscriptions are stored as per-endpoint keys (push_sub_<hash24>) so concurrent
// subscribe / unsubscribe / prune operations never overwrite each other.
// ============================================================================
const PUSH_KEY_PREFIX = 'push_';
const PUSH_VAPID_KEY = 'push_vapid_v1';
const PUSH_SUB_KEY_PREFIX = 'push_sub_';
const PUSH_LEGACY_SUBS_KEY = 'push_subs_v1';
const PUSH_MAX_SUBS = 3;
const PUSH_VAPID_MEM_TTL_MS = 60 * 1000;
const PUSH_LIST_OVERLAY_TTL_MS = 60 * 1000;
const PUSH_VAPID_SUBJECT = 'https://racerangler.github.io/tools/poketrade/';
const INBOX_SUBMIT_WINDOW_MS = 60 * 1000;
const INBOX_SUBMIT_MAX_PER_WINDOW = 20;
const INBOX_AUTH_FAIL_MAX_PER_WINDOW = 10;
// Plan A (v1.8.6): Worker-only tiered silent BAN + Push stop/cooldown + host admin API
// Uses salted SHA-256 hash of CF-Connecting-IP (never stores raw IP; no X-Forwarded-For fallback for hashing)
const INBOX_BURST_WINDOW_MS = 15 * 1000;           // Per-isolate burst window
const INBOX_BURST_MAX_PER_WINDOW = 3;              // 4th+ within 15s -> silent drop (0 KV Write)
const INBOX_PUSH_COOLDOWN_MS = 2 * 60 * 1000;      // Save edit, skip Push within 2m of last Push
const INBOX_SHORT_WINDOW_MS = 10 * 60 * 1000;      // 10-minute rolling window
const INBOX_SHORT_PUSH_STOP_MAX = 6;               // 1..6 in 10m: save + Push (2m cd); 7..10: save only (Push stop)
const INBOX_SHORT_WINDOW_MAX = 10;                 // 11th+ in 10m -> silent BAN
const INBOX_DAY_WINDOW_MS = 24 * 60 * 60 * 1000;   // 24-hour rolling window
const INBOX_DAY_WINDOW_MAX = 15;                   // 16th+ in 24h -> silent BAN
const INBOX_MUTE_FIRST_MS = 30 * 60 * 1000;        // 1st silent BAN: 30 minutes
const INBOX_MUTE_REPEAT_MS = 6 * 60 * 60 * 1000;   // Repeat silent BAN: 6 hours
const MEM_INBOX_MUTE_OVERLAY_MS = 60 * 1000;       // 60s RAM overlay so cross-isolate unban takes effect <=60s
const INBOX_MAX_SEND_LOG_ENTRIES = 64;             // Cap tracked senders inside ibx_<id>
const INBOX_SENDER_HASH_RE = /^[0-9a-f]{12,24}$/;

// Strict media bundle key allowlist: randomId(7) produces [a-z0-9] only (never '_').
// Structurally blocks all reserved prefixes (cat_, ibx_, brd_, bak_, push_, push_sub_, etc.).
function isSafeMediaKey(id) {
  const s = String(id || '').trim();
  if (!/^[a-zA-Z0-9-]{4,32}$/.test(s)) return false;
  if (
    s.startsWith('cat_') ||
    s.startsWith('ibx_') ||
    s.startsWith(BOARD_KEY_PREFIX) ||
    s.startsWith(BACKUP_KEY_PREFIX) ||
    s.startsWith(PUSH_KEY_PREFIX) ||
    s.startsWith('shared_')
  ) {
    return false;
  }
  return true;
}

const ALLOWED_PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'push.apple.com',
  'push.services.mozilla.com',
  'notify.windows.com',
  'push.samsungosp.com',
  'push-api.cloud.huawei.com',
  'webpush.opera.com'
];

let memPushVapidCache = null; // { publicKey, privateJwk, expiresAt }
// Short 60s isolate overlay to bridge Cloudflare KV list() eventual consistency
const memRecentPushSubs = new Map();  // key -> { record, expiresAt }
const memDeletedPushKeys = new Map(); // key -> expiresAt
const memInboxSubmitMap = new Map();   // ip -> { count, resetAt }
const memInboxAuthFailMap = new Map(); // ip -> { count, resetAt }
const memInboxBurstMap = new Map();    // `${inboxId}:${senderHash}` -> { count, resetAt }
const memInboxMuteMap = new Map();     // `${inboxId}:${senderHash}` -> mutedUntilMs

function checkMapWindowLimit(map, key, maxPerWindow, windowMs) {
  const now = Date.now();
  const k = String(key || 'unknown');
  if (map.size > 1500) {
    for (const [ek, ev] of map.entries()) {
      if (!ev || now >= ev.resetAt) map.delete(ek);
    }
  }
  const cur = map.get(k);
  if (!cur || now >= cur.resetAt) {
    map.set(k, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (cur.count >= maxPerWindow) return false;
  cur.count += 1;
  return true;
}

function isMapWindowExceeded(map, key, maxPerWindow) {
  const now = Date.now();
  const cur = map.get(String(key || 'unknown'));
  if (!cur || now >= cur.resetAt) return false;
  return cur.count >= maxPerWindow;
}

function checkInboxSubmitRateLimit(ip) {
  return checkMapWindowLimit(memInboxSubmitMap, ip, INBOX_SUBMIT_MAX_PER_WINDOW, INBOX_SUBMIT_WINDOW_MS);
}

function recordInboxAuthFail(ip) {
  return checkMapWindowLimit(memInboxAuthFailMap, ip, INBOX_AUTH_FAIL_MAX_PER_WINDOW, INBOX_SUBMIT_WINDOW_MS);
}

function isInboxAuthLocked(ip) {
  return isMapWindowExceeded(memInboxAuthFailMap, ip, INBOX_AUTH_FAIL_MAX_PER_WINDOW);
}

function getInboxClientIp(request) {
  return String(request.headers.get('CF-Connecting-IP') || '').trim();
}

async function hashInboxSender(salt, inboxId, clientIp) {
  const src = `${String(salt || 'poketrade-inbox')}:${String(inboxId || '')}:${String(clientIp || 'unknown')}`;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(src));
  const bytes = new Uint8Array(buf);
  let hex = '';
  for (let i = 0; i < 8; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

function getInboxSenderMemMutedUntil(inboxId, senderHash, now = Date.now()) {
  const key = `${inboxId}:${senderHash}`;
  const exp = memInboxMuteMap.get(key);
  if (!exp) return 0;
  if (now >= exp) {
    memInboxMuteMap.delete(key);
    return 0;
  }
  return exp;
}

function setInboxSenderMemMutedUntil(inboxId, senderHash, mutedUntil, now = Date.now()) {
  if (memInboxMuteMap.size > 1500) {
    for (const [k, exp] of memInboxMuteMap.entries()) {
      if (!exp || now >= exp) memInboxMuteMap.delete(k);
    }
    if (memInboxMuteMap.size > 3000) memInboxMuteMap.clear();
  }
  // Cap RAM mute overlay to 60s so cross-isolate host unban propagates promptly
  const cappedUntil = Math.min(mutedUntil, now + MEM_INBOX_MUTE_OVERLAY_MS);
  if (cappedUntil > now) {
    memInboxMuteMap.set(`${inboxId}:${senderHash}`, cappedUntil);
  }
}

function clearInboxSenderMemState(inboxId, senderHash = '') {
  if (senderHash) {
    const key = `${inboxId}:${senderHash}`;
    memInboxMuteMap.delete(key);
    memInboxBurstMap.delete(key);
    return;
  }
  const prefix = `${inboxId}:`;
  for (const k of Array.from(memInboxMuteMap.keys())) {
    if (k.startsWith(prefix)) memInboxMuteMap.delete(k);
  }
  for (const k of Array.from(memInboxBurstMap.keys())) {
    if (k.startsWith(prefix)) memInboxBurstMap.delete(k);
  }
}

function checkInboxBurstLimit(inboxId, senderHash) {
  return checkMapWindowLimit(
    memInboxBurstMap,
    `${inboxId}:${senderHash}`,
    INBOX_BURST_MAX_PER_WINDOW,
    INBOX_BURST_WINDOW_MS
  );
}

function pruneAndNormalizeInboxSendLog(rawLog, now = Date.now()) {
  const out = {};
  if (!rawLog || typeof rawLog !== 'object' || Array.isArray(rawLog)) return out;
  const kept = [];
  for (const [hash, ent] of Object.entries(rawLog)) {
    if (!INBOX_SENDER_HASH_RE.test(hash) || !ent || typeof ent !== 'object') continue;
    const rawMu = Number(ent.mu) || 0;
    const muteExpired = rawMu > 0 && rawMu <= now;
    const mu = rawMu > now ? rawMu : 0;
    // Clear pre-ban history once a mute expires (including legacy v1.8.5 records) to prevent instant re-BAN
    const h = muteExpired
      ? []
      : (Array.isArray(ent.h) ? ent.h : [])
          .map((t) => Number(t))
          .filter((t) => Number.isFinite(t) && t > 0 && now - t < INBOX_DAY_WINDOW_MS)
          .sort((a, b) => a - b)
          .slice(-(INBOX_DAY_WINDOW_MAX + 2));
    const lpRaw = Number(ent.lp) || 0;
    const lp = lpRaw > 0 && now - lpRaw < INBOX_DAY_WINDOW_MS ? lpRaw : 0;
    const lsRaw = Number(ent.ls) || (muteExpired ? rawMu : 0);
    const ls = lsRaw > 0 && (lsRaw > now || now - lsRaw < INBOX_DAY_WINDOW_MS) ? lsRaw : 0;
    const scRaw = Math.max(0, Math.min(10, Math.floor(Number(ent.sc) || 0)));
    const sc = (mu > 0 || ls > 0 || h.length > 0) ? scRaw : 0;
    if (!h.length && !mu && !lp && !ls) continue;
    const latestTs = Math.max(h.length ? h[h.length - 1] : 0, lp, mu, ls);
    kept.push([hash, { h, lp, mu, sc, ls }, latestTs]);
  }
  kept.sort((a, b) => b[2] - a[2]);
  for (const [hash, val] of kept.slice(0, INBOX_MAX_SEND_LOG_ENTRIES)) {
    out[hash] = val;
  }
  return out;
}

function buildInboxPolicySummary() {
  return {
    burstWindowSec: Math.round(INBOX_BURST_WINDOW_MS / 1000),
    burstMax: INBOX_BURST_MAX_PER_WINDOW,
    pushCooldownSec: Math.round(INBOX_PUSH_COOLDOWN_MS / 1000),
    shortWindowSec: Math.round(INBOX_SHORT_WINDOW_MS / 1000),
    shortPushStopMax: INBOX_SHORT_PUSH_STOP_MAX,
    shortBanMax: INBOX_SHORT_WINDOW_MAX,
    dayWindowSec: Math.round(INBOX_DAY_WINDOW_MS / 1000),
    dayBanMax: INBOX_DAY_WINDOW_MAX,
    muteFirstSec: Math.round(INBOX_MUTE_FIRST_MS / 1000),
    muteRepeatSec: Math.round(INBOX_MUTE_REPEAT_MS / 1000)
  };
}

function summarizeInboxSendLog(rawLog, now = Date.now()) {
  const sendLog = pruneAndNormalizeInboxSendLog(rawLog, now);
  const senders = [];
  let activeBanCount = 0;
  for (const [hash, ent] of Object.entries(sendLog)) {
    const count10m = ent.h.filter((t) => now - t < INBOX_SHORT_WINDOW_MS).length;
    const count24h = ent.h.length;
    const muted = ent.mu > now;
    if (muted) activeBanCount += 1;
    const lastAt = Math.max(ent.h.length ? ent.h[ent.h.length - 1] : 0, ent.lp || 0, ent.mu || 0, ent.ls || 0);
    senders.push({
      hash,
      muted,
      mutedUntil: muted ? ent.mu : 0,
      remainingSec: muted ? Math.ceil((ent.mu - now) / 1000) : 0,
      strikes: ent.sc || 0,
      lastStrikeAt: ent.ls || 0,
      count10m,
      count24h,
      pushStopped: muted || count10m >= INBOX_SHORT_PUSH_STOP_MAX,
      lastPushAt: ent.lp || 0,
      lastAt
    });
  }
  senders.sort((a, b) => {
    if (a.muted !== b.muted) return a.muted ? -1 : 1;
    if (a.muted && b.muted && a.mutedUntil !== b.mutedUntil) return b.mutedUntil - a.mutedUntil;
    return (b.lastAt || 0) - (a.lastAt || 0);
  });
  return { sendLog, senders, activeBanCount, totalTracked: senders.length };
}

function evaluateInboxSenderPolicy(record, inboxId, senderHash, now = Date.now()) {
  const sendLog = pruneAndNormalizeInboxSendLog(record?.sendLog, now);
  const cur = sendLog[senderHash] || { h: [], lp: 0, mu: 0, sc: 0, ls: 0 };

  if (cur.mu > now) {
    setInboxSenderMemMutedUntil(inboxId, senderHash, cur.mu, now);
    return { action: 'muted_kv', mutedUntil: cur.mu, sendLog };
  }

  const recent10m = cur.h.filter((t) => now - t < INBOX_SHORT_WINDOW_MS);
  const recent24h = cur.h.filter((t) => now - t < INBOX_DAY_WINDOW_MS);
  if (recent10m.length >= INBOX_SHORT_WINDOW_MAX || recent24h.length >= INBOX_DAY_WINDOW_MAX) {
    const strikes = Math.min(10, (cur.sc || 0) + 1);
    const muteMs = strikes >= 2 ? INBOX_MUTE_REPEAT_MS : INBOX_MUTE_FIRST_MS;
    const mutedUntil = now + muteMs;
    // Reset h on BAN so post-mute submissions recover cleanly while keeping sc/ls for 24h escalation
    sendLog[senderHash] = { h: [], lp: cur.lp || 0, mu: mutedUntil, sc: strikes, ls: mutedUntil };
    setInboxSenderMemMutedUntil(inboxId, senderHash, mutedUntil, now);
    return {
      action: 'ban_now',
      mutedUntil,
      strikes,
      sendLog: pruneAndNormalizeInboxSendLog(sendLog, now)
    };
  }

  const shouldPushByCount = recent10m.length < INBOX_SHORT_PUSH_STOP_MAX;
  const shouldPushByCooldown = !cur.lp || (now - cur.lp) >= INBOX_PUSH_COOLDOWN_MS;
  const shouldPush = shouldPushByCount && shouldPushByCooldown;
  const pushReason = shouldPush ? '' : (!shouldPushByCount ? 'push_stop' : 'cooldown');
  sendLog[senderHash] = {
    h: [...recent24h, now],
    lp: shouldPush ? now : (cur.lp || 0),
    mu: 0,
    sc: cur.sc || 0,
    ls: cur.ls || 0
  };
  return {
    action: 'allow',
    shouldPush,
    pushReason,
    sendLog: pruneAndNormalizeInboxSendLog(sendLog, now)
  };
}

function isAllowedPushEndpoint(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s || s.length > 2048) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    if (u.port !== '') return false;
    if (u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.localhost') || /^\d+(?:\.\d+){3}$/.test(host) || host.includes(':')) {
      return false;
    }
    return ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith('.' + suffix));
  } catch {
    return false;
  }
}

function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64url) {
  const s = String(b64url || '').trim();
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  try {
    const pad = '='.repeat((4 - (s.length % 4)) % 4);
    const bin = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function strToBase64Url(str) {
  return bytesToBase64Url(new TextEncoder().encode(str));
}

async function pushSubKeyForEndpoint(endpoint) {
  const hashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(endpoint || '').trim()));
  const bytes = new Uint8Array(hashBuf);
  let hex = '';
  for (let i = 0; i < 12; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return `${PUSH_SUB_KEY_PREFIX}${hex}`;
}

function sweepPushMemOverlays(now = Date.now()) {
  for (const [k, v] of memRecentPushSubs.entries()) {
    if (!v || now >= v.expiresAt) memRecentPushSubs.delete(k);
  }
  for (const [k, exp] of memDeletedPushKeys.entries()) {
    if (!exp || now >= exp) memDeletedPushKeys.delete(k);
  }
}

function isValidVapidRecord(parsed) {
  if (!parsed || typeof parsed.publicKey !== 'string' || !parsed.privateJwk || typeof parsed.privateJwk !== 'object') {
    return false;
  }
  const pubBytes = base64UrlToBytes(parsed.publicKey);
  if (!pubBytes || pubBytes.length !== 65 || pubBytes[0] !== 0x04) return false;
  const jwk = parsed.privateJwk;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') return false;
  const dBytes = base64UrlToBytes(jwk.d);
  const xBytes = base64UrlToBytes(jwk.x);
  const yBytes = base64UrlToBytes(jwk.y);
  if (!dBytes || dBytes.length !== 32 || !xBytes || xBytes.length !== 32 || !yBytes || yBytes.length !== 32) {
    return false;
  }
  for (let i = 0; i < 32; i++) {
    if (pubBytes[1 + i] !== xBytes[i] || pubBytes[33 + i] !== yBytes[i]) return false;
  }
  return true;
}

function derEcdsaToRaw64(sigBytes) {
  if (sigBytes.length === 64) return sigBytes;
  if (sigBytes.length < 8 || sigBytes[0] !== 0x30) return sigBytes;
  let offset = 2;
  if (sigBytes[1] & 0x80) {
    offset = 2 + (sigBytes[1] & 0x7f);
  }
  if (sigBytes[offset] !== 0x02) return sigBytes;
  const rLen = sigBytes[offset + 1];
  const rStart = offset + 2;
  const rBytes = sigBytes.slice(rStart, rStart + rLen);
  offset = rStart + rLen;
  if (sigBytes[offset] !== 0x02) return sigBytes;
  const sLen = sigBytes[offset + 1];
  const sStart = offset + 2;
  const sBytes = sigBytes.slice(sStart, sStart + sLen);

  const out = new Uint8Array(64);
  const rTrim = rBytes.length > 32 ? rBytes.slice(rBytes.length - 32) : rBytes;
  const sTrim = sBytes.length > 32 ? sBytes.slice(sBytes.length - 32) : sBytes;
  out.set(rTrim, 32 - rTrim.length);
  out.set(sTrim, 64 - sTrim.length);
  return out;
}

async function loadExistingVapidKeys(env, { bypassMemCache = false } = {}) {
  const now = Date.now();
  if (!bypassMemCache && memPushVapidCache && memPushVapidCache.expiresAt > now) {
    return memPushVapidCache;
  }
  if (!env.MEDIA_KV) return null;
  const existingStr = await env.MEDIA_KV.get(PUSH_VAPID_KEY);
  if (!existingStr) return null;
  try {
    const parsed = JSON.parse(existingStr);
    if (isValidVapidRecord(parsed)) {
      memPushVapidCache = {
        publicKey: parsed.publicKey,
        privateJwk: parsed.privateJwk,
        expiresAt: now + PUSH_VAPID_MEM_TTL_MS
      };
      return memPushVapidCache;
    }
  } catch {}
  return null;
}

async function getOrCreateVapidKeys(env, { bypassMemCache = false } = {}) {
  if (!env.MEDIA_KV) throw new Error('MEDIA_KV not bound');
  const existing = await loadExistingVapidKeys(env, { bypassMemCache });
  if (existing) return existing;

  const now = Date.now();
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const publicKey = bytesToBase64Url(pubRaw);
  const privateJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const stored = { v: 1, publicKey, privateJwk, createdAt: now };
  await env.MEDIA_KV.put(PUSH_VAPID_KEY, JSON.stringify(stored));
  memPushVapidCache = { publicKey, privateJwk, expiresAt: now + PUSH_VAPID_MEM_TTL_MS };
  return memPushVapidCache;
}

// Per-endpoint key listing (race-free across devices) with 60s isolate overlay for list() lag
async function listHostPushSubs(env) {
  if (!env.MEDIA_KV) return [];
  const now = Date.now();
  sweepPushMemOverlays(now);

  const keyMetaMap = new Map(); // key -> updatedAt
  if (typeof env.MEDIA_KV.list === 'function') {
    const listed = await env.MEDIA_KV.list({ prefix: PUSH_SUB_KEY_PREFIX, limit: 32 });
    for (const k of listed?.keys || []) {
      if (!k?.name || memDeletedPushKeys.has(k.name)) continue;
      keyMetaMap.set(k.name, Number(k.metadata?.updatedAt || 0));
    }
  }
  for (const [k, entry] of memRecentPushSubs.entries()) {
    if (entry && entry.expiresAt > now && !memDeletedPushKeys.has(k)) {
      keyMetaMap.set(k, Number(entry.record?.updatedAt || 0));
    }
  }

  const keys = Array.from(keyMetaMap.keys());
  const rows = await Promise.all(
    keys.map(async (key) => {
      const mem = memRecentPushSubs.get(key);
      if (mem && mem.expiresAt > now && mem.record && isAllowedPushEndpoint(mem.record.endpoint)) {
        return { key, ...mem.record };
      }
      const raw = await env.MEDIA_KV.get(key);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw);
        if (parsed && isAllowedPushEndpoint(parsed.endpoint)) {
          return {
            key,
            endpoint: parsed.endpoint,
            ua: String(parsed.ua || '').slice(0, 64),
            ownerId: String(parsed.ownerId || ''),
            updatedAt: Number(parsed.updatedAt || keyMetaMap.get(key) || 0)
          };
        }
      } catch {}
      return null;
    })
  );

  return rows
    .filter(Boolean)
    .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
}

async function putHostPushSub(env, { endpoint, ua = '', ownerId = '' }) {
  const now = Date.now();
  const key = await pushSubKeyForEndpoint(endpoint);
  const record = {
    endpoint,
    ua: String(ua || '').slice(0, 64),
    ownerId: String(ownerId || ''),
    updatedAt: now
  };
  await env.MEDIA_KV.put(key, JSON.stringify(record), { metadata: { updatedAt: now } });
  memDeletedPushKeys.delete(key);
  memRecentPushSubs.set(key, { record, expiresAt: now + PUSH_LIST_OVERLAY_TTL_MS });

  // Enforce PUSH_MAX_SUBS per owner by deleting ONLY oldest excess keys
  const allSubsAll = await listHostPushSubs(env);
  const allSubs = allSubsAll.filter((sub) => String(sub.ownerId || '') === String(ownerId || ''));
  if (allSubs.length > PUSH_MAX_SUBS) {
    const excessCount = allSubs.length - PUSH_MAX_SUBS;
    const evictTargets = allSubs
      .filter((s) => s.key !== key)
      .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0))
      .slice(0, excessCount);
    await Promise.all(
      evictTargets.map(async (target) => {
        memRecentPushSubs.delete(target.key);
        memDeletedPushKeys.set(target.key, now + PUSH_LIST_OVERLAY_TTL_MS);
        try {
          await env.MEDIA_KV.delete(target.key);
        } catch {}
      })
    );
    return { key, subCount: Math.max(1, allSubs.length - evictTargets.length) };
  }
  return { key, subCount: Math.max(1, allSubs.length) };
}

async function deleteHostPushSubByKey(env, key) {
  const now = Date.now();
  memRecentPushSubs.delete(key);
  memDeletedPushKeys.set(key, now + PUSH_LIST_OVERLAY_TTL_MS);
  await env.MEDIA_KV.delete(key);
}

async function buildVapidAuthHeader(endpoint, vapid) {
  const aud = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const headerB64 = strToBase64Url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payloadB64 = strToBase64Url(JSON.stringify({ aud, exp, sub: PUSH_VAPID_SUBJECT }));
  const signingInput = `${headerB64}.${payloadB64}`;
  const key = await crypto.subtle.importKey(
    'jwk',
    vapid.privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(signingInput)
  );
  const rawSig = derEcdsaToRaw64(new Uint8Array(sigBuf));
  const jwt = `${signingInput}.${bytesToBase64Url(rawSig)}`;
  return `vapid t=${jwt}, k=${vapid.publicKey}`;
}

async function sendWebPushToAllHostSubs(env, { topic = 'poketrade-inbox', ttl = 3600, ownerId = '', legacyOwnerId = '', broadcast = false } = {}) {
  if (!env.MEDIA_KV) return { sent: 0, failed: 0, pruned: 0, total: 0 };
  const allSubs = await listHostPushSubs(env);
  // ownerId empty + broadcast=false means "send to nobody" (fail-closed);
  // broadcast is only for the pre-sharing state where no owner exists yet.
  const subs = ownerId
    ? allSubs.filter((sub) => String(sub.ownerId || '') === ownerId || (!sub.ownerId && legacyOwnerId && ownerId === legacyOwnerId))
    : (broadcast ? allSubs : []);
  if (!subs.length) return { sent: 0, failed: 0, pruned: 0, total: 0 };
  const vapid = await getOrCreateVapidKeys(env);
  const safeTopic = String(topic || 'poketrade-inbox').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'poketrade-inbox';
  const safeTtl = Math.max(60, Math.min(86400, Math.round(Number(ttl) || 3600)));

  let sent = 0;
  let failed = 0;
  const deadKeys = [];
  const details = [];

  await Promise.all(
    subs.map(async (sub) => {
      const pushHost = (() => {
        try { return new URL(sub.endpoint).host; } catch { return 'invalid-host'; }
      })();
      try {
        const authHeader = await buildVapidAuthHeader(sub.endpoint, vapid);
        const resp = await fetch(sub.endpoint, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            Authorization: authHeader,
            TTL: String(safeTtl),
            Urgency: 'high',
            Topic: safeTopic,
            'Content-Length': '0'
          }
        });
        if (resp.status >= 200 && resp.status < 300) {
          console.log('push_ok', pushHost, resp.status);
          sent += 1;
          details.push({ host: pushHost, status: resp.status });
        } else {
          const rawErr = await resp.text().catch(() => '');
          const errText = rawErr.replace(/\s+/g, ' ').trim().slice(0, 160);
          console.log('push_fail', pushHost, resp.status, errText);
          if (resp.status === 401 || resp.status === 403 || resp.status === 404 || resp.status === 410) {
            deadKeys.push(sub.key);
          }
          failed += 1;
          details.push({ host: pushHost, status: resp.status, ...(errText ? { err: errText } : {}) });
        }
      } catch (err) {
        const errMsg = String(err?.message || err).replace(/\s+/g, ' ').trim().slice(0, 160);
        console.log('push_err', pushHost, errMsg);
        failed += 1;
        details.push({ host: pushHost, status: 0, err: errMsg || 'fetch_error' });
      }
    })
  );

  let pruned = 0;
  if (deadKeys.length > 0) {
    // Delete only each dead endpoint's own key: zero race with concurrent subscribes on other devices
    await Promise.all(
      deadKeys.map(async (deadKey) => {
        try {
          await deleteHostPushSubByKey(env, deadKey);
          pruned += 1;
        } catch {}
      })
    );
  }

  return { sent, failed, pruned, total: subs.length, details };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);

    if (request.method === 'OPTIONS') {
      if (parts[0] === 'catalog' && parts[1] !== 'admin') {
        const originCheck = checkPublicCatalogOrigin(request, env);
        if (!originCheck.ok) return originCheck.resp;
        return new Response(null, { status: 204, headers: { ...CORS_HEADERS, ...originCheck.corsOverride } });
      }
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // ======================================================================
    // SECTION A: Read-Only Public Catalog Routes
    //   - GET  /catalog/manifest
    //   - GET  /catalog/asset/:assetKey
    //   - POST /catalog/assets (batch lookup up to 30 keys; misses count toward 404 cap)
    // Strict security: NO listing endpoint; /catalog and /catalog/ return 404.
    // ======================================================================
    if (parts[0] === 'catalog' && parts[1] !== 'admin') {
      const originCheck = checkPublicCatalogOrigin(request, env);
      if (!originCheck.ok) return originCheck.resp;
      const catalogResp = await (async () => {
      const ip = getClientIp(request);
      if (!checkRateLimit(ip)) {
        return jsonResp({ error: 'Too many requests' }, 429, { 'Retry-After': '60' });
      }

      // Block root /catalog or /catalog/
      if (!parts[1]) {
        checkRateLimit(ip, { recordMiss: true });
        return jsonResp({ error: 'Not found' }, 404);
      }

      const keyCheck = checkCatalogClientKey(request, env);
      if (!keyCheck.ok) {
        checkRateLimit(ip, { recordMiss: true });
        return keyCheck.resp;
      }

      const kv = getCatalogKv(env);
      if (!kv) {
        return jsonResp({ error: 'Catalog KV not bound' }, 500);
      }
      const kvMode = env.CATALOG_KV ? 'CATALOG_KV' : 'MEDIA_KV_TRIAL';

      // 1. GET /catalog/manifest (minimal matching metadata only; no image payloads)
      if (request.method === 'GET' && parts[1] === 'manifest' && !parts[2]) {
        const bypassMemCache = url.searchParams.has('_t');
        const manifest = await loadManifest(kv, { kvMode, useCache: !bypassMemCache });
        const etag = `"${manifest.version}"`;
        if (request.headers.get('If-None-Match') === etag) {
          return new Response(null, {
            status: 304,
            headers: { ...CORS_HEADERS, ETag: etag, 'Cache-Control': 'public, max-age=120' }
          });
        }
        return jsonResp(toPublicManifest(manifest), 200, {
          ETag: etag,
          'Cache-Control': 'public, max-age=120'
        });
      }

      // 1.5 GET /catalog/city-aliases (single KV key multilingual city dictionary; ETag + 3-min isolate cache)
      if (request.method === 'GET' && parts[1] === 'city-aliases' && !parts[2]) {
        const bypassMemCache = url.searchParams.has('_t');
        const { rawJson, etag } = await loadCityAliases(kv, { kvMode, useCache: !bypassMemCache });
        if (etagMatchesHeader(request.headers.get('If-None-Match'), etag)) {
          return new Response(null, {
            status: 304,
            headers: { ...CORS_HEADERS, ETag: etag, 'Cache-Control': 'public, max-age=120' }
          });
        }
        return new Response(rawJson, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'application/json; charset=utf-8',
            ETag: etag,
            'Cache-Control': 'public, max-age=120'
          }
        });
      }

      // 2. GET /catalog/asset/:assetKey (single asset only; strict random suffix format + SHA-256 content ETag)
      if (request.method === 'GET' && parts[1] === 'asset' && parts[2] && !parts[3]) {
        const assetKey = parts[2];
        if (!ASSET_KEY_RE.test(assetKey)) {
          checkRateLimit(ip, { recordMiss: true });
          return jsonResp({ error: 'Not found' }, 404);
        }
        const { raw, etag } = await getAssetEntryCached(kv, assetKey, { kvMode, useCache: true, withEtag: true });
        if (!raw) {
          checkRateLimit(ip, { recordMiss: true });
          return jsonResp({ error: 'Not found' }, 404);
        }
        const assetCacheControl = 'public, max-age=60, must-revalidate';
        if (etag && etagMatchesHeader(request.headers.get('If-None-Match'), etag)) {
          return new Response(null, {
            status: 304,
            headers: {
              ...CORS_HEADERS,
              ETag: etag,
              'Cache-Control': assetCacheControl
            }
          });
        }
        return new Response(raw, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'application/json',
            ...(etag ? { ETag: etag } : {}),
            'Cache-Control': assetCacheControl
          }
        });
      }

      // 3. POST /catalog/assets (batch fetch up to 30 known asset keys in 1 request)
      if (request.method === 'POST' && parts[1] === 'assets' && !parts[2]) {
        const rawText = await request.text();
        if (new TextEncoder().encode(rawText).length > MAX_BATCH_REQ_BYTES) {
          return jsonResp({ error: 'Payload too large' }, 413);
        }
        let body;
        try {
          body = JSON.parse(rawText);
        } catch {
          return jsonResp({ error: 'Invalid JSON' }, 400);
        }
        const rawKeys = Array.isArray(body?.keys) ? body.keys : [];
        if (!rawKeys.length || rawKeys.length > MAX_BATCH_ASSET_KEYS) {
          return jsonResp({ error: `keys must contain 1..${MAX_BATCH_ASSET_KEYS} items` }, 400);
        }

        const uniqueKeys = Array.from(new Set(rawKeys.map((k) => String(k || '').trim()).filter(Boolean)));
        const validKeys = [];
        let invalidCount = 0;
        for (const k of uniqueKeys) {
          if (ASSET_KEY_RE.test(k)) validKeys.push(k);
          else invalidCount++;
        }
        if (invalidCount > 0 && !checkRateLimit(ip, { recordMiss: true, missDelta: invalidCount })) {
          return jsonResp({ error: 'Too many requests' }, 429, { 'Retry-After': '60' });
        }

        const assets = {};
        let missCount = 0;
        const rows = await Promise.all(
          validKeys.map(async (k) => [k, await getAssetRawCached(kv, k, { kvMode, useCache: true })])
        );
        for (const [k, raw] of rows) {
          if (!raw) {
            missCount++;
            continue;
          }
          try {
            const p = JSON.parse(raw);
            if (p && typeof p.dataUrl === 'string' && p.dataUrl.startsWith('data:image/')) {
              assets[k] = { v: Number(p.v) || 1, dataUrl: p.dataUrl };
            } else {
              missCount++;
            }
          } catch {
            missCount++;
          }
        }
        if (missCount > 0 && !checkRateLimit(ip, { recordMiss: true, missDelta: missCount })) {
          return jsonResp({ error: 'Too many requests' }, 429, { 'Retry-After': '60' });
        }

        return jsonResp({ assets }, 200, { 'Cache-Control': 'no-store' });
      }

      // 4. GET /catalog/tpack/:packKey (bundled thumbnail pack; up to 36 thumbs in 1 KV Read + SHA-256 content ETag)
      if (request.method === 'GET' && parts[1] === 'tpack' && parts[2] && !parts[3]) {
        const packKey = parts[2];
        if (!TPACK_KEY_RE.test(packKey)) {
          checkRateLimit(ip, { recordMiss: true });
          return jsonResp({ error: 'Not found' }, 404);
        }
        const { raw, etag } = await getThumbPackEntryCached(kv, packKey, { kvMode, useCache: true, withEtag: true });
        if (!raw) {
          checkRateLimit(ip, { recordMiss: true });
          return jsonResp({ error: 'Not found' }, 404);
        }
        const packCacheControl = 'public, max-age=120, must-revalidate';
        if (etag && etagMatchesHeader(request.headers.get('If-None-Match'), etag)) {
          return new Response(null, {
            status: 304,
            headers: {
              ...CORS_HEADERS,
              ETag: etag,
              'Cache-Control': packCacheControl
            }
          });
        }
        return new Response(raw, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'application/json',
            ...(etag ? { ETag: etag } : {}),
            'Cache-Control': packCacheControl
          }
        });
      }


      // 5. GET /catalog/resolve?ids=c1,c2:s,b3 (v1.8.1 Guest pinpoint resolver — HTTP cache + ETag 304 + pack-priority KV Read conservation)
      if (request.method === 'GET' && parts[1] === 'resolve' && !parts[2]) {
        const rawIdsParam = String(url.searchParams.get('ids') || '').trim();
        if (!rawIdsParam || rawIdsParam.length > 2048) {
          return jsonResp({ error: 'ids query parameter is required' }, 400);
        }
        const rawParts = rawIdsParam.split(',').map((s) => s.trim()).filter(Boolean);
        if (!rawParts.length || rawParts.length > MAX_RESOLVE_IDS) {
          return jsonResp({ error: `ids must contain 1..${MAX_RESOLVE_IDS} tokens` }, 400);
        }

        const uniqueTokens = [];
        const seenTok = new Set();
        let invalidCount = 0;
        for (const tok of rawParts) {
          const m = tok.match(RESOLVE_TOKEN_RE);
          if (!m) {
            invalidCount++;
            continue;
          }
          if (!seenTok.has(tok)) {
            seenTok.add(tok);
            uniqueTokens.push({ tok, id: m[1], wantShiny: Boolean(m[2]) });
          }
        }
        if (invalidCount > 0 && !checkRateLimit(ip, { recordMiss: true, missDelta: invalidCount })) {
          return jsonResp({ error: 'Too many requests' }, 429, { 'Retry-After': '60' });
        }
        if (!uniqueTokens.length) {
          return jsonResp({ error: 'No valid ids provided' }, 400);
        }

        const manifest = await loadManifest(kv, { kvMode, useCache: true });
        const byId = new Map();
        for (const it of manifest.items || []) {
          if (it && it.id) byId.set(it.id, it);
        }
        const thumbPacks = manifest.thumbPacks && typeof manifest.thumbPacks === 'object' ? manifest.thumbPacks : {};

        const resolvedSpecs = [];
        const missingIds = [];
        for (const req of uniqueTokens) {
          const item = byId.get(req.id);
          if (!item) {
            missingIds.push(req.tok);
            continue;
          }
          let thumbKey = '';
          let packId = '';
          let isShinyAsset = false;
          let usedNormalFallback = false;
          if (item.kind === 'bg') {
            thumbKey = item.thumbKey || item.stdKey || '';
            packId = item.thumbKey ? String(item.tpId || '') : '';
          } else if (req.wantShiny && (item.shinyThumbKey || item.shinyStdKey)) {
            thumbKey = item.shinyThumbKey || item.shinyStdKey || '';
            packId = item.shinyThumbKey ? String(item.stpId || '') : '';
            isShinyAsset = true;
          } else if (item.thumbKey || item.stdKey) {
            thumbKey = item.thumbKey || item.stdKey || '';
            packId = item.thumbKey ? String(item.tpId || '') : '';
            usedNormalFallback = Boolean(req.wantShiny);
          } else if (item.shinyThumbKey || item.shinyStdKey) {
            thumbKey = item.shinyThumbKey || item.shinyStdKey || '';
            packId = item.shinyThumbKey ? String(item.stpId || '') : '';
            isShinyAsset = true;
          }
          if (!thumbKey || !ASSET_KEY_RE.test(thumbKey)) {
            missingIds.push(req.tok);
            continue;
          }
          const packKey = packId && thumbPacks[packId]?.key && TPACK_KEY_RE.test(thumbPacks[packId].key)
            ? thumbPacks[packId].key
            : '';
          resolvedSpecs.push({
            tok: req.tok,
            id: item.id,
            kind: item.kind === 'bg' ? 'bg' : 'costume',
            bgKind: item.kind === 'bg' ? (item.bgKind === 'special' ? 'special' : 'location') : '',
            label: String(item.label || '').trim(),
            v: Number(item.v) || 1,
            thumbKey,
            packKey,
            isShinyAsset,
            usedNormalFallback
          });
        }

        const resolveCacheControl = 'private, max-age=300, must-revalidate';
        const sortedSigParts = [...resolvedSpecs]
          .sort((a, b) => (a.tok < b.tok ? -1 : a.tok > b.tok ? 1 : 0))
          .map((s) => `${s.tok}:${s.thumbKey}:${s.v}:${s.label}`);
        const etag = missingIds.length === 0 && resolvedSpecs.length > 0
          ? `"r:${await sha256ShortHex(`${manifest.version || '0'}|${sortedSigParts.join('|')}`)}"`
          : '';

        if (etag && etagMatchesHeader(request.headers.get('If-None-Match'), etag)) {
          return new Response(null, {
            status: 304,
            headers: {
              ...CORS_HEADERS,
              ETag: etag,
              'Cache-Control': resolveCacheControl,
              Vary: 'X-Catalog-Key'
            }
          });
        }

        // Step 1: Resolve needed thumbKeys with minimal KV Reads:
        //   (a) memThumbCache (0 Read)
        //   (b) warm memPackCache (0 Read + cascade to memThumbCache)
        //   (c) cold pack with >=2 needed keys (1 Read for entire pack + cascade all pack thumbs to memThumbCache)
        //   (d) single cold key or unpacked key (1 Read via getAssetRawCached)
        const keyToData = new Map(); // thumbKey -> { v, dataUrl }
        const uncachedByPack = new Map(); // packKey -> Set(thumbKey)
        const singleFallbackKeys = new Set();

        const parseAssetRaw = (raw, fallbackV) => {
          if (!raw || typeof raw !== 'string') return null;
          try {
            const p = JSON.parse(raw);
            if (p && typeof p.dataUrl === 'string' && p.dataUrl.startsWith('data:image/')) {
              return { v: Number(p.v) || fallbackV || 1, dataUrl: p.dataUrl };
            }
          } catch {}
          return null;
        };

        const extractFromPackRaw = (packRaw, neededKeys, { cascadeAll = false, epochBefore = -1 } = {}) => {
          if (!packRaw || typeof packRaw !== 'string') return;
          let packObj;
          try {
            packObj = JSON.parse(packRaw);
          } catch {
            return;
          }
          const packAssets = packObj?.assets && typeof packObj.assets === 'object' ? packObj.assets : null;
          if (!packAssets) return;
          const canCache = epochBefore < 0 || getMemEpoch(kvMode) === epochBefore;
          for (const k of neededKeys) {
            const ent = packAssets[k];
            if (ent && typeof ent.dataUrl === 'string' && ent.dataUrl.startsWith('data:image/')) {
              const effV = Number(ent.v) || 1;
              keyToData.set(k, { v: effV, dataUrl: ent.dataUrl });
              if (canCache) {
                setMemThumbRaw(k, JSON.stringify({ v: effV, dataUrl: ent.dataUrl }), kvMode);
              }
            }
          }
          if (cascadeAll && canCache) {
            for (const [ak, ent] of Object.entries(packAssets)) {
              if (neededKeys.has(ak) || !isThumbAssetKey(ak)) continue;
              if (ent && typeof ent.dataUrl === 'string' && ent.dataUrl.startsWith('data:image/')) {
                const effV = Number(ent.v) || 1;
                setMemThumbRaw(ak, JSON.stringify({ v: effV, dataUrl: ent.dataUrl }), kvMode);
              }
            }
          }
        };

        const uniqueSpecKeys = new Map(); // thumbKey -> { packKey, v }
        for (const s of resolvedSpecs) {
          if (!uniqueSpecKeys.has(s.thumbKey)) {
            uniqueSpecKeys.set(s.thumbKey, { packKey: s.packKey, v: s.v });
          }
        }

        for (const [k, info] of uniqueSpecKeys.entries()) {
          const hit = getMemThumbHit(k, kvMode);
          if (hit) {
            const parsed = parseAssetRaw(hit.raw, info.v);
            if (parsed) {
              keyToData.set(k, parsed);
              continue;
            }
          }
          if (info.packKey) {
            if (!uncachedByPack.has(info.packKey)) uncachedByPack.set(info.packKey, new Set());
            uncachedByPack.get(info.packKey).add(k);
          } else {
            singleFallbackKeys.add(k);
          }
        }

        const coldPackFetches = [];
        for (const [packKey, keySet] of uncachedByPack.entries()) {
          const warmPack = getMemPackHit(packKey, kvMode);
          if (warmPack) {
            extractFromPackRaw(warmPack.raw, keySet, { cascadeAll: false });
            for (const k of keySet) {
              if (!keyToData.has(k)) singleFallbackKeys.add(k);
            }
          } else if (keySet.size >= 2) {
            coldPackFetches.push({ packKey, keySet });
          } else {
            for (const k of keySet) singleFallbackKeys.add(k);
          }
        }

        if (coldPackFetches.length > 0) {
          const epochBefore = getMemEpoch(kvMode);
          const packRows = await Promise.all(
            coldPackFetches.map(async (pf) => [pf, await getThumbPackRawCached(kv, pf.packKey, { kvMode, useCache: true })])
          );
          for (const [pf, packRaw] of packRows) {
            if (packRaw) {
              extractFromPackRaw(packRaw, pf.keySet, { cascadeAll: true, epochBefore });
            }
            for (const k of pf.keySet) {
              if (!keyToData.has(k)) singleFallbackKeys.add(k);
            }
          }
        }

        if (singleFallbackKeys.size > 0) {
          const singleArr = Array.from(singleFallbackKeys);
          const singleRows = await Promise.all(
            singleArr.map(async (k) => [k, await getAssetRawCached(kv, k, { kvMode, useCache: true })])
          );
          for (const [k, raw] of singleRows) {
            const parsed = parseAssetRaw(raw, uniqueSpecKeys.get(k)?.v || 1);
            if (parsed) keyToData.set(k, parsed);
          }
        }

        const itemsOut = {};
        let unresolvedAssetCount = 0;
        for (const s of resolvedSpecs) {
          const asset = keyToData.get(s.thumbKey);
          if (!asset) {
            unresolvedAssetCount++;
            missingIds.push(s.tok);
            continue;
          }
          itemsOut[s.tok] = {
            id: s.id,
            kind: s.kind,
            ...(s.bgKind ? { bgKind: s.bgKind } : {}),
            label: s.label,
            v: asset.v || s.v,
            thumbKey: s.thumbKey,
            ...(s.kind === 'costume' ? {
              isShinyAsset: s.isShinyAsset,
              usedNormalFallback: s.usedNormalFallback
            } : {}),
            dataUrl: asset.dataUrl
          };
        }

        if (missingIds.length > 0) {
          checkRateLimit(ip, { recordMiss: true, missDelta: missingIds.length });
        }

        const isComplete = missingIds.length === 0 && unresolvedAssetCount === 0;
        const headers = isComplete && etag
          ? { ETag: etag, 'Cache-Control': resolveCacheControl, Vary: 'X-Catalog-Key' }
          : { 'Cache-Control': 'no-store', Vary: 'X-Catalog-Key' };

        return jsonResp(
          {
            ok: true,
            manifestVersion: String(manifest.version || '0'),
            items: itemsOut,
            missingIds
          },
          200,
          headers
        );
      }

      // Any other /catalog/* path -> 404
      checkRateLimit(ip, { recordMiss: true });
      return jsonResp({ error: 'Not found' }, 404);
      })();
      return applyOriginCors(catalogResp, originCheck.corsOverride);
    }

    // ======================================================================
    // SECTION B: Isolated Smartphone Admin Write API (/catalog/admin/*)
    // Protected by ADMIN_KEY + IP request rate limit + 401 brute-force lockout.
    // ======================================================================
    if (parts[0] === 'catalog' && parts[1] === 'admin') {
      const ip = getClientIp(request);
      if (!checkAdminRateLimit(ip)) {
        return jsonResp({ error: 'Too many requests' }, 429, { 'Retry-After': '60' });
      }
      const auth = checkAdminAuth(request, env);
      if (!auth.ok) return auth.resp;

      const kv = getCatalogKv(env);
      if (!kv) {
        return jsonResp({ error: 'Catalog KV not bound' }, 500);
      }
      const kvMode = env.CATALOG_KV ? 'CATALOG_KV' : 'MEDIA_KV_TRIAL';

      // GET /catalog/admin/ping
      if (request.method === 'GET' && parts[2] === 'ping') {
        const manifest = await loadManifest(kv, { kvMode, useCache: false });
        return jsonResp({
          ok: true,
          workerVersion: WORKER_VERSION,
          kvMode,
          manifestVersion: manifest.version,
          aliasesVersion: manifest.aliasesVersion || '',
          itemCount: manifest.items.length,
          updatedAt: manifest.updatedAt
        });
      }

      // GET /catalog/admin/quota : Query Cloudflare GraphQL Analytics API for daily KV usage/remaining
      if (request.method === 'GET' && parts[2] === 'quota' && !parts[3]) {
        const q = await queryCloudflareKvQuota(env, kvMode);
        return jsonResp(q.payload, q.status, { 'Cache-Control': 'no-store' });
      }

      // GET /catalog/admin/manifest (always fresh, no-store)
      if (request.method === 'GET' && parts[2] === 'manifest') {
        const manifest = await loadManifest(kv, { kvMode, useCache: false });
        return jsonResp({ ...manifest, kvMode }, 200, { 'Cache-Control': 'no-store' });
      }

      // POST /catalog/admin/assets : Batch-fetch admin thumbnail previews (bypasses public rate pool)
      if (request.method === 'POST' && parts[2] === 'assets' && !parts[3]) {
        const rawText = await request.text();
        if (new TextEncoder().encode(rawText).length > MAX_BATCH_REQ_BYTES) {
          return jsonResp({ error: 'Payload too large' }, 413);
        }
        let body;
        try {
          body = JSON.parse(rawText);
        } catch {
          return jsonResp({ error: 'Invalid JSON' }, 400);
        }
        const rawKeys = Array.isArray(body?.keys) ? body.keys : [];
        const uniqueKeys = Array.from(
          new Set(rawKeys.map((k) => String(k || '').trim()).filter((k) => ASSET_KEY_RE.test(k)))
        ).slice(0, MAX_BATCH_ASSET_KEYS);

        const assets = {};
        const rows = await Promise.all(
          uniqueKeys.map(async (k) => [k, await getAssetRawCached(kv, k, { kvMode, useCache: true })])
        );
        for (const [k, raw] of rows) {
          if (!raw) continue;
          try {
            const p = JSON.parse(raw);
            if (p && typeof p.dataUrl === 'string' && p.dataUrl.startsWith('data:image/')) {
              assets[k] = p.dataUrl;
            }
          } catch {}
        }
        return jsonResp({ assets }, 200, { 'Cache-Control': 'no-store' });
      }

      // GET /catalog/admin/tpack/:packKey : Fetch bundled thumbnail pack for Admin UI
      if (request.method === 'GET' && parts[2] === 'tpack' && parts[3] && !parts[4]) {
        const packKey = parts[3];
        if (!TPACK_KEY_RE.test(packKey)) {
          return jsonResp({ error: 'Invalid pack key' }, 400);
        }
        const raw = await getThumbPackRawCached(kv, packKey, { kvMode, useCache: true });
        if (!raw) {
          return jsonResp({ error: 'Pack not found' }, 404);
        }
        return new Response(raw, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store'
          }
        });
      }

      // GET /catalog/admin/city-aliases : Fresh read of KV 1-key city alias dictionary
      if (request.method === 'GET' && parts[2] === 'city-aliases' && !parts[3]) {
        const { doc, rawJson, status: dictStatus, parseError } = await loadCityAliases(kv, { kvMode, useCache: false });
        const byteLength = new TextEncoder().encode(rawJson).length;
        return jsonResp({
          ok: true,
          ...doc,
          status: dictStatus,
          ...(parseError ? { parseError } : {}),
          entryCount: doc.entries.length,
          byteLength,
          kvMode
        }, 200, { 'Cache-Control': 'no-store' });
      }

      // POST /catalog/admin/city-aliases : Save/merge/add_new/replace/sync_manifest for KV 1-key city alias dictionary
      if (request.method === 'POST' && parts[2] === 'city-aliases' && !parts[3]) {
        const rawText = await request.text();
        if (new TextEncoder().encode(rawText).length > MAX_CITY_ALIASES_BYTES * 2) {
          return jsonResp({ error: 'Payload too large' }, 413);
        }
        let body;
        try {
          body = JSON.parse(rawText);
        } catch {
          return jsonResp({ error: 'Invalid JSON' }, 400);
        }
        const mode = body?.mode === 'replace'
          ? 'replace'
          : body?.mode === 'add_new'
            ? 'add_new'
            : body?.mode === 'sync_manifest'
              ? 'sync_manifest'
              : 'merge';

        const expectedVer = typeof body?.expectedManifestVersion === 'string' ? body.expectedManifestVersion.trim() : '';

        // Sync-only mode: retry syncing manifest.aliasesVersion to current KV dictionary without rewriting dictionary
        if (mode === 'sync_manifest') {
          const cur = await loadCityAliases(kv, { kvMode, useCache: false });
          if (cur.status !== 'ok' || cur.doc.entries.length === 0) {
            return jsonResp({
              error: `City aliases dictionary is ${cur.status} (${cur.doc.entries.length} entries); cannot sync manifest`,
              code: cur.status === 'corrupt' ? 'city_aliases_corrupt' : 'city_aliases_missing',
              dictionarySaved: false,
              aliasesVersionSynced: false
            }, 409, { 'Cache-Control': 'no-store' });
          }
          const fresh = await loadManifestWithStatus(kv, { kvMode, useCache: false });
          if (fresh.status === 'corrupt') {
            return jsonResp({
              error: `Catalog manifest is corrupted (${fresh.parseError}); aborted manifest sync`,
              code: 'manifest_corrupt',
              dictionarySaved: false,
              aliasesVersionSynced: false
            }, 409, { 'Cache-Control': 'no-store' });
          }
          if (fresh.status !== 'ok' || fresh.manifest.items.length === 0) {
            return jsonResp({
              error: fresh.status === 'missing'
                ? 'Catalog manifest is missing in KV; aborted manifest sync'
                : 'Catalog manifest has 0 items; aborted manifest sync',
              code: fresh.status === 'missing' ? 'manifest_missing' : 'manifest_empty',
              dictionarySaved: false,
              aliasesVersionSynced: false
            }, 409, { 'Cache-Control': 'no-store' });
          }
          if (fresh.packIntegrity?.hasIntegrityError) {
            return jsonResp({
              error: `Catalog manifest thumbPacks integrity error (invalid=${fresh.packIntegrity.invalidThumbPackIds.length}, dangling=${fresh.packIntegrity.danglingPackIds.length}, countMismatch=${fresh.packIntegrity.countMismatchPackIds.length}); aborted manifest sync`,
              code: 'manifest_thumbpacks_corrupt',
              packIntegrity: fresh.packIntegrity,
              dictionarySaved: false,
              aliasesVersionSynced: false
            }, 409, { 'Cache-Control': 'no-store' });
          }
          if (expectedVer && String(fresh.manifest.version) !== expectedVer) {
            return jsonResp({
              error: `Manifest version mismatch during sync (expected v${expectedVer}, actual v${fresh.manifest.version}); reload and retry`,
              code: 'manifest_concurrent_update',
              expectedVersion: expectedVer,
              currentVersion: fresh.manifest.version,
              dictionarySaved: true,
              aliasesVersionSynced: false,
              aliasesVersion: cur.doc.version
            }, 409, { 'Cache-Control': 'no-store' });
          }
          let savedManifest;
          try {
            savedManifest = await saveManifest(kv, fresh.manifest.items, {
              kvMode,
              thumbPacks: fresh.manifest.thumbPacks,
              aliasesVersion: cur.doc.version
            });
          } catch (err) {
            return jsonResp({
              error: `manifest.aliasesVersion sync failed: ${String(err?.message || 'kv_put_failed')}`,
              code: 'manifest_aliases_version_sync_failed',
              dictionarySaved: true,
              aliasesVersionSynced: false,
              aliasesVersion: cur.doc.version,
              entryCount: cur.doc.entries.length
            }, 500, { 'Cache-Control': 'no-store' });
          }
          const byteLength = new TextEncoder().encode(cur.rawJson).length;
          return jsonResp({
            ok: true,
            mode: 'sync_manifest',
            version: cur.doc.version,
            updatedAt: cur.doc.updatedAt,
            manifestVersion: savedManifest.version,
            manifestSynced: true,
            dictionarySaved: false,
            aliasesVersionSynced: true,
            entryCount: cur.doc.entries.length,
            byteLength,
            kvWrites: 1,
            kvMode
          }, 200, { 'Cache-Control': 'no-store' });
        }

        if (!Array.isArray(body?.entries)) {
          return jsonResp({
            error: 'entries must be an array of city alias rows',
            code: 'invalid_entries',
            dictionarySaved: false,
            aliasesVersionSynced: false
          }, 400, { 'Cache-Control': 'no-store' });
        }
        const rawEntryCount = body.entries.length;
        const incoming = sanitizeCityAliasEntries(body.entries);
        // Guard ALL write modes against empty/missing/all-invalid payloads wiping the dictionary
        if (incoming.length === 0) {
          return jsonResp({
            error: 'No valid city alias entries (each row needs >= 2 distinct terms); refusing to overwrite dictionary',
            code: 'empty_or_invalid_entries',
            rawEntryCount,
            dictionarySaved: false,
            aliasesVersionSynced: false
          }, 400, { 'Cache-Control': 'no-store' });
        }

        // Guard manifest integrity BEFORE writing anything so a missing/corrupt/empty/broken manifest is NEVER overwritten
        const initialLoad = await loadManifestWithStatus(kv, { kvMode, useCache: false });
        const { manifest, status: manifestStatus, parseError, packIntegrity: initialPackIntegrity } = initialLoad;
        if (manifestStatus === 'corrupt') {
          return jsonResp({
            error: `Catalog manifest is corrupted (${parseError}); aborted city-aliases save to prevent catalog wipe`,
            code: 'manifest_corrupt',
            dictionarySaved: false,
            aliasesVersionSynced: false
          }, 409, { 'Cache-Control': 'no-store' });
        }
        if (manifestStatus !== 'ok' || manifest.items.length === 0) {
          return jsonResp({
            error: manifestStatus === 'missing'
              ? 'Catalog manifest is missing in KV; aborted to prevent overwriting manifest with empty items:[]'
              : 'Catalog manifest has 0 items; aborted to prevent overwriting manifest with empty items:[]',
            code: manifestStatus === 'missing' ? 'manifest_missing' : 'manifest_empty',
            manifestStatus,
            manifestItemCount: manifest.items.length,
            dictionarySaved: false,
            aliasesVersionSynced: false
          }, 409, { 'Cache-Control': 'no-store' });
        }
        if (initialPackIntegrity?.hasIntegrityError) {
          return jsonResp({
            error: `Catalog manifest thumbPacks integrity error (invalid=${initialPackIntegrity.invalidThumbPackIds.length}, dangling=${initialPackIntegrity.danglingPackIds.length}, countMismatch=${initialPackIntegrity.countMismatchPackIds.length}); aborted city-aliases save`,
            code: 'manifest_thumbpacks_corrupt',
            packIntegrity: initialPackIntegrity,
            dictionarySaved: false,
            aliasesVersionSynced: false
          }, 409, { 'Cache-Control': 'no-store' });
        }
        if (expectedVer && String(manifest.version) !== expectedVer) {
          return jsonResp({
            error: `Manifest version mismatch (expected v${expectedVer}, actual v${manifest.version}); reload and retry`,
            code: 'manifest_concurrent_update',
            expectedVersion: expectedVer,
            currentVersion: manifest.version,
            dictionarySaved: false,
            aliasesVersionSynced: false
          }, 409, { 'Cache-Control': 'no-store' });
        }

        let nextEntries = incoming;
        let addedCount = incoming.length;
        let skippedCount = 0;
        let addedCities = [];
        let skippedCities = [];
        if (mode === 'merge') {
          const cur = await loadCityAliases(kv, { kvMode, useCache: false });
          if (cur.status === 'corrupt') {
            return jsonResp({
              error: `Existing city aliases JSON is corrupted (${cur.parseError}); use mode='replace' to rebuild cleanly`,
              code: 'city_aliases_corrupt',
              dictionarySaved: false,
              aliasesVersionSynced: false
            }, 409, { 'Cache-Control': 'no-store' });
          }
          const prevCount = cur.doc.entries.length;
          nextEntries = mergeCityAliasEntries(cur.doc.entries, incoming);
          addedCount = Math.max(0, nextEntries.length - prevCount);
        } else if (mode === 'add_new') {
          const cur = await loadCityAliases(kv, { kvMode, useCache: false });
          if (cur.status === 'corrupt') {
            return jsonResp({
              error: `Existing city aliases JSON is corrupted (${cur.parseError}); use mode='replace' to rebuild cleanly`,
              code: 'city_aliases_corrupt',
              dictionarySaved: false,
              aliasesVersionSynced: false
            }, 409, { 'Cache-Control': 'no-store' });
          }
          const addRes = addNewCityAliasEntries(cur.doc.entries, incoming);
          nextEntries = addRes.entries;
          addedCount = addRes.addedCount;
          skippedCount = addRes.skippedCount;
          addedCities = addRes.addedCities;
          skippedCities = addRes.skippedCities;
          if (addedCount === 0) {
            const curBytes = new TextEncoder().encode(cur.rawJson).length;
            return jsonResp({
              ok: true,
              mode,
              version: cur.doc.version,
              updatedAt: cur.doc.updatedAt,
              manifestVersion: manifest.version,
              manifestSynced: false,
              dictionarySaved: false,
              aliasesVersionSynced: false,
              entryCount: cur.doc.entries.length,
              addedCount: 0,
              skippedCount,
              addedCities: [],
              skippedCities,
              droppedCount: Math.max(0, rawEntryCount - incoming.length),
              byteLength: curBytes,
              kvWrites: 0,
              kvMode
            }, 200, { 'Cache-Control': 'no-store' });
          }
        }

        // Pre-write manifest freshness & integrity verification BEFORE touching KV dictionary (prevents partial apply on 409)
        const preWrite = await loadManifestWithStatus(kv, { kvMode, useCache: false });
        if (preWrite.status !== 'ok' || preWrite.manifest.items.length === 0) {
          return jsonResp({
            error: `Catalog manifest became ${preWrite.status} (${preWrite.manifest.items.length} items) before save; aborted without writing dictionary`,
            code: 'manifest_changed_to_unsafe',
            dictionarySaved: false,
            aliasesVersionSynced: false
          }, 409, { 'Cache-Control': 'no-store' });
        }
        if (preWrite.packIntegrity?.hasIntegrityError) {
          return jsonResp({
            error: `Catalog manifest thumbPacks integrity error before save (invalid=${preWrite.packIntegrity.invalidThumbPackIds.length}, dangling=${preWrite.packIntegrity.danglingPackIds.length}, countMismatch=${preWrite.packIntegrity.countMismatchPackIds.length}); aborted without writing dictionary`,
            code: 'manifest_thumbpacks_corrupt',
            packIntegrity: preWrite.packIntegrity,
            dictionarySaved: false,
            aliasesVersionSynced: false
          }, 409, { 'Cache-Control': 'no-store' });
        }
        if (String(preWrite.manifest.version) !== String(manifest.version)) {
          return jsonResp({
            error: `Manifest updated concurrently before dictionary write (v${manifest.version} -> v${preWrite.manifest.version}); retry required`,
            code: 'manifest_concurrent_update',
            expectedVersion: manifest.version,
            currentVersion: preWrite.manifest.version,
            dictionarySaved: false,
            aliasesVersionSynced: false
          }, 409, { 'Cache-Control': 'no-store' });
        }

        let savedDict;
        try {
          savedDict = await saveCityAliases(kv, nextEntries, { kvMode });
        } catch (err) {
          return jsonResp({
            error: String(err?.message || 'Failed to save city aliases'),
            code: 'city_aliases_save_failed',
            dictionarySaved: false,
            aliasesVersionSynced: false
          }, err?.status || 500, { 'Cache-Control': 'no-store' });
        }

        // Post-write fresh manifest check immediately before saveManifest: detect concurrent updates with 409 (never silently overwrite!)
        const postWrite = await loadManifestWithStatus(kv, { kvMode, useCache: false });
        if (postWrite.status !== 'ok' || postWrite.manifest.items.length === 0) {
          return jsonResp({
            error: `City aliases saved (v${savedDict.doc.version}), but manifest became ${postWrite.status} (${postWrite.manifest.items.length} items); skipped manifest write`,
            code: 'manifest_changed_to_unsafe',
            dictionarySaved: true,
            aliasesVersionSynced: false,
            aliasesVersion: savedDict.doc.version,
            entryCount: savedDict.doc.entries.length
          }, 409, { 'Cache-Control': 'no-store' });
        }
        if (postWrite.packIntegrity?.hasIntegrityError) {
          return jsonResp({
            error: `City aliases saved (v${savedDict.doc.version}), but manifest thumbPacks has integrity errors (invalid=${postWrite.packIntegrity.invalidThumbPackIds.length}, dangling=${postWrite.packIntegrity.danglingPackIds.length}, countMismatch=${postWrite.packIntegrity.countMismatchPackIds.length}); skipped manifest write`,
            code: 'manifest_thumbpacks_corrupt',
            packIntegrity: postWrite.packIntegrity,
            dictionarySaved: true,
            aliasesVersionSynced: false,
            aliasesVersion: savedDict.doc.version,
            entryCount: savedDict.doc.entries.length
          }, 409, { 'Cache-Control': 'no-store' });
        }
        if (String(postWrite.manifest.version) !== String(manifest.version)) {
          return jsonResp({
            error: `City aliases saved (v${savedDict.doc.version}), but manifest updated concurrently (v${manifest.version} -> v${postWrite.manifest.version}); sync retry required`,
            code: 'manifest_concurrent_update',
            expectedVersion: manifest.version,
            currentVersion: postWrite.manifest.version,
            dictionarySaved: true,
            aliasesVersionSynced: false,
            aliasesVersion: savedDict.doc.version,
            entryCount: savedDict.doc.entries.length
          }, 409, { 'Cache-Control': 'no-store' });
        }

        let savedManifest;
        try {
          savedManifest = await saveManifest(kv, postWrite.manifest.items, {
            kvMode,
            thumbPacks: postWrite.manifest.thumbPacks,
            aliasesVersion: savedDict.doc.version
          });
        } catch (err) {
          return jsonResp({
            error: `City aliases saved (v${savedDict.doc.version}), but manifest.aliasesVersion sync failed: ${String(err?.message || 'kv_put_failed')}`,
            code: 'manifest_aliases_version_sync_failed',
            dictionarySaved: true,
            aliasesVersionSynced: false,
            aliasesVersion: savedDict.doc.version,
            entryCount: savedDict.doc.entries.length
          }, 500, { 'Cache-Control': 'no-store' });
        }

        return jsonResp({
          ok: true,
          mode,
          version: savedDict.doc.version,
          updatedAt: savedDict.doc.updatedAt,
          manifestVersion: savedManifest.version,
          manifestSynced: true,
          dictionarySaved: true,
          aliasesVersionSynced: true,
          entryCount: savedDict.doc.entries.length,
          addedCount,
          skippedCount,
          ...(addedCities.length ? { addedCities } : {}),
          ...(skippedCities.length ? { skippedCities } : {}),
          droppedCount: Math.max(0, rawEntryCount - incoming.length),
          byteLength: savedDict.byteLength,
          kvWrites: 2,
          kvMode
        }, 200, { 'Cache-Control': 'no-store' });
      }

      // POST /catalog/admin/cleanup-orphan-packs : Scan via kv.list(prefix='cat_tp_') with dryRun & safe tracked delete
      if (request.method === 'POST' && parts[2] === 'cleanup-orphan-packs' && !parts[3]) {
        const rawText = await request.text();
        if (new TextEncoder().encode(rawText).length > MAX_BATCH_REQ_BYTES * 8) {
          return jsonResp({ error: 'Payload too large (max 64KB; send keys in batches of 20)' }, 413);
        }
        let body = {};
        if (rawText.trim()) {
          try {
            body = JSON.parse(rawText);
          } catch {
            return jsonResp({ error: 'Invalid JSON' }, 400);
          }
        }
        const dryRun = body?.dryRun !== false;
        const maxDeletes = Math.max(1, Math.min(35, parseInt(body?.maxDeletes, 10) || 20));
        const maxListPages = Math.max(1, Math.min(10, parseInt(body?.maxListPages, 10) || 5));
        const { manifest, status: manifestStatus, parseError, packIntegrity } = await loadManifestWithStatus(kv, { kvMode, useCache: false });
        let subreqUsed = 1;
        if (manifestStatus === 'corrupt') {
          return jsonResp({
            error: `Catalog manifest is corrupted (${parseError}); refusing orphan pack scan/cleanup to protect live packs`,
            code: 'manifest_corrupt',
            manifestStatus
          }, 500, { 'Cache-Control': 'no-store' });
        }
        const livePackKeys = new Set(Object.values(sanitizeThumbPacksMap(manifest.thumbPacks)).map((p) => p.key));
        const manifestItemCount = manifest.items.length;
        const unsafeReasons = [];
        if (manifestStatus !== 'ok') unsafeReasons.push('manifest_missing');
        if (manifestItemCount === 0) unsafeReasons.push('manifest_empty');
        if (livePackKeys.size === 0) unsafeReasons.push('zero_live_packs');
        if (packIntegrity.hasIntegrityError) unsafeReasons.push('thumb_packs_incomplete');
        if (packIntegrity.hasPartialCoverage) unsafeReasons.push('partial_pack_coverage');

        if (!dryRun) {
          if (manifestStatus !== 'ok') {
            return jsonResp({
              error: 'Catalog manifest is missing in KV; refusing to delete pack keys to protect live packs',
              code: 'manifest_missing',
              manifestStatus,
              livePackCount: livePackKeys.size,
              manifestItemCount
            }, 409, { 'Cache-Control': 'no-store' });
          }
          if (manifestItemCount === 0) {
            return jsonResp({
              error: 'Catalog manifest has 0 items; refusing to delete pack keys',
              code: 'manifest_empty',
              manifestStatus,
              livePackCount: livePackKeys.size,
              manifestItemCount
            }, 409, { 'Cache-Control': 'no-store' });
          }
          if (livePackKeys.size === 0) {
            return jsonResp({
              error: 'Manifest reports 0 live thumbPacks; refusing to delete pack keys',
              code: 'zero_live_packs_guard',
              manifestStatus,
              livePackCount: 0,
              manifestItemCount
            }, 409, { 'Cache-Control': 'no-store' });
          }
          if (packIntegrity.hasIntegrityError) {
            return jsonResp({
              error: `Manifest thumbPacks integrity error (invalid=${packIntegrity.invalidThumbPackIds.length}, dangling=${packIntegrity.danglingPackIds.length}, countMismatch=${packIntegrity.countMismatchPackIds.length}); rebuild thumb packs first to protect live packs`,
              code: 'thumb_packs_incomplete',
              packIntegrity,
              livePackCount: livePackKeys.size,
              manifestItemCount
            }, 409, { 'Cache-Control': 'no-store' });
          }
          if (packIntegrity.hasPartialCoverage) {
            return jsonResp({
              error: `Partial thumbPacks coverage (${packIntegrity.packedThumbRefs}/${packIntegrity.totalThumbRefs} packed, ${packIntegrity.unpackedThumbRefs} unpacked); rebuild thumb packs first to prevent deleting live packs`,
              code: 'partial_pack_coverage_guard',
              packIntegrity,
              livePackCount: livePackKeys.size,
              manifestItemCount
            }, 409, { 'Cache-Control': 'no-store' });
          }
          const expectedVer = typeof body?.expectedManifestVersion === 'string' ? body.expectedManifestVersion.trim() : '';
          if (expectedVer && String(manifest.version) !== expectedVer) {
            return jsonResp({
              error: `Manifest changed since scan (expected v${expectedVer}, actual v${manifest.version}); please re-scan`,
              code: 'manifest_conflict',
              expectedVersion: expectedVer,
              currentVersion: manifest.version
            }, 409, { 'Cache-Control': 'no-store' });
          }
          if (body?.expectedLivePackCount !== undefined && body?.expectedLivePackCount !== null) {
            const expLive = Number(body.expectedLivePackCount);
            if (!Number.isFinite(expLive) || livePackKeys.size !== expLive) {
              return jsonResp({
                error: `Live pack count changed since scan (expected ${expLive}, actual ${livePackKeys.size}); please re-scan`,
                code: 'live_pack_count_mismatch',
                expectedLivePackCount: expLive,
                livePackCount: livePackKeys.size
              }, 409, { 'Cache-Control': 'no-store' });
            }
          }
        }

        let orphanKeys = [];
        let scannedCount = 0;
        let unknownPrefixCount = 0;
        let listComplete = true;
        let nextCursor = '';
        let missingLivePackKeys = [];

        const verifyScanToken = async (tok) => {
          if (typeof tok !== 'string' || !tok) return false;
          const vr = await verifySignedReceipt(env.ADMIN_KEY, tok);
          return Boolean(
            vr.ok &&
            vr.payload?.type === 'orphan_pack_scan_v1' &&
            vr.payload?.kvMode === kvMode &&
            String(vr.payload?.manifestVersion) === String(manifest.version) &&
            Number(vr.payload?.livePackCount) === livePackKeys.size
          );
        };

        const verifyLivePacksPresentInKv = async () => {
          if (typeof kv.list !== 'function') {
            return { ok: false, status: 500, code: 'kv_list_unsupported', error: 'KV namespace does not support list()', missingKeys: [] };
          }
          let cur = undefined;
          let complete = false;
          const seenLive = new Set();
          for (let page = 0; page < maxListPages && subreqUsed < WORKER_SUBREQ_SAFE_CAP - 2; page++) {
            let lr;
            try {
              lr = await kv.list({ prefix: 'cat_tp_', limit: 1000, ...(cur ? { cursor: cur } : {}) });
              subreqUsed++;
            } catch (err) {
              return { ok: false, status: 500, code: 'kv_list_failed', error: `KV list failed: ${String(err?.message || err || 'kv_list_failed').slice(0, 140)}`, missingKeys: [] };
            }
            for (const entry of (Array.isArray(lr?.keys) ? lr.keys : [])) {
              const nm = String(entry?.name || '').trim();
              if (nm && livePackKeys.has(nm)) seenLive.add(nm);
            }
            if (lr?.list_complete || !lr?.cursor) {
              complete = true;
              break;
            }
            cur = String(lr.cursor);
          }
          if (!complete) {
            return { ok: false, status: 409, code: 'live_pack_verification_incomplete', error: 'KV list did not complete within page cap; re-run dryRun scan', missingKeys: [] };
          }
          const missing = Array.from(livePackKeys).filter((k) => !seenLive.has(k)).sort();
          if (missing.length > 0) {
            return {
              ok: false,
              status: 409,
              code: 'missing_live_packs',
              error: `${missing.length} live thumb pack(s) missing in KV (${missing[0]}); refusing to delete any pack keys`,
              missingKeys: missing
            };
          }
          return { ok: true, missingKeys: [] };
        };

        let issuedScanToken = '';
        if (Array.isArray(body?.keys)) {
          const supplied = Array.from(new Set(body.keys.map((k) => String(k || '').trim()).filter(Boolean)));
          scannedCount = supplied.length;
          orphanKeys = supplied.filter((k) => TPACK_KEY_RE.test(k) && !livePackKeys.has(k));
          unknownPrefixCount = supplied.filter((k) => !TPACK_KEY_RE.test(k)).length;
          if (!dryRun) {
            if (livePackKeys.size <= LIVE_PACK_DIRECT_VERIFY_MAX) {
              const liveCheck = await verifyLivePacksPresentInKv();
              if (!liveCheck.ok) {
                return jsonResp({
                  error: liveCheck.error,
                  code: liveCheck.code,
                  missingLivePackKeys: liveCheck.missingKeys,
                  livePackCount: livePackKeys.size,
                  manifestItemCount,
                  deletedCount: 0
                }, liveCheck.status, { 'Cache-Control': 'no-store' });
              }
            } else {
              const tokenValid = await verifyScanToken(body?.scanToken);
              if (!tokenValid) {
                return jsonResp({
                  error: `Live pack count (${livePackKeys.size}) exceeds direct verify threshold (${LIVE_PACK_DIRECT_VERIFY_MAX}); valid dryRun scanToken is required`,
                  code: 'scan_token_required',
                  livePackCount: livePackKeys.size,
                  manifestItemCount,
                  deletedCount: 0
                }, 409, { 'Cache-Control': 'no-store' });
              }
            }
          }
        } else {
          if (typeof kv.list !== 'function') {
            return jsonResp({ error: 'KV namespace does not support list()', code: 'kv_list_unsupported' }, 500, { 'Cache-Control': 'no-store' });
          }
          const initialCursor = typeof body?.cursor === 'string' && body.cursor.trim() ? body.cursor.trim() : undefined;
          let cursor = initialCursor;
          listComplete = false;
          const foundSet = new Set();
          const seenLiveSet = new Set();
          for (let page = 0; page < maxListPages && subreqUsed < WORKER_SUBREQ_SAFE_CAP - 2; page++) {
            let listRes;
            try {
              listRes = await kv.list({ prefix: 'cat_tp_', limit: 1000, ...(cursor ? { cursor } : {}) });
              subreqUsed++;
            } catch (err) {
              return jsonResp({
                error: `KV list failed: ${String(err?.message || err || 'kv_list_failed').slice(0, 140)}`,
                code: 'kv_list_failed'
              }, 500, { 'Cache-Control': 'no-store' });
            }
            const pageKeys = Array.isArray(listRes?.keys) ? listRes.keys : [];
            scannedCount += pageKeys.length;
            for (const entry of pageKeys) {
              const name = String(entry?.name || '').trim();
              if (!name) continue;
              if (!TPACK_KEY_RE.test(name)) {
                unknownPrefixCount++;
                continue;
              }
              if (livePackKeys.has(name)) seenLiveSet.add(name);
              else foundSet.add(name);
            }
            if (listRes?.list_complete || !listRes?.cursor) {
              listComplete = true;
              nextCursor = '';
              break;
            }
            cursor = String(listRes.cursor);
            nextCursor = cursor;
          }
          orphanKeys = Array.from(foundSet).sort();
          if (!initialCursor && listComplete) {
            missingLivePackKeys = Array.from(livePackKeys).filter((k) => !seenLiveSet.has(k)).sort();
            if (missingLivePackKeys.length > 0) unsafeReasons.push('live_packs_missing_in_kv');
          }
          if (!dryRun) {
            if (missingLivePackKeys.length > 0) {
              return jsonResp({
                error: `${missingLivePackKeys.length} live thumb pack(s) missing in KV (${missingLivePackKeys[0]}); refusing to delete any pack keys`,
                code: 'missing_live_packs',
                missingLivePackKeys,
                livePackCount: livePackKeys.size,
                manifestItemCount,
                deletedCount: 0
              }, 409, { 'Cache-Control': 'no-store' });
            }
            if (initialCursor || !listComplete) {
              const tokenValid = await verifyScanToken(body?.scanToken);
              if (!tokenValid) {
                return jsonResp({
                  error: 'Live pack verification incomplete on partial list; run full dryRun scan first',
                  code: 'live_pack_verification_incomplete',
                  livePackCount: livePackKeys.size,
                  manifestItemCount,
                  deletedCount: 0
                }, 409, { 'Cache-Control': 'no-store' });
              }
            }
          } else if (!initialCursor && listComplete && unsafeReasons.length === 0) {
            issuedScanToken = await signSignedReceipt(env.ADMIN_KEY, {
              type: 'orphan_pack_scan_v1',
              kvMode,
              manifestVersion: manifest.version,
              livePackCount: livePackKeys.size,
              exp: Date.now() + CLEANUP_TOKEN_TTL_MS
            });
          }
        }

        const unsafeToDelete = unsafeReasons.length > 0;
        if (dryRun) {
          return jsonResp({
            ok: true,
            dryRun: true,
            manifestStatus,
            manifestVersion: manifest.version,
            manifestItemCount,
            livePackCount: livePackKeys.size,
            packIntegrity,
            missingLivePackKeys,
            unsafeReasons,
            unsafeToDelete,
            ...(issuedScanToken ? { scanToken: issuedScanToken } : {}),
            scannedCount,
            orphanKeys,
            orphanCount: orphanKeys.length,
            unknownPrefixCount,
            listComplete,
            nextCursor,
            kvMode
          }, 200, { 'Cache-Control': 'no-store' });
        }

        const budget = Math.min(maxDeletes, Math.max(0, WORKER_SUBREQ_SAFE_CAP - subreqUsed));
        const delRes = await deletePackKeysTracked(kv, orphanKeys, { kvMode, maxDeletes: budget });
        return jsonResp({
          ok: true,
          dryRun: false,
          livePackCount: livePackKeys.size,
          scannedCount,
          orphanCount: orphanKeys.length,
          unknownPrefixCount,
          deletedCount: delRes.deletedCount,
          failedKeys: delRes.failedKeys,
          failedDeleteCount: delRes.failedKeys.length,
          errors: delRes.errors,
          remainingKeys: delRes.remainingKeys,
          listComplete,
          nextCursor,
          kvMode
        }, 200, { 'Cache-Control': 'no-store' });
      }

      // POST /catalog/admin/cleanup-assets : Safe orphan asset cleanup (never deletes keys referenced by live manifest)
      if (request.method === 'POST' && parts[2] === 'cleanup-assets' && !parts[3]) {
        const rawText = await request.text();
        if (new TextEncoder().encode(rawText).length > MAX_BATCH_REQ_BYTES * 8) {
          return jsonResp({ error: 'Payload too large (max 64KB; send keys in batches of 25)' }, 413);
        }
        let body;
        try {
          body = JSON.parse(rawText);
        } catch {
          return jsonResp({ error: 'Invalid JSON' }, 400);
        }
        const rawKeys = Array.isArray(body?.keys) ? body.keys : [];
        const { manifest, status: manifestStatus, parseError } = await loadManifestWithStatus(kv, { kvMode, useCache: false });
        if (manifestStatus === 'corrupt') {
          return jsonResp({
            error: `Catalog manifest is corrupted (${parseError}); refusing asset cleanup to protect live assets`,
            code: 'manifest_corrupt',
            manifestStatus
          }, 500, { 'Cache-Control': 'no-store' });
        }
        if (manifestStatus !== 'ok') {
          return jsonResp({
            error: 'Catalog manifest is missing in KV; refusing asset cleanup to protect live assets',
            code: 'manifest_missing',
            manifestStatus
          }, 409, { 'Cache-Control': 'no-store' });
        }
        if (manifest.items.length === 0) {
          return jsonResp({
            error: 'Catalog manifest has 0 items; refusing asset cleanup to protect live assets',
            code: 'manifest_empty',
            manifestStatus,
            manifestItemCount: 0
          }, 409, { 'Cache-Control': 'no-store' });
        }
        const expectedVer = typeof body?.expectedManifestVersion === 'string' ? body.expectedManifestVersion.trim() : '';
        if (expectedVer && String(manifest.version) !== expectedVer) {
          return jsonResp({
            error: `Manifest version mismatch (expected v${expectedVer}, actual v${manifest.version}); refusing asset cleanup`,
            code: 'manifest_conflict',
            expectedVersion: expectedVer,
            currentVersion: manifest.version
          }, 409, { 'Cache-Control': 'no-store' });
        }
        const liveAssetKeys = new Set();
        let invalidKeyCount = 0;
        let missingAssetItemCount = 0;
        for (const it of manifest.items) {
          if (!it || typeof it !== 'object') {
            missingAssetItemCount++;
            continue;
          }
          let validForItem = 0;
          const fields = it.kind === 'bg'
            ? [it.thumbKey, it.stdKey]
            : [it.thumbKey, it.stdKey, it.shinyThumbKey, it.shinyStdKey];
          for (const rawKey of fields) {
            if (rawKey === undefined || rawKey === null || rawKey === '') continue;
            const k = String(rawKey).trim();
            if (!k) continue;
            if (ASSET_KEY_RE.test(k)) {
              liveAssetKeys.add(k);
              validForItem++;
            } else {
              invalidKeyCount++;
            }
          }
          if (validForItem === 0) missingAssetItemCount++;
        }
        if (
          manifest.items.length > 0 &&
          (invalidKeyCount > 0 || missingAssetItemCount === manifest.items.length || (missingAssetItemCount / manifest.items.length) >= 0.25)
        ) {
          return jsonResp({
            error: `Manifest live assets unverifiable (invalidKeys=${invalidKeyCount}, missingItems=${missingAssetItemCount}/${manifest.items.length}, validKeys=${liveAssetKeys.size}); refusing asset cleanup`,
            code: 'live_assets_unverifiable',
            manifestItemCount: manifest.items.length,
            validLiveAssetKeyCount: liveAssetKeys.size,
            invalidKeyCount,
            missingAssetItemCount
          }, 409, { 'Cache-Control': 'no-store' });
        }
        if (manifest.items.length > 0 && liveAssetKeys.size === 0) {
          return jsonResp({
            error: 'Manifest has items but 0 valid live asset keys; refusing asset cleanup',
            code: 'zero_live_assets_guard',
            manifestItemCount: manifest.items.length
          }, 409, { 'Cache-Control': 'no-store' });
        }
        const orphanCandidates = Array.from(
          new Set(rawKeys.map((k) => String(k || '').trim()).filter((k) => ASSET_KEY_RE.test(k) && !liveAssetKeys.has(k)))
        );
        const delRes = await deleteAssetKeysTracked(kv, orphanCandidates, { kvMode, maxDeletes: 25 });
        if (delRes.deletedCount > 0) {
          await bumpCleanupEpoch(kv);
        }
        return jsonResp({
          ok: true,
          deletedCount: delRes.deletedCount,
          failedDeleteCount: delRes.failedKeys.length,
          ...(delRes.errors.length ? { errors: delRes.errors } : {}),
          remainingKeys: delRes.remainingKeys
        }, 200, { 'Cache-Control': 'no-store' });
      }

      // POST /catalog/admin/rebuild-thumb-packs : Non-destructive 4-step pack builder (plan -> build -> commit -> cleanup)
      if (request.method === 'POST' && parts[2] === 'rebuild-thumb-packs' && !parts[3]) {
        const rawText = await request.text();
        if (new TextEncoder().encode(rawText).length > MAX_ADMIN_UPSERT_BYTES) {
          return jsonResp({ error: 'Payload too large' }, 413);
        }
        let body;
        try {
          body = JSON.parse(rawText);
        } catch {
          return jsonResp({ error: 'Invalid JSON' }, 400);
        }
        const step = String(body?.step || 'plan');

        if (step === 'plan') {
          const manifest = await loadManifest(kv, { kvMode, useCache: false });
          const existingPacks = sanitizeThumbPacksMap(manifest.thumbPacks);
          const buckets = { bg: [], cn: [], cs: [] };
          const assignments = {};

          // Assign oldest-first into FRESH random pack keys so live packs are NEVER overwritten before commit
          const oldestFirst = [...manifest.items].reverse();
          const addToCat = (cat, assetKey, ver) => {
            const arr = buckets[cat];
            if (!arr.length || arr[arr.length - 1].keys.length >= TPACK_BUCKET_SIZE) {
              const idx = arr.length;
              const nn = String(idx).padStart(2, '0');
              const packId = `${cat}_${nn}`;
              const prevMeta = existingPacks[packId];
              const key = `cat_tp_${cat}_${nn}_${randomAlnum(10)}`;
              const nextVer = (Number(prevMeta?.v) || 0) + 1;
              arr.push({ packId, category: cat, key, nextVer, keys: [] });
            }
            const cur = arr[arr.length - 1];
            cur.keys.push([assetKey, Number(ver) || 1]);
            return cur.packId;
          };

          for (const it of oldestFirst) {
            if (!it || !it.id) continue;
            const asg = {};
            if (it.kind === 'bg') {
              if (it.thumbKey && ASSET_KEY_RE.test(it.thumbKey)) {
                asg.tpId = addToCat('bg', it.thumbKey, it.v);
              }
            } else {
              if (it.thumbKey && ASSET_KEY_RE.test(it.thumbKey)) {
                asg.tpId = addToCat('cn', it.thumbKey, it.v);
              }
              if (it.shinyThumbKey && ASSET_KEY_RE.test(it.shinyThumbKey)) {
                asg.stpId = addToCat('cs', it.shinyThumbKey, it.v);
              }
            }
            if (asg.tpId || asg.stpId) assignments[it.id] = asg;
          }

          const plannedPacks = [...buckets.bg, ...buckets.cn, ...buckets.cs];
          const staleKeys = Array.from(
            new Set(Object.values(existingPacks).map((m) => m.key).filter((k) => TPACK_KEY_RE.test(k)))
          );

          return jsonResp({
            ok: true,
            step: 'plan',
            baseManifestVersion: manifest.version,
            bucketSize: TPACK_BUCKET_SIZE,
            totalItems: manifest.items.length,
            packs: plannedPacks,
            assignments,
            staleKeys,
            kvMode
          }, 200, { 'Cache-Control': 'no-store' });
        }

        if (step === 'build') {
          const packId = String(body?.packId || '').trim();
          const packKey = String(body?.key || '').trim();
          const nextVer = Math.max(1, parseInt(body?.nextVer, 10) || 1);
          const baseManifestVersion = String(body?.baseManifestVersion || '').trim();
          const rawKeys = Array.isArray(body?.keys) ? body.keys : [];
          if (!TPACK_ID_RE.test(packId) || !TPACK_KEY_RE.test(packKey)) {
            return jsonResp({ error: 'Invalid packId or key' }, 400);
          }
          if (!packKey.startsWith(`cat_tp_${packId}_`)) {
            return jsonResp({ error: 'packKey prefix must match packId', code: 'invalid_pack_key_prefix' }, 400);
          }
          if (!baseManifestVersion) {
            return jsonResp({ error: 'baseManifestVersion is required for build' }, 400, { 'Cache-Control': 'no-store' });
          }
          if (!rawKeys.length || rawKeys.length > TPACK_BUCKET_SIZE) {
            return jsonResp({ error: `keys must contain 1..${TPACK_BUCKET_SIZE} entries` }, 400);
          }

          const currentManifest = await loadManifest(kv, { kvMode, useCache: false });
          if (String(currentManifest.version) !== baseManifestVersion) {
            return jsonResp({
              error: 'Manifest changed during pack rebuild; aborted safely without touching live packs',
              code: 'manifest_conflict',
              expectedVersion: baseManifestVersion,
              currentVersion: currentManifest.version
            }, 409, { 'Cache-Control': 'no-store' });
          }

          const livePacks = sanitizeThumbPacksMap(currentManifest.thumbPacks);
          const isLiveKey = Object.values(livePacks).some((m) => m.key === packKey);
          if (isLiveKey) {
            return jsonResp({
              error: 'Refusing to overwrite a live thumb pack key during build; re-run plan with a fresh key',
              code: 'pack_key_collision'
            }, 409, { 'Cache-Control': 'no-store' });
          }
          const preExistingPackRaw = await kv.get(packKey);
          if (preExistingPackRaw !== null) {
            return jsonResp({
              error: 'Target staged pack key already exists in KV; re-run plan with a fresh key',
              code: 'pack_key_already_exists'
            }, 409, { 'Cache-Control': 'no-store' });
          }

          const packCat = packId.slice(0, 2);
          const allowedCatKeys = new Set();
          for (const it of currentManifest.items) {
            if (!it || !it.id) continue;
            if (packCat === 'bg' && it.kind === 'bg' && it.thumbKey && ASSET_KEY_RE.test(it.thumbKey)) {
              allowedCatKeys.add(it.thumbKey);
            } else if (packCat === 'cn' && it.kind !== 'bg' && it.thumbKey && ASSET_KEY_RE.test(it.thumbKey)) {
              allowedCatKeys.add(it.thumbKey);
            } else if (packCat === 'cs' && it.kind !== 'bg' && it.shinyThumbKey && ASSET_KEY_RE.test(it.shinyThumbKey)) {
              allowedCatKeys.add(it.shinyThumbKey);
            }
          }

          const validEntries = [];
          const seen = new Set();
          for (const ent of rawKeys) {
            const k = Array.isArray(ent) ? String(ent[0] || '').trim() : String(ent || '').trim();
            const v = Array.isArray(ent) ? (Number(ent[1]) || 1) : 1;
            if (!ASSET_KEY_RE.test(k) || !allowedCatKeys.has(k)) {
              return jsonResp({
                error: `Asset key '${k || '(empty)'}' is not a valid ${packCat} thumbnail in current manifest`,
                code: 'invalid_pack_asset_keys'
              }, 400, { 'Cache-Control': 'no-store' });
            }
            if (!seen.has(k)) {
              seen.add(k);
              validEntries.push([k, v]);
            }
          }

          const rows = await Promise.all(
            validEntries.map(async ([k, v]) => [k, v, await getAssetRawCached(kv, k, { kvMode, useCache: false })])
          );
          const assets = {};
          const missingKeys = [];
          let packedCount = 0;
          for (const [k, fallbackV, raw] of rows) {
            if (!raw) {
              missingKeys.push(k);
              continue;
            }
            try {
              const parsed = JSON.parse(raw);
              if (parsed && isValidDataUrl(parsed.dataUrl)) {
                assets[k] = { v: Number(parsed.v) || fallbackV || 1, dataUrl: parsed.dataUrl };
                packedCount++;
              } else {
                missingKeys.push(k);
              }
            } catch {
              missingKeys.push(k);
            }
          }

          const packRaw = JSON.stringify({
            schema: 1,
            packId,
            v: nextVer,
            updatedAt: new Date().toISOString(),
            assets
          });
          let packSha256 = '';
          let buildReceipt = '';
          if (packedCount > 0) {
            await kv.put(packKey, packRaw);
            bumpMemEpoch(kvMode);
            setMemPackRaw(packKey, packRaw, kvMode);
            packSha256 = await sha256Hex(packRaw);
            buildReceipt = await signSignedReceipt(env.ADMIN_KEY, {
              type: 'rebuild_pack_v1',
              kvMode,
              baseManifestVersion,
              packId,
              key: packKey,
              v: nextVer,
              count: packedCount,
              packSha256,
              exp: Date.now() + REBUILD_RECEIPT_TTL_MS
            });
          }
          return jsonResp({
            ok: true,
            step: 'build',
            packId,
            key: packKey,
            v: nextVer,
            packedCount,
            missingCount: missingKeys.length,
            ...(missingKeys.length ? { missingKeys } : {}),
            ...(packSha256 ? { packSha256, buildReceipt } : {}),
            byteLength: packRaw.length
          }, 200, { 'Cache-Control': 'no-store' });
        }

        if (step === 'commit') {
          const baseManifestVersion = String(body?.baseManifestVersion || '').trim();
          if (!baseManifestVersion) {
            return jsonResp({ error: 'baseManifestVersion is required for commit' }, 400);
          }
          const manifest = await loadManifest(kv, { kvMode, useCache: false });
          let subreqUsed = 1;
          const livePacksMap = sanitizeThumbPacksMap(manifest.thumbPacks);
          const livePackKeys = new Set(Object.values(livePacksMap).map((p) => p.key));
          const incomingPacks = sanitizeThumbPacksMap(body?.thumbPacks);

          const cleanupStagedOrphans = async () => {
            const orphanNewKeys = Object.values(incomingPacks)
              .map((p) => p.key)
              .filter((k) => TPACK_KEY_RE.test(k) && !livePackKeys.has(k));
            const budget = Math.max(0, WORKER_SUBREQ_SAFE_CAP - subreqUsed);
            const delRes = await deletePackKeysTracked(kv, orphanNewKeys, { kvMode, maxDeletes: budget });
            subreqUsed += delRes.ops;
            return delRes.remainingKeys;
          };

          if (String(manifest.version) !== baseManifestVersion) {
            const remainingOrphanKeys = await cleanupStagedOrphans();
            return jsonResp({
              error: 'Manifest changed during pack rebuild; commit aborted safely',
              code: 'manifest_conflict',
              expectedVersion: baseManifestVersion,
              currentVersion: manifest.version,
              remainingOrphanKeys
            }, 409, { 'Cache-Control': 'no-store' });
          }

          const assignments = body?.assignments && typeof body.assignments === 'object' && !Array.isArray(body.assignments)
            ? body.assignments
            : {};
          const packEntries = Object.entries(incomingPacks);
          if (packEntries.length > 35) {
            const remainingOrphanKeys = await cleanupStagedOrphans();
            return jsonResp({
              error: `Too many packs (${packEntries.length}) to verify in single commit`,
              code: 'too_many_packs',
              remainingOrphanKeys
            }, 400, { 'Cache-Control': 'no-store' });
          }

          const expectedRefs = [];
          const manifestItemById = new Map();
          for (const it of manifest.items) {
            if (!it || !it.id) continue;
            manifestItemById.set(it.id, it);
            if (it.kind === 'bg') {
              if (it.thumbKey && ASSET_KEY_RE.test(it.thumbKey)) {
                expectedRefs.push({ itemId: it.id, field: 'tpId', cat: 'bg', assetKey: it.thumbKey });
              }
            } else {
              if (it.thumbKey && ASSET_KEY_RE.test(it.thumbKey)) {
                expectedRefs.push({ itemId: it.id, field: 'tpId', cat: 'cn', assetKey: it.thumbKey });
              }
              if (it.shinyThumbKey && ASSET_KEY_RE.test(it.shinyThumbKey)) {
                expectedRefs.push({ itemId: it.id, field: 'stpId', cat: 'cs', assetKey: it.shinyThumbKey });
              }
            }
          }

          if (expectedRefs.length > 0 && packEntries.length === 0) {
            return jsonResp({
              error: `Refusing empty thumbPacks commit when catalog has ${expectedRefs.length} thumbnail(s); existing packs preserved`,
              code: 'empty_rebuild_commit'
            }, 400, { 'Cache-Control': 'no-store' });
          }
          if (expectedRefs.length === 0 && packEntries.length > 0) {
            const remainingOrphanKeys = await cleanupStagedOrphans();
            return jsonResp({
              error: 'Cannot commit staged packs when catalog has 0 thumbnails',
              code: 'unexpected_staged_packs',
              remainingOrphanKeys
            }, 400, { 'Cache-Control': 'no-store' });
          }

          const seenPackKeys = new Set();
          for (const [pid, meta] of packEntries) {
            if (!meta.key.startsWith(`cat_tp_${pid}_`)) {
              const remainingOrphanKeys = await cleanupStagedOrphans();
              return jsonResp({
                error: `Staged pack ${pid} has mismatched key prefix (${meta.key}); commit aborted`,
                code: 'invalid_staged_pack',
                remainingOrphanKeys
              }, 400, { 'Cache-Control': 'no-store' });
            }
            if (seenPackKeys.has(meta.key) || livePackKeys.has(meta.key)) {
              const remainingOrphanKeys = await cleanupStagedOrphans();
              return jsonResp({
                error: `Staged pack ${pid} key collides with another or live pack (${meta.key}); commit aborted`,
                code: 'pack_key_collision',
                remainingOrphanKeys
              }, 409, { 'Cache-Control': 'no-store' });
            }
            seenPackKeys.add(meta.key);
          }

          for (const [asgItemId, asgVal] of Object.entries(assignments)) {
            const targetItem = manifestItemById.get(asgItemId);
            if (!targetItem || !asgVal || typeof asgVal !== 'object') {
              const remainingOrphanKeys = await cleanupStagedOrphans();
              return jsonResp({
                error: `Assignment references unknown or invalid item '${asgItemId}'; commit aborted`,
                code: 'invalid_assignments',
                remainingOrphanKeys
              }, 400, { 'Cache-Control': 'no-store' });
            }
            if (asgVal.tpId && !(targetItem.thumbKey && ASSET_KEY_RE.test(targetItem.thumbKey))) {
              const remainingOrphanKeys = await cleanupStagedOrphans();
              return jsonResp({
                error: `Item '${asgItemId}' has tpId assignment without thumbKey; commit aborted`,
                code: 'invalid_assignments',
                remainingOrphanKeys
              }, 400, { 'Cache-Control': 'no-store' });
            }
            if (asgVal.stpId && (targetItem.kind === 'bg' || !(targetItem.shinyThumbKey && ASSET_KEY_RE.test(targetItem.shinyThumbKey)))) {
              const remainingOrphanKeys = await cleanupStagedOrphans();
              return jsonResp({
                error: `Item '${asgItemId}' has invalid stpId assignment; commit aborted`,
                code: 'invalid_assignments',
                remainingOrphanKeys
              }, 400, { 'Cache-Control': 'no-store' });
            }
          }

          const expectedAssetsByPackId = new Map();
          for (const ref of expectedRefs) {
            const asg = assignments[ref.itemId];
            const assignedPid = asg && typeof asg[ref.field] === 'string' ? asg[ref.field].trim() : '';
            if (!assignedPid || !incomingPacks[assignedPid]) {
              const remainingOrphanKeys = await cleanupStagedOrphans();
              return jsonResp({
                error: `Missing or unknown pack assignment (${ref.field}) for item '${ref.itemId}'; commit aborted`,
                code: 'incomplete_assignments',
                remainingOrphanKeys
              }, 400, { 'Cache-Control': 'no-store' });
            }
            if (!assignedPid.startsWith(`${ref.cat}_`)) {
              const remainingOrphanKeys = await cleanupStagedOrphans();
              return jsonResp({
                error: `Category mismatch: item '${ref.itemId}' (${ref.cat}) assigned to '${assignedPid}'; commit aborted`,
                code: 'invalid_assignments',
                remainingOrphanKeys
              }, 400, { 'Cache-Control': 'no-store' });
            }
            if (!expectedAssetsByPackId.has(assignedPid)) {
              expectedAssetsByPackId.set(assignedPid, new Set());
            }
            expectedAssetsByPackId.get(assignedPid).add(ref.assetKey);
          }

          for (const [pid] of packEntries) {
            const expSet = expectedAssetsByPackId.get(pid);
            if (!expSet || expSet.size === 0 || expSet.size > TPACK_BUCKET_SIZE) {
              const remainingOrphanKeys = await cleanupStagedOrphans();
              return jsonResp({
                error: `Staged pack ${pid} is unreferenced or exceeds bucket size; commit aborted`,
                code: 'invalid_staged_pack',
                remainingOrphanKeys
              }, 400, { 'Cache-Control': 'no-store' });
            }
          }

          // Require HMAC-signed SHA-256 buildReceipts from step='build' for every staged pack
          const rawBuildReceipts = body?.buildReceipts;
          const buildReceiptByPackId = new Map();
          if (rawBuildReceipts && typeof rawBuildReceipts === 'object' && !Array.isArray(rawBuildReceipts)) {
            for (const [k, v] of Object.entries(rawBuildReceipts)) {
              if (typeof v === 'string' && v) buildReceiptByPackId.set(k, v);
            }
          } else if (Array.isArray(rawBuildReceipts)) {
            for (const token of rawBuildReceipts) {
              const vr = await verifySignedReceipt(env.ADMIN_KEY, token);
              if (vr.ok && vr.payload?.type === 'rebuild_pack_v1' && typeof vr.payload.packId === 'string') {
                buildReceiptByPackId.set(vr.payload.packId, token);
              }
            }
          }
          const verifiedReceiptByPackId = new Map();
          for (const [pid, meta] of packEntries) {
            const token = buildReceiptByPackId.get(pid);
            if (!token) {
              const remainingOrphanKeys = await cleanupStagedOrphans();
              return jsonResp({
                error: `Missing signed buildReceipt for staged pack '${pid}'; commit aborted`,
                code: 'missing_build_receipt',
                remainingOrphanKeys
              }, 400, { 'Cache-Control': 'no-store' });
            }
            const vr = await verifySignedReceipt(env.ADMIN_KEY, token);
            const p = vr.payload;
            if (
              !vr.ok ||
              p?.type !== 'rebuild_pack_v1' ||
              p?.kvMode !== kvMode ||
              p?.baseManifestVersion !== baseManifestVersion ||
              p?.packId !== pid ||
              p?.key !== meta.key ||
              Number(p?.v) !== Number(meta.v) ||
              Number(p?.count) !== Number(meta.count) ||
              typeof p?.packSha256 !== 'string' ||
              !/^[0-9a-f]{64}$/.test(p.packSha256)
            ) {
              const remainingOrphanKeys = await cleanupStagedOrphans();
              return jsonResp({
                error: `Invalid or mismatched buildReceipt for staged pack '${pid}'; commit aborted`,
                code: 'invalid_build_receipt',
                remainingOrphanKeys
              }, 400, { 'Cache-Control': 'no-store' });
            }
            verifiedReceiptByPackId.set(pid, p);
          }

          const verifiedRows = await Promise.all(
            packEntries.map(async ([pid, meta]) => [pid, meta, await kv.get(meta.key)])
          );
          subreqUsed += packEntries.length;
          for (const [pid, meta, raw] of verifiedRows) {
            if (!raw) {
              const remainingOrphanKeys = await cleanupStagedOrphans();
              return jsonResp({
                error: `Staged pack ${pid} (${meta.key}) does not exist in KV; commit aborted`,
                code: 'invalid_staged_pack',
                remainingOrphanKeys
              }, 400, { 'Cache-Control': 'no-store' });
            }
            const expectedSha = verifiedReceiptByPackId.get(pid)?.packSha256 || '';
            const actualSha = await sha256Hex(raw);
            if (actualSha !== expectedSha) {
              const remainingOrphanKeys = await cleanupStagedOrphans();
              return jsonResp({
                error: `Staged pack ${pid} content digest mismatch (tampered or modified after build); commit aborted`,
                code: 'pack_integrity_mismatch',
                remainingOrphanKeys
              }, 400, { 'Cache-Control': 'no-store' });
            }
            let parsed = null;
            try { parsed = JSON.parse(raw); } catch {}
            const assetsObj = parsed?.assets && typeof parsed.assets === 'object' && !Array.isArray(parsed.assets)
              ? parsed.assets
              : null;
            const actualKeys = assetsObj ? Object.keys(assetsObj) : [];
            const expectedSet = expectedAssetsByPackId.get(pid);
            if (
              parsed?.schema !== 1 ||
              parsed?.packId !== pid ||
              Number(parsed?.v) !== Number(meta.v) ||
              !assetsObj ||
              actualKeys.length <= 0 ||
              actualKeys.length !== Number(meta.count) ||
              actualKeys.length !== expectedSet.size
            ) {
              const remainingOrphanKeys = await cleanupStagedOrphans();
              return jsonResp({
                error: `Staged pack ${pid} metadata/count mismatch (expected ${expectedSet.size}, actual ${actualKeys.length}); commit aborted`,
                code: 'invalid_staged_pack',
                remainingOrphanKeys
              }, 400, { 'Cache-Control': 'no-store' });
            }
            for (const ak of actualKeys) {
              if (!expectedSet.has(ak) || !isValidDataUrl(assetsObj[ak]?.dataUrl)) {
                const remainingOrphanKeys = await cleanupStagedOrphans();
                return jsonResp({
                  error: `Staged pack ${pid} contains unexpected or invalid asset '${ak}'; commit aborted`,
                  code: 'invalid_staged_pack_content',
                  remainingOrphanKeys
                }, 400, { 'Cache-Control': 'no-store' });
              }
            }
          }

          const prevPackKeys = Object.values(livePacksMap).map((p) => p.key);
          const reqStaleKeys = Array.isArray(body?.staleKeys) ? body.staleKeys : [];
          const allOldKeys = Array.from(new Set([...prevPackKeys, ...reqStaleKeys]));

          for (const it of manifest.items) {
            if (!it || !it.id) continue;
            const asg = assignments[it.id];
            if (asg?.tpId && incomingPacks[asg.tpId]) it.tpId = asg.tpId;
            else delete it.tpId;
            if (asg?.stpId && incomingPacks[asg.stpId]) it.stpId = asg.stpId;
            else delete it.stpId;
          }

          let savedManifest;
          try {
            savedManifest = await saveManifest(kv, manifest.items, { kvMode, thumbPacks: incomingPacks, aliasesVersion: manifest.aliasesVersion });
            subreqUsed++;
          } catch (err) {
            subreqUsed++;
            const remainingOrphanKeys = await cleanupStagedOrphans();
            return jsonResp({
              error: `Failed to save manifest during pack commit: ${String(err?.message || 'kv_put_failed')}`,
              code: 'manifest_save_failed',
              remainingOrphanKeys
            }, 500, { 'Cache-Control': 'no-store' });
          }

          const activePackKeys = new Set(Object.values(incomingPacks).map((p) => p.key));
          const staleCandidates = allOldKeys.filter((k) => TPACK_KEY_RE.test(k) && !activePackKeys.has(k));
          const staleBudget = Math.max(0, WORKER_SUBREQ_SAFE_CAP - subreqUsed);
          const staleDel = await deletePackKeysTracked(kv, staleCandidates, { kvMode, maxDeletes: staleBudget });

          return jsonResp({
            ok: true,
            step: 'commit',
            manifestVersion: savedManifest.version,
            packCount: Object.keys(incomingPacks).length,
            totalItems: savedManifest.items.length,
            deletedStalePacks: staleDel.deletedCount,
            failedDeleteCount: staleDel.failedKeys.length,
            ...(staleDel.errors.length ? { errors: staleDel.errors } : {}),
            remainingStaleKeys: staleDel.remainingKeys,
            kvMode
          }, 200, { 'Cache-Control': 'no-store' });
        }

        if (step === 'cleanup') {
          const rawKeys = Array.isArray(body?.keys) ? body.keys : [];
          const { manifest, status: manifestStatus, parseError, packIntegrity } = await loadManifestWithStatus(kv, { kvMode, useCache: false });
          if (manifestStatus === 'corrupt') {
            return jsonResp({
              error: `Catalog manifest is corrupted (${parseError}); refusing pack cleanup to protect live packs`,
              code: 'manifest_corrupt',
              manifestStatus
            }, 500, { 'Cache-Control': 'no-store' });
          }
          if (manifestStatus !== 'ok') {
            return jsonResp({
              error: 'Catalog manifest is missing in KV; refusing pack cleanup to protect live packs',
              code: 'manifest_missing',
              manifestStatus
            }, 409, { 'Cache-Control': 'no-store' });
          }
          if (manifest.items.length === 0) {
            return jsonResp({
              error: 'Catalog manifest has 0 items; refusing pack cleanup',
              code: 'manifest_empty',
              manifestStatus
            }, 409, { 'Cache-Control': 'no-store' });
          }
          const expectedVer = typeof body?.expectedManifestVersion === 'string' ? body.expectedManifestVersion.trim() : '';
          if (expectedVer && String(manifest.version) !== expectedVer) {
            return jsonResp({
              error: `Manifest version mismatch (expected v${expectedVer}, actual v${manifest.version}); refusing pack cleanup`,
              code: 'manifest_conflict',
              expectedVersion: expectedVer,
              currentVersion: manifest.version
            }, 409, { 'Cache-Control': 'no-store' });
          }
          if (packIntegrity.hasIntegrityError) {
            return jsonResp({
              error: `Manifest thumbPacks integrity error (invalid=${packIntegrity.invalidThumbPackIds.length}, dangling=${packIntegrity.danglingPackIds.length}, countMismatch=${packIntegrity.countMismatchPackIds.length}); refusing pack cleanup`,
              code: 'thumb_packs_incomplete',
              packIntegrity
            }, 409, { 'Cache-Control': 'no-store' });
          }
          let validImportCleanupToken = false;
          if (typeof body?.cleanupToken === 'string' && body.cleanupToken.trim()) {
            const vr = await verifySignedReceipt(env.ADMIN_KEY, body.cleanupToken.trim());
            if (
              vr.ok &&
              vr.payload?.type === 'import_pack_cleanup_v1' &&
              vr.payload?.kvMode === kvMode &&
              String(vr.payload?.manifestVersion) === String(manifest.version)
            ) {
              validImportCleanupToken = true;
            }
          }
          const livePackKeys = new Set(Object.values(sanitizeThumbPacksMap(manifest.thumbPacks)).map((p) => p.key));
          if (!validImportCleanupToken) {
            if (packIntegrity.hasPartialCoverage) {
              return jsonResp({
                error: `Partial thumbPacks coverage (${packIntegrity.packedThumbRefs}/${packIntegrity.totalThumbRefs} packed, ${packIntegrity.unpackedThumbRefs} unpacked); refusing pack cleanup`,
                code: 'partial_pack_coverage_guard',
                packIntegrity
              }, 409, { 'Cache-Control': 'no-store' });
            }
            if (livePackKeys.size === 0) {
              return jsonResp({
                error: 'Manifest reports 0 live thumbPacks; refusing pack cleanup without valid import cleanupToken',
                code: 'zero_live_packs_guard',
                livePackCount: 0
              }, 409, { 'Cache-Control': 'no-store' });
            }
          }
          const validStale = Array.from(
            new Set(rawKeys.map((k) => String(k || '').trim()).filter((k) => TPACK_KEY_RE.test(k) && !livePackKeys.has(k)))
          );
          const toDelete = validStale.slice(0, 20);
          const failedDeletes = [];
          const errors = [];
          invalidateMemPackKeys(toDelete, kvMode);
          let deletedCount = 0;
          for (const dk of toDelete) {
            try {
              await kv.delete(dk);
              deletedCount++;
            } catch (err) {
              failedDeletes.push(dk);
              errors.push({ key: dk, error: String(err?.message || err || 'kv_delete_failed').slice(0, 120) });
            }
          }
          const remainingKeys = [...failedDeletes, ...validStale.slice(20)];
          return jsonResp({
            ok: true,
            step: 'cleanup',
            deletedCount,
            failedDeleteCount: failedDeletes.length,
            ...(errors.length ? { errors } : {}),
            remainingKeys
          }, 200, { 'Cache-Control': 'no-store' });
        }

        return jsonResp({ error: 'Unknown rebuild step' }, 400);
      }

function normalizeCostumeLabelKey(label) {
  return String(label || '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

function findDuplicateCostumeByDexLabel(items, dex, label, excludeId = '') {
  const normLabel = normalizeCostumeLabelKey(label);
  if (!dex || !normLabel || !Array.isArray(items)) return -1;
  return items.findIndex((x) => {
    if (!x || x.kind !== 'costume') return false;
    if (excludeId && x.id === excludeId) return false;
    return Number(x.dex) === Number(dex) && normalizeCostumeLabelKey(x.label) === normLabel;
  });
}

      // POST /catalog/admin/upsert : Create or update one catalog item (thumb + std)
      if (request.method === 'POST' && parts[2] === 'upsert') {
        const rawText = await request.text();
        if (new TextEncoder().encode(rawText).length > MAX_ADMIN_UPSERT_BYTES) {
          return jsonResp({ error: 'Payload too large' }, 413);
        }
        let body;
        try {
          body = JSON.parse(rawText);
        } catch {
          return jsonResp({ error: 'Invalid JSON' }, 400);
        }

        const kind = body.kind === 'bg' ? 'bg' : 'costume';
        const dex = kind === 'costume' ? Math.max(0, parseInt(body.dex, 10) || 0) : 0;
        const bgKind = kind === 'bg' ? (body.bgKind === 'special' ? 'special' : 'location') : '';
        if (kind === 'costume' && !dex) {
          return jsonResp({ error: 'dex is required for costume items' }, 400);
        }

        const label = String(body.label || '').trim().slice(0, 48);
        const aliases = sanitizeAliases(body.aliases);
        if (label && !aliases.some((a) => a.toLowerCase() === label.toLowerCase())) {
          aliases.unshift(label);
        }
        if (aliases.length === 0) {
          return jsonResp({ error: 'At least one alias/keyword is required' }, 400);
        }

        const manifest = await loadManifest(kv, { kvMode, useCache: false });
        const existingId = typeof body.id === 'string' && ITEM_ID_RE.test(body.id.trim()) ? body.id.trim() : '';
        let existingIdx = existingId ? manifest.items.findIndex((x) => x.id === existingId) : -1;
        if (existingIdx < 0 && kind === 'costume') {
          const dupIdx = findDuplicateCostumeByDexLabel(manifest.items, dex, label);
          if (dupIdx >= 0) {
            const onDuplicate = String(body.onDuplicate || 'skip').toLowerCase();
            if (onDuplicate === 'overwrite') {
              existingIdx = dupIdx;
            } else if (onDuplicate !== 'allow') {
              const dupExisting = manifest.items[dupIdx];
              return jsonResp({
                ok: true,
                id: dupExisting.id,
                item: dupExisting,
                duplicateSkipped: true,
                duplicateReason: 'dex_label_match',
                manifestVersion: manifest.version
              });
            }
          }
        }
        const prev = existingIdx >= 0 ? manifest.items[existingIdx] : null;

        const hasNewThumb = isValidDataUrl(body.thumbDataUrl);
        const hasNewStd = isValidDataUrl(body.stdDataUrl);
        const hasNewShinyThumb = isValidDataUrl(body.shinyThumbDataUrl);
        const hasNewShinyStd = isValidDataUrl(body.shinyStdDataUrl);

        const hasNormalPair = hasNewThumb && hasNewStd;
        const hasShinyPair = hasNewShinyThumb && hasNewShinyStd;
        if (!prev && !hasNormalPair && !(kind === 'costume' && hasShinyPair)) {
          return jsonResp({ error: 'Normal (or shiny costume) thumbDataUrl and stdDataUrl are required for new items' }, 400);
        }
        const willHaveNormal = Boolean(hasNewThumb || prev?.thumbKey) && Boolean(hasNewStd || prev?.stdKey);
        if (body.clearShiny && !willHaveNormal) {
          return jsonResp({ error: 'Cannot clear shiny image when no normal image is registered' }, 400);
        }

        const slug = kind === 'costume'
          ? `${String(dex).padStart(4, '0')}_${normalizeSlug(label || aliases[0], 'c')}`
          : `${bgKind === 'special' ? 'sp' : 'loc'}_${normalizeSlug(label || aliases[0], 'bg')}`;
        const rand = randomAlnum(10);
        const prefix = kind === 'costume' ? 'cat_c' : 'cat_b';

        let itemId = prev?.id || `${kind === 'costume' ? 'c' : 'b'}${randomAlnum(6)}`;
        while (!prev && manifest.items.some((x) => x.id === itemId)) {
          itemId = `${kind === 'costume' ? 'c' : 'b'}${randomAlnum(6)}`;
        }

        let thumbKey = prev?.thumbKey || '';
        let stdKey = prev?.stdKey || '';
        let shinyThumbKey = prev?.shinyThumbKey || '';
        let shinyStdKey = prev?.shinyStdKey || '';
        const nextVer = (Number(prev?.v) || 0) + (hasNewThumb || hasNewStd || hasNewShinyThumb || hasNewShinyStd ? 1 : 0) || 1;

        const keysToDelete = [];
        const newlyWrittenKeys = [];
        try {
          if (hasNewThumb) {
            if (prev?.thumbKey) keysToDelete.push(prev.thumbKey);
            thumbKey = `${prefix}_${slug}_${rand}_t`;
            await kv.put(thumbKey, JSON.stringify({ v: nextVer, dataUrl: body.thumbDataUrl }));
            newlyWrittenKeys.push(thumbKey);
          }
          if (hasNewStd) {
            if (prev?.stdKey) keysToDelete.push(prev.stdKey);
            stdKey = `${prefix}_${slug}_${rand}_s`;
            await kv.put(stdKey, JSON.stringify({ v: nextVer, dataUrl: body.stdDataUrl }));
            newlyWrittenKeys.push(stdKey);
          }
          if (body.clearShiny) {
            if (prev?.shinyThumbKey) keysToDelete.push(prev.shinyThumbKey);
            if (prev?.shinyStdKey) keysToDelete.push(prev.shinyStdKey);
            shinyThumbKey = '';
            shinyStdKey = '';
          } else {
            if (hasNewShinyThumb) {
              if (prev?.shinyThumbKey) keysToDelete.push(prev.shinyThumbKey);
              shinyThumbKey = `${prefix}_${slug}_${rand}_t_sh`;
              await kv.put(shinyThumbKey, JSON.stringify({ v: nextVer, dataUrl: body.shinyThumbDataUrl }));
              newlyWrittenKeys.push(shinyThumbKey);
            }
            if (hasNewShinyStd) {
              if (prev?.shinyStdKey) keysToDelete.push(prev.shinyStdKey);
              shinyStdKey = `${prefix}_${slug}_${rand}_s_sh`;
              await kv.put(shinyStdKey, JSON.stringify({ v: nextVer, dataUrl: body.shinyStdDataUrl }));
              newlyWrittenKeys.push(shinyStdKey);
            }
          }
        } catch (err) {
          const cleanRes = await deleteAssetKeysTracked(kv, newlyWrittenKeys, { kvMode, maxDeletes: 10 });
          return jsonResp({
            error: `Failed to write asset to KV (${String(err?.message || 'kv_put_failed')}); partial writes rolled back`,
            code: 'asset_write_failed',
            ...(cleanRes.remainingKeys.length ? { remainingOrphanAssetKeys: cleanRes.remainingKeys } : {})
          }, 500, { 'Cache-Control': 'no-store' });
        }

        const origLiveItems = manifest.items.map((x) => (x && typeof x === 'object' ? { ...x } : x));
        const origLivePacks = sanitizeThumbPacksMap(manifest.thumbPacks);
        const otherLiveAssetKeys = collectAssetKeysFromItems(manifest.items, itemId);
        const thumbPacks = { ...origLivePacks };
        const packPatches = new Map();
        const virtualCounts = new Map();
        const normCat = kind === 'bg' ? 'bg' : 'cn';
        let tpId = prev?.tpId && thumbPacks[prev.tpId] ? prev.tpId : '';
        let stpId = prev?.stpId && thumbPacks[prev.stpId] ? prev.stpId : '';

        if (hasNewThumb && thumbKey) {
          if (!tpId) tpId = allocateThumbPackId(thumbPacks, normCat, virtualCounts);
          const p = ensurePackPatchBucket(packPatches, tpId);
          if (prev?.thumbKey && prev.thumbKey !== thumbKey && !otherLiveAssetKeys.has(prev.thumbKey)) {
            p.removes.add(prev.thumbKey);
          }
          p.adds.set(thumbKey, { v: nextVer, dataUrl: body.thumbDataUrl });
        }
        if (body.clearShiny) {
          if (stpId && prev?.shinyThumbKey && !otherLiveAssetKeys.has(prev.shinyThumbKey)) {
            ensurePackPatchBucket(packPatches, stpId).removes.add(prev.shinyThumbKey);
          }
          stpId = '';
        } else if (hasNewShinyThumb && shinyThumbKey) {
          if (!stpId) stpId = allocateThumbPackId(thumbPacks, 'cs', virtualCounts);
          const p = ensurePackPatchBucket(packPatches, stpId);
          if (prev?.shinyThumbKey && prev.shinyThumbKey !== shinyThumbKey && !otherLiveAssetKeys.has(prev.shinyThumbKey)) {
            p.removes.add(prev.shinyThumbKey);
          }
          p.adds.set(shinyThumbKey, { v: nextVer, dataUrl: body.shinyThumbDataUrl });
        }

        const packWarnings = [];
        let rollbackEntries = [];
        if (packPatches.size > 0) {
          const packRes = await applyThumbPackPatches(kv, thumbPacks, packPatches, { kvMode, maxPacks: 4 });
          rollbackEntries = packRes.rollbackEntries || [];
          const failedRemoval = packRes.failedPacks.find((f) => f.hasRemoves);
          if (failedRemoval) {
            const rb = await rollbackThumbPackPatches(kv, thumbPacks, rollbackEntries, { kvMode });
            const cleanRes = await deleteAssetKeysTracked(kv, newlyWrittenKeys, { kvMode, maxDeletes: 10 });
            let detachRes = null;
            if (rb.failedPackIds.length > 0) {
              detachRes = await detachDesyncedPacksFromManifest(kv, origLiveItems, origLivePacks, rb.failedPackIds, { kvMode, aliasesVersion: manifest.aliasesVersion });
            }
            const packDesyncDetected = rb.failedPackIds.length > 0 && !detachRes?.detached;
            const orphanPacks = Array.from(new Set([
              ...rb.failedPackKeys,
              ...(detachRes?.remainingOrphanPackKeys || [])
            ]));
            return jsonResp({
              error: detachRes?.detached
                ? `Thumb pack update failed (${failedRemoval.packId}: ${failedRemoval.error}); failed rollback pack(s) auto-detached to keep catalog consistent`
                : `Thumb pack update failed (${failedRemoval.packId}: ${failedRemoval.error}); item update rolled back`,
              code: 'pack_sync_failed',
              failedPacks: packRes.failedPacks,
              ...(rb.errors.length ? { rollbackErrors: rb.errors } : {}),
              ...(detachRes?.detached ? { packDesyncAutoDetached: true, detachedPackIds: detachRes.detachedPackIds, manifestVersion: detachRes.manifestVersion } : {}),
              ...(packDesyncDetected ? { packDesyncDetected: true, desyncedPackIds: rb.failedPackIds } : {}),
              ...(orphanPacks.length ? { remainingOrphanPackKeys: orphanPacks } : {}),
              ...(cleanRes.remainingKeys.length ? { remainingOrphanAssetKeys: cleanRes.remainingKeys } : {})
            }, 500, { 'Cache-Control': 'no-store' });
          }
          for (const f of packRes.failedPacks) {
            packWarnings.push(`${f.packId}: ${f.error}`);
            if (tpId === f.packId) tpId = '';
            if (stpId === f.packId) stpId = '';
            if (thumbPacks[f.packId] && Number(thumbPacks[f.packId].v) === 0) {
              delete thumbPacks[f.packId];
            }
          }
        }
        if (tpId && (!thumbPacks[tpId] || Number(thumbPacks[tpId].v) === 0)) tpId = '';
        if (stpId && (!thumbPacks[stpId] || Number(thumbPacks[stpId].v) === 0)) stpId = '';

        const entry = {
          id: itemId,
          kind,
          ...(kind === 'costume' ? { dex } : { bgKind }),
          label: label || aliases[0],
          aliases,
          v: nextVer,
          ...(thumbKey ? { thumbKey } : {}),
          ...(stdKey ? { stdKey } : {}),
          ...(shinyThumbKey ? { shinyThumbKey } : {}),
          ...(shinyStdKey ? { shinyStdKey } : {}),
          ...(tpId ? { tpId } : {}),
          ...(stpId ? { stpId } : {}),
          updatedAt: new Date().toISOString()
        };

        if (existingIdx >= 0) {
          manifest.items[existingIdx] = entry;
        } else {
          manifest.items.unshift(entry);
        }

        let savedManifest;
        try {
          savedManifest = await saveManifest(kv, manifest.items, { kvMode, thumbPacks, aliasesVersion: manifest.aliasesVersion });
        } catch (err) {
          const rb = await rollbackThumbPackPatches(kv, thumbPacks, rollbackEntries, { kvMode });
          const cleanRes = await deleteAssetKeysTracked(kv, newlyWrittenKeys, { kvMode, maxDeletes: 10 });
          const packDesyncDetected = rb.failedPackIds.length > 0;
          return jsonResp({
            error: `Failed to save manifest (${String(err?.message || 'kv_put_failed')}); changes rolled back`,
            code: 'manifest_save_failed',
            ...(rb.errors.length ? { rollbackErrors: rb.errors } : {}),
            ...(packDesyncDetected ? { packDesyncDetected: true, desyncedPackIds: rb.failedPackIds } : {}),
            ...(rb.failedPackKeys.length ? { remainingOrphanPackKeys: rb.failedPackKeys } : {}),
            ...(cleanRes.remainingKeys.length ? { remainingOrphanAssetKeys: cleanRes.remainingKeys } : {})
          }, 500, { 'Cache-Control': 'no-store' });
        }

        const oldToDelete = keysToDelete.filter(
          (oldKey) => oldKey && oldKey !== thumbKey && oldKey !== stdKey && oldKey !== shinyThumbKey && oldKey !== shinyStdKey && !otherLiveAssetKeys.has(oldKey)
        );
        const oldCleanRes = await deleteAssetKeysTracked(kv, oldToDelete, { kvMode, maxDeletes: 10 });
        if (oldCleanRes.deletedCount > 0) {
          await bumpCleanupEpoch(kv);
        }

        return jsonResp({
          ok: true,
          item: entry,
          manifestVersion: savedManifest.version,
          kvMode,
          packSyncOk: packWarnings.length === 0,
          ...(packWarnings.length ? { packWarnings } : {}),
          ...(oldCleanRes.failedKeys.length ? { failedAssetDeleteCount: oldCleanRes.failedKeys.length } : {}),
          ...(oldCleanRes.remainingKeys.length ? { remainingOrphanAssetKeys: oldCleanRes.remainingKeys } : {})
        }, 200, { 'Cache-Control': 'no-store' });
      }

      // POST /catalog/admin/upsert-batch : Chunked bulk upsert (writes manifest ONCE per chunk)
      if (request.method === 'POST' && parts[2] === 'upsert-batch') {
        const rawText = await request.text();
        if (new TextEncoder().encode(rawText).length > MAX_ADMIN_BATCH_BYTES) {
          return jsonResp({ error: 'Batch payload too large' }, 413);
        }
        let body;
        try {
          body = JSON.parse(rawText);
        } catch {
          return jsonResp({ error: 'Invalid JSON' }, 400);
        }

        const rawItems = Array.isArray(body?.items) ? body.items : [];
        if (!rawItems.length || rawItems.length > MAX_ADMIN_BATCH_ITEMS) {
          return jsonResp({ error: `items must contain 1..${MAX_ADMIN_BATCH_ITEMS} entries` }, 400);
        }

        const manifest = await loadManifest(kv, { kvMode, useCache: false });
        let subreqUsed = 1;
        const thumbPacks = { ...sanitizeThumbPacksMap(manifest.thumbPacks) };
        const packPatches = new Map();
        const virtualCounts = new Map();
        const results = [];
        const keysToDelete = [];
        const newlyWrittenAssetKeys = [];
        const failedItemWrittenKeys = [];
        const touchedNormPackByItemId = new Map();
        const touchedShinyPackByItemId = new Map();
        let succeededCount = 0;
        let mutatedCount = 0;
        let duplicateSkippedCount = 0;
        let failedCount = 0;
        let assetKvOps = 0;

        for (let idx = 0; idx < rawItems.length; idx++) {
          const it = rawItems[idx];
          if (!it || typeof it !== 'object') {
            results.push({ index: idx, ok: false, error: 'Invalid item object' });
            failedCount++;
            continue;
          }

          const kind = it.kind === 'bg' ? 'bg' : 'costume';
          const dex = kind === 'costume' ? Math.max(0, parseInt(it.dex, 10) || 0) : 0;
          const bgKind = kind === 'bg' ? (it.bgKind === 'special' ? 'special' : 'location') : '';
          if (kind === 'costume' && !dex) {
            results.push({ index: idx, ok: false, error: 'dex is required for costume items' });
            failedCount++;
            continue;
          }

          const label = String(it.label || '').trim().slice(0, 48);
          const aliases = sanitizeAliases(it.aliases);
          if (label && !aliases.some((a) => a.toLowerCase() === label.toLowerCase())) {
            aliases.unshift(label);
          }
          if (aliases.length === 0) {
            results.push({ index: idx, ok: false, error: 'At least one alias/keyword is required' });
            failedCount++;
            continue;
          }

          const opId = typeof it.opId === 'string' && OP_ID_RE.test(it.opId.trim()) ? it.opId.trim() : '';
          const opRev = Math.max(1, parseInt(it.opRev, 10) || 1);
          let matchedByOpIdx = -1;
          if (opId) {
            const dupIdx = manifest.items.findIndex((x) => x && x.lastOpId === opId);
            if (dupIdx >= 0) {
              const dupExisting = manifest.items[dupIdx];
              const prevRev = Math.max(1, Number(dupExisting.lastOpRev) || 1);
              if (opRev <= prevRev) {
                results.push({ index: idx, ok: true, id: dupExisting.id, item: dupExisting, duplicateSkipped: true });
                succeededCount++;
                duplicateSkippedCount++;
                continue;
              }
              matchedByOpIdx = dupIdx;
            }
          }

          const existingId = typeof it.id === 'string' && ITEM_ID_RE.test(it.id.trim()) ? it.id.trim() : '';
          let existingIdx = existingId
            ? manifest.items.findIndex((x) => x.id === existingId)
            : matchedByOpIdx;
          if (existingIdx < 0 && kind === 'costume') {
            const dupIdx = findDuplicateCostumeByDexLabel(manifest.items, dex, label);
            if (dupIdx >= 0) {
              const onDuplicate = String(it.onDuplicate || body.onDuplicate || 'skip').toLowerCase();
              if (onDuplicate === 'overwrite') {
                existingIdx = dupIdx;
              } else if (onDuplicate !== 'allow') {
                const dupExisting = manifest.items[dupIdx];
                results.push({
                  index: idx,
                  ok: true,
                  id: dupExisting.id,
                  item: dupExisting,
                  duplicateSkipped: true,
                  duplicateReason: 'dex_label_match'
                });
                succeededCount++;
                duplicateSkippedCount++;
                continue;
              }
            }
          }
          const prev = existingIdx >= 0 ? manifest.items[existingIdx] : null;

          const hasNewThumb = isValidDataUrl(it.thumbDataUrl);
          const hasNewStd = isValidDataUrl(it.stdDataUrl);
          const hasNewShinyThumb = isValidDataUrl(it.shinyThumbDataUrl);
          const hasNewShinyStd = isValidDataUrl(it.shinyStdDataUrl);

          const hasNormalPair = hasNewThumb && hasNewStd;
          const hasShinyPair = hasNewShinyThumb && hasNewShinyStd;
          if (!prev && !hasNormalPair && !(kind === 'costume' && hasShinyPair)) {
            results.push({ index: idx, ok: false, error: 'Normal (or shiny costume) thumbDataUrl and stdDataUrl are required' });
            failedCount++;
            continue;
          }
          const willHaveNormal = Boolean(hasNewThumb || prev?.thumbKey) && Boolean(hasNewStd || prev?.stdKey);
          if (it.clearShiny && !willHaveNormal) {
            results.push({ index: idx, ok: false, error: 'Cannot clear shiny image when no normal image is registered' });
            failedCount++;
            continue;
          }

          const neededPuts =
            (hasNewThumb ? 1 : 0) +
            (hasNewStd ? 1 : 0) +
            (!it.clearShiny && hasNewShinyThumb ? 1 : 0) +
            (!it.clearShiny && hasNewShinyStd ? 1 : 0);
          if (assetKvOps + neededPuts > MAX_ADMIN_BATCH_KV_OPS) {
            results.push({ index: idx, ok: false, error: 'Batch KV op limit reached; split chunk' });
            failedCount++;
            continue;
          }

          const slug = kind === 'costume'
            ? `${String(dex).padStart(4, '0')}_${normalizeSlug(label || aliases[0], 'c')}`
            : `${bgKind === 'special' ? 'sp' : 'loc'}_${normalizeSlug(label || aliases[0], 'bg')}`;
          const rand = randomAlnum(10);
          const prefix = kind === 'costume' ? 'cat_c' : 'cat_b';

          let itemId = prev?.id || `${kind === 'costume' ? 'c' : 'b'}${randomAlnum(6)}`;
          while (!prev && manifest.items.some((x) => x.id === itemId)) {
            itemId = `${kind === 'costume' ? 'c' : 'b'}${randomAlnum(6)}`;
          }

          let thumbKey = prev?.thumbKey || '';
          let stdKey = prev?.stdKey || '';
          let shinyThumbKey = prev?.shinyThumbKey || '';
          let shinyStdKey = prev?.shinyStdKey || '';
          const nextVer = (Number(prev?.v) || 0) + (hasNewThumb || hasNewStd || hasNewShinyThumb || hasNewShinyStd ? 1 : 0) || 1;

          const putTasks = [];
          const itemNewKeys = [];
          if (hasNewThumb) {
            if (prev?.thumbKey) keysToDelete.push(prev.thumbKey);
            thumbKey = `${prefix}_${slug}_${rand}_t`;
            itemNewKeys.push(thumbKey);
            putTasks.push(kv.put(thumbKey, JSON.stringify({ v: nextVer, dataUrl: it.thumbDataUrl })));
          }
          if (hasNewStd) {
            if (prev?.stdKey) keysToDelete.push(prev.stdKey);
            stdKey = `${prefix}_${slug}_${rand}_s`;
            itemNewKeys.push(stdKey);
            putTasks.push(kv.put(stdKey, JSON.stringify({ v: nextVer, dataUrl: it.stdDataUrl })));
          }
          if (it.clearShiny) {
            if (prev?.shinyThumbKey) keysToDelete.push(prev.shinyThumbKey);
            if (prev?.shinyStdKey) keysToDelete.push(prev.shinyStdKey);
            shinyThumbKey = '';
            shinyStdKey = '';
          } else {
            if (hasNewShinyThumb) {
              if (prev?.shinyThumbKey) keysToDelete.push(prev.shinyThumbKey);
              shinyThumbKey = `${prefix}_${slug}_${rand}_t_sh`;
              itemNewKeys.push(shinyThumbKey);
              putTasks.push(kv.put(shinyThumbKey, JSON.stringify({ v: nextVer, dataUrl: it.shinyThumbDataUrl })));
            }
            if (hasNewShinyStd) {
              if (prev?.shinyStdKey) keysToDelete.push(prev.shinyStdKey);
              shinyStdKey = `${prefix}_${slug}_${rand}_s_sh`;
              itemNewKeys.push(shinyStdKey);
              putTasks.push(kv.put(shinyStdKey, JSON.stringify({ v: nextVer, dataUrl: it.shinyStdDataUrl })));
            }
          }

          if (putTasks.length) {
            const settled = await Promise.allSettled(putTasks);
            assetKvOps += putTasks.length;
            subreqUsed += putTasks.length;
            const wroteInItem = [];
            let anyPutFailed = false;
            for (let pi = 0; pi < settled.length; pi++) {
              if (settled[pi].status === 'fulfilled') wroteInItem.push(itemNewKeys[pi]);
              else anyPutFailed = true;
            }
            if (anyPutFailed) {
              failedItemWrittenKeys.push(...wroteInItem);
              results.push({ index: idx, ok: false, error: 'KV put failed' });
              failedCount++;
              continue;
            }
            newlyWrittenAssetKeys.push(...wroteInItem);
          }

          const normCat = kind === 'bg' ? 'bg' : 'cn';
          let tpId = prev?.tpId && thumbPacks[prev.tpId] ? prev.tpId : '';
          let stpId = prev?.stpId && thumbPacks[prev.stpId] ? prev.stpId : '';

          if (hasNewThumb && thumbKey) {
            if (!tpId) tpId = allocateThumbPackId(thumbPacks, normCat, virtualCounts);
            const p = ensurePackPatchBucket(packPatches, tpId);
            if (prev?.thumbKey && prev.thumbKey !== thumbKey) p.removes.add(prev.thumbKey);
            p.adds.set(thumbKey, { v: nextVer, dataUrl: it.thumbDataUrl });
            touchedNormPackByItemId.set(itemId, tpId);
          }
          if (it.clearShiny) {
            if (stpId && prev?.shinyThumbKey) {
              ensurePackPatchBucket(packPatches, stpId).removes.add(prev.shinyThumbKey);
            }
            stpId = '';
          } else if (hasNewShinyThumb && shinyThumbKey) {
            if (!stpId) stpId = allocateThumbPackId(thumbPacks, 'cs', virtualCounts);
            const p = ensurePackPatchBucket(packPatches, stpId);
            if (prev?.shinyThumbKey && prev.shinyThumbKey !== shinyThumbKey) p.removes.add(prev.shinyThumbKey);
            p.adds.set(shinyThumbKey, { v: nextVer, dataUrl: it.shinyThumbDataUrl });
            touchedShinyPackByItemId.set(itemId, stpId);
          }

          const entry = {
            id: itemId,
            kind,
            ...(kind === 'costume' ? { dex } : { bgKind }),
            label: label || aliases[0],
            aliases,
            v: nextVer,
            ...(thumbKey ? { thumbKey } : {}),
            ...(stdKey ? { stdKey } : {}),
            ...(shinyThumbKey ? { shinyThumbKey } : {}),
            ...(shinyStdKey ? { shinyStdKey } : {}),
            ...(tpId ? { tpId } : {}),
            ...(stpId ? { stpId } : {}),
            ...(opId ? { lastOpId: opId, lastOpRev: opRev } : {}),
            updatedAt: new Date().toISOString()
          };

          if (existingIdx >= 0) {
            manifest.items[existingIdx] = entry;
          } else {
            manifest.items.unshift(entry);
          }

          results.push({ index: idx, ok: true, id: itemId, item: entry });
          succeededCount++;
          mutatedCount++;
        }

        let manifestVersion = manifest.version;
        let kvWrites = assetKvOps;
        const packWarnings = [];
        const failedStalePackKeys = [];
        let packRollbackEntries = [];
        let remainingOrphanAssetKeys = [];
        let failedAssetDeleteCount = 0;

        if (mutatedCount > 0) {
          if (packPatches.size > 0) {
            const packRes = await applyThumbPackPatches(kv, thumbPacks, packPatches, { kvMode, maxPacks: 4 });
            packRollbackEntries = packRes.rollbackEntries || [];
            kvWrites += packRes.writes;
            assetKvOps += packRes.ops;
            subreqUsed += packRes.ops;

            const unapplied = [
              ...packRes.skippedPackIds.map((s) => ({ packId: s.packId, hasRemoves: s.hasRemoves, reason: 'pack_limit_overflow' })),
              ...packRes.failedPacks.map((f) => ({ packId: f.packId, hasRemoves: f.hasRemoves, reason: f.error }))
            ];
            for (const ua of unapplied) {
              packWarnings.push(`${ua.packId}: ${ua.reason}`);
              const meta = thumbPacks[ua.packId];
              if (ua.hasRemoves) {
                if (meta?.key && Number(meta.v) > 0) {
                  invalidateMemPackKeys([meta.key], kvMode);
                  try {
                    await kv.delete(meta.key);
                    assetKvOps++;
                    subreqUsed++;
                  } catch {
                    subreqUsed++;
                    packWarnings.push(`${ua.packId}: stale_pack_delete_failed`);
                    failedStalePackKeys.push(meta.key);
                  }
                }
                delete thumbPacks[ua.packId];
                for (const mItem of manifest.items) {
                  if (mItem.tpId === ua.packId) delete mItem.tpId;
                  if (mItem.stpId === ua.packId) delete mItem.stpId;
                }
              } else {
                if (meta && Number(meta.v) === 0) {
                  delete thumbPacks[ua.packId];
                }
                for (const mItem of manifest.items) {
                  if (touchedNormPackByItemId.get(mItem.id) === ua.packId && mItem.tpId === ua.packId) delete mItem.tpId;
                  if (touchedShinyPackByItemId.get(mItem.id) === ua.packId && mItem.stpId === ua.packId) delete mItem.stpId;
                }
              }
            }
          }
          for (const [pid, meta] of Object.entries(thumbPacks)) {
            if (!meta || Number(meta.v) === 0 || Number(meta.count) <= 0) delete thumbPacks[pid];
          }
          for (const mItem of manifest.items) {
            if (mItem.tpId && !thumbPacks[mItem.tpId]) delete mItem.tpId;
            if (mItem.stpId && !thumbPacks[mItem.stpId]) delete mItem.stpId;
          }
          let savedManifest;
          try {
            savedManifest = await saveManifest(kv, manifest.items, { kvMode, thumbPacks, aliasesVersion: manifest.aliasesVersion });
            subreqUsed++;
          } catch (err) {
            subreqUsed++;
            const rb = await rollbackThumbPackPatches(kv, thumbPacks, packRollbackEntries, { kvMode });
            subreqUsed += rb.ops;
            const delBudget = Math.max(0, WORKER_SUBREQ_SAFE_CAP - subreqUsed);
            const cleanRes = await deleteAssetKeysTracked(
              kv,
              [...newlyWrittenAssetKeys, ...failedItemWrittenKeys],
              { kvMode, maxDeletes: delBudget }
            );
            const allOrphanPacks = Array.from(new Set([...rb.failedPackKeys, ...failedStalePackKeys]));
            const packDesyncDetected = rb.failedPackIds.length > 0;
            return jsonResp({
              error: `Failed to save manifest after batch puts (${String(err?.message || 'kv_put_failed')}); batch rolled back`,
              code: 'manifest_save_failed',
              ...(rb.errors.length ? { rollbackErrors: rb.errors } : {}),
              ...(packDesyncDetected ? { packDesyncDetected: true, desyncedPackIds: rb.failedPackIds } : {}),
              ...(allOrphanPacks.length ? { remainingOrphanPackKeys: allOrphanPacks } : {}),
              ...(cleanRes.remainingKeys.length ? { remainingOrphanAssetKeys: cleanRes.remainingKeys } : {})
            }, 500, { 'Cache-Control': 'no-store' });
          }
          manifestVersion = savedManifest.version;
          kvWrites += 1;

          const activeKeys = new Set();
          for (const x of manifest.items) {
            if (x.thumbKey) activeKeys.add(x.thumbKey);
            if (x.stdKey) activeKeys.add(x.stdKey);
            if (x.shinyThumbKey) activeKeys.add(x.shinyThumbKey);
            if (x.shinyStdKey) activeKeys.add(x.shinyStdKey);
          }
          const orphanCandidates = [...keysToDelete, ...failedItemWrittenKeys].filter((k) => k && !activeKeys.has(k));
          if (orphanCandidates.length > 0) {
            const delBudget = Math.max(0, WORKER_SUBREQ_SAFE_CAP - subreqUsed);
            const cleanRes = await deleteAssetKeysTracked(kv, orphanCandidates, { kvMode, maxDeletes: delBudget });
            assetKvOps += cleanRes.ops;
            subreqUsed += cleanRes.ops;
            failedAssetDeleteCount = cleanRes.failedKeys.length;
            remainingOrphanAssetKeys = cleanRes.remainingKeys;
          }
        } else if (failedItemWrittenKeys.length > 0) {
          const delBudget = Math.max(0, WORKER_SUBREQ_SAFE_CAP - subreqUsed);
          const cleanRes = await deleteAssetKeysTracked(kv, failedItemWrittenKeys, { kvMode, maxDeletes: delBudget });
          failedAssetDeleteCount = cleanRes.failedKeys.length;
          remainingOrphanAssetKeys = cleanRes.remainingKeys;
        }

        return jsonResp({
          ok: true,
          succeededCount,
          mutatedCount,
          duplicateSkippedCount,
          failedCount,
          kvWrites,
          results,
          manifestVersion,
          kvMode,
          packSyncOk: packWarnings.length === 0,
          ...(packWarnings.length ? { packWarnings } : {}),
          ...(failedStalePackKeys.length ? { remainingOrphanPackKeys: failedStalePackKeys } : {}),
          ...(failedAssetDeleteCount ? { failedAssetDeleteCount } : {}),
          ...(remainingOrphanAssetKeys.length ? { remainingOrphanAssetKeys } : {})
        }, 200, { 'Cache-Control': 'no-store' });
      }

      // DELETE /catalog/admin/item/:id
      if (request.method === 'DELETE' && parts[2] === 'item' && parts[3]) {
        const targetId = parts[3].trim();
        const manifest = await loadManifest(kv, { kvMode, useCache: false });
        const idx = manifest.items.findIndex((x) => x.id === targetId);
        if (idx === -1) {
          return jsonResp({ error: 'Item not found' }, 404);
        }
        const origLiveItems = manifest.items.map((x) => (x && typeof x === 'object' ? { ...x } : x));
        const origLivePacks = sanitizeThumbPacksMap(manifest.thumbPacks);
        const [removed] = manifest.items.splice(idx, 1);
        const remainingLiveAssetKeys = collectAssetKeysFromItems(manifest.items);
        const thumbPacks = { ...origLivePacks };
        const delPatches = new Map();
        if (removed.tpId && thumbPacks[removed.tpId] && removed.thumbKey && !remainingLiveAssetKeys.has(removed.thumbKey)) {
          ensurePackPatchBucket(delPatches, removed.tpId).removes.add(removed.thumbKey);
        }
        if (removed.stpId && thumbPacks[removed.stpId] && removed.shinyThumbKey && !remainingLiveAssetKeys.has(removed.shinyThumbKey)) {
          ensurePackPatchBucket(delPatches, removed.stpId).removes.add(removed.shinyThumbKey);
        }
        let delRollbackEntries = [];
        if (delPatches.size > 0) {
          const packRes = await applyThumbPackPatches(kv, thumbPacks, delPatches, { kvMode, maxPacks: 4 });
          delRollbackEntries = packRes.rollbackEntries || [];
          if (packRes.failedPacks.length > 0 || packRes.skippedPackIds.length > 0) {
            const rb = await rollbackThumbPackPatches(kv, thumbPacks, delRollbackEntries, { kvMode });
            let detachRes = null;
            if (rb.failedPackIds.length > 0) {
              detachRes = await detachDesyncedPacksFromManifest(kv, origLiveItems, origLivePacks, rb.failedPackIds, { kvMode, aliasesVersion: manifest.aliasesVersion });
            }
            const packDesyncDetected = rb.failedPackIds.length > 0 && !detachRes?.detached;
            const orphanPacks = Array.from(new Set([
              ...rb.failedPackKeys,
              ...(detachRes?.remainingOrphanPackKeys || [])
            ]));
            return jsonResp({
              error: detachRes?.detached
                ? 'Thumb pack update failed during delete; failed rollback pack(s) auto-detached to keep catalog consistent'
                : 'Thumb pack update failed during delete; delete rolled back so live packs stay consistent with manifest',
              code: 'pack_sync_failed',
              failedPacks: packRes.failedPacks,
              ...(rb.errors.length ? { rollbackErrors: rb.errors } : {}),
              ...(detachRes?.detached ? { packDesyncAutoDetached: true, detachedPackIds: detachRes.detachedPackIds, manifestVersion: detachRes.manifestVersion } : {}),
              ...(packDesyncDetected ? { packDesyncDetected: true, desyncedPackIds: rb.failedPackIds } : {}),
              ...(orphanPacks.length ? { remainingOrphanPackKeys: orphanPacks } : {})
            }, 500, { 'Cache-Control': 'no-store' });
          }
        }
        let savedManifest;
        try {
          savedManifest = await saveManifest(kv, manifest.items, { kvMode, thumbPacks, aliasesVersion: manifest.aliasesVersion });
        } catch (err) {
          const rb = await rollbackThumbPackPatches(kv, thumbPacks, delRollbackEntries, { kvMode });
          const packDesyncDetected = rb.failedPackIds.length > 0;
          return jsonResp({
            error: `Failed to save manifest during delete (${String(err?.message || 'kv_put_failed')}); delete rolled back`,
            code: 'manifest_save_failed',
            ...(rb.errors.length ? { rollbackErrors: rb.errors } : {}),
            ...(packDesyncDetected ? { packDesyncDetected: true, desyncedPackIds: rb.failedPackIds } : {}),
            ...(rb.failedPackKeys.length ? { remainingOrphanPackKeys: rb.failedPackKeys } : {})
          }, 500, { 'Cache-Control': 'no-store' });
        }

        const removedKeys = [removed.thumbKey, removed.stdKey, removed.shinyThumbKey, removed.shinyStdKey]
          .filter((k) => k && !remainingLiveAssetKeys.has(k));
        const delClean = await deleteAssetKeysTracked(kv, removedKeys, { kvMode, maxDeletes: 10 });
        if (delClean.deletedCount > 0) {
          await bumpCleanupEpoch(kv);
        }
        return jsonResp({
          ok: true,
          removedId: targetId,
          manifestVersion: savedManifest.version,
          ...(delClean.failedKeys.length ? { failedAssetDeleteCount: delClean.failedKeys.length } : {}),
          ...(delClean.remainingKeys.length ? { remainingOrphanAssetKeys: delClean.remainingKeys } : {})
        }, 200, { 'Cache-Control': 'no-store' });
      }

      // POST /catalog/admin/export-bundle : Chunk-safe export (mode: 'manifest' | 'assets', or legacy small full export)
      if (request.method === 'POST' && parts[2] === 'export-bundle') {
        let body = {};
        try {
          const txt = await request.text();
          if (txt.trim()) body = JSON.parse(txt);
        } catch {
          return jsonResp({ error: 'Invalid JSON' }, 400);
        }
        const mode = String(body?.mode || 'full');

        if (mode === 'manifest') {
          const manifest = await loadManifest(kv, { kvMode, useCache: false });
          const keySet = new Set();
          for (const it of manifest.items) {
            for (const k of [it.thumbKey, it.stdKey, it.shinyThumbKey, it.shinyStdKey]) {
              if (k && ASSET_KEY_RE.test(k)) keySet.add(k);
            }
          }
          const assetKeys = Array.from(keySet);
          return jsonResp({
            app: 'PokeTradeRoCatalog',
            schema: 1,
            exportedAt: new Date().toISOString(),
            manifest,
            assetKeys,
            totalAssetKeys: assetKeys.length,
            kvMode
          }, 200, { 'Cache-Control': 'no-store' });
        }

        if (mode === 'assets') {
          const rawKeys = Array.isArray(body?.keys) ? body.keys : [];
          if (!rawKeys.length || rawKeys.length > MAX_BATCH_ASSET_KEYS) {
            return jsonResp({ error: `keys must contain 1..${MAX_BATCH_ASSET_KEYS} items` }, 400);
          }
          const uniqueKeys = Array.from(
            new Set(rawKeys.map((k) => String(k || '').trim()).filter((k) => ASSET_KEY_RE.test(k)))
          );
          const rows = await Promise.all(uniqueKeys.map(async (k) => [k, await kv.get(k)]));
          const assets = {};
          let missingCount = 0;
          for (const [k, raw] of rows) {
            if (!raw) { missingCount++; continue; }
            try {
              const p = JSON.parse(raw);
              if (p?.dataUrl) assets[k] = p.dataUrl;
              else missingCount++;
            } catch { missingCount++; }
          }
          return jsonResp({ ok: true, assets, missingCount }, 200, { 'Cache-Control': 'no-store' });
        }

        const manifest = await loadManifest(kv, { kvMode, useCache: false });
        const allKeys = [];
        const seenKeys = new Set();
        for (const it of manifest.items) {
          for (const k of [it.thumbKey, it.stdKey, it.shinyThumbKey, it.shinyStdKey]) {
            if (k && ASSET_KEY_RE.test(k) && !seenKeys.has(k)) {
              seenKeys.add(k);
              allKeys.push(k);
            }
          }
        }
        if (allKeys.length > 40) {
          return jsonResp({
            error: `Catalog has ${allKeys.length} asset keys (>40). Use chunked export mode ('manifest' + 'assets').`,
            code: 'chunked_export_required',
            totalAssetKeys: allKeys.length
          }, 400);
        }
        const assets = {};
        for (const k of allKeys) {
          const raw = await kv.get(k);
          if (raw) {
            try {
              const p = JSON.parse(raw);
              if (p?.dataUrl) assets[k] = p.dataUrl;
            } catch {}
          }
        }
        return jsonResp({
          app: 'PokeTradeRoCatalog',
          schema: 1,
          exportedAt: new Date().toISOString(),
          manifest,
          assets
        }, 200, { 'Cache-Control': 'no-store' });
      }

      // POST /catalog/admin/import-bundle : Strict chunked restore / migrate (step: 'chunk' | 'verify' | 'commit'; legacy full import disabled)
      if (request.method === 'POST' && parts[2] === 'import-bundle') {
        const rawText = await request.text();
        if (new TextEncoder().encode(rawText).length > MAX_ADMIN_IMPORT_BYTES) {
          return jsonResp({ error: 'Bundle too large' }, 413);
        }
        let bundle;
        try {
          bundle = JSON.parse(rawText);
        } catch {
          return jsonResp({ error: 'Invalid JSON' }, 400);
        }

        const step = String(bundle?.step || '').trim();
        if (!step || step === 'full') {
          return jsonResp({
            error: "Legacy full import (omitted step / step='full') is disabled for safety. Use chunked import ('chunk' -> 'commit').",
            code: 'legacy_full_import_disabled'
          }, 400, { 'Cache-Control': 'no-store' });
        }

        if (step === 'chunk') {
          const chunkItems = Array.isArray(bundle?.items) ? bundle.items : [];
          const chunkAssets = bundle?.assets && typeof bundle.assets === 'object' ? bundle.assets : {};
          if (!chunkItems.length || chunkItems.length > 15) {
            return jsonResp({ error: 'chunk items must contain 1..15 entries' }, 400, { 'Cache-Control': 'no-store' });
          }

          // Load live manifest so chunk NEVER overwrites any live asset key before commit
          const liveManifest = await loadManifest(kv, { kvMode, useCache: false });
          let subreqUsed = 1;
          const forbiddenKeys = collectAssetKeysFromItems(liveManifest.items);

          const putTasks = [];
          const seenChunkIds = new Set();
          const seenSourceAssetKeys = new Set();
          const acceptedItems = [];
          for (let i = 0; i < chunkItems.length; i++) {
            const vRes = validateImportItem(chunkItems[i]);
            if (!vRes.ok) {
              return jsonResp({
                error: `Invalid item at chunk index ${i}: ${vRes.error}`,
                code: 'invalid_import_item',
                index: i
              }, 400, { 'Cache-Control': 'no-store' });
            }
            if (seenChunkIds.has(vRes.item.id)) {
              return jsonResp({
                error: `Duplicate item id '${vRes.item.id}' in chunk`,
                code: 'duplicate_item_id',
                duplicateId: vRes.item.id
              }, 400, { 'Cache-Control': 'no-store' });
            }
            seenChunkIds.add(vRes.item.id);
            for (const srcKey of vRes.assetKeys) {
              if (seenSourceAssetKeys.has(srcKey)) {
                return jsonResp({
                  error: `Shared/duplicate asset key '${srcKey}' detected in chunk (item '${vRes.item.id}')`,
                  code: 'duplicate_asset_key',
                  duplicateKey: srcKey,
                  itemId: vRes.item.id
                }, 400, { 'Cache-Control': 'no-store' });
              }
              if (!isValidDataUrl(chunkAssets[srcKey])) {
                return jsonResp({
                  error: `Missing or invalid asset payload for key '${srcKey}' (item '${vRes.item.id}')`,
                  code: 'missing_chunk_asset',
                  missingKey: srcKey,
                  itemId: vRes.item.id
                }, 400, { 'Cache-Control': 'no-store' });
              }
              seenSourceAssetKeys.add(srcKey);
            }

            // Issue brand-new collision-free keys so live catalog assets are untouched until commit
            const freshKeys = generateFreshImportAssetKeys(vRes.item, forbiddenKeys);
            const stagedItem = { ...vRes.item };
            if (vRes.item.thumbKey && freshKeys.thumbKey) {
              stagedItem.thumbKey = freshKeys.thumbKey;
              putTasks.push([freshKeys.thumbKey, JSON.stringify({ v: vRes.item.v, dataUrl: chunkAssets[vRes.item.thumbKey] })]);
            }
            if (vRes.item.stdKey && freshKeys.stdKey) {
              stagedItem.stdKey = freshKeys.stdKey;
              putTasks.push([freshKeys.stdKey, JSON.stringify({ v: vRes.item.v, dataUrl: chunkAssets[vRes.item.stdKey] })]);
            }
            if (vRes.item.shinyThumbKey && freshKeys.shinyThumbKey) {
              stagedItem.shinyThumbKey = freshKeys.shinyThumbKey;
              putTasks.push([freshKeys.shinyThumbKey, JSON.stringify({ v: vRes.item.v, dataUrl: chunkAssets[vRes.item.shinyThumbKey] })]);
            }
            if (vRes.item.shinyStdKey && freshKeys.shinyStdKey) {
              stagedItem.shinyStdKey = freshKeys.shinyStdKey;
              putTasks.push([freshKeys.shinyStdKey, JSON.stringify({ v: vRes.item.v, dataUrl: chunkAssets[vRes.item.shinyStdKey] })]);
            }
            acceptedItems.push(stagedItem);
          }
          if (putTasks.length > 36) {
            return jsonResp({ error: `chunk exceeds max 36 asset writes (got ${putTasks.length})` }, 400, { 'Cache-Control': 'no-store' });
          }

          const settled = await Promise.allSettled(putTasks.map(([k, val]) => kv.put(k, val)));
          subreqUsed += putTasks.length;
          const succeededKeys = [];
          let firstErrMsg = '';
          for (let i = 0; i < settled.length; i++) {
            if (settled[i].status === 'fulfilled') {
              succeededKeys.push(putTasks[i][0]);
            } else if (!firstErrMsg) {
              firstErrMsg = String(settled[i].reason?.message || 'kv_put_failed');
            }
          }
          if (firstErrMsg) {
            let remainingOrphanAssetKeys = [];
            if (succeededKeys.length > 0) {
              const delBudget = Math.max(0, WORKER_SUBREQ_SAFE_CAP - subreqUsed);
              const cleanRes = await deleteAssetKeysTracked(kv, succeededKeys, { kvMode, maxDeletes: delBudget });
              remainingOrphanAssetKeys = cleanRes.remainingKeys;
            }
            return jsonResp({
              error: `Failed to write chunk assets (${firstErrMsg}); live catalog untouched`,
              code: 'chunk_asset_write_failed',
              ...(remainingOrphanAssetKeys.length ? { remainingOrphanAssetKeys } : {})
            }, 500, { 'Cache-Control': 'no-store' });
          }

          invalidateMemAssetKeys(succeededKeys, kvMode);
          return jsonResp({
            ok: true,
            step: 'chunk',
            writtenAssets: putTasks.length,
            acceptedItems,
            writtenNewKeys: succeededKeys,
            baseManifestVersion: liveManifest.version
          }, 200, { 'Cache-Control': 'no-store' });
        }

        if (step === 'verify') {
          const rawKeys = Array.isArray(bundle?.keys) ? bundle.keys : [];
          if (!rawKeys.length || rawKeys.length > 35) {
            return jsonResp({ error: 'verify keys must contain 1..35 entries' }, 400, { 'Cache-Control': 'no-store' });
          }
          const uniqueKeys = Array.from(new Set(rawKeys.map((k) => String(k || '').trim()).filter(Boolean)));
          const invalidKeys = uniqueKeys.filter((k) => !ASSET_KEY_RE.test(k));
          if (invalidKeys.length > 0) {
            return jsonResp({
              error: `Invalid asset key format in verify request (${invalidKeys[0]})`,
              code: 'invalid_asset_key',
              invalidKeys
            }, 400, { 'Cache-Control': 'no-store' });
          }
          const [currentManifest, cleanupEpoch] = await Promise.all([
            loadManifest(kv, { kvMode, useCache: false }),
            getCleanupEpoch(kv)
          ]);
          const reqBaseVer = String(bundle?.baseManifestVersion || '').trim();
          if (reqBaseVer && String(currentManifest.version) !== reqBaseVer) {
            return jsonResp({
              error: 'Manifest changed before import verify; aborting safely',
              code: 'manifest_conflict',
              expectedVersion: reqBaseVer,
              currentVersion: currentManifest.version
            }, 409, { 'Cache-Control': 'no-store' });
          }
          const rows = await Promise.all(uniqueKeys.map(async (k) => [k, await kv.get(k)]));
          const verifiedKeys = [];
          const missingKeys = [];
          for (const [k, raw] of rows) {
            let valid = false;
            if (raw) {
              try {
                const p = JSON.parse(raw);
                valid = Boolean(p && isValidDataUrl(p.dataUrl));
              } catch {}
            }
            if (valid) verifiedKeys.push(k);
            else missingKeys.push(k);
          }
          if (missingKeys.length > 0) {
            return jsonResp({
              error: `${missingKeys.length} asset key(s) do not exist or are invalid in KV`,
              code: 'missing_asset_keys',
              missingKeys
            }, 400, { 'Cache-Control': 'no-store' });
          }
          const verifyReceipt = await signSignedReceipt(env.ADMIN_KEY, {
            type: 'import_verify_v2',
            kvMode,
            baseManifestVersion: currentManifest.version,
            cleanupEpoch,
            exp: Date.now() + IMPORT_VERIFY_RECEIPT_TTL_MS,
            keys: verifiedKeys
          });
          return jsonResp({
            ok: true,
            step: 'verify',
            verifiedCount: verifiedKeys.length,
            baseManifestVersion: currentManifest.version,
            cleanupEpoch,
            verifyReceipt
          }, 200, { 'Cache-Control': 'no-store' });
        }

        if (step === 'commit') {
          if (bundle?.allowPartial) {
            return jsonResp({
              error: 'allowPartial is disabled; all imported items and asset keys must pass strict validation',
              code: 'allow_partial_disabled'
            }, 400, { 'Cache-Control': 'no-store' });
          }

          const incomingItems = Array.isArray(bundle?.items) ? bundle.items : [];
          if (!incomingItems.length) {
            return jsonResp({ error: 'No items to commit', code: 'no_valid_items' }, 400, { 'Cache-Control': 'no-store' });
          }
          const replace = Boolean(bundle.replace);
          const expectedCount = parseInt(bundle?.expectedCount, 10);
          if (!Number.isFinite(expectedCount) || expectedCount <= 0 || expectedCount !== incomingItems.length) {
            return jsonResp({
              error: `expectedCount (${String(bundle?.expectedCount ?? 'missing')}) must equal incoming items length (${incomingItems.length}); commit aborted`,
              code: 'import_count_mismatch',
              incomingCount: incomingItems.length,
              expectedCount: Number.isFinite(expectedCount) ? expectedCount : 0
            }, 400, { 'Cache-Control': 'no-store' });
          }

          const validIncoming = [];
          const seenIds = new Set();
          const allRequiredAssetKeys = new Set();
          for (let i = 0; i < incomingItems.length; i++) {
            const vRes = validateImportItem(incomingItems[i]);
            if (!vRes.ok) {
              return jsonResp({
                error: `Invalid item at index ${i}: ${vRes.error}; commit aborted`,
                code: 'invalid_import_item',
                index: i
              }, 400, { 'Cache-Control': 'no-store' });
            }
            if (seenIds.has(vRes.item.id)) {
              return jsonResp({
                error: `Duplicate item id '${vRes.item.id}' detected in commit payload; commit aborted`,
                code: 'duplicate_item_id',
                duplicateId: vRes.item.id
              }, 400, { 'Cache-Control': 'no-store' });
            }
            seenIds.add(vRes.item.id);
            for (const ak of vRes.assetKeys) {
              if (allRequiredAssetKeys.has(ak)) {
                return jsonResp({
                  error: `Shared/duplicate asset key '${ak}' across items (item '${vRes.item.id}'); commit aborted`,
                  code: 'duplicate_asset_key',
                  duplicateKey: ak,
                  itemId: vRes.item.id
                }, 400, { 'Cache-Control': 'no-store' });
              }
              allRequiredAssetKeys.add(ak);
            }
            validIncoming.push(vRes.item);
          }

          const [currentManifest, currentCleanupEpoch] = await Promise.all([
            loadManifest(kv, { kvMode, useCache: false }),
            getCleanupEpoch(kv)
          ]);
          let subreqUsed = 2;

          const reqBaseVer = String(bundle?.baseManifestVersion || '').trim();
          if (reqBaseVer && String(currentManifest.version) !== reqBaseVer) {
            return jsonResp({
              error: 'Manifest changed during import; commit aborted safely',
              code: 'manifest_conflict',
              expectedVersion: reqBaseVer,
              currentVersion: currentManifest.version
            }, 409, { 'Cache-Control': 'no-store' });
          }

          // In merge mode, also reject sharing asset keys with any retained existing item of another id
          if (!replace) {
            const retainedExistingKeys = new Set();
            for (const x of currentManifest.items) {
              if (!x || seenIds.has(x.id)) continue;
              if (x.thumbKey) retainedExistingKeys.add(x.thumbKey);
              if (x.stdKey) retainedExistingKeys.add(x.stdKey);
              if (x.shinyThumbKey) retainedExistingKeys.add(x.shinyThumbKey);
              if (x.shinyStdKey) retainedExistingKeys.add(x.shinyStdKey);
            }
            for (const ak of allRequiredAssetKeys) {
              if (retainedExistingKeys.has(ak)) {
                return jsonResp({
                  error: `Imported asset key '${ak}' collides with another retained catalog item; commit aborted`,
                  code: 'duplicate_asset_key',
                  duplicateKey: ak
                }, 400, { 'Cache-Control': 'no-store' });
              }
            }
          }

          // Strict KV existence verification:
          // - <=30 total referenced keys: ALWAYS live kv.get() EVERY key right inside commit (never trusts receipts)
          // - >30 total referenced keys: require short-lived (60s) verifyReceipts bound to currentManifest.version + currentCleanupEpoch + live spot-check
          const requiredKeysArr = Array.from(allRequiredAssetKeys);
          const verifyKvKeysLive = async (keysToCheck) => {
            if (!keysToCheck.length) return [];
            const checkRows = await Promise.all(keysToCheck.map(async (k) => [k, await kv.get(k)]));
            subreqUsed += keysToCheck.length;
            const missing = [];
            for (const [k, raw] of checkRows) {
              let valid = false;
              if (raw) {
                try {
                  const p = JSON.parse(raw);
                  valid = Boolean(p && isValidDataUrl(p.dataUrl));
                } catch {}
              }
              if (!valid) missing.push(k);
            }
            return missing;
          };

          if (requiredKeysArr.length <= 30) {
            const missingKeys = await verifyKvKeysLive(requiredKeysArr);
            if (missingKeys.length > 0) {
              return jsonResp({
                error: `${missingKeys.length} referenced asset key(s) do not exist in KV (${missingKeys[0]}); commit aborted`,
                code: 'missing_asset_keys',
                missingKeys
              }, 400, { 'Cache-Control': 'no-store' });
            }
          } else {
            const rawReceipts = Array.isArray(bundle?.verifyReceipts) ? bundle.verifyReceipts : [];
            if (!rawReceipts.length) {
              return jsonResp({
                error: `${requiredKeysArr.length} asset keys (>30) require fresh verifyReceipts from step='verify' immediately before commit`,
                code: 'asset_verification_required',
                requiredKeyCount: requiredKeysArr.length
              }, 400, { 'Cache-Control': 'no-store' });
            }
            const verifiedKeySet = new Set();
            for (const rc of rawReceipts) {
              const vr = await verifySignedReceipt(env.ADMIN_KEY, rc);
              if (!vr.ok || vr.payload?.type !== 'import_verify_v2' || vr.payload?.kvMode !== kvMode) {
                return jsonResp({
                  error: `Invalid or expired verifyReceipt (${vr.error || 'type_mismatch'}); re-run step='verify'`,
                  code: 'invalid_import_receipt'
                }, 400, { 'Cache-Control': 'no-store' });
              }
              if (
                String(vr.payload.baseManifestVersion) !== String(currentManifest.version) ||
                String(vr.payload.cleanupEpoch) !== String(currentCleanupEpoch)
              ) {
                return jsonResp({
                  error: 'Catalog or assets changed after verify; verifyReceipt invalidated — re-run verify and commit',
                  code: 'receipt_invalidated'
                }, 409, { 'Cache-Control': 'no-store' });
              }
              if (Array.isArray(vr.payload.keys)) {
                for (const k of vr.payload.keys) {
                  if (typeof k === 'string' && ASSET_KEY_RE.test(k)) verifiedKeySet.add(k);
                }
              }
            }
            const unverifiedKeys = requiredKeysArr.filter((k) => !verifiedKeySet.has(k));
            if (unverifiedKeys.length > 0) {
              return jsonResp({
                error: `${unverifiedKeys.length} referenced asset key(s) are not covered by fresh verifyReceipts; commit aborted`,
                code: 'asset_verification_required',
                unverifiedCount: unverifiedKeys.length
              }, 400, { 'Cache-Control': 'no-store' });
            }
            // Live spot-check up to 10 evenly spaced keys directly in KV inside commit
            const spotKeys = [];
            const spotTarget = Math.min(10, requiredKeysArr.length);
            for (let si = 0; si < spotTarget; si++) {
              const idxPos = Math.floor((si * (requiredKeysArr.length - 1)) / Math.max(1, spotTarget - 1));
              const sk = requiredKeysArr[idxPos];
              if (sk && !spotKeys.includes(sk)) spotKeys.push(sk);
            }
            const spotMissing = await verifyKvKeysLive(spotKeys);
            if (spotMissing.length > 0) {
              return jsonResp({
                error: `Live spot-check failed: ${spotMissing.length} verified asset key(s) missing in KV (${spotMissing[0]}); commit aborted`,
                code: 'missing_asset_keys',
                missingKeys: spotMissing
              }, 400, { 'Cache-Control': 'no-store' });
            }
          }

          const oldPackKeys = Array.from(
            new Set(Object.values(sanitizeThumbPacksMap(currentManifest.thumbPacks)).map((p) => p.key).filter((k) => TPACK_KEY_RE.test(k)))
          );
          const prevLiveAssetKeys = collectAssetKeysFromItems(currentManifest.items);

          const existingMap = replace
            ? new Map()
            : new Map(currentManifest.items.map((x) => {
                const c = { ...x };
                delete c.tpId;
                delete c.stpId;
                return [c.id, c];
              }));

          let importedCount = 0;
          for (const cleanIt of validIncoming) {
            existingMap.set(cleanIt.id, cleanIt);
            importedCount++;
          }

          const nextItems = Array.from(existingMap.values());
          let savedManifest;
          try {
            savedManifest = await saveManifest(kv, nextItems, { kvMode, thumbPacks: {}, aliasesVersion: currentManifest.aliasesVersion });
            subreqUsed++;
          } catch (err) {
            return jsonResp({
              error: `Failed to save imported manifest (${String(err?.message || 'kv_put_failed')}); old catalog & packs preserved`,
              code: 'manifest_save_failed'
            }, 500, { 'Cache-Control': 'no-store' });
          }
          clearMemCatalogCache(kvMode);

          const stalePackBudget = Math.max(0, WORKER_SUBREQ_SAFE_CAP - subreqUsed);
          const staleDel = await deletePackKeysTracked(kv, oldPackKeys, { kvMode, maxDeletes: stalePackBudget });
          subreqUsed += staleDel.ops;

          // Clean up replaced/superseded old live asset keys that are no longer referenced
          const nextLiveAssetKeys = collectAssetKeysFromItems(nextItems);
          const obsoleteOldAssetKeys = Array.from(prevLiveAssetKeys).filter((k) => !nextLiveAssetKeys.has(k));
          let oldAssetDel = { deletedCount: 0, failedKeys: [], remainingKeys: [], ops: 0 };
          if (obsoleteOldAssetKeys.length > 0) {
            const oldAssetBudget = Math.max(0, WORKER_SUBREQ_SAFE_CAP - subreqUsed - 1);
            oldAssetDel = await deleteAssetKeysTracked(kv, obsoleteOldAssetKeys, { kvMode, maxDeletes: oldAssetBudget });
            subreqUsed += oldAssetDel.ops;
            if (oldAssetDel.deletedCount > 0) {
              await bumpCleanupEpoch(kv);
            }
          }

          const cleanupToken = staleDel.remainingKeys.length > 0
            ? await signSignedReceipt(env.ADMIN_KEY, {
                type: 'import_pack_cleanup_v1',
                kvMode,
                manifestVersion: savedManifest.version,
                exp: Date.now() + CLEANUP_TOKEN_TTL_MS
              })
            : '';
          return jsonResp({
            ok: true,
            step: 'commit',
            importedCount,
            totalItems: savedManifest.items.length,
            manifestVersion: savedManifest.version,
            deletedOldPacks: staleDel.deletedCount,
            failedDeleteCount: staleDel.failedKeys.length,
            remainingStalePacks: staleDel.remainingKeys,
            ...(cleanupToken ? { cleanupToken } : {}),
            deletedOldAssets: oldAssetDel.deletedCount,
            ...(oldAssetDel.remainingKeys.length ? { remainingOldAssetKeys: oldAssetDel.remainingKeys } : {}),
            kvMode
          }, 200, { 'Cache-Control': 'no-store' });
        }

        return jsonResp({ error: `Unknown import step '${step}'`, code: 'unknown_import_step' }, 400, { 'Cache-Control': 'no-store' });
      }

      return jsonResp({ error: 'Admin route not found' }, 404);
    }

    // ======================================================================
    // Sharing mode gate: once sharing has started, host personal routes
    // require a valid X-PT-Owner header (no silent legacy fallback), and a
    // broken/unreadable registry fails closed instead of acting unshared.
    let ownerCtx = { ownerId: '', registry: null, shared: false };
    if (isHostPersonalRoute(request.method, parts)) {
      const gateAuth = checkHostAuth(request, env);
      if (!gateAuth.ok) return gateAuth.resp;
      const ctxRes = await requireOwnerContext(request, env);
      if (!ctxRes.ok) return ctxRes.resp;
      ownerCtx = ctxRes;
    }

    // SECTION C: Existing Personal Media Relay & One-Way QR Inbox (v1.4.0)
    // ======================================================================

    // POST /upload : Host uploads compressed personal image bundle (X-API-Key required)
    if (request.method === 'POST' && parts[0] === 'upload') {
      const auth = checkHostAuth(request, env);
      if (!auth.ok) return auth.resp;

      const rawText = await request.text();
      if (new TextEncoder().encode(rawText).length > MAX_JSON_BYTES) {
        return jsonResp({ error: 'Payload too large' }, 413);
      }

      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return jsonResp({ error: 'Invalid JSON' }, 400);
      }

      const rawTtl = Number(parsed._ttl);
      const ttlSeconds = Number.isFinite(rawTtl)
        ? Math.max(MIN_TTL_SECONDS, Math.min(MAX_TTL_SECONDS, Math.round(rawTtl)))
        : DEFAULT_TTL_SECONDS;
      const prevId = typeof parsed._prevId === 'string' ? parsed._prevId.trim() : '';

      delete parsed._ttl;
      delete parsed._prevId;

      const id = randomId(7);
      await env.MEDIA_KV.put(id, JSON.stringify(parsed), { expirationTtl: ttlSeconds, metadata: { ownerId: ownerCtx.ownerId } });

      if (prevId && prevId !== id && isSafeMediaKey(prevId)) {
        try {
          const prevMeta = await env.MEDIA_KV.getWithMetadata(prevId);
          const prevOwner = String(prevMeta?.metadata?.ownerId || '');
          if (isOwnerAllowed(prevOwner, ownerCtx.ownerId, ownerCtx.registry)) {
            await env.MEDIA_KV.delete(prevId);
          }
        } catch {
          // Ignore already-expired keys
        }
      }

      return jsonResp({ id, ttlSeconds }, 200);
    }

    // GET /media/:id : Guest fetches host-cropped personal image bundle asynchronously
    if (request.method === 'GET' && parts[0] === 'media' && parts[1]) {
      if (!isSafeMediaKey(parts[1])) {
        return jsonResp({ error: 'Not found' }, 404);
      }
      if (!env.MEDIA_KV) return jsonResp({ error: 'MEDIA_KV not bound' }, 500);
      const data = await env.MEDIA_KV.get(parts[1]);
      if (!data) return jsonResp({ error: 'Not found or expired' }, 404);
      return new Response(data, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=300'
        }
      });
    }

    // POST /inbox/create : Host creates a 24h temporary inbox (X-API-Key required)
    if (request.method === 'POST' && parts[0] === 'inbox' && parts[1] === 'create') {
      const auth = checkHostAuth(request, env);
      if (!auth.ok) return auth.resp;

      let ttlSeconds = DEFAULT_TTL_SECONDS;
      try {
        const body = await request.json();
        const rawTtl = Number(body?.ttlSeconds);
        if (Number.isFinite(rawTtl)) {
          ttlSeconds = Math.max(MIN_TTL_SECONDS, Math.min(MAX_TTL_SECONDS, Math.round(rawTtl)));
        }
      } catch {
        // default TTL
      }

      const inboxId = randomId(8);
      const writeToken = randomId(8);
      const expiresAt = Date.now() + ttlSeconds * 1000;
      const record = { writeToken, expiresAt, items: [], ownerId: ownerCtx.ownerId };
      await env.MEDIA_KV.put(`ibx_${inboxId}`, JSON.stringify(record), { expirationTtl: ttlSeconds });
      return jsonResp({ inboxId, writeToken, ttlSeconds, expiresAt }, 200);
    }

    // POST /inbox/:id/submit : Guest submits return payload using writeToken from Host QR
    if (request.method === 'POST' && parts[0] === 'inbox' && parts[1] && parts[2] === 'submit') {
      const inboxId = parts[1];
      if (!/^[a-zA-Z0-9_-]{4,32}$/.test(inboxId)) {
        return jsonResp({ error: 'Invalid inbox ID' }, 400);
      }
      const rawText = await request.text();
      if (new TextEncoder().encode(rawText).length > MAX_INBOX_SUBMIT_BYTES) {
        return jsonResp({ error: 'Payload too large' }, 413);
      }
      let body;
      try {
        body = JSON.parse(rawText);
      } catch {
        return jsonResp({ error: 'Invalid JSON' }, 400);
      }
      const writeToken = String(body?.writeToken || '').trim();
      const returnPayload = String(body?.raw || '').trim();
      if (!writeToken || !returnPayload || returnPayload.length > 12000) {
        return jsonResp({ error: 'Missing writeToken or payload' }, 400);
      }

      const clientIp = getClientIp(request);
      if (isInboxAuthLocked(clientIp)) {
        return jsonResp({ error: 'Too many failed attempts' }, 429, { 'Retry-After': '60' });
      }
      if (!env.MEDIA_KV) return jsonResp({ error: 'MEDIA_KV not bound' }, 500);
      const key = `ibx_${inboxId}`;
      const existingStr = await env.MEDIA_KV.get(key);
      if (!existingStr) {
        recordInboxAuthFail(clientIp);
        return jsonResp({ error: 'Inbox not found or expired' }, 404);
      }
      let record;
      try {
        record = JSON.parse(existingStr);
      } catch {
        return jsonResp({ error: 'Corrupted inbox' }, 500);
      }
      if (record.writeToken !== writeToken) {
        recordInboxAuthFail(clientIp);
        return jsonResp({ error: 'Invalid writeToken' }, 403);
      }

      const items = Array.isArray(record.items) ? record.items : [];
      const existingDup = items.find((it) => it && it.raw === returnPayload);
      if (existingDup) {
        // Exact duplicate payload: 0 KV Write, 0 Web Push, and does not consume submit rate-limit quota
        return jsonResp({ ok: true, duplicate: true, id: existingDup.id, count: items.length }, 200);
      }
      const fakeOkResp = () =>
        jsonResp({ ok: true, duplicate: false, id: randomId(6), count: Math.min(MAX_INBOX_ITEMS, items.length + 1) }, 200);

      // Global per-IP submit rate limit: return silent 200 instead of 429 so spammers do not get tipped off
      if (!checkInboxSubmitRateLimit(clientIp)) {
        console.log('inbox_silent_drop', 'ip_rate', inboxId.slice(0, 4));
        return fakeOkResp();
      }

      const now = Date.now();
      const remSec = Math.max(
        MIN_TTL_SECONDS,
        Math.min(MAX_TTL_SECONDS, Math.round(((record.expiresAt || now + DEFAULT_TTL_SECONDS * 1000) - now) / 1000))
      );
      let shouldPush = true;
      // Use CF-Connecting-IP strictly for sender hashing to prevent X-Forwarded-For spoofing
      const inboxIp = getInboxClientIp(request);
      if (inboxIp) {
        const senderHash = await hashInboxSender(env.UPLOAD_KEY, inboxId, inboxIp);
        if (getInboxSenderMemMutedUntil(inboxId, senderHash, now) > now) {
          console.log('inbox_silent_drop', 'mem_mute', inboxId.slice(0, 4), senderHash.slice(0, 8));
          return fakeOkResp();
        }
        if (!checkInboxBurstLimit(inboxId, senderHash)) {
          console.log('inbox_silent_drop', 'burst', inboxId.slice(0, 4), senderHash.slice(0, 8));
          return fakeOkResp();
        }
        const policy = evaluateInboxSenderPolicy(record, inboxId, senderHash, now);
        if (policy.action === 'muted_kv') {
          console.log('inbox_silent_drop', 'kv_mute', inboxId.slice(0, 4), senderHash.slice(0, 8));
          return fakeOkResp();
        }
        record.sendLog = policy.sendLog;
        if (policy.action === 'ban_now') {
          try {
            await env.MEDIA_KV.put(key, JSON.stringify(record), { expirationTtl: remSec });
          } catch {}
          console.log('inbox_silent_ban', inboxId.slice(0, 4), senderHash.slice(0, 8), `strikes=${policy.strikes}`, `${Math.round((policy.mutedUntil - now) / 60000)}m`);
          return fakeOkResp();
        }
        shouldPush = policy.shouldPush;
        if (!shouldPush) {
          console.log('inbox_push_suppressed', policy.pushReason || 'cooldown', inboxId.slice(0, 4), senderHash.slice(0, 8));
        }
      }

      const newItem = { id: randomId(6), raw: returnPayload, at: now };
      items.push(newItem);
      record.items = items.slice(-MAX_INBOX_ITEMS);

      await env.MEDIA_KV.put(key, JSON.stringify(record), { expirationTtl: remSec });

      if (shouldPush) {
        const pushTask = (async () => {
          const regState = await loadSharedRegistryState(env);
          const legacyOwnerId = regState.status === 'ok' ? regState.registry.legacyOwnerId : '';
          const effectiveOwnerId = String(record.ownerId || '') || legacyOwnerId;
          // Broken registry: only exact-owner subscriptions, never broadcast.
          const broadcast = regState.status === 'none' && !record.ownerId;
          return sendWebPushToAllHostSubs(env, { topic: 'poketrade-inbox', ttl: 3600, ownerId: effectiveOwnerId, legacyOwnerId, broadcast });
        })().catch((err) => { console.log('push_task_err', String(err?.message || err).slice(0, 160)); });
        if (ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(pushTask);
        }
      }
      return jsonResp({ ok: true, duplicate: false, id: newItem.id, count: record.items.length }, 200);
    }

    // GET /inbox/:id/bans : Host views active silent bans & tracked sender hashes (X-API-Key required, 0 KV Write)
    if (request.method === 'GET' && parts[0] === 'inbox' && parts[1] && parts[2] === 'bans' && !parts[3]) {
      const auth = checkHostAuth(request, env);
      if (!auth.ok) return auth.resp;

      const inboxId = parts[1];
      if (!/^[a-zA-Z0-9_-]{4,32}$/.test(inboxId)) {
        return jsonResp({ ok: false, error: 'Invalid inbox ID' }, 400, { 'Cache-Control': 'no-store' });
      }
      const existingStr = await env.MEDIA_KV.get(`ibx_${inboxId}`);
      if (!existingStr) {
        return jsonResp(
          { ok: true, inboxId, expired: true, activeBanCount: 0, totalTracked: 0, policy: buildInboxPolicySummary(), senders: [] },
          200,
          { 'Cache-Control': 'no-store' }
        );
      }
      let record;
      try {
        record = JSON.parse(existingStr);
      } catch {
        return jsonResp({ ok: false, error: 'Corrupted inbox' }, 500, { 'Cache-Control': 'no-store' });
      }
      if (!isOwnerAllowed(record.ownerId, ownerCtx.ownerId, ownerCtx.registry)) {
        return jsonResp({ ok: false, error: 'Inbox belongs to another member' }, 403, { 'Cache-Control': 'no-store' });
      }
      const summary = summarizeInboxSendLog(record.sendLog, Date.now());
      return jsonResp(
        {
          ok: true,
          inboxId,
          expired: false,
          expiresAt: record.expiresAt || 0,
          activeBanCount: summary.activeBanCount,
          totalTracked: summary.totalTracked,
          policy: buildInboxPolicySummary(),
          senders: summary.senders
        },
        200,
        { 'Cache-Control': 'no-store' }
      );
    }

    // POST /inbox/:id/unban : Host clears one sender hash or all sendLog entries (X-API-Key required)
    if (request.method === 'POST' && parts[0] === 'inbox' && parts[1] && parts[2] === 'unban' && !parts[3]) {
      const auth = checkHostAuth(request, env);
      if (!auth.ok) return auth.resp;

      const inboxId = parts[1];
      if (!/^[a-zA-Z0-9_-]{4,32}$/.test(inboxId)) {
        return jsonResp({ ok: false, error: 'Invalid inbox ID' }, 400, { 'Cache-Control': 'no-store' });
      }
      let body = {};
      try {
        const txt = await request.text();
        if (txt.trim()) body = JSON.parse(txt);
      } catch {
        return jsonResp({ ok: false, error: 'Invalid JSON' }, 400, { 'Cache-Control': 'no-store' });
      }
      const clearAll = body?.all === true;
      const targetHash = String(body?.hash ?? body?.senderHash ?? '').trim().toLowerCase();
      if (!clearAll && !INBOX_SENDER_HASH_RE.test(targetHash)) {
        return jsonResp({ ok: false, error: 'Specify { all: true } or a valid hex hash' }, 400, { 'Cache-Control': 'no-store' });
      }

      const key = `ibx_${inboxId}`;
      const existingStr = await env.MEDIA_KV.get(key);
      if (!existingStr) {
        clearInboxSenderMemState(inboxId, clearAll ? '' : targetHash);
        return jsonResp({ ok: false, error: 'Inbox not found or expired' }, 404, { 'Cache-Control': 'no-store' });
      }
      let record;
      try {
        record = JSON.parse(existingStr);
      } catch {
        return jsonResp({ ok: false, error: 'Corrupted inbox' }, 500, { 'Cache-Control': 'no-store' });
      }

      if (!isOwnerAllowed(record.ownerId, ownerCtx.ownerId, ownerCtx.registry)) {
        return jsonResp({ ok: false, error: 'Inbox belongs to another member' }, 403, { 'Cache-Control': 'no-store' });
      }
      const now = Date.now();
      const remSec = Math.max(
        MIN_TTL_SECONDS,
        Math.min(MAX_TTL_SECONDS, Math.round(((record.expiresAt || now + DEFAULT_TTL_SECONDS * 1000) - now) / 1000))
      );
      const rawLog = (record.sendLog && typeof record.sendLog === 'object' && !Array.isArray(record.sendLog))
        ? record.sendLog
        : {};

      if (clearAll) {
        clearInboxSenderMemState(inboxId);
        const removed = Object.keys(rawLog).length;
        if (removed > 0) {
          delete record.sendLog;
          await env.MEDIA_KV.put(key, JSON.stringify(record), { expirationTtl: remSec });
          console.log('inbox_unban_all', inboxId.slice(0, 4), `removed=${removed}`);
        }
        return jsonResp(
          { ok: true, inboxId, removed, kvWritten: removed > 0, activeBanCount: 0, totalTracked: 0 },
          200,
          { 'Cache-Control': 'no-store' }
        );
      }

      clearInboxSenderMemState(inboxId, targetHash);
      const existed = Object.prototype.hasOwnProperty.call(rawLog, targetHash);
      if (!existed) {
        const curSummary = summarizeInboxSendLog(rawLog, now);
        return jsonResp(
          {
            ok: true,
            inboxId,
            hash: targetHash,
            removed: 0,
            kvWritten: false,
            activeBanCount: curSummary.activeBanCount,
            totalTracked: curSummary.totalTracked
          },
          200,
          { 'Cache-Control': 'no-store' }
        );
      }

      const nextRaw = { ...rawLog };
      delete nextRaw[targetHash];
      const nextSummary = summarizeInboxSendLog(nextRaw, now);
      if (nextSummary.totalTracked > 0) record.sendLog = nextSummary.sendLog;
      else delete record.sendLog;
      await env.MEDIA_KV.put(key, JSON.stringify(record), { expirationTtl: remSec });
      console.log('inbox_unban', inboxId.slice(0, 4), targetHash.slice(0, 8));
      return jsonResp(
        {
          ok: true,
          inboxId,
          hash: targetHash,
          removed: 1,
          kvWritten: true,
          activeBanCount: nextSummary.activeBanCount,
          totalTracked: nextSummary.totalTracked
        },
        200,
        { 'Cache-Control': 'no-store' }
      );
    }

    // GET /inbox/:id : Host fetches received guest requests (X-API-Key required)
    if (request.method === 'GET' && parts[0] === 'inbox' && parts[1] && !parts[2]) {
      const auth = checkHostAuth(request, env);
      if (!auth.ok) return auth.resp;

      const inboxId = parts[1];
      if (!/^[a-zA-Z0-9_-]{4,32}$/.test(inboxId)) {
        return jsonResp({ error: 'Invalid inbox ID' }, 400);
      }
      const existingStr = await env.MEDIA_KV.get(`ibx_${inboxId}`);
      if (!existingStr) {
        return jsonResp({ items: [], expired: true }, 200, { 'Cache-Control': 'no-store' });
      }
      let record;
      try {
        record = JSON.parse(existingStr);
      } catch {
        return jsonResp({ items: [] }, 200, { 'Cache-Control': 'no-store' });
      }
      if (!isOwnerAllowed(record.ownerId, ownerCtx.ownerId, ownerCtx.registry)) {
        return jsonResp({ error: 'Inbox belongs to another member' }, 403, { 'Cache-Control': 'no-store' });
      }
      return jsonResp(
        { items: Array.isArray(record.items) ? record.items : [], expiresAt: record.expiresAt || 0, ownerId: String(record.ownerId || '') },
        200,
        { 'Cache-Control': 'no-store' }
      );
    }

    // ======================================================================
    // SECTION D: Cloud Board Share (v1.6.0 — 80+ Pokemon / Link QR Mode)
    //   - POST /board/publish : Host publishes a new immutable boardId (X-API-Key required)
    //                           Optional evictBoardIds[] deletes oldest evicted boards from KV.
    //   - GET  /board/:id     : Guest fetches read-only board payload (no auth, rate-limited)
    // ======================================================================
    if (parts[0] === 'board') {
      // POST /board/publish : Host publishes a fresh boardId (immutable snapshot)
      if (request.method === 'POST' && parts[1] === 'publish' && !parts[2]) {
        const auth = checkHostAuth(request, env);
        if (!auth.ok) return auth.resp;

        const rawText = await request.text();
        const byteLen = new TextEncoder().encode(rawText).length;
        if (byteLen > MAX_BOARD_BYTES) {
          return jsonResp({ error: 'Board payload too large' }, 413);
        }

        let body;
        try {
          body = JSON.parse(rawText);
        } catch {
          return jsonResp({ error: 'Invalid JSON' }, 400);
        }

        const payload = typeof body?.payload === 'string' ? body.payload.trim() : '';
        if (!payload) {
          return jsonResp({ error: 'Missing payload' }, 400);
        }

        const boardId = randomId(16);

        const rawTtl = Number(body?.ttlSeconds);
        const ttlSeconds = Number.isFinite(rawTtl)
          ? Math.max(MIN_TTL_SECONDS, Math.min(MAX_BOARD_TTL_SECONDS, Math.round(rawTtl)))
          : DEFAULT_BOARD_TTL_SECONDS;

        const createdAt = Date.now();
        const expiresAt = createdAt + ttlSeconds * 1000;
        const record = {
          v: 1,
          boardId,
          createdAt,
          expiresAt,
          payload,
          ownerId: ownerCtx.ownerId
        };

        await env.MEDIA_KV.put(`${BOARD_KEY_PREFIX}${boardId}`, JSON.stringify(record), {
          expirationTtl: ttlSeconds
        });

        let evictedCount = 0;
        const rawEvict = Array.isArray(body?.evictBoardIds) ? body.evictBoardIds : [];
        const evictIds = Array.from(
          new Set(
            rawEvict
              .map((id) => String(id || '').trim())
              .filter((id) => id && id !== boardId && id !== 'publish' && BOARD_ID_RE.test(id))
          )
        ).slice(0, 10);
        const evictOwnerId = ownerCtx.ownerId;
        const evictRegistry = ownerCtx.registry;
        for (const oldId of evictIds) {
          try {
            {
              const oldRaw = await env.MEDIA_KV.get(`${BOARD_KEY_PREFIX}${oldId}`);
              if (oldRaw) {
                let oldRec = null;
                try { oldRec = JSON.parse(oldRaw); } catch {}
                if (oldRec && !isOwnerAllowed(oldRec.ownerId, evictOwnerId, evictRegistry)) continue;
              }
            }
            await env.MEDIA_KV.delete(`${BOARD_KEY_PREFIX}${oldId}`);
            evictedCount++;
          } catch {
            // Ignore already-expired keys
          }
        }

        return jsonResp({ ok: true, boardId, createdAt, expiresAt, ttlSeconds, bytes: byteLen, evictedCount }, 200, {
          'Cache-Control': 'no-store'
        });
      }

      // GET /board/:id : Read-only public fetch for guest devices
      if (parts[1] && parts[1] !== 'publish' && !parts[2]) {
        if (request.method !== 'GET') {
          return jsonResp({ error: 'Method not allowed' }, 405, { Allow: 'GET, OPTIONS' });
        }
        const ip = getClientIp(request);
        if (!checkRateLimit(ip)) {
          return jsonResp({ error: 'Too many requests' }, 429, { 'Retry-After': '60' });
        }
        const boardId = parts[1];
        if (!BOARD_ID_RE.test(boardId)) {
          checkRateLimit(ip, { recordMiss: true });
          return jsonResp({ error: 'Not found' }, 404);
        }
        if (!env.MEDIA_KV) return jsonResp({ error: 'MEDIA_KV not bound' }, 500);
        const data = await env.MEDIA_KV.get(`${BOARD_KEY_PREFIX}${boardId}`);
        if (!data) {
          checkRateLimit(ip, { recordMiss: true });
          return jsonResp({ error: 'Board not found or expired' }, 404);
        }
        return new Response(data, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'public, max-age=60'
          }
        });
      }

      return jsonResp({ error: 'Not found' }, 404);
    }



    // ======================================================================
    // Web Push Subscription, Status & Test Endpoints (Host-only, X-API-Key required)
    // ======================================================================
    if (parts[0] === 'push') {
      const auth = checkHostAuth(request, env);
      if (!auth.ok) return auth.resp;

      try {
        // GET /push/public-key : Return (or auto-generate/repair) VAPID public key + active sub count
        if (request.method === 'GET' && parts[1] === 'public-key' && !parts[2]) {
          const vapid = await getOrCreateVapidKeys(env, { bypassMemCache: true });
          const subs = (await listHostPushSubs(env)).filter((sub) => isPushSubOwnedBy(sub, ownerCtx.ownerId, ownerCtx.registry));
          return jsonResp(
            { ok: true, publicKey: vapid.publicKey, subCount: subs.length },
            200,
            { 'Cache-Control': 'no-store' }
          );
        }

        // POST /push/status : Direct O(1) KV get for this endpoint (0 KV list, no VAPID creation)
        if (request.method === 'POST' && parts[1] === 'status' && !parts[2]) {
          let body = {};
          try {
            body = await request.json();
          } catch {}
          const endpoint = String(body?.endpoint || '').trim();
          let registered = false;
          let subOwnerId = '';
          if (endpoint && isAllowedPushEndpoint(endpoint)) {
            const key = await pushSubKeyForEndpoint(endpoint);
            const now = Date.now();
            sweepPushMemOverlays(now);
            if (!memDeletedPushKeys.has(key)) {
              const mem = memRecentPushSubs.get(key);
              if (mem && mem.expiresAt > now) {
                registered = true;
                subOwnerId = String(mem.record?.ownerId || '');
              } else {
                const raw = await env.MEDIA_KV.get(key);
                if (raw) {
                  try {
                    const parsed = JSON.parse(raw);
                    registered = Boolean(parsed && parsed.endpoint === endpoint);
                    if (registered) subOwnerId = String(parsed.ownerId || '');
                  } catch {}
                }
              }
            }
          }
          const existingVapid = await loadExistingVapidKeys(env, { bypassMemCache: true });
          return jsonResp(
            { ok: true, registered, ownerId: subOwnerId, publicKey: existingVapid?.publicKey || '' },
            200,
            { 'Cache-Control': 'no-store' }
          );
        }

        // POST /push/subscribe : Register or refresh this device's own KV key (race-free)
        if (request.method === 'POST' && parts[1] === 'subscribe' && !parts[2]) {
          let body;
          try {
            body = await request.json();
          } catch {
            return jsonResp({ ok: false, error: 'Invalid JSON' }, 400);
          }
          const subObj = body?.subscription && typeof body.subscription === 'object' ? body.subscription : body;
          const endpoint = String(subObj?.endpoint || '').trim();
          if (!isAllowedPushEndpoint(endpoint)) {
            return jsonResp({ ok: false, error: 'Invalid or unsupported push endpoint' }, 400);
          }
          const res = await putHostPushSub(env, { endpoint, ua: body?.ua || '', ownerId: ownerCtx.ownerId });
          return jsonResp({ ok: true, subCount: res.subCount }, 200, { 'Cache-Control': 'no-store' });
        }

        // POST /push/unsubscribe : Delete only target endpoint key (0 KV write/delete on no-op)
        if (request.method === 'POST' && parts[1] === 'unsubscribe' && !parts[2]) {
          let body = {};
          try {
            body = await request.json();
          } catch {}
          if (body?.all) {
            // Scope "all" to the requesting owner (legacy owner also clears
            // owner-less subscriptions); never delete other members' subs.
            const allSubs = (await listHostPushSubs(env)).filter((sub) => isPushSubOwnedBy(sub, ownerCtx.ownerId, ownerCtx.registry));
            await Promise.all(allSubs.map((s) => deleteHostPushSubByKey(env, s.key).catch(() => {})));
            if (!ownerCtx.registry || ownerCtx.registry.legacyOwnerId === ownerCtx.ownerId) {
              try { await env.MEDIA_KV.delete(PUSH_LEGACY_SUBS_KEY); } catch {}
            }
            return jsonResp({ ok: true, removed: allSubs.length > 0, subCount: 0 }, 200, { 'Cache-Control': 'no-store' });
          }
          const targetEp = String(body?.endpoint || '').trim();
          if (!targetEp || !isAllowedPushEndpoint(targetEp)) {
            return jsonResp({ ok: true, removed: false }, 200, { 'Cache-Control': 'no-store' });
          }
          const key = await pushSubKeyForEndpoint(targetEp);
          const now = Date.now();
          sweepPushMemOverlays(now);
          const memEntry = memRecentPushSubs.get(key);
          let storedSub = (memEntry && memEntry.expiresAt > now) ? memEntry.record : null;
          if (!storedSub && !memDeletedPushKeys.has(key)) {
            const rawSub = await env.MEDIA_KV.get(key);
            if (rawSub) {
              try { storedSub = JSON.parse(rawSub); } catch {}
            }
          }
          if (!storedSub || storedSub.endpoint !== targetEp) {
            return jsonResp({ ok: true, removed: false }, 200, { 'Cache-Control': 'no-store' });
          }
          if (!isPushSubOwnedBy(storedSub, ownerCtx.ownerId, ownerCtx.registry)) {
            return jsonResp({ ok: true, removed: false }, 200, { 'Cache-Control': 'no-store' });
          }
          await deleteHostPushSubByKey(env, key);
          return jsonResp({ ok: true, removed: true }, 200, { 'Cache-Control': 'no-store' });
        }

        // POST /push/test : Send a test wake-up push to all subscribed host devices
        if (request.method === 'POST' && parts[1] === 'test' && !parts[2]) {
          const res = await sendWebPushToAllHostSubs(env, { topic: 'poketrade-test', ttl: 300, ownerId: ownerCtx.ownerId, legacyOwnerId: ownerCtx.registry?.legacyOwnerId || '', broadcast: !ownerCtx.shared });
          return jsonResp({ ok: res.sent > 0, ...res }, 200, { 'Cache-Control': 'no-store' });
        }

        return jsonResp({ ok: false, error: 'Not found' }, 404);
      } catch (err) {
        console.log('push_route_err', String(err?.message || err).slice(0, 200));
        return jsonResp({ ok: false, error: err?.message || 'Push service error' }, 500, { 'Cache-Control': 'no-store' });
      }
    }

    // 7. Personal Cloud Backup — Fixed 5 Slots (/backup/slots, /backup/slots/:n)
    //    X-API-Key required for all methods. No index key needed (parallel metadata reads).

    // Sharing mode member registry (v1.8.8)
    if (parts[0] === 'shared' && parts[1] === 'members' && !parts[2]) {
      const auth = checkHostAuth(request, env);
      if (!auth.ok) return auth.resp;
      const regState = await loadSharedRegistryState(env);
      if (regState.status === 'broken') {
        // Fail-closed: never overwrite a registry we could not read/validate.
        return jsonResp({ ok: false, error: 'shared_registry_unavailable' }, 503, { 'Cache-Control': 'no-store' });
      }
      if (request.method === 'GET') {
        const registry = regState.registry;
        return jsonResp({ ok: true, shared: Boolean(registry), legacyOwnerId: registry?.legacyOwnerId || '', members: registry?.members || {} }, 200, { 'Cache-Control': 'no-store' });
      }
      if (request.method === 'POST') {
        let body;
        try { body = await request.json(); } catch { return jsonResp({ ok: false, error: 'Invalid JSON' }, 400); }
        const id = String(body?.id || '').trim().toLowerCase();
        const name = String(body?.name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24);
        if (!OWNER_ID_RE.test(id) || !name) return jsonResp({ ok: false, error: 'Invalid member' }, 400);
        const nowIso = new Date().toISOString();
        let registry = regState.registry;
        const verifyRegistry = async () => {
          const v = await loadSharedRegistryState(env);
          if (v.status === 'broken') return { broken: true, registry: null };
          return { broken: false, registry: v.registry };
        };
        if (!registry) {
          registry = { legacyOwnerId: id, members: { [id]: { name, createdAt: nowIso } } };
          await env.MEDIA_KV.put(SHARED_MEMBERS_KEY, JSON.stringify(registry));
          // Race mitigation (KV has no CAS): re-read and confirm our registration survived.
          const verify = await verifyRegistry();
          if (verify.broken) {
            return jsonResp({ ok: false, error: 'shared_registry_unavailable' }, 503, { 'Cache-Control': 'no-store' });
          }
          if (!verify.registry || !verify.registry.members[id]) {
            return jsonResp({ ok: false, error: 'registration_race', legacyOwnerId: verify.registry?.legacyOwnerId || '', members: verify.registry?.members || {} }, 409, { 'Cache-Control': 'no-store' });
          }
          return jsonResp({ ok: true, legacyOwner: verify.registry.legacyOwnerId === id, legacyOwnerId: verify.registry.legacyOwnerId, members: verify.registry.members }, 200, { 'Cache-Control': 'no-store' });
        }
        const nameKey = name.toLowerCase();
        for (const [mid, m] of Object.entries(registry.members)) {
          if (mid !== id && String(m?.name || '').trim().toLowerCase() === nameKey) {
            return jsonResp({ ok: false, error: 'name_taken', legacyOwnerId: registry.legacyOwnerId, members: registry.members }, 409, { 'Cache-Control': 'no-store' });
          }
        }
        const isNewMember = !Object.prototype.hasOwnProperty.call(registry.members, id);
        const isRename = !isNewMember && registry.members[id].name !== name;
        if (isNewMember || isRename) {
          registry.members[id] = isNewMember
            ? { name, createdAt: nowIso }
            : { ...registry.members[id], name };
          await env.MEDIA_KV.put(SHARED_MEMBERS_KEY, JSON.stringify(registry));
          const verify = await verifyRegistry();
          if (verify.broken) {
            return jsonResp({ ok: false, error: 'shared_registry_unavailable' }, 503, { 'Cache-Control': 'no-store' });
          }
          if (!verify.registry || !verify.registry.members[id] || verify.registry.members[id].name !== name) {
            return jsonResp({ ok: false, error: 'registration_race', legacyOwnerId: verify.registry?.legacyOwnerId || '', members: verify.registry?.members || {} }, 409, { 'Cache-Control': 'no-store' });
          }
          registry = verify.registry;
        }
        return jsonResp({ ok: true, legacyOwner: registry.legacyOwnerId === id, legacyOwnerId: registry.legacyOwnerId, members: registry.members }, 200, { 'Cache-Control': 'no-store' });
      }
      return jsonResp({ ok: false, error: 'Method not allowed' }, 405, { Allow: 'GET, POST, OPTIONS' });
    }

    if (parts[0] === 'backup') {
      const auth = checkHostAuth(request, env);
      if (!auth.ok) return auth.resp;

      const backupPrefix = resolveBackupSlotPrefix(ownerCtx.ownerId, ownerCtx.registry);
      // GET /backup/slots : Read metadata of all 5 slots in parallel (0 writes, 5 reads)
      if (request.method === 'GET' && parts[1] === 'slots' && !parts[2]) {
        const slots = await Promise.all(
          [1, 2, 3, 4, 5].map(async (slot) => {
            const { value, metadata } = await env.MEDIA_KV.getWithMetadata(`${backupPrefix}${slot}`);
            const exists = value !== null && value !== undefined;
            return {
              slot,
              exists,
              metadata: exists ? (metadata || {}) : null
            };
          })
        );
        return jsonResp({ ok: true, slotCount: BACKUP_SLOT_COUNT, slots }, 200, { 'Cache-Control': 'no-store' });
      }

      // /backup/slots/:n (n = 1..5)
      if (parts[1] === 'slots' && parts[2] && !parts[3]) {
        if (!/^[1-5]$/.test(parts[2])) {
          return jsonResp({ ok: false, error: 'Invalid slot number (expected 1..5)' }, 400);
        }
        const slot = Number(parts[2]);
        const key = `${backupPrefix}${slot}`;

        // GET /backup/slots/:n : Download backup JSON (0 writes, 1 read)
        if (request.method === 'GET') {
          const { value, metadata } = await env.MEDIA_KV.getWithMetadata(key);
          if (value === null || value === undefined) {
            return jsonResp({ ok: false, error: 'Backup slot is empty' }, 404, { 'Cache-Control': 'no-store' });
          }
          return new Response(value, {
            status: 200,
            headers: {
              ...CORS_HEADERS,
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
              'X-Backup-Updated-At': String(metadata?.savedAt || metadata?.updatedAt || ''),
              'X-Backup-Label': encodeURIComponent(String(metadata?.label || ''))
            }
          });
        }

        // PUT /backup/slots/:n : Save/overwrite slot JSON + metadata in 1 KV write (no TTL)
        if (request.method === 'PUT') {
          const rawText = await request.text();
          const bytes = new TextEncoder().encode(rawText).length;
          if (bytes === 0 || bytes > MAX_BACKUP_BYTES) {
            return jsonResp({ ok: false, error: 'Invalid backup payload size' }, 413);
          }
          let parsed;
          try { parsed = JSON.parse(rawText); } catch { return jsonResp({ ok: false, error: 'Invalid JSON' }, 400); }
          const dataRoot = parsed?.app === 'PokeTradeBoard' && parsed?.data ? parsed.data : parsed;
          if (!dataRoot || !Array.isArray(dataRoot.wants) || !Array.isArray(dataRoot.offers)) {
            return jsonResp({ ok: false, error: 'Invalid backup structure' }, 400);
          }
          let headerLabel = '';
          const rawHeaderLabel = request.headers.get('X-Backup-Label') || '';
          if (rawHeaderLabel) {
            try { headerLabel = decodeURIComponent(rawHeaderLabel); } catch { headerLabel = rawHeaderLabel; }
          }
          const label = String(parsed?.backupLabel ?? headerLabel ?? '')
            .replace(/[\u0000-\u001f\u007f]/g, '')
            .trim()
            .slice(0, 24);
          const savedAt = new Date().toISOString();
          const metadata = {
            slot,
            label,
            schemaVersion: Number(parsed?.schemaVersion || dataRoot.version || 1),
            appVersion: String(parsed?.appVersion || ''),
            exportedAt: String(parsed?.exportedAt || savedAt),
            savedAt,
            wantCount: dataRoot.wants.length,
            offerCount: dataRoot.offers.length,
            bytes
          };
          await env.MEDIA_KV.put(key, rawText, { metadata });
          return jsonResp({ ok: true, slot, metadata }, 200, { 'Cache-Control': 'no-store' });
        }

        // DELETE /backup/slots/:n : Delete slot backup (1 write/delete)
        if (request.method === 'DELETE') {
          await env.MEDIA_KV.delete(key);
          return jsonResp({ ok: true, slot }, 200, { 'Cache-Control': 'no-store' });
        }

        return jsonResp({ error: 'Method not allowed' }, 405, { Allow: 'GET, PUT, DELETE, OPTIONS' });
      }

      return jsonResp({ ok: false, error: 'Not found' }, 404);
    }

    return new Response(`PokéTrade Worker ${WORKER_VERSION} OK`, {
      status: 200,
      headers: { ...CORS_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
};
