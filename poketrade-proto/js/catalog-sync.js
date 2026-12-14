// ==========================================================================
// PokéTrade Board v1.5.0 — Read-Only Shared Asset Catalog Client
//   • Keyword normalization (Dex/BG anchor + aliases, ambiguous detection)
//   • 2-Stage Fetch: thumb on preview -> std on save confirmation
//   • Cache Storage (poketrade-ro-assets-v1) + LRU eviction (max 200 / ~15MB)
//   • Version-aware refresh & fallback to thumb + lazy auto-retry for std
//   • Compact QR catalog reference (&c=...) so RO assets bypass personal MEDIA_KV
// ==========================================================================

import { IS_PROTO, setActiveRoAsset, getActiveRoAsset } from './store.js';
import { normalizeWorkerBaseUrl } from './media-sync.js';

export const CATALOG_CLIENT_KEY = 'v1:ptb_cat_pub_v1_9k4m2x8p1q';
export const RO_ASSET_CACHE_NAME = 'poketrade-ro-assets-v1';

const MANIFEST_STORAGE_KEY = IS_PROTO
  ? 'poketrade_proto_ro_manifest_v1'
  : 'poketrade_ro_manifest_v1';

const LRU_STORAGE_KEY = IS_PROTO
  ? 'poketrade_proto_ro_lru_v1'
  : 'poketrade_ro_lru_v1';

const LRU_MAX_ENTRIES = 200;
const LRU_MAX_BYTES = 15 * 1024 * 1024; // ~15MB soft cap
const FETCH_TIMEOUT_MS = 10000;
const MANIFEST_TTL_MS = 15 * 60 * 1000; // Background check every 15 minutes

let memManifest = null;
const inflightAssets = new Map();

export function resolveCatalogBaseUrl(prefs = {}) {
  const custom = normalizeWorkerBaseUrl(prefs.catalogWorkerUrl || '');
  if (custom) return custom;
  return normalizeWorkerBaseUrl(prefs.mediaWorkerUrl || '');
}

