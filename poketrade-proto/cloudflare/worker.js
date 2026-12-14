// ==========================================================================
// PokéTrade Board — Cloudflare Worker v1.5.0
// Modules:
//   1. Personal Media Relay & One-Way QR Inbox (MEDIA_KV + UPLOAD_KEY)
//   2. Read-Only Shared Asset Catalog (CATALOG_KV || MEDIA_KV, GET only,
//      no listing endpoint, /catalog/ -> 404, versioned X-Catalog-Key,
//      IP sliding-window rate limit, 10-char random alphanumeric asset keys)
//   3. Isolated Smartphone Admin Write API (/catalog/admin/* + ADMIN_KEY)
//
// Bindings & Secrets:
//   - KV Namespace binding: MEDIA_KV (required for Relay/Inbox; also trial fallback for Catalog)
//   - KV Namespace binding: CATALOG_KV (optional; bind when separating RO Catalog KV)
//   - Secret: UPLOAD_KEY   (Host personal media & inbox write passphrase)
//   - Secret: ADMIN_KEY    (Catalog admin write passphrase for ro-catalog-admin WebUI)
//   - Var/Secret (optional): CATALOG_KEYS (comma-separated allowed X-Catalog-Key values,
//     e.g. "v1:ptb_cat_pub_v1_9k4m2x8p1q,v2:..." — defaults to v1 trial key if unset)
// ==========================================================================

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key, X-Catalog-Key, X-Admin-Key'
};

const MAX_JSON_BYTES = 5_000_000; // ~5MB limit for personal media bundles
const MAX_ADMIN_UPSERT_BYTES = 3_000_000; // ~3MB per single admin item upsert
const MAX_ADMIN_IMPORT_BYTES = 20_000_000; // ~20MB for migration bundle
const MAX_INBOX_SUBMIT_BYTES = 16_384; // 16KB limit per guest submission
const MAX_INBOX_ITEMS = 30;
const MIN_TTL_SECONDS = 60;
const DEFAULT_TTL_SECONDS = 86400; // 24 hours
const MAX_TTL_SECONDS = 1209600; // 14 days

const CATALOG_MANIFEST_KEY = 'cat_manifest_v1';
const DEFAULT_CATALOG_KEY_V1 = 'v1:ptb_cat_pub_v1_9k4m2x8p1q';

// Asset key format: cat_{c|b}_{slug}_{10-char random alnum}_{t|s}[_sh]
const ASSET_KEY_RE = /^cat_[cb]_[a-z0-9_]{1,42}_[a-z0-9]{8,12}_[ts](?:_sh)?$/;
const ITEM_ID_RE = /^[a-z0-9_-]{2,48}$/;

// Per-isolate IP sliding-window rate limiter (anti-brute-force on /catalog/*)
const RATE_WINDOW_MS = 60_000;
const MAX_CAT_REQ_PER_MIN = 90;
const MAX_CAT_404_PER_MIN = 15;
const ipRateMap = new Map();