// -------------------- Normalization & Alias Matching --------------------
export function normalizeCatalogToken(raw) {
  return String(raw || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[_\-‐‑‒–—・/\\|()[\]{}.,:;!?'"`~@#%^&*+=<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactToken(raw) {
  return normalizeCatalogToken(raw).replace(/\s+/g, '');
}

function splitTokens(raw) {
  return normalizeCatalogToken(raw)
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

export function getCachedManifest() {
  if (memManifest) return memManifest;
  try {
    const raw = window.localStorage.getItem(MANIFEST_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.items)) {
      memManifest = parsed;
      return memManifest;
    }
  } catch {}
  return null;
}

function saveCachedManifest(manifest, baseUrl) {
  const record = {
    baseUrl,
    version: String(manifest.version || '0'),
    updatedAt: String(manifest.updatedAt || ''),
    fetchedAt: Date.now(),
    items: Array.isArray(manifest.items) ? manifest.items : []
  };
  memManifest = record;
  try {
    window.localStorage.setItem(MANIFEST_STORAGE_KEY, JSON.stringify(record));
  } catch {}
  return record;
}

export async function syncCatalogManifest(baseUrlInput, { force = false } = {}) {
  const baseUrl = normalizeWorkerBaseUrl(baseUrlInput);
  if (!baseUrl) return { ok: false, reason: 'no_url', manifest: getCachedManifest() };

  const cached = getCachedManifest();
  if (
    !force &&
    cached &&
    cached.baseUrl === baseUrl &&
    cached.fetchedAt &&
    Date.now() - cached.fetchedAt < MANIFEST_TTL_MS
  ) {
    return { ok: true, fromCache: true, manifest: cached };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const headers = { 'X-Catalog-Key': CATALOG_CLIENT_KEY };
    if (!force && cached && cached.baseUrl === baseUrl && cached.version) {
      headers['If-None-Match'] = `"${cached.version}"`;
    }
    const resp = await fetch(`${baseUrl}/catalog/manifest`, {
      method: 'GET',
      headers,
      signal: ctrl.signal
    });
    if (resp.status === 304 && cached) {
      cached.fetchedAt = Date.now();
      saveCachedManifest(cached, baseUrl);
      return { ok: true, notModified: true, manifest: cached };
    }
    if (resp.status === 403) return { ok: false, reason: 'auth', manifest: cached };
    if (resp.status === 429) return { ok: false, reason: 'rate_limit', manifest: cached };
    if (!resp.ok) return { ok: false, reason: `http_${resp.status}`, manifest: cached };
    const data = await resp.json();
    if (!data || !Array.isArray(data.items)) {
      return { ok: false, reason: 'bad_response', manifest: cached };
    }
    const saved = saveCachedManifest(data, baseUrl);
    return { ok: true, updated: !cached || cached.version !== saved.version, manifest: saved };
  } catch (err) {
    return {
      ok: false,
      reason: err?.name === 'AbortError' ? 'timeout' : 'network',
      manifest: cached
    };
  } finally {
    clearTimeout(timer);
  }
}

function scoreAliasMatch(candidate, queries, queryTokens) {
  const rawAliases = [candidate.label, ...(Array.isArray(candidate.aliases) ? candidate.aliases : [])].filter(Boolean);
  let best = 0;

  for (const alias of rawAliases) {
    const aNorm = normalizeCatalogToken(alias);
    const aComp = compactToken(alias);
    if (!aNorm || !aComp) continue;
    const aTokens = splitTokens(alias);

    for (const q of queries) {
      const qNorm = normalizeCatalogToken(q);
      const qComp = compactToken(q);
      if (!qNorm || !qComp) continue;
      if (qComp === aComp || qNorm === aNorm) {
        best = Math.max(best, 100);
        continue;
      }
      if (aComp.length >= 3 && qComp.includes(aComp)) {
        best = Math.max(best, 84);
      } else if (qComp.length >= 3 && aComp.includes(qComp)) {
        best = Math.max(best, 72);
      }
    }

    if (aTokens.length > 0 && queryTokens.size > 0) {
      let hits = 0;
      for (const at of aTokens) {
        if (queryTokens.has(at)) hits++;
      }
      if (hits > 0) {
        const ratio = hits / aTokens.length;
        const sc = Math.round(50 + ratio * 35);
        best = Math.max(best, sc);
      }
    }
  }
  return best;
}

export function matchCatalogForCsvRow(manifest, { dex, pokemonNames = [], form, formLabel, shiny, bg, note, imageCol, bgImageCol }) {
  const result = {
    costume: { status: 'none', best: null, candidates: [] },
    bg: { status: 'none', best: null, candidates: [] }
  };
  if (!manifest || !Array.isArray(manifest.items) || !manifest.items.length) {
    return result;
  }

  // 1. Costume match (mandatory anchor: dex)
  const needsCostumeCheck =
    form === 'costume' ||
    Boolean(formLabel) ||
    Boolean(imageCol) ||
    (form && !['normal', 'alola', 'galar', 'hisui', 'paldea', 'origin'].includes(form));

  if (needsCostumeCheck && Number(dex) > 0) {
    const costumeItems = manifest.items.filter((it) => it.kind === 'costume' && Number(it.dex) === Number(dex));
    if (costumeItems.length > 0) {
      const queries = [
        formLabel,
        form && form !== 'costume' && form !== 'normal' ? form : '',
        note,
        String(imageCol || '').replace(/\.[^.]+$/, '')
      ].filter(Boolean);
      const qTokens = new Set();
      queries.forEach((q) => splitTokens(q).forEach((tok) => qTokens.add(tok)));

      let matchedByAlias = false;
      if (queries.length > 0) {
        const scored = costumeItems
          .map((item) => ({ item, score: scoreAliasMatch(item, queries, qTokens) }))
          .filter((x) => x.score >= 55)
          .sort((a, b) => b.score - a.score);

        if (scored.length === 1) {
          result.costume = { status: 'matched', best: scored[0].item, candidates: scored.map((s) => s.item) };
          matchedByAlias = true;
        } else if (scored.length > 1) {
          const top = scored[0];
          const second = scored[1];
          if (top.score >= 95 && top.score - second.score >= 15) {
            result.costume = { status: 'matched', best: top.item, candidates: scored.slice(0, 6).map((s) => s.item) };
          } else {
            result.costume = { status: 'ambiguous', best: null, candidates: scored.slice(0, 6).map((s) => s.item) };
          }
          matchedByAlias = true;
        }
      }
      // Fallback: if form is explicitly costume (or had costume query) but no alias hit, offer dex-matched candidates for 1-tap pick
      if (!matchedByAlias && (form === 'costume' || Boolean(formLabel))) {
        result.costume = { status: 'ambiguous', best: null, candidates: costumeItems.slice(0, 8) };
      }
    }
  }

  // 2. Background match (mandatory anchor: bg === location | special)
  if (bg === 'location' || bg === 'special') {
    const bgItems = manifest.items.filter((it) => it.kind === 'bg' && (!it.bgKind || it.bgKind === bg));
    if (bgItems.length > 0) {
      const bgFileClean = String(bgImageCol || '')
        .replace(/\.[^.]+$/, '')
        .replace(/^bg[_\-\s]+/i, '')
        .replace(/^(?:special|location)[_\-\s]+/i, '');
      const speciesQueries = bg === 'special' && Array.isArray(pokemonNames) ? pokemonNames.filter(Boolean) : [];
      const queries = [note, formLabel, bgFileClean, ...speciesQueries].filter(Boolean);
      const qTokens = new Set();
      queries.forEach((q) => splitTokens(q).forEach((tok) => qTokens.add(tok)));

      let matchedByAlias = false;
      if (queries.length > 0) {
        const scored = bgItems
          .map((item) => ({ item, score: scoreAliasMatch(item, queries, qTokens) }))
          .filter((x) => x.score >= 55)
          .sort((a, b) => b.score - a.score);

        if (scored.length === 1) {
          result.bg = { status: 'matched', best: scored[0].item, candidates: scored.map((s) => s.item) };
          matchedByAlias = true;
        } else if (scored.length > 1) {
          const top = scored[0];
          const second = scored[1];
          if (top.score >= 95 && top.score - second.score >= 15) {
            result.bg = { status: 'matched', best: top.item, candidates: scored.slice(0, 6).map((s) => s.item) };
          } else {
            result.bg = { status: 'ambiguous', best: null, candidates: scored.slice(0, 6).map((s) => s.item) };
          }
          matchedByAlias = true;
        }
      }
      // Fallback: when Note is blank (e.g. ChatGPT omitted city) or no alias hit, present registered BGs of this kind for 1-tap selection
      if (!matchedByAlias) {
        result.bg = { status: 'ambiguous', best: null, candidates: bgItems.slice(0, 10) };
      }
    }
  }

  return result;
}

export function resolveItemAssetKeys(catalogItem, shiny = false) {
  if (!catalogItem) return { thumbKey: '', stdKey: '', v: 1 };
  const useShiny = Boolean(shiny) && Boolean(catalogItem.shinyThumbKey || catalogItem.shinyStdKey);
  return {
    thumbKey: (useShiny && catalogItem.shinyThumbKey) || catalogItem.thumbKey || '',
    stdKey: (useShiny && catalogItem.shinyStdKey) || catalogItem.stdKey || '',
    v: Number(catalogItem.v) || 1
  };
}

// -------------------- Cache Storage + LRU Management --------------------
function cacheSyntheticUrl(assetKey, v = 1) {
  return `https://ro-cache.local/asset/${encodeURIComponent(assetKey)}?v=${Number(v) || 1}`;
}

function loadLruMap() {
  try {
    const raw = window.localStorage.getItem(LRU_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveLruMap(map) {
  try {
    window.localStorage.setItem(LRU_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

function touchLruEntry(assetKey, v, bytes) {
  const map = loadLruMap();
  map[assetKey] = {
    v: Number(v) || 1,
    bytes: Number(bytes) || 0,
    lastUsedAt: Date.now()
  };
  saveLruMap(map);
}

export function getRoCacheStats() {
  const map = loadLruMap();
  const entries = Object.values(map);
  const totalBytes = entries.reduce((sum, e) => sum + (Number(e.bytes) || 0), 0);
  return { count: entries.length, totalBytes };
}

export async function pruneRoAssetCache(protectedKeys = new Set()) {
  const map = loadLruMap();
  const keys = Object.keys(map);
  if (!keys.length) return { evicted: 0, remaining: 0 };

  let totalBytes = keys.reduce((s, k) => s + (Number(map[k]?.bytes) || 0), 0);
  if (keys.length <= LRU_MAX_ENTRIES && totalBytes <= LRU_MAX_BYTES) {
    return { evicted: 0, remaining: keys.length };
  }

  const evictable = keys
    .filter((k) => !protectedKeys.has(k))
    .sort((a, b) => (Number(map[a]?.lastUsedAt) || 0) - (Number(map[b]?.lastUsedAt) || 0));

  let cache = null;
  try {
    if ('caches' in window) cache = await window.caches.open(RO_ASSET_CACHE_NAME);
  } catch {}

  let evicted = 0;
  let remainingCount = keys.length;
  for (const k of evictable) {
    if (remainingCount <= LRU_MAX_ENTRIES && totalBytes <= LRU_MAX_BYTES) break;
    const entry = map[k];
    if (cache && entry) {
      try {
        await cache.delete(cacheSyntheticUrl(k, entry.v));
      } catch {}
    }
    totalBytes -= Number(entry?.bytes) || 0;
    delete map[k];
    remainingCount--;
    evicted++;
  }
  saveLruMap(map);
  return { evicted, remaining: remainingCount };
}

export async function clearUnusedRoCache(protectedKeys = new Set()) {
  const map = loadLruMap();
  let cache = null;
  try {
    if ('caches' in window) cache = await window.caches.open(RO_ASSET_CACHE_NAME);
  } catch {}

  let evicted = 0;
  for (const k of Object.keys(map)) {
    if (protectedKeys.has(k)) continue;
    if (cache) {
      try {
        await cache.delete(cacheSyntheticUrl(k, map[k]?.v));
      } catch {}
    }
    delete map[k];
    evicted++;
  }
  saveLruMap(map);
  return { evicted, remaining: Object.keys(map).length };
}

export function collectProtectedRoKeys(state) {
  const set = new Set();
  for (const it of [...(state?.wants || []), ...(state?.offers || [])]) {
    if (it?.roCostumeThumbKey) set.add(it.roCostumeThumbKey);
    if (it?.roCostumeStdKey) set.add(it.roCostumeStdKey);
    if (it?.roBgThumbKey) set.add(it.roBgThumbKey);
    if (it?.roBgStdKey) set.add(it.roBgStdKey);
  }
  return set;
}

async function readAssetFromCache(assetKey, v = 1) {
  const inMem = getActiveRoAsset(assetKey);
  if (inMem) return inMem;
  if (!('caches' in window)) return '';
  try {
    const cache = await window.caches.open(RO_ASSET_CACHE_NAME);
    const hit = await cache.match(cacheSyntheticUrl(assetKey, v));
    if (!hit) return '';
    const text = await hit.text();
    if (text && text.startsWith('data:image/')) {
      setActiveRoAsset(assetKey, text);
      touchLruEntry(assetKey, v, text.length);
      return text;
    }
  } catch {}
  return '';
}

async function writeAssetToCache(assetKey, v, dataUrl) {
  if (!assetKey || !dataUrl || !dataUrl.startsWith('data:image/')) return;
  setActiveRoAsset(assetKey, dataUrl);
  if ('caches' in window) {
    try {
      const cache = await window.caches.open(RO_ASSET_CACHE_NAME);
      // Remove any older version entry if present
      const lru = loadLruMap();
      const prev = lru[assetKey];
      if (prev && prev.v !== (Number(v) || 1)) {
        try {
          await cache.delete(cacheSyntheticUrl(assetKey, prev.v));
        } catch {}
      }
      await cache.put(
        cacheSyntheticUrl(assetKey, v),
        new Response(dataUrl, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
      );
    } catch {}
  }
  touchLruEntry(assetKey, v, dataUrl.length);
}

export async function fetchCatalogAsset(baseUrlInput, assetKey, v = 1) {
  if (!assetKey) return { ok: false, reason: 'no_key', dataUrl: '' };

  const cached = await readAssetFromCache(assetKey, v);
  if (cached) return { ok: true, fromCache: true, dataUrl: cached };

  const baseUrl = normalizeWorkerBaseUrl(baseUrlInput);
  if (!baseUrl) return { ok: false, reason: 'no_url', dataUrl: '' };

  const flightKey = `${baseUrl}|${assetKey}|${v}`;
  if (inflightAssets.has(flightKey)) {
    return inflightAssets.get(flightKey);
  }

  const job = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const resp = await fetch(`${baseUrl}/catalog/asset/${encodeURIComponent(assetKey)}`, {
        method: 'GET',
        headers: { 'X-Catalog-Key': CATALOG_CLIENT_KEY },
        signal: ctrl.signal
      });
      if (!resp.ok) {
        return { ok: false, status: resp.status, reason: resp.status === 404 ? 'not_found' : `http_${resp.status}`, dataUrl: '' };
      }
      const data = await resp.json();
      const dataUrl = typeof data?.dataUrl === 'string' ? data.dataUrl : '';
      if (!dataUrl.startsWith('data:image/')) {
        return { ok: false, reason: 'bad_response', dataUrl: '' };
      }
      const effectiveVer = Number(data.v) || Number(v) || 1;
      await writeAssetToCache(assetKey, effectiveVer, dataUrl);
      return { ok: true, fromCache: false, dataUrl };
    } catch (err) {
      return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network', dataUrl: '' };
    } finally {
      clearTimeout(timer);
      inflightAssets.delete(flightKey);
    }
  })();

  inflightAssets.set(flightKey, job);
  return job;
}

export async function fetchCatalogAssetsBatch(baseUrlInput, keyVerEntries) {
  const resultMap = new Map();
  const pairs = keyVerEntries instanceof Map
    ? Array.from(keyVerEntries.entries())
    : Array.isArray(keyVerEntries)
      ? keyVerEntries
      : [];
  if (!pairs.length) return resultMap;

  const uncached = new Map(); // key -> v
  for (const entry of pairs) {
    const k = Array.isArray(entry) ? String(entry[0] || '').trim() : String(entry?.key || '').trim();
    const v = Array.isArray(entry) ? (Number(entry[1]) || 1) : (Number(entry?.v) || 1);
    if (!k) continue;
    const hit = await readAssetFromCache(k, v);
    if (hit) {
      resultMap.set(k, { ok: true, fromCache: true, dataUrl: hit });
    } else if (!uncached.has(k)) {
      uncached.set(k, v);
    }
  }

  if (uncached.size === 0) return resultMap;

  const baseUrl = normalizeWorkerBaseUrl(baseUrlInput);
  if (!baseUrl) {
    for (const k of uncached.keys()) {
      resultMap.set(k, { ok: false, reason: 'no_url', dataUrl: '' });
    }
    return resultMap;
  }

  const keysArr = Array.from(uncached.keys());
  const CHUNK_SIZE = 30;
  let fallbackSingle = false;

  for (let i = 0; i < keysArr.length; i += CHUNK_SIZE) {
    const chunk = keysArr.slice(i, i + CHUNK_SIZE);
    if (!fallbackSingle && chunk.length > 1) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS + 4000);
      try {
        const resp = await fetch(`${baseUrl}/catalog/assets`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Catalog-Key': CATALOG_CLIENT_KEY
          },
          body: JSON.stringify({ keys: chunk }),
          signal: ctrl.signal
        });
        if (resp.status === 404 || resp.status === 405) {
          fallbackSingle = true;
        } else if (resp.ok) {
          const data = await resp.json().catch(() => null);
          const mapObj = data?.assets && typeof data.assets === 'object' ? data.assets : {};
          for (const k of chunk) {
            const item = mapObj[k];
            const dataUrl = typeof item?.dataUrl === 'string' ? item.dataUrl : '';
            if (dataUrl.startsWith('data:image/')) {
              const effVer = Number(item.v) || uncached.get(k) || 1;
              await writeAssetToCache(k, effVer, dataUrl);
              resultMap.set(k, { ok: true, fromCache: false, dataUrl });
            } else {
              resultMap.set(k, { ok: false, reason: 'not_found', dataUrl: '' });
            }
          }
          continue;
        } else {
          const reason = resp.status === 429 ? 'rate_limit' : `http_${resp.status}`;
          for (const k of chunk) {
            resultMap.set(k, { ok: false, status: resp.status, reason, dataUrl: '' });
          }
          continue;
        }
      } catch (err) {
        const reason = err?.name === 'AbortError' ? 'timeout' : 'network';
        for (const k of chunk) {
          resultMap.set(k, { ok: false, reason, dataUrl: '' });
        }
        continue;
      } finally {
        clearTimeout(timer);
      }
    }

    // Single-key path (single item or fallback for older worker without POST /catalog/assets)
    const CONC = 6;
    for (let j = 0; j < chunk.length; j += CONC) {
      const slice = chunk.slice(j, j + CONC);
      await Promise.all(
        slice.map(async (k) => {
          const r = await fetchCatalogAsset(baseUrl, k, uncached.get(k) || 1);
          resultMap.set(k, r);
        })
      );
    }
  }

  return resultMap;
}

// Hydrate all RO assets referenced by saved wants/offers from Cache Storage (and retry pending std if online)
export async function hydrateStoreRoAssets(store, { retryPendingStd = false, forceRefreshManifest = false } = {}) {
  const state = store.getState();
  const baseUrl = resolveCatalogBaseUrl(state.prefs);
  const allItems = [...(state.wants || []), ...(state.offers || [])];
  const roItems = allItems.filter(
    (it) => it && (it.roCostumeThumbKey || it.roCostumeStdKey || it.roBgThumbKey || it.roBgStdKey)
  );

  let manifest = getCachedManifest();
  if (baseUrl && (forceRefreshManifest || roItems.length > 0)) {
    const syncRes = await syncCatalogManifest(baseUrl, { force: forceRefreshManifest });
    if (syncRes.manifest) manifest = syncRes.manifest;
  }

  const manifestMap = new Map((manifest?.items || []).map((m) => [m.id, m]));
  let loaded = 0;
  let upgradedStd = 0;
  let updatedFromManifest = false;

  for (const it of roItems) {
    // Check if manifest updated the asset version/keys
    if (it.roCostumeId && manifestMap.has(it.roCostumeId)) {
      const m = manifestMap.get(it.roCostumeId);
      const resolved = resolveItemAssetKeys(m, it.shiny);
      if (resolved.stdKey && (resolved.stdKey !== it.roCostumeStdKey || Number(m.v) !== Number(it.roCostumeVer))) {
        it.roCostumeThumbKey = resolved.thumbKey;
        it.roCostumeStdKey = resolved.stdKey;
        it.roCostumeVer = resolved.v;
        it.roCostumePendingStd = true;
        updatedFromManifest = true;
      }
    }
    if (it.roBgId && manifestMap.has(it.roBgId)) {
      const m = manifestMap.get(it.roBgId);
      if (m.stdKey && (m.stdKey !== it.roBgStdKey || Number(m.v) !== Number(it.roBgVer))) {
        it.roBgThumbKey = m.thumbKey;
        it.roBgStdKey = m.stdKey;
        it.roBgVer = Number(m.v) || 1;
        it.roBgPendingStd = true;
        updatedFromManifest = true;
      }
    }

    // Hydrate costume
    if (it.roCostumeStdKey && !it.roCostumePendingStd) {
      const c = await readAssetFromCache(it.roCostumeStdKey, it.roCostumeVer);
      if (c) loaded++;
      else if (baseUrl && navigator.onLine !== false) {
        const f = await fetchCatalogAsset(baseUrl, it.roCostumeStdKey, it.roCostumeVer);
        if (f.ok) loaded++;
      }
    } else if (it.roCostumeThumbKey) {
      const c = await readAssetFromCache(it.roCostumeThumbKey, it.roCostumeVer);
      if (c) loaded++;
      if (retryPendingStd && it.roCostumePendingStd && it.roCostumeStdKey && baseUrl && navigator.onLine !== false) {
        const f = await fetchCatalogAsset(baseUrl, it.roCostumeStdKey, it.roCostumeVer);
        if (f.ok) {
          it.roCostumePendingStd = false;
          upgradedStd++;
          updatedFromManifest = true;
        }
      }
    }

    // Hydrate bg
    if (it.roBgStdKey && !it.roBgPendingStd) {
      const c = await readAssetFromCache(it.roBgStdKey, it.roBgVer);
      if (c) loaded++;
      else if (baseUrl && navigator.onLine !== false) {
        const f = await fetchCatalogAsset(baseUrl, it.roBgStdKey, it.roBgVer);
        if (f.ok) loaded++;
      }
    } else if (it.roBgThumbKey) {
      const c = await readAssetFromCache(it.roBgThumbKey, it.roBgVer);
      if (c) loaded++;
      if (retryPendingStd && it.roBgPendingStd && it.roBgStdKey && baseUrl && navigator.onLine !== false) {
        const f = await fetchCatalogAsset(baseUrl, it.roBgStdKey, it.roBgVer);
        if (f.ok) {
          it.roBgPendingStd = false;
          upgradedStd++;
          updatedFromManifest = true;
        }
      }
    }
  }

  if (updatedFromManifest && typeof store._save === 'function') {
    store._save();
  }
  await pruneRoAssetCache(collectProtectedRoKeys(state));
  return { loaded, upgradedStd, manifest };
}

// -------------------- Compact QR Catalog Ref (&c=...) --------------------
// Encodes ONLY RO-backed items using short manifest IDs so QR remains tiny:
//   w:<workersSubdomain>|w:0=c12ab3.b99xy1,3=.b99xy1|o:1=c55zz1
export function buildCatalogQrRef({ catalogBaseUrl, wants = [], offers = [] }) {
  const base = normalizeWorkerBaseUrl(catalogBaseUrl);
  if (!base) return '';

  const encodeList = (list) => {
    const segs = [];
    list.forEach((it, idx) => {
      const cid = it?.roCostumeId || '';
      const bid = it?.roBgId || '';
      if (!cid && !bid) return;
      segs.push(bid ? `${idx}=${cid}.${bid}` : `${idx}=${cid}`);
    });
    return segs.join(',');
  };

  const wSeg = encodeList(wants);
  const oSeg = encodeList(offers);
  if (!wSeg && !oSeg) return '';

  let hostPart = `u:${base}`;
  try {
    const u = new URL(base);
    if (u.protocol === 'https:' && u.hostname.endsWith('.workers.dev') && (!u.pathname || u.pathname === '/')) {
      hostPart = `w:${u.hostname.slice(0, -'.workers.dev'.length)}`;
    }
  } catch {}

  const parts = [hostPart];
  if (wSeg) parts.push(`w:${wSeg}`);
  if (oSeg) parts.push(`o:${oSeg}`);
  return parts.join('|');
}

export function decodeCatalogQrRef(ref) {
  const raw = String(ref || '').trim();
  if (!raw) return null;
  const parts = raw.split('|');
  if (parts.length < 2) return null;

  let baseUrl = '';
  const hostPart = parts[0];
  if (hostPart.startsWith('w:')) {
    const sub = hostPart.slice(2);
    if (!/^[a-zA-Z0-9.-]+$/.test(sub)) return null;
    baseUrl = `https://${sub}.workers.dev`;
  } else if (hostPart.startsWith('u:')) {
    baseUrl = normalizeWorkerBaseUrl(hostPart.slice(2));
  }
  if (!baseUrl) return null;

  const parseSide = (seg) => {
    const out = [];
    for (const tok of seg.split(',')) {
      const eq = tok.indexOf('=');
      if (eq <= 0) continue;
      const idx = parseInt(tok.slice(0, eq), 10);
      if (!Number.isFinite(idx) || idx < 0) continue;
      const val = tok.slice(eq + 1);
      const dot = val.indexOf('.');
      const cId = dot >= 0 ? val.slice(0, dot) : val;
      const bId = dot >= 0 ? val.slice(dot + 1) : '';
      if (cId || bId) out.push([idx, cId, bId]);
    }
    return out;
  };

  let w = [];
  let o = [];
  for (let i = 1; i < parts.length; i++) {
    if (parts[i].startsWith('w:')) w = parseSide(parts[i].slice(2));
    else if (parts[i].startsWith('o:')) o = parseSide(parts[i].slice(2));
  }
  if (!w.length && !o.length) return null;
  return { baseUrl, w, o };
}

// Guest-side: resolve &c=... using manifest + lightweight thumb fetch (cached in RO_ASSET_CACHE_NAME)
export async function fetchAndApplyCatalogRefToPayload(payload, catalogRef) {
  const parsed = decodeCatalogQrRef(catalogRef);
  if (!parsed || !payload) return { ok: false, applied: 0 };

  const syncRes = await syncCatalogManifest(parsed.baseUrl);
  const manifest = syncRes.manifest;
  if (!manifest || !Array.isArray(manifest.items) || !manifest.items.length) {
    return { ok: false, applied: 0 };
  }

  const map = new Map(manifest.items.map((m) => [m.id, m]));
  const keyVerMap = new Map();
  const bindings = [];

  const collectSide = (items, entries) => {
    if (!Array.isArray(items) || !Array.isArray(entries)) return;
    for (const [idx, cId, bId] of entries) {
      const item = items[idx];
      if (!item) continue;
      if (cId && map.has(cId)) {
        const m = map.get(cId);
        const { thumbKey, v } = resolveItemAssetKeys(m, item.shiny);
        if (thumbKey) {
          keyVerMap.set(thumbKey, v);
          bindings.push({ item, field: 'customImage', key: thumbKey });
        }
      }
      if (bId && map.has(bId)) {
        const m = map.get(bId);
        const thumbKey = m.thumbKey || m.stdKey;
        if (thumbKey) {
          keyVerMap.set(thumbKey, Number(m.v) || 1);
          bindings.push({ item, field: 'bgImage', key: thumbKey });
        }
      }
    }
  };

  collectSide(payload.wants, parsed.w);
  collectSide(payload.offers, parsed.o);

  if (!bindings.length) return { ok: true, applied: 0 };

  const fetchedMap = await fetchCatalogAssetsBatch(parsed.baseUrl, keyVerMap);
  let applied = 0;
  for (const b of bindings) {
    const res = fetchedMap.get(b.key);
    if (res && res.ok && res.dataUrl) {
      b.item[b.field] = res.dataUrl;
      applied++;
    }
  }
  return { ok: true, applied };
}