function getClientIp(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function checkRateLimit(ip, { recordMiss = false } = {}) {
  const now = Date.now();
  let bucket = ipRateMap.get(ip);
  if (!bucket || now - bucket.winStart >= RATE_WINDOW_MS) {
    bucket = { winStart: now, reqs: 0, misses: 0 };
    if (ipRateMap.size > 4000) {
      // Prune stale buckets
      for (const [k, v] of ipRateMap.entries()) {
        if (now - v.winStart >= RATE_WINDOW_MS) ipRateMap.delete(k);
      }
    }
    ipRateMap.set(ip, bucket);
  }
  if (recordMiss) {
    bucket.misses += 1;
    return bucket.misses <= MAX_CAT_404_PER_MIN;
  }
  bucket.reqs += 1;
  return bucket.reqs <= MAX_CAT_REQ_PER_MIN && bucket.misses <= MAX_CAT_404_PER_MIN;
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
  const requiredKey = String(env.UPLOAD_KEY || '');
  if (!requiredKey) return { ok: false, resp: jsonResp({ error: 'UPLOAD_KEY not configured' }, 500) };
  const sentKey = request.headers.get('X-API-Key') || '';
  if (sentKey !== requiredKey) return { ok: false, resp: jsonResp({ error: 'Unauthorized' }, 401) };
  return { ok: true };
}

function checkAdminAuth(request, env) {
  const requiredKey = String(env.ADMIN_KEY || '');
  if (!requiredKey) return { ok: false, resp: jsonResp({ error: 'ADMIN_KEY not configured' }, 500) };
  const sentKey = request.headers.get('X-Admin-Key') || '';
  if (sentKey !== requiredKey) return { ok: false, resp: jsonResp({ error: 'Unauthorized' }, 401) };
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

async function loadManifest(kv) {
  const raw = await kv.get(CATALOG_MANIFEST_KEY);
  if (!raw) {
    return { schema: 1, version: '0', updatedAt: '', items: [] };
  }
  try {
    const parsed = JSON.parse(raw);
    return {
      schema: 1,
      version: String(parsed.version || '1'),
      updatedAt: String(parsed.updatedAt || ''),
      items: Array.isArray(parsed.items) ? parsed.items : []
    };
  } catch {
    return { schema: 1, version: '0', updatedAt: '', items: [] };
  }
}

async function saveManifest(kv, items) {
  const manifest = {
    schema: 1,
    version: buildManifestVersion(),
    updatedAt: new Date().toISOString(),
    items
  };
  await kv.put(CATALOG_MANIFEST_KEY, JSON.stringify(manifest));
  return manifest;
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

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);

    // ======================================================================
    // SECTION A: Read-Only Public Catalog Routes (/catalog/manifest, /catalog/asset/:key)
    // Strict security: NO listing endpoint; /catalog and /catalog/ return 404.
    // ======================================================================
    if (parts[0] === 'catalog' && parts[1] !== 'admin') {
      const ip = getClientIp(request);
      if (!checkRateLimit(ip)) {
        return jsonResp({ error: 'Too many requests' }, 429, { 'Retry-After': '60' });
      }

      // Block root /catalog or /catalog/ and any non-GET method
      if (request.method !== 'GET' || !parts[1]) {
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

      // 1. GET /catalog/manifest (minimal matching metadata only; no image payloads)
      if (parts[1] === 'manifest' && !parts[2]) {
        const manifest = await loadManifest(kv);
        const etag = `"${manifest.version}"`;
        if (request.headers.get('If-None-Match') === etag) {
          return new Response(null, {
            status: 304,
            headers: { ...CORS_HEADERS, ETag: etag, 'Cache-Control': 'public, max-age=120' }
          });
        }
        return jsonResp(manifest, 200, {
          ETag: etag,
          'Cache-Control': 'public, max-age=120'
        });
      }

      // 2. GET /catalog/asset/:assetKey (single asset only; strict 10-char suffix format)
      if (parts[1] === 'asset' && parts[2] && !parts[3]) {
        const assetKey = parts[2];
        if (!ASSET_KEY_RE.test(assetKey)) {
          checkRateLimit(ip, { recordMiss: true });
          return jsonResp({ error: 'Not found' }, 404);
        }
        const raw = await kv.get(assetKey);
        if (!raw) {
          checkRateLimit(ip, { recordMiss: true });
          return jsonResp({ error: 'Not found' }, 404);
        }
        return new Response(raw, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'application/json',
            'Cache-Control': 'public, max-age=86400, immutable'
          }
        });
      }

      // Any other /catalog/* path -> 404
      checkRateLimit(ip, { recordMiss: true });
      return jsonResp({ error: 'Not found' }, 404);
    }

    // ======================================================================
    // SECTION B: Isolated Smartphone Admin Write API (/catalog/admin/*)
    // Protected strictly by ADMIN_KEY secret (never shared with public app).
    // ======================================================================
    if (parts[0] === 'catalog' && parts[1] === 'admin') {
      const auth = checkAdminAuth(request, env);
      if (!auth.ok) return auth.resp;

      const kv = getCatalogKv(env);
      if (!kv) {
        return jsonResp({ error: 'Catalog KV not bound' }, 500);
      }
      const kvMode = env.CATALOG_KV ? 'CATALOG_KV' : 'MEDIA_KV_TRIAL';

      // GET /catalog/admin/ping
      if (request.method === 'GET' && parts[2] === 'ping') {
        const manifest = await loadManifest(kv);
        return jsonResp({
          ok: true,
          kvMode,
          manifestVersion: manifest.version,
          itemCount: manifest.items.length,
          updatedAt: manifest.updatedAt
        });
      }

      // GET /catalog/admin/manifest (always fresh, no-store)
      if (request.method === 'GET' && parts[2] === 'manifest') {
        const manifest = await loadManifest(kv);
        return jsonResp({ ...manifest, kvMode }, 200, { 'Cache-Control': 'no-store' });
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

        const manifest = await loadManifest(kv);
        const existingId = typeof body.id === 'string' && ITEM_ID_RE.test(body.id.trim()) ? body.id.trim() : '';
        const existingIdx = existingId ? manifest.items.findIndex((x) => x.id === existingId) : -1;
        const prev = existingIdx >= 0 ? manifest.items[existingIdx] : null;

        const hasNewThumb = isValidDataUrl(body.thumbDataUrl);
        const hasNewStd = isValidDataUrl(body.stdDataUrl);
        const hasNewShinyThumb = isValidDataUrl(body.shinyThumbDataUrl);
        const hasNewShinyStd = isValidDataUrl(body.shinyStdDataUrl);

        if (!prev && (!hasNewThumb || !hasNewStd)) {
          return jsonResp({ error: 'thumbDataUrl and stdDataUrl are required for new items' }, 400);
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

        let thumbKey = prev?.thumbKey || `${prefix}_${slug}_${rand}_t`;
        let stdKey = prev?.stdKey || `${prefix}_${slug}_${rand}_s`;
        let shinyThumbKey = prev?.shinyThumbKey || '';
        let shinyStdKey = prev?.shinyStdKey || '';
        const nextVer = (Number(prev?.v) || 0) + (hasNewThumb || hasNewStd || hasNewShinyThumb || hasNewShinyStd ? 1 : 0) || 1;

        // When replacing images, write to fresh random keys (so immutable CDN/browser caches update cleanly)
        const keysToDelete = [];
        if (hasNewThumb) {
          if (prev?.thumbKey) keysToDelete.push(prev.thumbKey);
          thumbKey = `${prefix}_${slug}_${rand}_t`;
          await kv.put(thumbKey, JSON.stringify({ v: nextVer, dataUrl: body.thumbDataUrl }));
        }
        if (hasNewStd) {
          if (prev?.stdKey) keysToDelete.push(prev.stdKey);
          stdKey = `${prefix}_${slug}_${rand}_s`;
          await kv.put(stdKey, JSON.stringify({ v: nextVer, dataUrl: body.stdDataUrl }));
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
          }
          if (hasNewShinyStd) {
            if (prev?.shinyStdKey) keysToDelete.push(prev.shinyStdKey);
            shinyStdKey = `${prefix}_${slug}_${rand}_s_sh`;
            await kv.put(shinyStdKey, JSON.stringify({ v: nextVer, dataUrl: body.shinyStdDataUrl }));
          }
        }

        const entry = {
          id: itemId,
          kind,
          ...(kind === 'costume' ? { dex } : { bgKind }),
          label: label || aliases[0],
          aliases,
          v: nextVer,
          thumbKey,
          stdKey,
          ...(shinyThumbKey ? { shinyThumbKey } : {}),
          ...(shinyStdKey ? { shinyStdKey } : {}),
          updatedAt: new Date().toISOString()
        };

        if (existingIdx >= 0) {
          manifest.items[existingIdx] = entry;
        } else {
          manifest.items.unshift(entry);
        }

        const savedManifest = await saveManifest(kv, manifest.items);

        // Clean up replaced old keys best-effort
        for (const oldKey of keysToDelete) {
          if (oldKey && oldKey !== thumbKey && oldKey !== stdKey && oldKey !== shinyThumbKey && oldKey !== shinyStdKey) {
            try { await kv.delete(oldKey); } catch {}
          }
        }

        return jsonResp({ ok: true, item: entry, manifestVersion: savedManifest.version, kvMode }, 200);
      }

      // DELETE /catalog/admin/item/:id
      if (request.method === 'DELETE' && parts[2] === 'item' && parts[3]) {
        const targetId = parts[3].trim();
        const manifest = await loadManifest(kv);
        const idx = manifest.items.findIndex((x) => x.id === targetId);
        if (idx === -1) {
          return jsonResp({ error: 'Item not found' }, 404);
        }
        const [removed] = manifest.items.splice(idx, 1);
        const savedManifest = await saveManifest(kv, manifest.items);

        for (const k of [removed.thumbKey, removed.stdKey, removed.shinyThumbKey, removed.shinyStdKey]) {
          if (k && ASSET_KEY_RE.test(k)) {
            try { await kv.delete(k); } catch {}
          }
        }
        return jsonResp({ ok: true, removedId: targetId, manifestVersion: savedManifest.version }, 200);
      }

      // POST /catalog/admin/export-bundle : Export manifest + all assets for migration to new RO KV
      if (request.method === 'POST' && parts[2] === 'export-bundle') {
        const manifest = await loadManifest(kv);
        const assets = {};
        for (const it of manifest.items) {
          for (const k of [it.thumbKey, it.stdKey, it.shinyThumbKey, it.shinyStdKey]) {
            if (!k || assets[k]) continue;
            const raw = await kv.get(k);
            if (raw) {
              try {
                const p = JSON.parse(raw);
                if (p?.dataUrl) assets[k] = p.dataUrl;
              } catch {}
            }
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

      // POST /catalog/admin/import-bundle : Restore / migrate full catalog to this KV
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
        const incomingItems = Array.isArray(bundle?.manifest?.items) ? bundle.manifest.items : [];
        const incomingAssets = bundle?.assets && typeof bundle.assets === 'object' ? bundle.assets : {};
        if (!incomingItems.length) {
          return jsonResp({ error: 'No items in bundle' }, 400);
        }

        const replace = Boolean(bundle.replace);
        const manifest = replace ? { items: [] } : await loadManifest(kv);
        const existingMap = new Map(manifest.items.map((x) => [x.id, x]));
        let importedCount = 0;

        for (const it of incomingItems) {
          if (!it || !it.id || !it.thumbKey || !it.stdKey) continue;
          if (!ASSET_KEY_RE.test(it.thumbKey) || !ASSET_KEY_RE.test(it.stdKey)) continue;
          for (const k of [it.thumbKey, it.stdKey, it.shinyThumbKey, it.shinyStdKey]) {
            if (k && isValidDataUrl(incomingAssets[k])) {
              await kv.put(k, JSON.stringify({ v: Number(it.v) || 1, dataUrl: incomingAssets[k] }));
            }
          }
          existingMap.set(it.id, it);
          importedCount++;
        }

        const savedManifest = await saveManifest(kv, Array.from(existingMap.values()));
        return jsonResp({
          ok: true,
          importedCount,
          totalItems: savedManifest.items.length,
          manifestVersion: savedManifest.version,
          kvMode
        });
      }

      return jsonResp({ error: 'Admin route not found' }, 404);
    }

    // ======================================================================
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
      await env.MEDIA_KV.put(id, JSON.stringify(parsed), { expirationTtl: ttlSeconds });

      if (prevId && prevId !== id && /^[a-zA-Z0-9_-]{4,32}$/.test(prevId) && !prevId.startsWith('cat_') && !prevId.startsWith('ibx_')) {
        try {
          await env.MEDIA_KV.delete(prevId);
        } catch {
          // Ignore already-expired keys
        }
      }

      return jsonResp({ id, ttlSeconds }, 200);
    }

    // GET /media/:id : Guest fetches host-cropped personal image bundle asynchronously
    if (request.method === 'GET' && parts[0] === 'media' && parts[1]) {
      if (parts[1].startsWith('cat_') || parts[1].startsWith('ibx_')) {
        return jsonResp({ error: 'Not found' }, 404);
      }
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
      const record = { writeToken, expiresAt, items: [] };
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

      const key = `ibx_${inboxId}`;
      const existingStr = await env.MEDIA_KV.get(key);
      if (!existingStr) {
        return jsonResp({ error: 'Inbox not found or expired' }, 404);
      }
      let record;
      try {
        record = JSON.parse(existingStr);
      } catch {
        return jsonResp({ error: 'Corrupted inbox' }, 500);
      }
      if (record.writeToken !== writeToken) {
        return jsonResp({ error: 'Invalid writeToken' }, 403);
      }

      const items = Array.isArray(record.items) ? record.items : [];
      const filtered = items.filter((it) => it && it.raw !== returnPayload);
      filtered.push({ id: randomId(6), raw: returnPayload, at: Date.now() });
      record.items = filtered.slice(-MAX_INBOX_ITEMS);

      const remSec = Math.max(
        MIN_TTL_SECONDS,
        Math.min(MAX_TTL_SECONDS, Math.round(((record.expiresAt || Date.now() + DEFAULT_TTL_SECONDS * 1000) - Date.now()) / 1000))
      );
      await env.MEDIA_KV.put(key, JSON.stringify(record), { expirationTtl: remSec });
      return jsonResp({ ok: true, count: record.items.length }, 200);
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
      return jsonResp(
        { items: Array.isArray(record.items) ? record.items : [], expiresAt: record.expiresAt || 0 },
        200,
        { 'Cache-Control': 'no-store' }
      );
    }

    return new Response('PokéTrade Worker v1.5.0 OK', {
      status: 200,
      headers: { ...CORS_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
};
