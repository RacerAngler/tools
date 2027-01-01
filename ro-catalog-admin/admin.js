// ==========================================================================
// PokéTrade RO Catalog Admin v1.5.29 — Standalone Smartphone Manager
import {
  enrichCityAliases,
  CITY_ALIAS_COUNT,
  BUILTIN_CITY_TUPLES,
  setLiveCityTuples,
  getActiveCityAliasCount,
  getCityAliasesSource,
  parseCityAliasLine,
  sanitizeCityAliasEntriesClient,
  classifyCityAliasCandidates,
  normalizeThaiPua
} from './city-aliases.js?v=1.5.29';
// Zero external dependencies. Communicates strictly with configured Worker:
//   - GET  /catalog/admin/ping, /catalog/admin/manifest (X-Admin-Key)
//   - POST /catalog/admin/upsert, /upsert-batch, /export-bundle, /import-bundle (X-Admin-Key)
//   - DELETE /catalog/admin/item/:id (X-Admin-Key)
//   - POST /catalog/admin/assets (X-Admin-Key, 30-key batch thumb previews)
// ==========================================================================

const STORAGE_CONN_KEY = 'poketrade_ro_admin_conn_v1';
const SESSION_ADMIN_KEY = 'poketrade_ro_admin_key_sess_v1';
const STORAGE_THEME_KEY = 'poketrade_ro_admin_theme_v1';
const STORAGE_LOGS_KEY = 'poketrade_ro_admin_logs_v1';
const STORAGE_DESYNC_KEY = 'poketrade_ro_admin_desync_v1';
const STORAGE_ORPHAN_PACKS_KEY = 'poketrade_ro_admin_orphan_packs_v1';
const STORAGE_SIL_CONN_KEY = 'poketrade_ro_admin_silhouette_conn_v1';
const ADMIN_THUMB_CACHE_NAME = 'poketrade-ro-admin-thumbs-v1';
const ADMIN_PACK_THRESHOLD = 4;
const MAX_OP_LOGS = 10;

const TIMEOUT_DEFAULT_MS = 15000;
const TIMEOUT_UPSERT_SINGLE_MS = 20000;
const TIMEOUT_UPSERT_BATCH_MS = 25000;
const TIMEOUT_MIGRATE_MS = 45000;

// Common Pokémon English name -> National Dex # for ZIP+CSV convenience
const COMMON_DEX_MAP = {
  bulbasaur: 1, charmander: 4, charizard: 6, squirtle: 7, blastoise: 9,
  pikachu: 25, raichu: 26, vulpix: 37, jigglypuff: 39, clefairy: 35,
  psyduck: 54, growlithe: 58, slowpoke: 79, gengar: 94, chansey: 113,
  lapras: 131, eevee: 133, snorlax: 143, articuno: 144, zapdos: 145,
  moltres: 146, dragonite: 149, mewtwo: 150, pichu: 172, togepi: 175,
  unown: 201, wobbufet: 202, wobbuffet: 202, sneasel: 215, delibird: 225,
  lugia: 249, hooh: 250, gardevoir: 282, sableye: 302, absol: 359,
  latias: 380, latios: 381, kyogre: 382, groudon: 383, rayquaza: 384,
  piplup: 393, shinx: 403, lucario: 448, croagunk: 453, dialga: 483,
  palkia: 484, giratina: 487, cresselia: 488, reshiram: 643, zekrom: 644,
  kyurem: 646, froakie: 656, dedenne: 702, pumpkaboo: 710, xerneas: 716,
  yveltal: 717, rowlet: 722, mimikyu: 778, solgaleo: 791, lunala: 792,
  necrozma: 800, wooloo: 831, falinks: 870, zacian: 888, zamazenta: 889,
  sprigatito: 906, fuecoco: 909, quaxly: 912
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const DEFAULT_WORKER_URL = 'https://catalog.poketradeboard.workers.dev';

const state = {
  workerUrl: DEFAULT_WORKER_URL,
  adminKey: '',
  workerVersion: '',
  aliasesVersion: '',
  kvMode: '',
  manifest: { version: '0', updatedAt: '', aliasesVersion: '', items: [], thumbPacks: {} },
  listLazyObserver: null,
  listLazyTimer: null,
  listLazyRetryTimers: new Set(),
  listLazyOnlineHandler: null,
  activeMutation: null,
  packRebuilding: false,
  bulkUploading: false,
  thumbCache: new Map(),
  listFilter: 'all',
  listQuery: '',
  editor: {
    editId: '',
    kind: 'costume',
    bgKind: 'location',
    thumbDataUrl: '',
    stdDataUrl: '',
    shinyThumbDataUrl: '',
    shinyStdDataUrl: '',
    existingThumbUrl: '',
    existingStdUrl: '',
    existingShinyThumbUrl: '',
    existingShinyStdUrl: '',
    loadingMain: false,
    loadingShiny: false,
    loadSeq: 0,
    clearShiny: false
  },
  bulkItems: [],
  bulkChunks: [],
  bulkCollapsedChunks: new Set(),
  bulkZipStats: {}, // batchId -> { zipName, totalInitial, okCount, errCount, kvWrites, lastErr }
  bulkCityAliasRawRows: [],
  bulkCityAliases: { newItems: [], duplicateItems: [], source: 'builtin', activeCount: CITY_ALIAS_COUNT },
  logs: [],
  packDesync: null,
  orphanPacks: { keys: [], errors: [], scannedAt: '', source: '', listComplete: true, nextCursor: '', manifestStatus: '', manifestVersion: '', manifestItemCount: 0, livePackCount: 0, unsafeToDelete: false, unsafeReasons: [], packIntegrity: null, missingLivePackKeys: [], scanToken: '' },
  cityDict: { version: '', updatedAt: '', status: '', parseError: '', entries: null, byteLength: 0, loaded: false },
  silhouette: { workerUrl: '', queue: [] }, // queue: [{dex, name, blob}]
  quota: null,
  quotaLoading: false
};

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && !(u.hostname === 'localhost' && u.protocol === 'http:')) return '';
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

let toastTimer = null;
function showToast(msg, ms = 2800) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

// -------------------- Theme --------------------
function applyTheme(mode) {
  const sysDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const dark = mode === 'dark' || (mode !== 'light' && sysDark);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const m = $('#meta-theme-color');
  if (m) m.setAttribute('content', dark ? '#0B1120' : '#F6F4EE');
  $('#btn-theme-cycle').textContent = mode === 'dark' ? '🌙' : mode === 'light' ? '☀️' : '🌓';
}

function initTheme() {
  const saved = localStorage.getItem(STORAGE_THEME_KEY) || 'system';
  applyTheme(saved);
  $('#btn-theme-cycle').addEventListener('click', () => {
    const cur = localStorage.getItem(STORAGE_THEME_KEY) || 'system';
    const next = cur === 'system' ? 'dark' : cur === 'dark' ? 'light' : 'system';
    localStorage.setItem(STORAGE_THEME_KEY, next);
    applyTheme(next);
  });
}

// -------------------- Image Generators (Thumb + Std in Browser) --------------------
function loadImageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function trimAndEncodeCostume(img, size, quality) {
  const sw = img.naturalWidth || img.width;
  const sh = img.naturalHeight || img.height;
  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  tctx.clearRect(0, 0, sw, sh);
  tctx.drawImage(img, 0, 0);

  let minX = sw, minY = sh, maxX = -1, maxY = -1, hasAlpha = false;
  try {
    const d = tctx.getImageData(0, 0, sw, sh).data;
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const a = d[(y * sw + x) * 4 + 3];
        if (a < 250) hasAlpha = true;
        if (a > 12) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  } catch {}

  let sx = 0, sy = 0, cw = sw, ch = sh;
  if (hasAlpha && maxX >= minX && maxY >= minY) {
    sx = minX;
    sy = minY;
    cw = maxX - minX + 1;
    ch = maxY - minY + 1;
  }

  const pad = Math.round(size * 0.03);
  const inner = Math.max(16, size - pad * 2);
  const scale = Math.min(inner / cw, inner / ch);
  const dw = Math.max(1, Math.round(cw * scale));
  const dh = Math.max(1, Math.round(ch * scale));
  const dx = Math.floor((size - dw) / 2);
  const dy = Math.floor((size - dh) / 2);

  const out = document.createElement('canvas');
  out.width = size;
  out.height = size;
  const octx = out.getContext('2d');
  octx.clearRect(0, 0, size, size);
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(tmp, sx, sy, cw, ch, dx, dy, dw, dh);

  let dataUrl = '';
  try { dataUrl = out.toDataURL('image/webp', quality); } catch {}
  if (!dataUrl || !dataUrl.startsWith('data:image/webp')) {
    dataUrl = out.toDataURL('image/png');
  }
  return dataUrl;
}

function encodeBg(img, maxDim, quality) {
  const sw = img.naturalWidth || img.width;
  const sh = img.naturalHeight || img.height;
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const tw = Math.max(1, Math.round(sw * scale));
  const th = Math.max(1, Math.round(sh * scale));

  const out = document.createElement('canvas');
  out.width = tw;
  out.height = th;
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, tw, th);

  let dataUrl = '';
  try { dataUrl = out.toDataURL('image/webp', quality); } catch {}
  if (!dataUrl || !dataUrl.startsWith('data:image/webp')) {
    dataUrl = out.toDataURL('image/jpeg', quality);
  }
  return dataUrl;
}

async function generateTwoStageFromBlob(blob, kind) {
  const img = await loadImageFromBlob(blob);
  if (kind === 'bg') {
    return {
      thumbDataUrl: encodeBg(img, 160, 0.74),
      stdDataUrl: encodeBg(img, 540, 0.84)
    };
  }
  return {
    thumbDataUrl: trimAndEncodeCostume(img, 128, 0.82),
    stdDataUrl: trimAndEncodeCostume(img, 256, 0.90)
  };
}

function kbStr(dataUrl) {
  if (!dataUrl) return '0 KB';
  return `${Math.max(1, Math.round((dataUrl.length * 0.75) / 1024))} KB`;
}

// -------------------- Pure-JS ZIP Extractor --------------------
async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const w = ds.writable.getWriter();
  w.write(bytes);
  w.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}

async function extractZip(file) {
  const buf = await file.arrayBuffer();
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  const dec = new TextDecoder('utf-8');
  const images = [];
  const csvTexts = [];
  const cityAliasCsvTexts = [];
  const txtTexts = [];

  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) return { images, csvTexts: [], csvText: '', cityAliasCsvTexts: [] };

  const count = view.getUint16(eocd + 10, true);
  let off = view.getUint32(eocd + 16, true);
  for (let i = 0; i < count; i++) {
    if (off + 46 > u8.length || view.getUint32(off, true) !== 0x02014b50) break;
    const method = view.getUint16(off + 10, true);
    const compSize = view.getUint32(off + 20, true);
    const nLen = view.getUint16(off + 28, true);
    const eLen = view.getUint16(off + 30, true);
    const cLen = view.getUint16(off + 32, true);
    const lOff = view.getUint32(off + 42, true);
    const full = dec.decode(u8.subarray(off + 46, off + 46 + nLen));
    off += 46 + nLen + eLen + cLen;

    const base = full.split('/').pop() || '';
    if (!base || base.startsWith('._') || full.includes('__MACOSX/')) continue;
    const isImg = /\.(png|jpe?g|webp)$/i.test(base);
    const isCsv = /\.(csv|txt)$/i.test(base);
    if (!isImg && !isCsv) continue;
    if (lOff + 30 > u8.length || view.getUint32(lOff, true) !== 0x04034b50) continue;

    const ln = view.getUint16(lOff + 26, true);
    const le = view.getUint16(lOff + 28, true);
    const comp = u8.subarray(lOff + 30 + ln + le, lOff + 30 + ln + le + compSize);
    let raw = null;
    if (method === 0) raw = comp;
    else if (method === 8) {
      try { raw = await inflateRaw(comp); } catch { continue; }
    } else continue;

    if (isImg) {
      const ext = base.split('.').pop().toLowerCase();
      const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      images.push({ name: base, blob: new Blob([raw], { type: mime }) });
    } else if (isCsv) {
      const txt = dec.decode(raw).replace(/^\uFEFF/, '').trim();
      if (!txt) continue;
      if (/^city[_\-]?alias(?:es)?(?:[_\-].*)?\.(?:csv|txt)$/i.test(base)) {
        cityAliasCsvTexts.push(txt);
      } else if (/\.csv$/i.test(base)) {
        csvTexts.push(txt);
      } else {
        txtTexts.push(txt);
      }
    }
  }
  const effectiveCsvTexts = csvTexts.length ? csvTexts : txtTexts;
  return { images, csvTexts: effectiveCsvTexts, csvText: effectiveCsvTexts.join('\n'), cityAliasCsvTexts };
}

// -------------------- Admin API Calls --------------------
async function adminFetch(path, { method = 'GET', body = null, timeoutMs = TIMEOUT_DEFAULT_MS } = {}) {
  const base = normalizeUrl(state.workerUrl);
  if (!base || !state.adminKey) throw new Error('Worker URL と ADMIN_KEY を設定してください');
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const offErr = new Error('オフラインです（電波状況を確認してください）');
    offErr.isNetwork = true;
    throw offErr;
  }
  const headers = { 'X-Admin-Key': state.adminKey };
  if (body !== null) headers['Content-Type'] = 'application/json';

  const ctrl = new AbortController();
  const ms = Math.max(3000, Number(timeoutMs) || TIMEOUT_DEFAULT_MS);
  const timer = setTimeout(() => ctrl.abort(), ms);

  let resp;
  try {
    resp = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
      signal: ctrl.signal
    });
  } catch (rawErr) {
    if (rawErr?.name === 'AbortError') {
      const toErr = new Error(`タイムアウトしました（${Math.round(ms / 1000)}秒・電波状況を確認して再試行してください）`);
      toErr.isTimeout = true;
      throw toErr;
    }
    const netErr = new Error('サーバーに接続できません（電波状況やWorker URLを確認してください）');
    netErr.isNetwork = true;
    throw netErr;
  } finally {
    clearTimeout(timer);
  }

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data.error || `HTTP ${resp.status}`);
    err.status = resp.status;
    err.data = data;
    throw err;
  }
  return data;
}

function adminThumbCacheUrl(assetKey) {
  return `https://ro-admin-cache.local/asset/${encodeURIComponent(assetKey)}`;
}

async function readAdminThumbFromCache(assetKey) {
  if (!assetKey || typeof caches === 'undefined') return '';
  try {
    const cache = await caches.open(ADMIN_THUMB_CACHE_NAME);
    const hit = await cache.match(adminThumbCacheUrl(assetKey));
    if (!hit) return '';
    const txt = await hit.text();
    return txt.startsWith('data:image/') ? txt : '';
  } catch {
    return '';
  }
}

async function writeAdminThumbToCache(assetKey, dataUrl) {
  if (!assetKey || !dataUrl || !dataUrl.startsWith('data:image/') || typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(ADMIN_THUMB_CACHE_NAME);
    await cache.put(
      adminThumbCacheUrl(assetKey),
      new Response(dataUrl, { headers: { 'Content-Type': 'text/plain;charset=utf-8' } })
    );
  } catch {}
}

async function pruneAdminThumbCache(items) {
  if (!Array.isArray(items)) return;
  const validKeys = new Set();
  for (const it of items) {
    if (it?.thumbKey) validKeys.add(it.thumbKey);
    if (it?.stdKey) validKeys.add(it.stdKey);
    if (it?.shinyThumbKey) validKeys.add(it.shinyThumbKey);
    if (it?.shinyStdKey) validKeys.add(it.shinyStdKey);
  }
  for (const mk of Array.from(state.thumbCache.keys())) {
    if (!validKeys.has(mk)) state.thumbCache.delete(mk);
  }
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(ADMIN_THUMB_CACHE_NAME);
    const reqs = await cache.keys();
    for (const req of reqs) {
      const idx = req.url.indexOf('/asset/');
      if (idx === -1) continue;
      const k = decodeURIComponent(req.url.slice(idx + 7));
      if (k && !validKeys.has(k)) {
        await cache.delete(req);
      }
    }
  } catch {}
}

function buildAdminKeyToPackMap() {
  const map = new Map();
  const packs = state.manifest?.thumbPacks && typeof state.manifest.thumbPacks === 'object'
    ? state.manifest.thumbPacks
    : null;
  if (!packs) return map;
  for (const it of state.manifest.items || []) {
    if (!it) continue;
    if (it.thumbKey && it.tpId && packs[it.tpId]?.key) {
      map.set(it.thumbKey, { packId: it.tpId, packMeta: packs[it.tpId] });
    }
    if (it.shinyThumbKey && it.stpId && packs[it.stpId]?.key) {
      map.set(it.shinyThumbKey, { packId: it.stpId, packMeta: packs[it.stpId] });
    }
  }
  return map;
}

async function fetchThumbsBatchAdmin(keys) {
  const outcome = { notFoundKeys: [], retryableKeys: [], rateLimited: false, authFailed: false };
  const unique = Array.from(new Set(keys.filter((k) => k && !state.thumbCache.has(k))));
  if (!unique.length) return outcome;

  const stillMissing = [];
  await Promise.all(
    unique.map(async (k) => {
      const cached = await readAdminThumbFromCache(k);
      if (cached) {
        state.thumbCache.set(k, cached);
      } else {
        stillMissing.push(k);
      }
    })
  );
  if (!stillMissing.length || !state.workerUrl || !state.adminKey) return outcome;

  const remainingSet = new Set(stillMissing);
  const keyToPack = buildAdminKeyToPackMap();
  if (keyToPack.size > 0 && remainingSet.size >= ADMIN_PACK_THRESHOLD) {
    const grouped = new Map();
    for (const k of remainingSet) {
      const info = keyToPack.get(k);
      if (!info) continue;
      if (!grouped.has(info.packId)) grouped.set(info.packId, { packMeta: info.packMeta, keys: [] });
      grouped.get(info.packId).keys.push(k);
    }
    for (const grp of grouped.values()) {
      if (grp.keys.length < ADMIN_PACK_THRESHOLD) continue;
      try {
        const res = await adminFetch(
          `/catalog/admin/tpack/${encodeURIComponent(grp.packMeta.key)}?v=${Number(grp.packMeta.v) || 1}`,
          { timeoutMs: TIMEOUT_DEFAULT_MS }
        );
        const assets = res?.assets && typeof res.assets === 'object' ? res.assets : {};
        for (const [ak, val] of Object.entries(assets)) {
          const dataUrl = typeof val?.dataUrl === 'string' ? val.dataUrl : '';
          if (!dataUrl.startsWith('data:image/')) continue;
          state.thumbCache.set(ak, dataUrl);
          remainingSet.delete(ak);
          await writeAdminThumbToCache(ak, dataUrl);
        }
      } catch (err) {
        if (err?.status === 429) { outcome.rateLimited = true; return outcome; }
        if (err?.status === 401 || err?.status === 403) { outcome.authFailed = true; return outcome; }
      }
    }
  }

  const finalMissing = Array.from(remainingSet);
  const CHUNK = 30;
  for (let i = 0; i < finalMissing.length; i += CHUNK) {
    const chunk = finalMissing.slice(i, i + CHUNK);
    try {
      const res = await adminFetch('/catalog/admin/assets', {
        method: 'POST',
        body: { keys: chunk }
      });
      const assets = res?.assets && typeof res.assets === 'object' ? res.assets : {};
      for (const k of chunk) {
        const dataUrl = assets[k];
        if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
          state.thumbCache.set(k, dataUrl);
          await writeAdminThumbToCache(k, dataUrl);
        } else {
          outcome.notFoundKeys.push(k);
        }
      }
    } catch (err) {
      if (err?.status === 429) {
        outcome.rateLimited = true;
        break;
      }
      if (err?.status === 401 || err?.status === 403) {
        outcome.authFailed = true;
        break;
      }
      const isTransient = Boolean(err?.isTimeout || err?.isNetwork || (err?.status >= 500 && err?.status < 600));
      if (isTransient) {
        for (const rk of finalMissing.slice(i)) outcome.retryableKeys.push(rk);
      } else {
        for (const nk of finalMissing.slice(i)) outcome.notFoundKeys.push(nk);
      }
      break;
    }
  }
  return outcome;
}

function saveConnToStorage() {
  // Security: Store ONLY workerUrl in localStorage (never persist ADMIN_KEY in localStorage)
  try {
    localStorage.setItem(STORAGE_CONN_KEY, JSON.stringify({
      workerUrl: state.workerUrl
    }));
  } catch {}
  // Keep ADMIN_KEY in tab-scoped sessionStorage only (cleared when tab closes)
  try {
    if (state.adminKey) sessionStorage.setItem(SESSION_ADMIN_KEY, state.adminKey);
    else sessionStorage.removeItem(SESSION_ADMIN_KEY);
  } catch {}
}

function loadConnFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_CONN_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      state.workerUrl = normalizeUrl(p.workerUrl || '') || DEFAULT_WORKER_URL;
      // Strip legacy plaintext adminKey from localStorage if migrated from proto.1
      if (p && Object.prototype.hasOwnProperty.call(p, 'adminKey')) {
        localStorage.setItem(STORAGE_CONN_KEY, JSON.stringify({ workerUrl: state.workerUrl }));
      }
    }
  } catch {}
  try {
    state.adminKey = String(sessionStorage.getItem(SESSION_ADMIN_KEY) || '').trim();
  } catch {}
}

function clearAdminSessionKey() {
  state.adminKey = '';
  try { sessionStorage.removeItem(SESSION_ADMIN_KEY); } catch {}
  const inp = $('#inp-admin-key');
  if (inp) inp.value = '';
  updateConnSummary();
}

function updateConnSummary() {
  const el = $('#conn-summary');
  if (!state.workerUrl || !state.adminKey) {
    el.textContent = '未接続（接続設定を入力してください）';
    el.classList.remove('is-ok');
    return;
  }
  const modeLbl = state.kvMode ? `[${state.kvMode}] ` : '';
  const wkLbl = state.workerVersion ? `Worker ${state.workerVersion} · ` : '';
  el.textContent = `✅ ${modeLbl}${wkLbl}${state.manifest.items.length}件 · v${state.manifest.version || '0'}`;
  el.classList.add('is-ok');
}

async function loadManifestFromServer({ silent = false } = {}) {
  try {
    const data = await adminFetch('/catalog/admin/manifest');
    state.manifest = {
      version: data.version || '0',
      updatedAt: data.updatedAt || '',
      aliasesVersion: typeof data.aliasesVersion === 'string' ? data.aliasesVersion.trim() : '',
      items: Array.isArray(data.items) ? data.items : [],
      thumbPacks: data.thumbPacks && typeof data.thumbPacks === 'object' ? data.thumbPacks : {},
      dex: data.dex && typeof data.dex === 'object' ? data.dex : null
    };
    state.aliasesVersion = state.manifest.aliasesVersion;
    state.kvMode = data.kvMode || '';
    updateConnSummary();
    renderCatalogList();
    renderPackSummary();
    renderPackDesyncBanner();
    renderOrphanPackBox();
    renderCityDictSummary();
    pruneAdminThumbCache(state.manifest.items);
    if (state.aliasesVersion && state.cityDict.version !== state.aliasesVersion) {
      loadCityDictFromServer({ silent: true }).catch(() => {});
    }
    if (!silent) showToast(`カタログを読み込みました（${state.manifest.items.length}件）`);
  } catch (err) {
    if (!silent) showToast(`読込エラー: ${err.message}`, 3600);
  }
}

// -------------------- Operation History Logs (localStorage, max 10) --------------------
function loadOpLogs() {
  try {
    const raw = localStorage.getItem(STORAGE_LOGS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    state.logs = Array.isArray(arr) ? arr.slice(0, MAX_OP_LOGS) : [];
  } catch {
    state.logs = [];
  }
}

function saveOpLogs() {
  try {
    localStorage.setItem(STORAGE_LOGS_KEY, JSON.stringify(state.logs.slice(0, MAX_OP_LOGS)));
  } catch {}
}

function formatLogTime(iso) {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}/${dd} ${hh}:${mi}`;
  } catch {
    return '';
  }
}

function recordOpLog({ id = '', action = 'create', target = '', status = 'ok', detail = '' }) {
  const entry = {
    id: id || `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    ts: new Date().toISOString(),
    action,
    target: String(target || '(無題)').slice(0, 80),
    status,
    detail: String(detail || '').slice(0, 220)
  };
  const existingIdx = id ? state.logs.findIndex((x) => x.id === id) : -1;
  if (existingIdx >= 0) {
    state.logs.splice(existingIdx, 1);
  }
  state.logs.unshift(entry);
  if (state.logs.length > MAX_OP_LOGS) {
    state.logs = state.logs.slice(0, MAX_OP_LOGS);
  }
  saveOpLogs();
  renderLogsList();
}

const LOG_ACTION_LABELS = {
  create: '新規登録',
  update: '編集',
  delete: '削除',
  bulk_zip: 'ZIP一括',
  import: '復元・移行',
  pack_rebuild: 'パック構築',
  pack_cleanup: '孤児パック掃除',
  city_dict: '都市辞書更新',
  silhouette: 'シルエット取込'
};

function renderLogsList() {
  const wrap = $('#logs-list-wrap');
  if (!wrap) return;
  if (!state.logs.length) {
    wrap.innerHTML = `<div class="empty-box">まだ操作履歴がありません（登録・編集・削除・ZIP一括を行うと最新10件が記録されます）</div>`;
    return;
  }
  wrap.innerHTML = state.logs.map((lg) => {
    const actLbl = LOG_ACTION_LABELS[lg.action] || lg.action;
    const stCls = lg.status === 'error' ? 'is-err' : lg.status === 'partial' ? 'is-partial' : 'is-ok';
    const stLbl = lg.status === 'error' ? '失敗' : lg.status === 'partial' ? '一部エラー' : '成功';
    const cardCls = lg.status === 'error' ? 'is-err' : lg.status === 'partial' ? 'is-partial' : '';
    return `
      <div class="log-card ${cardCls}">
        <div class="log-head">
          <div class="log-badges">
            <span class="log-action-badge">${escapeHtml(actLbl)}</span>
            <span class="log-status-badge ${stCls}">${escapeHtml(stLbl)}</span>
          </div>
          <span class="log-time mono">${escapeHtml(formatLogTime(lg.ts))}</span>
        </div>
        <div class="log-target">${escapeHtml(lg.target)}</div>
        ${lg.detail ? `<div class="log-detail">${escapeHtml(lg.detail)}</div>` : ''}
      </div>
    `;
  }).join('');
}

// -------------------- Cloudflare KV Quota Panel --------------------
function fmtNum(n) {
  return (Number(n) || 0).toLocaleString('ja-JP');
}

function formatResetCountdown(resetIso) {
  try {
    const diffMs = new Date(resetIso).getTime() - Date.now();
    if (!Number.isFinite(diffMs) || diffMs <= 0) return 'まもなくリセット';
    const totalMin = Math.ceil(diffMs / 60000);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return `あと ${h}時間${m}分（JST 09:00）`;
  } catch {
    return '毎日 JST 09:00';
  }
}

function renderQuotaMetricCard(title, used, limit) {
  const rem = Math.max(0, limit - used);
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 1000) / 10) : 0;
  const cls = pct >= 90 ? 'is-danger' : pct >= 70 ? 'is-warn' : '';
  return `
    <div class="quota-metric ${cls}">
      <div class="quota-metric-top">
        <span class="quota-metric-lbl">${escapeHtml(title)}</span>
        <span class="quota-metric-pct mono">${pct}%</span>
      </div>
      <div class="quota-metric-rem mono">残 ${fmtNum(rem)}</div>
      <div class="quota-bar-track"><div class="quota-bar-fill" style="width:${Math.min(100, pct)}%"></div></div>
      <div class="quota-metric-sub mono">使用 ${fmtNum(used)} / ${fmtNum(limit)}</div>
    </div>
  `;
}

function renderQuotaPanel() {
  const body = $('#quota-body');
  if (!body) return;
  const q = state.quota;
  if (!q) {
    body.innerHTML = `<div class="empty-box">「📊 残量を取得」を押すと、本日（UTC 0:00〜）の KV Write / Read 使用量と無料枠の残りを問い合わせます。</div>`;
    return;
  }
  if (!q.configured) {
    body.innerHTML = `
      <div class="quota-setup-box">
        <strong>⚙️ Cloudflare 残量取得が未設定です</strong>
        <p style="margin:4px 0 0;">Worker の <code>Settings &gt; Variables and Secrets</code> に以下2つを追加して Deploy すると、Write / Read 残量を確認できます（KV消費なし）。</p>
        <ol>
          <li>Variable: <code>CF_ACCOUNT_ID</code>（ダッシュボードのアカウントID）</li>
          <li>Secret: <code>CF_API_TOKEN</code>（権限を <strong>Account Analytics: Read</strong> のみに絞ったトークン）</li>
        </ol>
      </div>
    `;
    return;
  }

  const limits = q.limits || { read: 100000, write: 1000, delete: 1000, list: 1000, storageBytes: 1073741824 };
  const used = q.used || { read: 0, write: 0, delete: 0, list: 0 };
  const stg = q.storage || { keyCount: 0, byteCount: 0 };
  const mbUsed = ((Number(stg.byteCount) || 0) / (1024 * 1024)).toFixed(2);
  const mbLimit = Math.round((limits.storageBytes || 1073741824) / (1024 * 1024));
  const scopeLbl = q.scope === 'namespace' ? '指定KV単体' : 'アカウント全体合算';

  body.innerHTML = `
    <div class="quota-grid">
      ${renderQuotaMetricCard('✍️ Write（書込）', used.write, limits.write)}
      ${renderQuotaMetricCard('📖 Read（読込）', used.read, limits.read)}
    </div>
    <div class="quota-sub-row mono">
      <div class="quota-pill">🗑️ Delete 残 <strong>${fmtNum(Math.max(0, limits.delete - used.delete))}</strong> / ${fmtNum(limits.delete)}</div>
      <div class="quota-pill">📑 List 残 <strong>${fmtNum(Math.max(0, limits.list - used.list))}</strong> / ${fmtNum(limits.list)}</div>
      <div class="quota-pill">💾 容量 <strong>${mbUsed} MB</strong> / ${fmtNum(mbLimit)} MB（${fmtNum(stg.keyCount)} keys）</div>
    </div>
    <p class="quota-meta-note mono">
      集計範囲: ${escapeHtml(scopeLbl)} (${escapeHtml(q.dateUtc || '')} UTC) · 取得: ${escapeHtml(formatLogTime(q.fetchedAt))}<br>
      次回リセット: ${escapeHtml(formatResetCountdown(q.resetAtUtc))}<br>
      ※Cloudflare Analytics の集計反映には数分の遅延が生じる場合があります。
    </p>
  `;
}

async function fetchKvQuota({ silent = false } = {}) {
  if (state.quotaLoading) return;
  const btn = $('#btn-fetch-quota');
  const st = $('#quota-status');
  if (!state.workerUrl || !state.adminKey) {
    if (!silent) showToast('先に Worker へ接続してください');
    return;
  }
  state.quotaLoading = true;
  if (btn) btn.disabled = true;
  if (st) {
    st.className = 'status-msg';
    st.textContent = 'Cloudflare KV の当日使用量を問い合わせ中…';
    st.hidden = false;
  }
  try {
    const res = await adminFetch('/catalog/admin/quota', { timeoutMs: TIMEOUT_DEFAULT_MS });
    state.quota = res;
    renderQuotaPanel();
    if (st) st.hidden = true;
    if (!silent) showToast(res.configured ? 'KV残量を更新しました' : 'CF_ACCOUNT_ID / CF_API_TOKEN が未設定です');
  } catch (err) {
    if (st) {
      st.className = 'status-msg is-err';
      st.textContent = err?.status === 404
        ? '❌ 接続先 Worker が残量API未対応です（worker.js v1.5.5 をデプロイしてください）'
        : `❌ 取得失敗: ${err.message}`;
      st.hidden = false;
    }
    if (!silent) showToast(`残量取得エラー: ${err.message}`, 3600);
  } finally {
    state.quotaLoading = false;
    if (btn) btn.disabled = false;
  }
}

// -------------------- Thumbnail Pack Maintenance --------------------
function renderPackSummary() {
  const el = $('#pack-summary-text');
  if (!el) return;
  const items = state.manifest?.items || [];
  const packs = state.manifest?.thumbPacks && typeof state.manifest.thumbPacks === 'object'
    ? state.manifest.thumbPacks
    : {};
  const packIds = Object.keys(packs);
  let totalThumbs = 0;
  let packedThumbs = 0;
  for (const it of items) {
    if (it?.thumbKey) {
      totalThumbs++;
      if (it.tpId && packs[it.tpId]) packedThumbs++;
    }
    if (it?.shinyThumbKey) {
      totalThumbs++;
      if (it.stpId && packs[it.stpId]) packedThumbs++;
    }
  }
  if (!items.length) {
    el.textContent = '背景・衣装（通常／色違い分離）を36件ごとの固定パックにまとめ、初回ピッカー表示やゲストQRの KV Read を大幅に削減します。';
    return;
  }
  const unpacked = Math.max(0, totalThumbs - packedThumbs);
  const bgCnt = packIds.filter((k) => k.startsWith('bg_')).length;
  const cnCnt = packIds.filter((k) => k.startsWith('cn_')).length;
  const csCnt = packIds.filter((k) => k.startsWith('cs_')).length;
  if (packIds.length === 0) {
    el.textContent = `現在未構築（サムネ ${totalThumbs}件が個別配信）。初回のみ「📦 パック構築 / 再構築」を実行するとパック配信が有効になります。`;
    renderPackUnpackedGuide(0, false);
  } else {
    const warn = unpacked > 0 ? ` · ⚠️未パック ${unpacked}件（再構築推奨）` : ' · ✅ 全件カバー済み';
    el.textContent = `稼働中: ${packIds.length}パック（背景 ${bgCnt} / 衣装通常 ${cnCnt} / 衣装色違い ${csCnt}）· サムネ ${packedThumbs}/${totalThumbs}件${warn}`;
    renderPackUnpackedGuide(unpacked, false);
  }
}

function renderPackUnpackedGuide(unpackedCount, forceShow = false) {
  const box = $('#pack-unpacked-guide');
  if (!box) return;
  if (!forceShow && (!Number.isFinite(Number(unpackedCount)) || Number(unpackedCount) <= 0)) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const countLabel = Number(unpackedCount) > 0 ? `⚠️未パック ${Number(unpackedCount)}件（再構築推奨）` : '⚠️一部パック未同期（再構築推奨）';
  box.innerHTML = `
    <div class="trouble-guide-title">${escapeHtml(countLabel)} の対処案内</div>
    <ul class="trouble-guide-list">
      <li>一括登録で一度に4パック超へまたがる更新が起きた場合や、一時的なエラーで一部のパック更新だけがスキップされた場合は、個別キー配信へ自動フォールバックしつつ警告が表示されます。</li>
      <li>アプリ側の表示には支障ありませんが、都合のよいタイミングで <strong>📦 パック構築 / 再構築</strong> を押すと全件パック化へ戻せます。</li>
    </ul>
  `;
  box.hidden = false;
}

function renderBulkRetryGuide({ hasError = false, hasAmbiguous = false } = {}) {
  const box = $('#bulk-retry-guide');
  if (!box) return;
  if (!hasError && !hasAmbiguous) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const headTitle = hasAmbiguous
    ? '⚠️ タイムアウト・通信エラー時の対処案内（ZIPからやり直さないでください）'
    : '⚠️ 一括登録エラー時の対処案内（ZIPからやり直さないでください）';
  box.innerHTML = `
    <div class="trouble-guide-title">${escapeHtml(headTitle)}</div>
    <ul class="trouble-guide-list">
      <li><strong>ZIPからやり直さない</strong>：サーバー側で書込完了後に応答だけが途切れた場合、ZIPファイルを読み込み直すと新しい操作ID（<code>opId</code>）が発行され重複登録になります。</li>
      <li>エラー時はまず <strong>📋 一覧</strong> の再読み込み（<strong>🔄 更新</strong>）で登録状況を確認するか、<strong>同じ画面のキューからそのまま再送</strong>してください（未編集の再送は重複スキップされ、キュー上で修正して再送した場合は既存アイテムが上書き更新されます）。</li>
    </ul>
  `;
  box.hidden = false;
}

function loadPackDesyncState() {
  try {
    const raw = localStorage.getItem(STORAGE_DESYNC_KEY);
    if (!raw) { state.packDesync = null; return; }
    const p = JSON.parse(raw);
    if (p && typeof p === 'object' && Array.isArray(p.packIds) && p.packIds.length > 0) {
      state.packDesync = p;
    } else {
      state.packDesync = null;
    }
  } catch {
    state.packDesync = null;
  }
}

function savePackDesyncState() {
  try {
    if (state.packDesync) localStorage.setItem(STORAGE_DESYNC_KEY, JSON.stringify(state.packDesync));
    else localStorage.removeItem(STORAGE_DESYNC_KEY);
  } catch {}
}

function recordPackDesync(packIds, detail = '') {
  const cleanIds = Array.from(new Set((Array.isArray(packIds) ? packIds : []).map((x) => String(x || '').trim()).filter(Boolean)));
  if (!cleanIds.length) return;
  const prevIds = Array.isArray(state.packDesync?.packIds) ? state.packDesync.packIds : [];
  state.packDesync = {
    workerUrl: state.workerUrl || '',
    packIds: Array.from(new Set([...prevIds, ...cleanIds])),
    detectedAt: new Date().toISOString(),
    detail: String(detail || '').slice(0, 180)
  };
  savePackDesyncState();
  renderPackDesyncBanner();
}

function clearPackDesyncState() {
  if (!state.packDesync) return;
  state.packDesync = null;
  savePackDesyncState();
  renderPackDesyncBanner();
}

function renderPackDesyncBanner() {
  const banner = $('#pack-desync-banner');
  const txt = $('#pack-desync-text');
  if (!banner || !txt) return;
  const d = state.packDesync;
  const matchesWorker = !d?.workerUrl || !state.workerUrl || d.workerUrl === state.workerUrl;
  if (!d || !Array.isArray(d.packIds) || !d.packIds.length || !matchesWorker) {
    banner.hidden = true;
    return;
  }
  const timeStr = d.detectedAt ? ` (${formatLogTime(d.detectedAt)})` : '';
  txt.textContent = `⚠️ 公開サムネパック不整合を検知${timeStr}：ロールバック失敗により [${d.packIds.join(', ')}] がマニフェストと食い違っている可能性があります。下のボタンからパック再構築を実行して修復してください。`;
  banner.hidden = false;
}

const MUTATION_LABELS = {
  rebuild: 'サムネイルパック構築',
  bulk: 'ZIP一括登録',
  'meta-csv': '文字情報一括差替',
  single_save: '単体保存（登録／更新）',
  single_delete: 'アセット削除',
  bulk_delete_costumes: '衣装一括削除',
  dex_save: 'AI参照図鑑保存',
  silhouette_import: 'シルエット一括登録',
  import: 'バックアップ復元・移行',
  export: 'バックアップ書き出し'
};

let mutationLockSeq = 0;

function getActiveMutationLabel() {
  return state.activeMutation ? (MUTATION_LABELS[state.activeMutation.kind] || '他の処理') : '';
}

function isAnyCatalogMutationInFlight() {
  return Boolean(state.activeMutation);
}

function syncMutationLockUi() {
  const locked = Boolean(state.activeMutation);
  const kind = state.activeMutation?.kind || '';
  state.packRebuilding = kind === 'rebuild';
  state.bulkUploading = kind === 'bulk';

  const alwaysLockBtns = [
    '#btn-rebuild-packs',
    '#btn-ed-submit',
    '#btn-ed-delete',
    '#btn-bulk-delete-costumes',
    '#btn-import-bundle',
    '#btn-export-bundle',
    '#btn-bulk-pick',
    '#btn-clear-admin-key',
    '#btn-desync-repair',
    '#btn-bulk-city-aliases',
    '#btn-scan-orphan-packs',
    '#btn-cleanup-orphan-packs',
    '#btn-city-dict-load',
    '#btn-city-dict-seed-merge',
    '#btn-city-dict-seed-replace',
    '#btn-city-dict-add',
    '#btn-city-dict-replace',
    '#btn-bulk-city-save-now',
    '#btn-meta-csv-open',
    '#btn-meta-csv-preview',
    '#btn-bulk-delete-ids-check',
    '#btn-bulk-delete-ids-run',
    '#btn-sil-pick',
    '#btn-sil-check',
    '#btn-dex-build'
  ];
  for (const sel of alwaysLockBtns) {
    const el = $(sel);
    if (el) el.disabled = locked;
  }
  const bulkBtn = $('#btn-bulk-upload');
  if (bulkBtn) {
    const selectedCount = (state.bulkItems || []).filter((x) => x.selected).length;
    bulkBtn.disabled = locked || selectedCount === 0;
  }
  const silBtn = $('#btn-sil-upload');
  if (silBtn) {
    silBtn.disabled = locked || !(state.silhouette?.queue || []).length;
  }
}

function acquireMutationLock(kind) {
  if (state.activeMutation) {
    showToast(`${getActiveMutationLabel()}の実行中は他の操作を開始できません`, 3400);
    return 0;
  }
  const token = ++mutationLockSeq;
  state.activeMutation = { kind, token };
  syncMutationLockUi();
  return token;
}

function releaseMutationLock(token) {
  if (!state.activeMutation || state.activeMutation.token !== token) return;
  state.activeMutation = null;
  syncMutationLockUi();
}

function loadOrphanPacksState() {
  try {
    const raw = localStorage.getItem(STORAGE_ORPHAN_PACKS_KEY);
    if (!raw) return;
    const p = JSON.parse(raw);
    if (p && Array.isArray(p.keys)) {
      state.orphanPacks = {
        keys: p.keys.filter((k) => typeof k === 'string' && k.trim()),
        errors: Array.isArray(p.errors) ? p.errors.slice(0, 12) : [],
        scannedAt: typeof p.scannedAt === 'string' ? p.scannedAt : '',
        source: typeof p.source === 'string' ? p.source : '',
        listComplete: p.listComplete !== false,
        nextCursor: typeof p.nextCursor === 'string' ? p.nextCursor : '',
        manifestStatus: typeof p.manifestStatus === 'string' ? p.manifestStatus : '',
        manifestVersion: typeof p.manifestVersion === 'string' ? p.manifestVersion : '',
        manifestItemCount: Number(p.manifestItemCount) || 0,
        livePackCount: Number(p.livePackCount) || 0,
        unsafeToDelete: Boolean(p.unsafeToDelete),
        unsafeReasons: Array.isArray(p.unsafeReasons) ? p.unsafeReasons : [],
        packIntegrity: p.packIntegrity && typeof p.packIntegrity === 'object' ? p.packIntegrity : null,
        missingLivePackKeys: Array.isArray(p.missingLivePackKeys) ? p.missingLivePackKeys : [],
        scanToken: typeof p.scanToken === 'string' ? p.scanToken : ''
      };
    }
  } catch {}
}

function saveOrphanPacksState() {
  try {
    if (state.orphanPacks.keys.length > 0 || state.orphanPacks.errors.length > 0) {
      localStorage.setItem(STORAGE_ORPHAN_PACKS_KEY, JSON.stringify(state.orphanPacks));
    } else {
      localStorage.removeItem(STORAGE_ORPHAN_PACKS_KEY);
    }
  } catch {}
}

function recordOrphanPacks(keys, {
  errors = [],
  source = 'cleanup',
  listComplete = true,
  nextCursor = '',
  manifestStatus = '',
  manifestVersion = '',
  manifestItemCount = 0,
  livePackCount = 0,
  unsafeToDelete = false,
  unsafeReasons = [],
  packIntegrity = null,
  missingLivePackKeys = [],
  scanToken = ''
} = {}) {
  const uniqueKeys = Array.from(new Set((Array.isArray(keys) ? keys : []).filter((k) => typeof k === 'string' && k.trim())));
  state.orphanPacks = {
    keys: uniqueKeys,
    errors: Array.isArray(errors) ? errors.slice(0, 12) : [],
    scannedAt: new Date().toISOString(),
    source,
    listComplete,
    nextCursor,
    manifestStatus,
    manifestVersion,
    manifestItemCount: Number(manifestItemCount) || 0,
    livePackCount: Number(livePackCount) || 0,
    unsafeToDelete: Boolean(unsafeToDelete),
    unsafeReasons: Array.isArray(unsafeReasons) ? unsafeReasons : [],
    packIntegrity: packIntegrity && typeof packIntegrity === 'object' ? packIntegrity : null,
    missingLivePackKeys: Array.isArray(missingLivePackKeys) ? missingLivePackKeys : [],
    scanToken: typeof scanToken === 'string' ? scanToken : ''
  };
  saveOrphanPacksState();
  renderOrphanPackBox();
}

function clearOrphanPacksState() {
  state.orphanPacks = {
    keys: [],
    errors: [],
    scannedAt: '',
    source: '',
    listComplete: true,
    nextCursor: '',
    manifestStatus: '',
    manifestVersion: '',
    manifestItemCount: 0,
    livePackCount: 0,
    unsafeToDelete: false,
    unsafeReasons: [],
    packIntegrity: null,
    missingLivePackKeys: [],
    scanToken: ''
  };
  saveOrphanPacksState();
  renderOrphanPackBox();
}

function formatUnsafePackReasons(op) {
  const reasons = Array.isArray(op?.unsafeReasons) ? op.unsafeReasons : [];
  const pi = op?.packIntegrity;
  const parts = [];
  if (reasons.includes('manifest_missing') || op?.manifestStatus === 'missing') parts.push('manifest欠落');
  if (reasons.includes('manifest_empty')) parts.push('カタログ0件');
  if (reasons.includes('zero_live_packs')) parts.push('稼働パック0件');
  if (reasons.includes('thumb_packs_incomplete') || pi?.hasIntegrityError) {
    parts.push(`thumbPacks不整合(不正=${pi?.invalidThumbPackIds?.length || 0}/参照切れ=${pi?.danglingPackIds?.length || 0}/件数差=${pi?.countMismatchPackIds?.length || 0})`);
  }
  if (reasons.includes('partial_pack_coverage') || pi?.hasPartialCoverage) {
    parts.push(`未パック残存 ${pi?.unpackedThumbRefs || '?'}件（先にパック再構築が必要）`);
  }
  if (reasons.includes('live_packs_missing_in_kv') || (op?.missingLivePackKeys?.length || 0) > 0) {
    parts.push(`KV上に稼働パック欠損 ${op?.missingLivePackKeys?.length || '?'}件`);
  }
  return parts.length ? parts.join(' / ') : `manifest=${op?.manifestStatus || 'unknown'}`;
}

function formatDeleteErrors(errArr) {
  if (!Array.isArray(errArr) || !errArr.length) return [];
  return errArr.slice(0, 10).map((e) => {
    if (typeof e === 'string') return e;
    const k = e?.key ? `${e.key}: ` : '';
    return `${k}${String(e?.error || 'delete_failed')}`;
  });
}

function renderOrphanPackBox() {
  const box = $('#pack-orphan-box');
  const sum = $('#pack-orphan-summary');
  const pre = $('#pack-orphan-keys');
  const errEl = $('#pack-orphan-errors');
  const cleanBtn = $('#btn-cleanup-orphan-packs');
  const op = state.orphanPacks || { keys: [], errors: [], scannedAt: '', source: '', listComplete: true };
  const cnt = op.keys.length;
  const curLiveCount = op.source === 'scan'
    ? Number(op.livePackCount) || 0
    : Object.keys(state.manifest?.thumbPacks || {}).length;
  const curItemCount = op.source === 'scan'
    ? Number(op.manifestItemCount) || 0
    : (state.manifest?.items || []).length;
  const pi = op.packIntegrity;
  const isUnsafe = Boolean(op.unsafeToDelete)
    || (op.manifestStatus && op.manifestStatus !== 'ok')
    || curItemCount === 0
    || curLiveCount === 0
    || Boolean(pi?.hasIntegrityError)
    || Boolean(pi?.hasPartialCoverage)
    || (Array.isArray(op.missingLivePackKeys) && op.missingLivePackKeys.length > 0);

  if (cleanBtn) {
    cleanBtn.hidden = cnt === 0;
    cleanBtn.textContent = isUnsafe
      ? '⛔ 削除ロック中（パック構成異常/未パックあり）'
      : (cnt > 0 ? `🧹 未削除パック ${cnt}件を掃除` : '🧹 未削除パックを掃除');
    cleanBtn.disabled = isAnyCatalogMutationInFlight() || isUnsafe;
  }
  if (!box || !sum) return;
  if (cnt === 0 && (!op.errors || op.errors.length === 0)) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const srcNote = op.source === 'scan' ? 'スキャン結果' : '未削除記録';
  const moreNote = op.listComplete === false ? '（さらに続きあり・再スキャン可）' : '';
  const tsNote = op.scannedAt ? ` · ${formatLogTime(op.scannedAt)}` : '';
  const liveNote = `（保護される稼働中パック ${curLiveCount}件 / カタログ ${curItemCount}件）`;
  sum.textContent = isUnsafe
    ? `🚨 危険な状態を検出（${formatUnsafePackReasons(op)} · 稼働中 ${curLiveCount}件 / カタログ ${curItemCount}件）: 稼働中パック誤削除防止のため削除をロックしました`
    : `⚠️ ${srcNote}: 孤児/未削除パック ${cnt}件${liveNote}${moreNote}${tsNote}`;
  if (pre) {
    if (cnt > 0) {
      const sample = op.keys.slice(0, 20);
      const rest = cnt > sample.length ? `\n...他 ${cnt - sample.length}件` : '';
      pre.textContent = sample.join('\n') + rest;
      pre.hidden = false;
    } else {
      pre.hidden = true;
    }
  }
  if (errEl) {
    if (op.errors && op.errors.length > 0) {
      errEl.textContent = `直近の削除エラー:\n${op.errors.slice(0, 5).join('\n')}`;
      errEl.hidden = false;
    } else {
      errEl.hidden = true;
    }
  }
}

async function cleanupPackKeysLoop(keys, { persistRemaining = true, cleanupToken = '', expectedManifestVersion = '' } = {}) {
  const pending = Array.isArray(keys) ? Array.from(new Set(keys.filter(Boolean))) : [];
  const failedKeys = [];
  let deletedCount = 0;
  let errors = [];
  const BATCH_SIZE = 20;
  const maxLoops = Math.min(200, Math.ceil(pending.length / BATCH_SIZE) + 5);
  let guard = 0;
  const expVer = String(expectedManifestVersion || '').trim();
  const tok = String(cleanupToken || '').trim();
  while (pending.length > 0 && guard < maxLoops) {
    guard++;
    const batch = pending.splice(0, BATCH_SIZE);
    try {
      const res = await adminFetch('/catalog/admin/rebuild-thumb-packs', {
        method: 'POST',
        timeoutMs: TIMEOUT_DEFAULT_MS,
        body: {
          step: 'cleanup',
          keys: batch,
          ...(tok ? { cleanupToken: tok } : {}),
          ...(expVer && expVer !== '0' ? { expectedManifestVersion: expVer } : {})
        }
      });
      deletedCount += Number(res?.deletedCount) || 0;
      const stepErrs = formatDeleteErrors(res?.errors);
      if (stepErrs.length) errors = stepErrs;
      const batchRem = Array.isArray(res?.remainingKeys) ? res.remainingKeys : [];
      if (batchRem.length > 0) {
        failedKeys.push(...batchRem);
      }
    } catch (err) {
      errors = [String(err?.message || 'cleanup_request_failed')];
      failedKeys.push(...batch, ...pending);
      pending.length = 0;
      break;
    }
  }
  const rem = Array.from(new Set([...failedKeys, ...pending]));
  if (persistRemaining) {
    if (rem.length > 0) {
      recordOrphanPacks(rem, { errors, source: 'cleanup' });
    } else if (state.orphanPacks.keys.length > 0 && keys.length >= state.orphanPacks.keys.length) {
      clearOrphanPacksState();
    }
  }
  return { remainingKeys: rem, deletedCount, errors };
}

async function cleanupAssetKeysLoop(keys, { expectedManifestVersion = '' } = {}) {
  const pending = Array.isArray(keys) ? Array.from(new Set(keys.filter(Boolean))) : [];
  const failedKeys = [];
  let errors = [];
  const BATCH_SIZE = 25;
  const maxLoops = Math.min(200, Math.ceil(pending.length / BATCH_SIZE) + 5);
  let guard = 0;
  const expVer = String(expectedManifestVersion || state.manifest?.version || '').trim();
  while (pending.length > 0 && guard < maxLoops) {
    guard++;
    const batch = pending.splice(0, BATCH_SIZE);
    try {
      const res = await adminFetch('/catalog/admin/cleanup-assets', {
        method: 'POST',
        timeoutMs: TIMEOUT_DEFAULT_MS,
        body: {
          keys: batch,
          ...(expVer && expVer !== '0' ? { expectedManifestVersion: expVer } : {})
        }
      });
      const stepErrs = formatDeleteErrors(res?.errors);
      if (stepErrs.length) errors = stepErrs;
      const batchRem = Array.isArray(res?.remainingKeys) ? res.remainingKeys : [];
      if (batchRem.length > 0) {
        failedKeys.push(...batchRem);
      }
    } catch (err) {
      errors = [String(err?.message || 'cleanup_assets_failed')];
      failedKeys.push(...batch, ...pending);
      pending.length = 0;
      break;
    }
  }
  const rem = Array.from(new Set([...failedKeys, ...pending]));
  return { remainingKeys: rem, errors };
}

async function scanOrphanPacks() {
  if (!state.workerUrl || !state.adminKey) {
    showToast('先に Worker へ接続してください');
    return;
  }
  const st = $('#pack-rebuild-status');
  if (st) {
    st.className = 'status-msg';
    st.textContent = 'KV 上の孤児パック（cat_tp_*）をスキャン中…';
    st.hidden = false;
  }
  const lockToken = acquireMutationLock('orphan_scan');
  if (!lockToken) return;
  try {
    const found = new Set();
    let totalScanned = 0;
    let liveCount = 0;
    let itemCount = 0;
    let manifestStatus = 'ok';
    let manifestVersion = '';
    let unsafeToDelete = false;
    let unsafeReasons = [];
    let packIntegrity = null;
    let missingLivePackKeys = [];
    let scanToken = '';
    let unknownCount = 0;
    let cursor = '';
    let listComplete = false;
    for (let page = 0; page < 5; page++) {
      const res = await adminFetch('/catalog/admin/cleanup-orphan-packs', {
        method: 'POST',
        timeoutMs: TIMEOUT_DEFAULT_MS,
        body: { dryRun: true, maxListPages: 5, ...(cursor ? { cursor } : {}) }
      });
      liveCount = Number(res.livePackCount) || 0;
      itemCount = Number(res.manifestItemCount) || (state.manifest?.items?.length || 0);
      manifestStatus = String(res.manifestStatus || 'ok');
      manifestVersion = String(res.manifestVersion || state.manifest?.version || '');
      if (res.packIntegrity && typeof res.packIntegrity === 'object') packIntegrity = res.packIntegrity;
      if (Array.isArray(res.unsafeReasons)) unsafeReasons = res.unsafeReasons;
      if (Array.isArray(res.missingLivePackKeys) && res.missingLivePackKeys.length) {
        missingLivePackKeys = res.missingLivePackKeys;
      }
      if (typeof res.scanToken === 'string' && res.scanToken) {
        scanToken = res.scanToken;
      }
      unsafeToDelete = Boolean(res.unsafeToDelete)
        || manifestStatus !== 'ok'
        || itemCount === 0
        || liveCount === 0
        || Boolean(packIntegrity?.hasIntegrityError)
        || Boolean(packIntegrity?.hasPartialCoverage)
        || missingLivePackKeys.length > 0;
      totalScanned += Number(res.scannedCount) || 0;
      unknownCount += Number(res.unknownPrefixCount) || 0;
      (Array.isArray(res.orphanKeys) ? res.orphanKeys : []).forEach((k) => found.add(k));
      if (res.listComplete || !res.nextCursor) {
        listComplete = true;
        cursor = '';
        break;
      }
      cursor = String(res.nextCursor);
    }
    const orphanList = Array.from(found).sort();
    if (orphanList.length > 0) {
      recordOrphanPacks(orphanList, {
        errors: [],
        source: 'scan',
        listComplete,
        nextCursor: cursor,
        manifestStatus,
        manifestVersion,
        manifestItemCount: itemCount,
        livePackCount: liveCount,
        unsafeToDelete,
        unsafeReasons,
        packIntegrity,
        missingLivePackKeys,
        scanToken
      });
      if (st) {
        st.className = 'status-msg is-err';
        st.textContent = unsafeToDelete
          ? `🚨 異常検出（${formatUnsafePackReasons(state.orphanPacks)} / 稼働中 ${liveCount}件 / カタログ ${itemCount}件）: 稼働中パック保護のため削除をロックしました`
          : `🔍 スキャン完了: 稼働中 ${liveCount}件（保護対象） / カタログ ${itemCount}件 / 走査 ${totalScanned}件 → 孤児パック ${orphanList.length}件${unknownCount ? `（対象外形式 ${unknownCount}件）` : ''}`;
      }
      showToast(unsafeToDelete ? 'パック整合性異常または未パック残存のため削除をロックしました' : `孤児パック ${orphanList.length}件を検出（稼働中 ${liveCount}件保護）`);
    } else {
      clearOrphanPacksState();
      if (st) {
        st.className = unsafeToDelete ? 'status-msg is-err' : 'status-msg is-ok';
        st.textContent = unsafeToDelete
          ? `⚠️ 孤児パック 0件（但しパック状態に警告あり: ${formatUnsafePackReasons({ manifestStatus, unsafeReasons, packIntegrity, missingLivePackKeys })}）`
          : `✅ 孤児パックは見つかりませんでした（稼働中 ${liveCount}件 / カタログ ${itemCount}件 / 走査 ${totalScanned}件）`;
      }
      showToast('孤児パックはありませんでした');
    }
  } catch (err) {
    const msg = err?.status === 404
      ? '接続先 Worker が未対応です（worker.js v1.5.5 をデプロイしてください）'
      : err.message;
    if (st) {
      st.className = 'status-msg is-err';
      st.textContent = `❌ スキャン失敗: ${msg}`;
    }
    showToast(`スキャン失敗: ${msg}`, 4000);
  } finally {
    releaseMutationLock(lockToken);
    renderOrphanPackBox();
  }
}

async function runOrphanPackCleanup() {
  if (!state.workerUrl || !state.adminKey) {
    showToast('先に Worker へ接続してください');
    return;
  }
  const op = state.orphanPacks || {};
  const targetKeys = [...(op.keys || [])];
  if (!targetKeys.length) {
    showToast('先に「🔍 孤児パックをスキャン」を実行してください');
    return;
  }
  const expLiveCount = op.source === 'scan'
    ? Number(op.livePackCount) || 0
    : Object.keys(state.manifest?.thumbPacks || {}).length;
  const expItemCount = op.source === 'scan'
    ? Number(op.manifestItemCount) || 0
    : (state.manifest?.items || []).length;
  const expVer = String(op.manifestVersion || state.manifest?.version || '').trim();
  const hasIntegrityBlock = Boolean(op.packIntegrity?.hasIntegrityError)
    || Boolean(op.packIntegrity?.hasPartialCoverage)
    || (Array.isArray(op.missingLivePackKeys) && op.missingLivePackKeys.length > 0);
  if (op.unsafeToDelete || hasIntegrityBlock || (op.manifestStatus && op.manifestStatus !== 'ok') || expLiveCount === 0 || expItemCount === 0) {
    showToast(`稼働中パック保護のため削除できません（${formatUnsafePackReasons(op)}）。先にパック再構築・再スキャンを実行してください。`, 4800);
    return;
  }
  const ORPHAN_DELETE_BATCH = 20;
  const totalBatches = Math.ceil(targetKeys.length / ORPHAN_DELETE_BATCH);
  if (!confirm(`未参照の孤児パック ${targetKeys.length}件（${ORPHAN_DELETE_BATCH}件ずつ ${totalBatches}回に分割送信）を KV から削除しますか？\n\n・保護される稼働中パック数: ${expLiveCount}件\n・カタログ登録数: ${expItemCount}件（v${expVer || '?'}）\n※稼働中パック数が想定通りか確認のうえ実行してください。`)) return;
  const st = $('#pack-rebuild-status');
  if (st) {
    st.className = 'status-msg';
    st.textContent = `孤児パックを削除中… (0/${targetKeys.length}件)`;
    st.hidden = false;
  }
  const lockToken = acquireMutationLock('orphan_cleanup');
  if (!lockToken) return;
  const pending = [...targetKeys];
  const failedKeys = [];
  let totalDeleted = 0;
  let lastErrors = [];
  try {
    const maxLoops = Math.min(200, totalBatches + 5);
    let guard = 0;
    while (pending.length > 0 && guard < maxLoops) {
      guard++;
      const batch = pending.splice(0, ORPHAN_DELETE_BATCH);
      if (st) {
        st.textContent = `孤児パックを削除中… (済 ${totalDeleted}件 / 残り ${batch.length + pending.length}件 · バッチ ${guard}/${totalBatches})`;
      }
      let res;
      try {
        res = await adminFetch('/catalog/admin/cleanup-orphan-packs', {
          method: 'POST',
          timeoutMs: TIMEOUT_DEFAULT_MS,
          body: {
            dryRun: false,
            keys: batch,
            maxDeletes: ORPHAN_DELETE_BATCH,
            expectedManifestVersion: expVer || undefined,
            expectedLivePackCount: expLiveCount,
            ...(op.scanToken ? { scanToken: op.scanToken } : {})
          }
        });
      } catch (batchErr) {
        failedKeys.push(...batch, ...pending);
        pending.length = 0;
        throw batchErr;
      }
      totalDeleted += Number(res?.deletedCount) || 0;
      const stepErrs = formatDeleteErrors(res?.errors);
      if (stepErrs.length) lastErrors = stepErrs;
      const batchRem = Array.isArray(res?.remainingKeys) ? res.remainingKeys : [];
      if (batchRem.length > 0) {
        failedKeys.push(...batchRem);
        if (Number(res?.deletedCount) === 0 && batchRem.length >= batch.length) {
          // Stop early if KV delete quota / error rejects the entire batch
          failedKeys.push(...pending);
          pending.length = 0;
          break;
        }
      }
    }
    const rem = Array.from(new Set([...failedKeys, ...pending]));
    if (rem.length === 0) {
      clearOrphanPacksState();
      const okMsg = `孤児パック ${totalDeleted}件 を削除完了`;
      if (st) {
        st.className = 'status-msg is-ok';
        st.textContent = `✅ ${okMsg}`;
      }
      recordOpLog({ action: 'pack_cleanup', target: `孤児パック (${totalDeleted}件)`, status: 'ok', detail: okMsg });
      showToast(okMsg);
    } else {
      recordOrphanPacks(rem, {
        errors: lastErrors,
        source: 'cleanup',
        manifestStatus: op.manifestStatus || 'ok',
        manifestVersion: expVer,
        manifestItemCount: expItemCount,
        livePackCount: expLiveCount,
        packIntegrity: op.packIntegrity || null
      });
      const errNote = lastErrors.length ? ` / ${lastErrors[0]}` : '';
      const partMsg = `削除 ${totalDeleted}件 · 未削除 ${rem.length}件${errNote}`;
      if (st) {
        st.className = 'status-msg is-err';
        st.textContent = `⚠️ ${partMsg}`;
      }
      recordOpLog({ action: 'pack_cleanup', target: `孤児パック掃除`, status: 'partial', detail: partMsg });
      showToast(`一部未削除: 削除 ${totalDeleted}件 / 残り ${rem.length}件`, 4200);
    }
  } catch (err) {
    const errCode = String(err?.data?.code || '');
    const msg = err?.status === 404
      ? '接続先 Worker が未対応です（worker.js v1.5.5 をデプロイしてください）'
      : err?.status === 409
        ? `安全停止（${errCode || '409'}）: ${err.message} — カタログ状態を確認し「🔍 孤児パックをスキャン」を再実行してください`
        : err.message;
    const remOnErr = Array.from(new Set([...failedKeys, ...pending]));
    const errMissingLive = Array.isArray(err?.data?.missingLivePackKeys) ? err.data.missingLivePackKeys : (op.missingLivePackKeys || []);
    const errReasons = errCode === 'missing_live_packs' ? ['live_packs_missing_in_kv'] : (op.unsafeReasons || []);
    recordOrphanPacks(remOnErr.length ? remOnErr : targetKeys, {
      errors: [msg],
      source: 'cleanup',
      manifestStatus: op.manifestStatus || '',
      manifestVersion: expVer,
      manifestItemCount: expItemCount,
      livePackCount: expLiveCount,
      unsafeToDelete: err?.status === 409,
      unsafeReasons: errReasons,
      packIntegrity: err?.data?.packIntegrity || op.packIntegrity || null,
      missingLivePackKeys: errMissingLive
    });
    if (st) {
      st.className = 'status-msg is-err';
      st.textContent = `❌ 孤児パック削除エラー: ${msg}`;
    }
    recordOpLog({ action: 'pack_cleanup', target: '孤児パック掃除', status: 'error', detail: msg });
    showToast(`掃除エラー: ${msg}`, 4200);
  } finally {
    releaseMutationLock(lockToken);
    renderOrphanPackBox();
  }
}

// -------------------- KV 1-Key City Aliases Dictionary --------------------
const BUILTIN_CITY_BY_KEY = new Map(
  BUILTIN_CITY_TUPLES
    .map((r) => [String(r[0] || '').trim().toLowerCase(), r])
    .filter(([k]) => Boolean(k))
);

function analyzeKvCityDictCoverage(entries) {
  const kvByKey = new Map();
  for (const r of (Array.isArray(entries) ? entries : [])) {
    if (!Array.isArray(r) || !r.length) continue;
    const k = String(r[0] || '').trim().toLowerCase();
    if (k && !kvByKey.has(k)) kvByKey.set(k, r);
  }
  let missingBuiltinCount = 0;
  let incompleteBuiltinCount = 0;
  for (const [k, btRow] of BUILTIN_CITY_BY_KEY.entries()) {
    const kvRow = kvByKey.get(k);
    if (!kvRow) {
      missingBuiltinCount++;
      continue;
    }
    const kvTermSet = new Set(kvRow.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean));
    const reqTerms = new Set(btRow.slice(0, 6).map((x) => String(x || '').trim().toLowerCase()).filter(Boolean));
    let missingAnyLang = false;
    for (const rt of reqTerms) {
      if (!kvTermSet.has(rt)) {
        missingAnyLang = true;
        break;
      }
    }
    if (missingAnyLang || kvRow.length < Math.min(6, btRow.length)) {
      incompleteBuiltinCount++;
    }
  }
  let customOnlyCount = 0;
  let incompleteCustomCount = 0;
  for (const [k, kvRow] of kvByKey.entries()) {
    if (!BUILTIN_CITY_BY_KEY.has(k)) {
      customOnlyCount++;
      const nonEmptySlots = kvRow.slice(0, 6).filter((x) => String(x || '').trim().length > 0).length;
      if (nonEmptySlots < 6) incompleteCustomCount++;
    }
  }
  const incompleteLangCount = incompleteBuiltinCount + incompleteCustomCount;
  const isPartial = missingBuiltinCount > 0 || incompleteBuiltinCount > 0;
  return {
    kvCount: kvByKey.size,
    missingBuiltinCount,
    incompleteBuiltinCount,
    incompleteCustomCount,
    incompleteLangCount,
    customOnlyCount,
    isPartial
  };
}

function renderCityDictSummary() {
  const el = $('#city-dict-summary');
  if (!el) return;
  const src = getCityAliasesSource();
  const activeCnt = getActiveCityAliasCount();
  const srcLabel = src === 'kv' ? 'KV辞書' : src === 'kv+builtin' ? `KV+内蔵補完 (${activeCnt}件)` : `内蔵${activeCnt}件`;
  const kvVer = state.cityDict?.version || state.aliasesVersion || '';
  if (state.cityDict?.loaded) {
    if (state.cityDict.status === 'corrupt') {
      el.innerHTML = `🚨 <strong>KV辞書JSONが破損しています</strong>（${escapeHtml(state.cityDict.parseError || 'corrupt')}）。下の「♻️ 内蔵${CITY_ALIAS_COUNT}件で完全置換」を実行してクリーン復旧してください。`;
      return;
    }
    const kb = (state.cityDict.byteLength / 1024).toFixed(1);
    const entries = Array.isArray(state.cityDict.entries) ? state.cityDict.entries : [];
    const kvCnt = entries.length;
    const upd = state.cityDict.updatedAt ? ` · ${formatLogTime(state.cityDict.updatedAt)}` : '';
    if (kvCnt === 0) {
      el.innerHTML = `KV辞書は未登録です（0件）。下の「🚀 内蔵${CITY_ALIAS_COUNT}件をマージ反映」または「♻️ 内蔵${CITY_ALIAS_COUNT}件で完全置換」で単一キー <code>cat_city_aliases_v1</code> へ保存できます。`;
    } else {
      const cov = analyzeKvCityDictCoverage(entries);
      const customNote = cov.customOnlyCount > 0 ? ` · 内蔵外 ${cov.customOnlyCount}件` : '';
      const langWarnParts = [];
      if (cov.missingBuiltinCount > 0) langWarnParts.push(`内蔵未登録 ${cov.missingBuiltinCount}件`);
      if (cov.incompleteBuiltinCount > 0) langWarnParts.push(`公式言語列欠け ${cov.incompleteBuiltinCount}件`);
      if (cov.incompleteCustomCount > 0) langWarnParts.push(`独自行6言語未満 ${cov.incompleteCustomCount}件`);
      if (langWarnParts.length > 0) {
        el.innerHTML = `⚠️ <strong>不完全/部分KV辞書を検出</strong>: 現在 <strong>${kvCnt}件</strong>（${langWarnParts.join(' / ')}${customNote} · ${kb} KB · v${escapeHtml(kvVer || '0')}${escapeHtml(upd)}） · 有効辞書: ${escapeHtml(srcLabel)}。「🚀 マージ反映」または「♻️ 内蔵${CITY_ALIAS_COUNT}件で完全置換」で補完できます。`;
      } else {
        el.innerHTML = `KV辞書: <strong>${kvCnt}件</strong>（内蔵${CITY_ALIAS_COUNT}件・全言語列充足済${customNote} · ${kb} KB · v${escapeHtml(kvVer || '0')}${escapeHtml(upd)}） · 参照中: ${escapeHtml(srcLabel)}`;
      }
    }
  } else if (kvVer) {
    el.innerHTML = `KV辞書バージョン検出: <code>v${escapeHtml(kvVer)}</code>（「📥 KVから読込」で件数・言語列充足を確認できます）`;
  } else {
    el.innerHTML = `現在、内蔵辞書（<strong>${CITY_ALIAS_COUNT}件</strong>）を使用中。単一KVキー <code>cat_city_aliases_v1</code> へ保存すると PokéTrade 本体検索にも即時反映されます（平常時の追加 KV Read 0 回）。`;
  }
}

async function loadCityDictFromServer({ silent = false } = {}) {
  if (!state.workerUrl || !state.adminKey) {
    if (!silent) showToast('先に Worker へ接続してください');
    return false;
  }
  const st = $('#city-dict-status');
  try {
    const res = await adminFetch('/catalog/admin/city-aliases', { method: 'GET', timeoutMs: TIMEOUT_DEFAULT_MS });
    const entries = Array.isArray(res?.entries) ? res.entries : [];
    state.cityDict = {
      version: String(res?.version || '0'),
      updatedAt: String(res?.updatedAt || ''),
      status: String(res?.status || (entries.length ? 'ok' : 'missing')),
      parseError: String(res?.parseError || ''),
      entries,
      byteLength: Number(res?.byteLength) || 0,
      loaded: true
    };
    if (entries.length > 0) {
      const cov = analyzeKvCityDictCoverage(entries);
      // Never downgrade admin active dictionary to a partial KV dict; merge with built-in 540 automatically
      setLiveCityTuples(entries, { source: 'kv', mergeWithBuiltin: cov.isPartial });
    } else {
      setLiveCityTuples(null);
    }
    const rawBox = $('#inp-city-dict-raw');
    if (rawBox && entries.length > 0) {
      rawBox.value = JSON.stringify(entries, null, 2);
    }
    renderCityDictSummary();
    if (state.bulkCityAliasRawRows.length > 0) {
      refreshBulkCityAliasClassification();
    }
    if (!silent) {
      if (st) {
        st.className = 'status-msg is-ok';
        st.textContent = entries.length > 0
          ? `✅ KV辞書を読込完了: ${entries.length}件（${(state.cityDict.byteLength / 1024).toFixed(1)} KB · v${state.cityDict.version}）`
          : 'ℹ️ KV辞書は未登録（0件）です。内蔵540件をマージ反映できます。';
        st.hidden = false;
      }
      showToast(entries.length > 0 ? `KV都市辞書 ${entries.length}件を読込ました` : 'KV都市辞書はまだ未登録です');
    }
    return true;
  } catch (err) {
    if (!silent) {
      const msg = err?.status === 404
        ? '接続先 Worker が未対応です（worker.js v1.5.5 をデプロイしてください）'
        : err.message;
      if (st) {
        st.className = 'status-msg is-err';
        st.textContent = `❌ 読込エラー: ${msg}`;
        st.hidden = false;
      }
      showToast(`都市辞書読込エラー: ${msg}`, 4000);
    }
    return false;
  }
}

async function postCityAliasesWithAutoRetry({ mode, entries, onRetryNote = null }) {
  const sendReq = async (reqMode, reqEntries) => adminFetch('/catalog/admin/city-aliases', {
    method: 'POST',
    timeoutMs: TIMEOUT_UPSERT_BATCH_MS,
    body: {
      mode: reqMode,
      ...(reqMode === 'sync_manifest' ? {} : { entries: reqEntries }),
      expectedManifestVersion: String(state.manifest?.version || '').trim() || undefined
    }
  });
  try {
    const res = await sendReq(mode, entries);
    return { ...res, autoRetried: false, syncOnlyRetry: false };
  } catch (err) {
    const code = String(err?.data?.code || '');
    const dictAlreadySaved = err?.data?.dictionarySaved === true && err?.data?.aliasesVersionSynced === false;
    const isRetryableConflict =
      (err?.status === 409 && (code === 'manifest_concurrent_update' || code === 'manifest_conflict')) ||
      dictAlreadySaved;
    if (!isRetryableConflict) throw err;

    if (typeof onRetryNote === 'function') {
      onRetryNote(dictAlreadySaved
        ? '辞書は保存済み — 最新マニフェストを再読込して aliasesVersion 同期のみ自動再試行中…'
        : '並行更新（409）を検知 — 最新マニフェストを再読込して自動再試行中…');
    }
    await loadManifestFromServer({ silent: true });
    if (!state.manifest?.items || state.manifest.items.length === 0) {
      throw err;
    }
    const retryMode = dictAlreadySaved ? 'sync_manifest' : mode;
    const retryRes = await sendReq(retryMode, entries);
    return { ...retryRes, autoRetried: true, syncOnlyRetry: dictAlreadySaved };
  }
}

async function saveCityDictToServer(entries, mode, actionLabel) {
  if (!state.workerUrl || !state.adminKey) {
    showToast('先に Worker へ接続してください');
    return false;
  }
  const validEntries = sanitizeCityAliasEntriesClient(entries);
  if (!validEntries.length) {
    showToast('有効な都市辞書エントリがありません（1行につき異なる2語以上必要）');
    return false;
  }
  const st = $('#city-dict-status');
  if (!state.manifest?.items || state.manifest.items.length === 0) {
    const msg = 'カタログ（manifest）が未読込または0件のため保存を中止しました。先にカタログを読み込んでください。';
    if (st) {
      st.className = 'status-msg is-err';
      st.textContent = `❌ ${msg}`;
      st.hidden = false;
    }
    showToast(msg, 4200);
    return false;
  }
  const lockToken = acquireMutationLock('city_dict');
  if (!lockToken) return false;
  if (st) {
    st.className = 'status-msg';
    st.textContent = `${actionLabel}中…（KV書込 2回: 辞書本体 + manifest.aliasesVersion）`;
    st.hidden = false;
  }
  try {
    const res = await postCityAliasesWithAutoRetry({
      mode,
      entries: validEntries,
      onRetryNote: (note) => { if (st) st.textContent = note; }
    });
    state.aliasesVersion = String(res?.version || '');
    state.manifest.aliasesVersion = state.aliasesVersion;
    if (res?.manifestVersion) state.manifest.version = String(res.manifestVersion);
    updateConnSummary();
    await loadCityDictFromServer({ silent: true });
    const kb = ((Number(res?.byteLength) || 0) / 1024).toFixed(1);
    const retryTag = res.autoRetried ? (res.syncOnlyRetry ? ' · 同期再試行済' : ' · 競合自動再試行済') : '';
    const okMsg = `${actionLabel}完了: ${res.entryCount}件（${kb} KB · v${res.version}${retryTag}）`;
    if (st) {
      st.className = 'status-msg is-ok';
      st.textContent = `✅ ${okMsg}`;
    }
    recordOpLog({ action: 'city_dict', target: `都市名辞書 (${mode})`, status: 'ok', detail: okMsg });
    showToast(okMsg, 3600);
    return true;
  } catch (err) {
    const msg = err?.status === 404
      ? '接続先 Worker が未対応です（worker.js v1.5.5 をデプロイしてください）'
      : err.message;
    if (st) {
      st.className = 'status-msg is-err';
      st.textContent = `❌ 保存エラー: ${msg}`;
    }
    recordOpLog({ action: 'city_dict', target: `都市名辞書 (${mode})`, status: 'error', detail: msg });
    showToast(`都市辞書保存エラー: ${msg}`, 4200);
    return false;
  } finally {
    releaseMutationLock(lockToken);
    renderCityDictSummary();
  }
}

function exportCityDictJson() {
  const entries = (state.cityDict?.loaded && Array.isArray(state.cityDict.entries) && state.cityDict.entries.length > 0)
    ? state.cityDict.entries
    : BUILTIN_CITY_TUPLES;
  const payload = {
    schema: 1,
    source: state.cityDict?.loaded ? 'kv' : 'builtin',
    version: state.cityDict?.version || 'builtin-v1.5.12',
    count: entries.length,
    exportedAt: new Date().toISOString(),
    entries
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `city-aliases-${payload.source}-${entries.length}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  showToast(`JSON書き出し完了（${entries.length}件）`);
}

async function handleMutationCleanupReports(payload) {
  const notes = [];
  if (!payload || typeof payload !== 'object') return { notes, summary: '', hasWarnings: false };
  if (payload.packDesyncDetected) {
    const dIds = Array.isArray(payload.desyncedPackIds) && payload.desyncedPackIds.length
      ? payload.desyncedPackIds
      : ['unknown_pack'];
    recordPackDesync(dIds, payload.error || '');
    notes.push(`🚨公開パック不整合検知 [${dIds.join(', ')}]（要パック再構築）`);
  } else if (payload.packDesyncAutoDetached) {
    const detIds = Array.isArray(payload.detachedPackIds) ? payload.detachedPackIds : [];
    notes.push(`⚠️不整合パック [${detIds.join(', ')}] を自動切り離し（個別配信へ退避済・再構築推奨）`);
    await loadManifestFromServer({ silent: true });
  }
  if (Array.isArray(payload.rollbackErrors) && payload.rollbackErrors.length > 0) {
    notes.push(`⚠️ロールバック失敗 ${payload.rollbackErrors.length}件 (${payload.rollbackErrors[0]})`);
  }
  const packKeys = [
    ...(Array.isArray(payload.remainingOrphanPackKeys) ? payload.remainingOrphanPackKeys : []),
    ...(Array.isArray(payload.remainingOrphanKeys) ? payload.remainingOrphanKeys : [])
  ];
  if (packKeys.length > 0) {
    const packClean = await cleanupPackKeysLoop(packKeys);
    if (packClean.remainingKeys.length > 0) {
      const eTxt = packClean.errors.length ? ` (${packClean.errors[0]})` : '';
      notes.push(`⚠️孤児パック未削除 ${packClean.remainingKeys.length}件${eTxt}`);
    }
  }
  const assetKeys = [
    ...(Array.isArray(payload.remainingOrphanAssetKeys) ? payload.remainingOrphanAssetKeys : []),
    ...(Array.isArray(payload.remainingOldAssetKeys) ? payload.remainingOldAssetKeys : [])
  ];
  if (assetKeys.length > 0) {
    const assetClean = await cleanupAssetKeysLoop(assetKeys);
    if (assetClean.remainingKeys.length > 0) {
      const eTxt = assetClean.errors.length ? ` (${assetClean.errors[0]})` : '';
      notes.push(`⚠️孤児アセット未削除 ${assetClean.remainingKeys.length}件${eTxt}`);
    }
  }
  return {
    notes,
    summary: notes.length ? ` · ${notes.join(' / ')}` : '',
    hasWarnings: notes.length > 0
  };
}

async function runThumbPackRebuild() {
  if (!state.workerUrl || !state.adminKey) {
    showToast('先に Worker へ接続してください');
    return;
  }
  const lockToken = acquireMutationLock('rebuild');
  if (!lockToken) return;
  const st = $('#pack-rebuild-status');
  if (st) {
    st.className = 'status-msg';
    st.textContent = 'パック構成を計画中…（構築中は他の編集・一括・移行操作をロックします）';
    st.hidden = false;
  }
  const builtNewKeys = [];
  let committed = false;
  try {
    const plan = await adminFetch('/catalog/admin/rebuild-thumb-packs', {
      method: 'POST',
      timeoutMs: TIMEOUT_DEFAULT_MS,
      body: { step: 'plan' }
    });
    const baseManifestVersion = String(plan.baseManifestVersion || '').trim();
    const plannedPacks = Array.isArray(plan.packs) ? plan.packs : [];
    const builtThumbPacks = {};
    const builtReceipts = {};
    let totalPacked = 0;

    for (let i = 0; i < plannedPacks.length; i++) {
      const p = plannedPacks[i];
      if (st) {
        st.textContent = `パック構築中… (${i + 1}/${plannedPacks.length}: ${p.packId} · ${p.keys.length}件)`;
      }
      const bRes = await adminFetch('/catalog/admin/rebuild-thumb-packs', {
        method: 'POST',
        timeoutMs: TIMEOUT_UPSERT_BATCH_MS,
        body: {
          step: 'build',
          packId: p.packId,
          key: p.key,
          nextVer: p.nextVer,
          baseManifestVersion,
          keys: p.keys
        }
      });
      if (bRes.packedCount > 0) {
        builtNewKeys.push(bRes.key);
        builtThumbPacks[p.packId] = {
          key: bRes.key,
          v: bRes.v,
          count: bRes.packedCount
        };
        if (typeof bRes.buildReceipt === 'string' && bRes.buildReceipt) {
          builtReceipts[p.packId] = bRes.buildReceipt;
        }
      }
      if (Number(bRes.missingCount) > 0) {
        const missList = Array.isArray(bRes.missingKeys) ? bRes.missingKeys.slice(0, 3).join(', ') : '';
        throw new Error(`パック ${p.packId} で KV 上のアセット欠損 ${bRes.missingCount}件 を検出したため安全に中断しました${missList ? ` (${missList})` : ''}`);
      }
      totalPacked += Number(bRes.packedCount) || 0;
      if (i + 1 < plannedPacks.length) await sleepMs(350);
    }

    if (st) st.textContent = 'マニフェストへ安全切替中…';
    const cRes = await adminFetch('/catalog/admin/rebuild-thumb-packs', {
      method: 'POST',
      timeoutMs: TIMEOUT_DEFAULT_MS,
      body: {
        step: 'commit',
        baseManifestVersion,
        assignments: plan.assignments || {},
        thumbPacks: builtThumbPacks,
        buildReceipts: builtReceipts,
        staleKeys: plan.staleKeys || []
      }
    });
    committed = true;
    clearPackDesyncState();

    let uncleanedOldPacks = [];
    let cleanErrors = formatDeleteErrors(cRes.errors);
    if (Array.isArray(cRes.remainingStaleKeys) && cRes.remainingStaleKeys.length > 0) {
      if (st) st.textContent = `旧パック掃除中… (${cRes.remainingStaleKeys.length}件)`;
      const packClean = await cleanupPackKeysLoop(cRes.remainingStaleKeys);
      uncleanedOldPacks = packClean.remainingKeys;
      if (packClean.errors.length) cleanErrors = packClean.errors;
    }

    await loadManifestFromServer({ silent: true });
    const errSuffix = uncleanedOldPacks.length > 0 && cleanErrors.length ? ` (${cleanErrors[0]})` : '';
    const staleWarn = uncleanedOldPacks.length > 0 ? ` · ⚠️旧パック未削除 ${uncleanedOldPacks.length}件${errSuffix}` : '';
    const summaryMsg = `${cRes.packCount}パック構築完了（サムネ ${totalPacked}件 · KV書込 ${plannedPacks.length + 1}回）${staleWarn}`;
    if (st) {
      st.className = uncleanedOldPacks.length > 0 ? 'status-msg is-err' : 'status-msg is-ok';
      st.textContent = `${uncleanedOldPacks.length > 0 ? '⚠️' : '✅'} ${summaryMsg}`;
    }
    recordOpLog({
      action: 'pack_rebuild',
      target: `サムネパック (${cRes.packCount}パック)`,
      status: uncleanedOldPacks.length > 0 ? 'partial' : 'ok',
      detail: summaryMsg
    });
    showToast('サムネイルパックを構築しました！');
  } catch (err) {
    let orphanNote = '';
    if (!committed && builtNewKeys.length > 0) {
      const remOrphans = await cleanupPackKeysLoop(builtNewKeys);
      if (remOrphans.remainingKeys.length > 0) {
        const eTxt = remOrphans.errors.length ? ` (${remOrphans.errors[0]})` : '';
        orphanNote = ` · ⚠️未採用パック未削除 ${remOrphans.remainingKeys.length}件${eTxt}`;
      }
    }
    const cleanRep = await handleMutationCleanupReports(err?.data);
    const errBase = err?.status === 409
      ? '構築中にカタログが変更されたため安全に中断しました（稼働中パックは無傷です）。再度実行してください。'
      : err?.status === 404
        ? '接続先 Worker がパックAPI未対応です（worker.js v1.5.5 をデプロイしてください）'
        : err.message;
    const errText = `${errBase}${orphanNote}${cleanRep.summary}`;
    if (st) {
      st.className = 'status-msg is-err';
      st.textContent = `❌ 構築中断: ${errText}`;
    }
    recordOpLog({
      action: 'pack_rebuild',
      target: 'サムネパック構築',
      status: 'error',
      detail: errText
    });
    if (err?.status === 409) {
      await loadManifestFromServer({ silent: true });
    }
    showToast(`パック構築エラー: ${errText}`, 4200);
  } finally {
    releaseMutationLock(lockToken);
    renderBulkQueue();
  }
}

// -------------------- Tab Navigation --------------------
function switchTab(tab) {
  $$('.seg-tabs .seg-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === tab));
  ['list', 'bulk', 'logs', 'migrate'].forEach((t) => {
    const el = $(`#panel-${t}`);
    if (el) {
      el.hidden = t !== tab;
      el.classList.toggle('is-active', t === tab);
    }
  });
  if (tab === 'logs') {
    renderLogsList();
    renderQuotaPanel();
    renderPackSummary();
    renderOrphanPackBox();
    renderCityDictSummary();
    if (!state.quota && state.workerUrl && state.adminKey) {
      fetchKvQuota({ silent: true });
    }
  }
}

// -------------------- Modal Control --------------------
function syncModalBodyLock() {
  const edOpen = !$('#editor-modal')?.hidden;
  const zmOpen = !$('#img-zoom-modal')?.hidden;
  document.body.classList.toggle('is-modal-open', edOpen || zmOpen);
}

function openEditorModal() {
  const m = $('#editor-modal');
  if (!m) return;
  m.hidden = false;
  const body = m.querySelector('.modal-body');
  if (body) body.scrollTop = 0;
  syncModalBodyLock();
}

function closeEditorModal() {
  const m = $('#editor-modal');
  if (m) m.hidden = true;
  syncModalBodyLock();
}

// -------------------- Tab 1: List Rendering --------------------
function renderCatalogList() {
  const wrap = $('#catalog-list-wrap');
  const q = state.listQuery.trim().toLowerCase();
  const items = (state.manifest.items || []).filter((it) => {
    if (state.listFilter === 'costume' && it.kind !== 'costume') return false;
    if (state.listFilter === 'location' && !(it.kind === 'bg' && it.bgKind === 'location')) return false;
    if (state.listFilter === 'special' && !(it.kind === 'bg' && it.bgKind === 'special')) return false;
    if (q) {
      const hay = [String(it.dex || ''), it.label || '', ...(it.aliases || []), it.id || ''].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort((a, b) => {
    const cmp = String(a?.label || '').localeCompare(String(b?.label || ''), undefined, {
      numeric: true,
      sensitivity: 'base'
    });
    if (cmp !== 0) return cmp;
    const dexDiff = (Number(a?.dex) || 0) - (Number(b?.dex) || 0);
    if (dexDiff !== 0) return dexDiff;
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  });

  const costumeAllCount = (state.manifest.items || []).filter((x) => x && x.kind === 'costume').length;
  const delBar = $('#bulk-delete-costumes-bar');
  const delCostumeBtn = $('#btn-bulk-delete-costumes');
  if (delBar && delCostumeBtn) {
    delBar.hidden = costumeAllCount === 0;
    if (costumeAllCount > 0) {
      delCostumeBtn.textContent = `🗑️ 衣装を一括削除（全${costumeAllCount}件 · 背景は残す）`;
    }
  }

  if (!items.length) {
    wrap.innerHTML = `<div class="empty-box">登録アセットがありません（「＋ 登録」または「📦 ZIP一括」から追加できます）</div>`;
    return;
  }

  wrap.innerHTML = items.map((it) => {
    const hasNorm = Boolean(it.thumbKey);
    const hasSh = Boolean(it.shinyThumbKey);
    const shinyTag = hasSh ? (hasNorm ? ' ✨色違い有' : ' ✨色違いのみ') : '';
    const badge = it.kind === 'costume'
      ? `🎀 #${it.dex}${shinyTag}`
      : it.bgKind === 'special' ? '🎆 SP背景' : '🗺️ ロケ背景';
    const previewKey = it.thumbKey || it.shinyThumbKey || '';
    const thumbSrc = previewKey ? (state.thumbCache.get(previewKey) || '') : '';
    return `
      <button class="cat-row is-tappable" data-open-edit-id="${escapeHtml(it.id)}" type="button">
        <img class="cat-thumb ${it.kind === 'bg' ? 'is-bg' : ''}" data-thumb-key="${escapeHtml(previewKey)}" src="${thumbSrc}" alt="">
        <div class="cat-info">
          <div class="cat-title-line">
            <span class="cat-badge">${escapeHtml(badge)}</span>
            <span class="cat-label">${escapeHtml(it.label)}</span>
          </div>
          <div class="cat-aliases">${escapeHtml((it.aliases || []).join(', '))}</div>
          <div class="cat-meta mono">id:${escapeHtml(it.id)} · v${Number(it.v) || 1}</div>
        </div>
        <span class="cat-chevron" aria-hidden="true">›</span>
      </button>
    `;
  }).join('');

  // Lazy-load visible thumbnails only (Cache Storage -> Hybrid Thumb Pack -> Batch fallback)
  if (state.listLazyTimer) {
    clearTimeout(state.listLazyTimer);
    state.listLazyTimer = null;
  }
  if (state.listLazyRetryTimers?.size) {
    for (const tid of state.listLazyRetryTimers) clearTimeout(tid);
    state.listLazyRetryTimers.clear();
  }
  if (state.listLazyOnlineHandler) {
    window.removeEventListener('online', state.listLazyOnlineHandler);
    state.listLazyOnlineHandler = null;
  }
  if (state.listLazyObserver) {
    state.listLazyObserver.disconnect();
    state.listLazyObserver = null;
  }

  const imgEls = Array.from(wrap.querySelectorAll('img[data-thumb-key]'));
  const missingEls = imgEls.filter((el) => el.dataset.thumbKey && !state.thumbCache.has(el.dataset.thumbKey));
  if (!missingEls.length) return;

  const MAX_LAZY_RETRIES = 3;
  const LAZY_RETRY_COOLDOWN_MS = 4000;
  const pendingKeys = new Set();
  const retryCounts = new Map();
  const permanentFailed = new Set();
  let observer = null;
  let sessionStopped = false;

  const stopSession = () => {
    sessionStopped = true;
    pendingKeys.clear();
    if (state.listLazyTimer) { clearTimeout(state.listLazyTimer); state.listLazyTimer = null; }
    if (state.listLazyRetryTimers?.size) {
      for (const tid of state.listLazyRetryTimers) clearTimeout(tid);
      state.listLazyRetryTimers.clear();
    }
    if (observer) observer.disconnect();
  };

  const applyReadyImages = () => {
    for (const el of missingEls) {
      const k = el.dataset.thumbKey;
      const url = k ? state.thumbCache.get(k) : '';
      if (url && el.getAttribute('src') !== url) {
        el.src = url;
      }
    }
  };
  const requeueFailedKeys = (failedKeys) => {
    if (sessionStopped || !observer || state.listLazyObserver !== observer || !failedKeys.length) return;
    const eligible = [];
    for (const fk of failedKeys) {
      if (permanentFailed.has(fk)) continue;
      const tries = retryCounts.get(fk) || 0;
      if (tries >= MAX_LAZY_RETRIES) continue;
      retryCounts.set(fk, tries + 1);
      eligible.push(fk);
    }
    if (!eligible.length) return;
    const tid = setTimeout(() => {
      state.listLazyRetryTimers.delete(tid);
      if (sessionStopped || !observer || state.listLazyObserver !== observer) return;
      const failSet = new Set(eligible);
      for (const el of missingEls) {
        const k = el.dataset.thumbKey;
        if (k && failSet.has(k) && !permanentFailed.has(k) && !state.thumbCache.has(k)) {
          observer.observe(el);
        }
      }
    }, LAZY_RETRY_COOLDOWN_MS);
    state.listLazyRetryTimers.add(tid);
  };
  const flushVisibleThumbs = () => {
    state.listLazyTimer = null;
    if (sessionStopped || !pendingKeys.size) return;
    const keys = Array.from(pendingKeys).filter((k) => !permanentFailed.has(k));
    pendingKeys.clear();
    if (!keys.length) return;
    fetchThumbsBatchAdmin(keys)
      .then((res) => {
        applyReadyImages();
        if (res?.rateLimited || res?.authFailed) {
          stopSession();
          return;
        }
        for (const nk of res?.notFoundKeys || []) permanentFailed.add(nk);
        const retryable = (res?.retryableKeys || []).filter((k) => !state.thumbCache.has(k) && !permanentFailed.has(k));
        if (retryable.length) requeueFailedKeys(retryable);
      })
      .catch(() => {
        requeueFailedKeys(keys);
      });
  };
  const scheduleKey = (k) => {
    if (!k || sessionStopped || permanentFailed.has(k)) return;
    if (state.thumbCache.has(k)) {
      applyReadyImages();
      return;
    }
    pendingKeys.add(k);
    if (!state.listLazyTimer) {
      state.listLazyTimer = setTimeout(flushVisibleThumbs, 50);
    }
  };

  if (typeof IntersectionObserver !== 'function') {
    missingEls.slice(0, 30).forEach((el) => scheduleKey(el.dataset.thumbKey));
    return;
  }

  observer = new IntersectionObserver(
    (entries) => {
      if (sessionStopped || state.listLazyObserver !== observer) return;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target;
        observer.unobserve(el);
        scheduleKey(el.dataset.thumbKey);
      }
    },
    { root: wrap, rootMargin: '120px 0px', threshold: 0.01 }
  );
  state.listLazyObserver = observer;
  for (const el of missingEls) {
    observer.observe(el);
  }

  state.listLazyOnlineHandler = () => {
    if (sessionStopped || state.listLazyObserver !== observer) return;
    retryCounts.clear();
    for (const el of missingEls) {
      const k = el.dataset.thumbKey;
      if (k && !permanentFailed.has(k) && !state.thumbCache.has(k)) {
        observer.observe(el);
      }
    }
  };
  window.addEventListener('online', state.listLazyOnlineHandler);
}

// -------------------- Tab 2: Single Editor --------------------
let editorLoadSeqCounter = 0;

function resetEditor() {
  editorLoadSeqCounter++;
  state.editor = {
    editId: '',
    kind: 'costume',
    bgKind: 'location',
    thumbDataUrl: '',
    stdDataUrl: '',
    shinyThumbDataUrl: '',
    shinyStdDataUrl: '',
    existingThumbUrl: '',
    existingStdUrl: '',
    existingShinyThumbUrl: '',
    existingShinyStdUrl: '',
    loadingMain: false,
    loadingShiny: false,
    loadSeq: editorLoadSeqCounter,
    clearShiny: false
  };
  $('#inp-ed-dex').value = '';
  $('#inp-ed-label').value = '';
  $('#inp-ed-aliases').value = '';
  ['#prev-main-thumb', '#prev-main-std', '#prev-shiny-thumb', '#prev-shiny-std'].forEach((sel) => {
    const img = $(sel);
    if (img) img.removeAttribute('src');
  });
  $('#prev-main-box').hidden = true;
  $('#prev-shiny-box').hidden = true;
  $('#prev-main-loading').hidden = true;
  $('#prev-shiny-loading').hidden = true;
  $('#btn-clear-shiny-img').hidden = true;
  renderEditorState();
}

function setEditorPreviewSlot(imgSel, infoSel, dataUrl, baseLabel, isCostume) {
  const img = $(imgSel);
  const info = $(infoSel);
  if (!img || !info) return;
  img.classList.toggle('is-checker', isCostume);
  img.classList.toggle('is-bg', !isCostume);
  if (!dataUrl) {
    img.hidden = true;
    img.removeAttribute('src');
    info.textContent = `${baseLabel}（未登録）`;
    return;
  }
  img.hidden = false;
  const sizeKb = kbStr(dataUrl);
  const applyMeta = () => {
    const dims = img.naturalWidth && img.naturalHeight ? ` ${img.naturalWidth}×${img.naturalHeight}` : '';
    info.textContent = `${baseLabel}${dims} · ${sizeKb}`;
  };
  img.onload = applyMeta;
  if (img.getAttribute('src') !== dataUrl) {
    img.src = dataUrl;
  }
  applyMeta();
}

function openEditorImageZoom(imgEl, captionText) {
  const src = imgEl?.getAttribute('src') || '';
  if (!src) return;
  const modal = $('#img-zoom-modal');
  const stage = $('#img-zoom-stage');
  const zoomImg = $('#img-zoom-img');
  const cap = $('#img-zoom-caption');
  if (!modal || !stage || !zoomImg) return;
  const isCostume = state.editor.kind === 'costume';
  stage.classList.toggle('is-checker', isCostume);
  zoomImg.src = src;
  if (cap) cap.textContent = captionText || '';
  modal.hidden = false;
  syncModalBodyLock();
}

function renderEditorState() {
  const ed = state.editor;
  const isCostume = ed.kind === 'costume';
  $('#editor-title').textContent = ed.editId ? `アセット編集 (${ed.editId})` : '新規アセット登録';
  const delZone = $('#wrap-ed-delete');
  if (delZone) delZone.hidden = !ed.editId;
  $('#btn-kind-costume').classList.toggle('is-active', isCostume);
  $('#btn-kind-bg').classList.toggle('is-active', !isCostume);
  $('#wrap-costume-fields').hidden = !isCostume;
  $('#wrap-bg-fields').hidden = isCostume;
  $('#wrap-shiny-img').hidden = !isCostume;
  const cityBtn = $('#btn-ed-city-aliases');
  if (cityBtn) cityBtn.hidden = false;
  $('#btn-bg-location').classList.toggle('is-active', ed.bgKind === 'location');
  $('#btn-bg-special').classList.toggle('is-active', ed.bgKind === 'special');

  // Main (Normal / BG) preview: newly chosen replacement takes precedence over existing KV asset
  const mainThumb = ed.thumbDataUrl || ed.existingThumbUrl;
  const mainStd = ed.stdDataUrl || ed.existingStdUrl;
  const mainTag = ed.thumbDataUrl || ed.stdDataUrl ? '差替え' : '登録済';
  $('#prev-main-loading').hidden = !ed.loadingMain;
  if (mainThumb || mainStd) {
    $('#prev-main-box').hidden = false;
    setEditorPreviewSlot('#prev-main-thumb', '#info-main-thumb', mainThumb, `${mainTag} 縮小`, isCostume);
    setEditorPreviewSlot('#prev-main-std', '#info-main-std', mainStd, `${mainTag} 標準`, isCostume);
  } else {
    $('#prev-main-box').hidden = true;
  }

  // Shiny preview (Costume only)
  const shThumb = ed.clearShiny ? '' : (ed.shinyThumbDataUrl || ed.existingShinyThumbUrl);
  const shStd = ed.clearShiny ? '' : (ed.shinyStdDataUrl || ed.existingShinyStdUrl);
  const shTag = ed.shinyThumbDataUrl || ed.shinyStdDataUrl ? '差替え' : '登録済';
  $('#prev-shiny-loading').hidden = !ed.loadingShiny;
  if (isCostume && (shThumb || shStd)) {
    $('#prev-shiny-box').hidden = false;
    setEditorPreviewSlot('#prev-shiny-thumb', '#info-shiny-thumb', shThumb, `${shTag} 色違縮小`, true);
    setEditorPreviewSlot('#prev-shiny-std', '#info-shiny-std', shStd, `${shTag} 色違標準`, true);
    $('#btn-clear-shiny-img').hidden = false;
  } else {
    $('#prev-shiny-box').hidden = true;
    $('#btn-clear-shiny-img').hidden = true;
  }
}

async function openEditorForItem(item) {
  resetEditor();
  const seq = state.editor.loadSeq;
  state.editor.editId = item.id;
  state.editor.kind = item.kind === 'bg' ? 'bg' : 'costume';
  state.editor.bgKind = item.bgKind === 'special' ? 'special' : 'location';
  $('#inp-ed-dex').value = item.dex ? String(item.dex) : '';
  $('#inp-ed-label').value = item.label || '';
  $('#inp-ed-aliases').value = (item.aliases || []).join(', ');

  // Populate already-cached assets immediately
  if (item.thumbKey && state.thumbCache.has(item.thumbKey)) {
    state.editor.existingThumbUrl = state.thumbCache.get(item.thumbKey);
  }
  if (item.stdKey && state.thumbCache.has(item.stdKey)) {
    state.editor.existingStdUrl = state.thumbCache.get(item.stdKey);
  }
  if (item.shinyThumbKey && state.thumbCache.has(item.shinyThumbKey)) {
    state.editor.existingShinyThumbUrl = state.thumbCache.get(item.shinyThumbKey);
  }
  if (item.shinyStdKey && state.thumbCache.has(item.shinyStdKey)) {
    state.editor.existingShinyStdUrl = state.thumbCache.get(item.shinyStdKey);
  }

  const keysToFetch = [item.thumbKey, item.stdKey, item.shinyThumbKey, item.shinyStdKey]
    .filter((k) => k && !state.thumbCache.has(k));

  const needMainFetch = Boolean((item.thumbKey && !state.editor.existingThumbUrl) || (item.stdKey && !state.editor.existingStdUrl));
  const needShinyFetch = Boolean((item.shinyThumbKey && !state.editor.existingShinyThumbUrl) || (item.shinyStdKey && !state.editor.existingShinyStdUrl));
  state.editor.loadingMain = needMainFetch;
  state.editor.loadingShiny = needShinyFetch;

  renderEditorState();
  if (item.shinyThumbKey || item.shinyStdKey) {
    $('#btn-clear-shiny-img').hidden = false;
  }
  openEditorModal();

  if (keysToFetch.length > 0 && state.workerUrl && state.adminKey) {
    await fetchThumbsBatchAdmin(keysToFetch);
    if (state.editor.loadSeq !== seq || state.editor.editId !== item.id) return;
    if (item.thumbKey && state.thumbCache.has(item.thumbKey)) {
      state.editor.existingThumbUrl = state.thumbCache.get(item.thumbKey);
    }
    if (item.stdKey && state.thumbCache.has(item.stdKey)) {
      state.editor.existingStdUrl = state.thumbCache.get(item.stdKey);
    }
    if (item.shinyThumbKey && state.thumbCache.has(item.shinyThumbKey)) {
      state.editor.existingShinyThumbUrl = state.thumbCache.get(item.shinyThumbKey);
    }
    if (item.shinyStdKey && state.thumbCache.has(item.shinyStdKey)) {
      state.editor.existingShinyStdUrl = state.thumbCache.get(item.shinyStdKey);
    }
    state.editor.loadingMain = false;
    state.editor.loadingShiny = false;
    renderEditorState();
  }
}

// -------------------- Tab 3: Bulk ZIP + CSV (7-col Dedicated + 11-col Legacy + Auto-Pairing) --------------------
function getOsReportLanguageName() {
  const nav = String((navigator.languages && navigator.languages[0]) || navigator.language || 'en').toLowerCase();
  if (nav.startsWith('ja')) return 'Japanese';
  if (nav.startsWith('zh-tw') || nav.startsWith('zh-hk') || nav.startsWith('zh-hant')) return 'Traditional Chinese';
  if (nav.startsWith('zh')) return 'Simplified Chinese';
  if (nav.startsWith('ko')) return 'Korean';
  if (nav.startsWith('th')) return 'Thai';
  if (nav.startsWith('de')) return 'German';
  return 'English';
}

function getRoCatalogAssetPrompt() {
  const reportLang = getOsReportLanguageName();
  return [
    'Read the attached Pokémon GO screenshot(s)—including background-only / scenery-only captures (with little or no Pokémon visible), individual detail screens, box lists, or Pokédex screens—and return a SINGLE downloadable ZIP file containing ALL cleaned asset images, a headerless 7-column CSV file named `ro_catalog.csv`, AND (whenever any Location Background or city/region-themed Costume Pokémon appears) a headerless 6-column CSV file named `city_aliases.csv` inside the SAME ZIP (also echo the CSVs in separate code blocks in your reply).',
    '',
    'Language Rule:',
    '- Perform all internal processing, image filenames, Label, and CSV formatting strictly in English.',
    `- Write all progress updates and your final processing report in ${reportLang}.`,
    '',
    'Step 0 — Classify EVERY screenshot/subject before generating images:',
    '- Background asset (Kind = "bg"): Any screenshot showing a Location Background or Special Background—including background-only screenshots where the Pokémon is cropped out, hidden, or barely visible.',
    '- Costume Pokémon asset (Kind = "costume"): ONLY Pokémon wearing an event costume/hat/outfit. NEVER export PNGs for standard, regional, origin, Unown, Vivillon, Furfrou, Spinda, Oricorio, Minior, or Gigantamax Pokémon.',
    '',
    '1) Image Generation & Cleansing Rules (bundle all outputs into the ZIP):',
    '[A] Background Images (bg_*.jpg, 3:4 aspect ratio, JPEG/PNG):',
    '- Completely remove all game UI and foreground overlays:',
    '  * Top phone status bar (clock, signal bars, 5G/Wi-Fi, battery) and top close (X) button',
    '  * CP text (e.g. "CP 2153"), white semi-circular CP level arc (fan-shaped meter) and level dot',
    '  * Star/favorite, camera, menu, appraisal, or Poké Ball buttons, and shiny/lucky sparkles',
    '  * Bottom white rounded info panel and any partially visible Pokémon silhouette/ears/paws',
    '- Reconstruct/inpaint the full scenic background cleanly to the edges of a 3:4 frame.',
    '- Identify the official Pokémon GO event/city/landmark from visual cues (e.g. zelkova trees wrapped in straw bands + bronze statue + autumn leaves -> Sendai Jozenji-dori / Wild Area Sendai; red brick warehouse/port -> Yokohama/Tennozu; palm trees/colonial brick -> Tainan/Bali).',
    '- Name files cleanly in English: bg_<city_or_theme>_<spot>.jpg (e.g. bg_sendai_jozenji.jpg, bg_tokyo_lbg.jpg, bg_wild_area.jpg).',
    '- Deduplicate identical backgrounds into a single file.',
    '',
    '[B] Costume Pokémon PNGs (01_<pokemon>_<costume>.png, 256x256 RGBA transparent):',
    '- Strictly Costume Pokémon only; tightly crop (~2-3% padding) and center in 256x256 RGBA.',
    '- Remove CP level arc/dot, bottom white info panel, sparkles, and Pokédex grid/lattice backgrounds (including enclosed gaps between legs/arms/tails). Never globally delete white pixels (protect white hats/fur).',
    '- If both normal and shiny variants of the same costume appear, output separate PNGs (e.g. 01_pikachu_saree.png and 02_pikachu_saree_shiny.png) with the EXACT same Label (distinguished ONLY by the Shiny column) so the app pairs them automatically.',
    '',
    '2) `ro_catalog.csv` Inside the ZIP (EXACTLY 7 columns per row, headerless):',
    'FileName,Kind,BgKind,Dex,Shiny,Label,Aliases',
    '',
    'Column Rules (aligned with PokéTrade CSV labels):',
    '- FileName: Exact image filename in the ZIP (e.g. bg_sendai_jozenji.jpg or 01_pikachu_safari_hat.png).',
    '- Kind: "bg" or "costume".',
    '- BgKind: "location" or "special" when Kind is "bg"; leave BLANK when Kind is "costume".',
    '- Dex: "0" when Kind is "bg"; National Pokédex integer (e.g. 25) when Kind is "costume".',
    '- Shiny: "no" or "yes" (always "no" when Kind is "bg"; "yes" when Kind is "costume" and shiny coloration/sparkles are present).',
    '- Label (Canonical English label matching PokéTrade CSV Note/Form):',
    '  * NEVER include "Shiny" in Label—use the Shiny column only so normal and shiny variants share the exact same Label.',
    '  * For Location BG: "<City> LBG" or official city/event name (e.g. Sendai LBG, Tokyo LBG, Osaka 2026, Tennozu, Tainan).',
    '  * For Special BG: Short English theme/event name (e.g. Wild Area, GO Fest, GO Tour, Delightful Days).',
    '  * For Costume: Concise English costume name matching PokéTrade Form (e.g. Safari Hat, Saree, Red Hoodie).',
    '  * Gender-dimorphic costume pairs (both male & female variants exist, e.g. heart-tail Pikachu, Venusaur flower seed, Eevee): keep the male/default Label without a gender suffix; for the female variant, append " (Female)" to Label AND ALWAYS include "female, メス, ♀" in Aliases.',
    '  * Female-only standalone costumes (e.g. Pop Star, Rock Star, Libre, Ph.D., Saree): keep Label as the concise costume name WITHOUT "(Female)", and ALWAYS include "female, メス, ♀" in Aliases so PokéTrade filters it cleanly under ♀.',
    '  * Male-only standalone costumes (e.g. Kurta): keep Label as the concise costume name WITHOUT "(Male)", and ALWAYS include "male, オス, ♂" in Aliases so PokéTrade filters it cleanly under ♂.',
    '- Aliases (Keep concise to minimize KV manifest size):',
    '  * Quote-wrapped comma-separated keywords ("...").',
    '  * Do NOT repeat multilingual city names (handled by `city_aliases.csv` / KV city dictionary) or basic synonyms already built into the app (hat/cap/帽子, safari/サファリ, scarf/マフラー, sunglasses/サングラス, balloon/そらとぶ, detective/探偵, etc.).',
    '  * Focus ONLY on event names, landmark/venue names, abbreviations, and non-dictionary Japanese slang (e.g. "Wild Area 2026, Jozenji, 仙台WA, 定禅寺通").',
    '  * For Special BG, omit Pokémon species names (the app auto-matches species names); list event/theme terms only.',
    '  * Omit country names (Japan, USA, 日本, etc.) and generic noise words (Special BG, スペシャル背景, 限定, イベント, etc.); keep max 5–6 concise keywords per row.',
    '',
    'Example `ro_catalog.csv`:',
    'bg_sendai_jozenji.jpg,bg,location,0,no,Sendai LBG,"Wild Area Sendai 2026, Jozenji, 仙台WA, 定禅寺通"',
    'bg_wild_area.jpg,bg,special,0,no,Wild Area,"GO Wild Area, ワイルドエリア"',
    '01_pikachu_safari_hat.png,costume,,25,no,Safari Hat,"Safari Hat"',
    '02_pikachu_safari_hat_shiny.png,costume,,25,yes,Safari Hat,"Safari Hat"',
    '03_pikachu_safari_hat_female.png,costume,,25,no,Safari Hat (Female),"Safari Hat (Female), female, メス, ♀"',
    '04_pikachu_pop_star.png,costume,,25,no,Pop Star,"Pop Star, female, メス, ♀, アイドル"',
    '05_pikachu_kurta.png,costume,,25,no,Kurta,"Kurta, male, オス, ♂, クルタ"',
    '',
    '3) `city_aliases.csv` Inside the SAME ZIP (Headerless 6 columns — include ONLY when a Location BG or city/prefecture/region-themed Costume appears in this batch):',
    'English,Japanese,TraditionalChinese,Korean,Thai,German',
    '- Output 1 row per unique real-world city, prefecture, or region referenced by ANY Location Background (`Kind="bg"`, `BgKind="location"`) OR city/region-themed Costume Pokémon (`Kind="costume"`, e.g. Jeju, Okinawa, Taipei, Bali, Yogyakarta, Surabaya, Singapore, Yokohama, Milwaukee, etc.) in this batch.',
    '- Do NOT try to check whether a city is already in the existing dictionary; the Admin tool automatically skips duplicates already stored in KV.',
    '- Omit `city_aliases.csv` if no asset in this batch references a real-world city/prefecture/region.',
    '- Standard Unicode only (no Thai PUA characters). Wrap a field in quotes only if it contains a comma.',
    '',
    'Example `city_aliases.csv`:',
    'Sendai,仙台,仙台,센다이,เซนได,Sendai',
    'Milwaukee,ミルウォーキー,密爾瓦基,밀워키,มิลวอกี,Milwaukee',
    'Okinawa,沖縄,沖繩,오키나와,โอกินาวะ,Okinawa'
  ].join('\n');
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',' || ch === '\t') {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function isCityAliasCsvFilename(name) {
  const base = String(name || '').split('/').pop() || '';
  return /^city[_\-]?alias(?:es)?(?:[_\-].*)?\.(?:csv|txt)$/i.test(base);
}

function parseCityAliasCsvText(csvText) {
  if (!csvText) return [];
  const rows = [];
  const lines = String(csvText).replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const cols = parseCsvLine(line)
      .map((c) => normalizeThaiPua(c).trim().slice(0, 48))
      .filter(Boolean);
    if (cols.length < 2) continue;
    const c0 = cols[0].toLowerCase();
    const c1 = (cols[1] || '').toLowerCase();
    if (
      (c0 === 'english' || c0 === 'en' || c0 === 'city') &&
      (c1 === 'japanese' || c1 === 'ja' || c1 === 'jp' || c1 === '日本語')
    ) {
      continue;
    }
    if (new Set(cols.map((x) => x.toLowerCase())).size >= 2) {
      rows.push(cols.slice(0, 16));
    }
  }
  return rows;
}

function refreshBulkCityAliasClassification({ preserveSelection = true } = {}) {
  const prevUnchecked = new Set();
  if (preserveSelection && Array.isArray(state.bulkCityAliases?.newItems)) {
    for (const it of state.bulkCityAliases.newItems) {
      if (!it.selected && it.row?.[0]) prevUnchecked.add(it.row[0].toLowerCase());
    }
  }
  const res = classifyCityAliasCandidates(state.bulkCityAliasRawRows || []);
  state.bulkCityAliases = {
    newItems: res.newRows.map((row) => ({
      selected: !prevUnchecked.has(String(row[0] || '').toLowerCase()),
      row
    })),
    duplicateItems: res.duplicateRows,
    source: res.source,
    activeCount: res.activeCount
  };
  renderBulkCityAliasesBox();
}

function renderBulkCityAliasesBox() {
  const box = $('#bulk-city-aliases-box');
  const sumEl = $('#bulk-city-aliases-summary');
  const listEl = $('#bulk-city-aliases-list');
  const autoWrap = $('#wrap-bulk-city-auto');
  const saveBtn = $('#btn-bulk-city-save-now');
  const dupsWrap = $('#bulk-city-aliases-dups-wrap');
  const dupsSum = $('#bulk-city-aliases-dups-summary');
  const dupsPre = $('#bulk-city-aliases-dups');
  if (!box) return;

  const newItems = state.bulkCityAliases?.newItems || [];
  const dupItems = state.bulkCityAliases?.duplicateItems || [];
  if (!newItems.length && !dupItems.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;

  const srcLbl = state.bulkCityAliases?.source === 'kv' ? 'KV辞書' : '内蔵辞書';
  const selCount = newItems.filter((x) => x.selected).length;
  if (sumEl) {
    sumEl.textContent = newItems.length > 0
      ? `🌐 city_aliases.csv 検出: 新規 ${newItems.length}件（選択 ${selCount}件） / 既存重複 ${dupItems.length}件スキップ（照合先: ${srcLbl} ${state.bulkCityAliases.activeCount}件）`
      : `✅ city_aliases.csv の ${dupItems.length}件はすべて登録済みのため自動スキップ（KV書込 0回）`;
  }

  if (listEl) {
    if (newItems.length > 0) {
      listEl.hidden = false;
      listEl.innerHTML = newItems.map((it, idx) => `
        <label class="bulk-city-item">
          <input type="checkbox" data-b-city-sel="${idx}" ${it.selected ? 'checked' : ''} ${isAnyCatalogMutationInFlight() ? 'disabled' : ''}>
          <span class="bulk-city-item-text mono">${escapeHtml(it.row.join(', '))}</span>
        </label>
      `).join('');
    } else {
      listEl.hidden = true;
      listEl.innerHTML = '';
    }
  }

  if (autoWrap) {
    autoWrap.hidden = newItems.length === 0 || state.bulkItems.length === 0;
  }
  if (saveBtn) {
    saveBtn.hidden = newItems.length === 0;
    saveBtn.textContent = selCount > 0
      ? `🌐 選択した新規都市 ${selCount}件を今すぐKV辞書へ追加（重複スキップ）`
      : '🌐 追加する新規都市を選択してください';
    saveBtn.disabled = selCount === 0 || isAnyCatalogMutationInFlight();
  }
  if (dupsWrap && dupsSum && dupsPre) {
    if (dupItems.length > 0) {
      dupsWrap.hidden = false;
      dupsSum.textContent = `スキップ対象の既存・重複都市（${dupItems.length}件）を確認`;
      dupsPre.textContent = dupItems
        .map((d) => `${d.row[0]} (${d.row[1] || '-'}) -> ${d.reason === 'batch_dup' ? 'バッチ内重複' : `既存「${d.matchedWith}」と重複`}`)
        .join('\n');
    } else {
      dupsWrap.hidden = true;
      dupsPre.textContent = '';
    }
  }
}

async function saveSelectedBulkCityAliases({ acquireLock = true } = {}) {
  const newItems = state.bulkCityAliases?.newItems || [];
  const selectedRows = newItems.filter((x) => x.selected).map((x) => x.row);
  if (!selectedRows.length) return { ok: true, skippedAll: true, addedCount: 0, skippedCount: 0, kvWrites: 0 };

  if (!state.workerUrl || !state.adminKey) {
    showToast('先に Worker へ接続してください');
    return { ok: false, error: 'not_connected' };
  }
  const st = $('#bulk-city-aliases-status');
  if (!state.manifest?.items || state.manifest.items.length === 0) {
    const msg = 'カタログ（manifest）が未読込または0件のため都市辞書を保存できません（先にカタログを読み込むか画像を登録してください）';
    if (st) {
      st.className = 'status-msg is-err';
      st.textContent = `❌ ${msg}`;
      st.hidden = false;
    }
    if (acquireLock) showToast(msg, 4200);
    return { ok: false, error: msg };
  }

  let lockToken = null;
  if (acquireLock) {
    lockToken = acquireMutationLock('city_dict');
    if (!lockToken) return { ok: false, error: 'locked' };
  }
  if (st) {
    st.className = 'status-msg';
    st.textContent = `新規都市 ${selectedRows.length}件を KV 辞書へ追加中（重複スキップ）…`;
    st.hidden = false;
  }
  try {
    // Prevent creating a partial KV dictionary when KV is unseeded: ensure KV status is loaded and seed with built-in 540 + new rows
    if (!state.cityDict?.loaded) {
      await loadCityDictFromServer({ silent: true });
    }
    const isUnseededKv = state.cityDict?.status === 'missing' || !Array.isArray(state.cityDict?.entries) || state.cityDict.entries.length === 0;
    const payloadEntries = isUnseededKv ? [...BUILTIN_CITY_TUPLES, ...selectedRows] : selectedRows;
    if (isUnseededKv && st) {
      st.textContent = `未シードKVを検出 — 内蔵${CITY_ALIAS_COUNT}件＋新規${selectedRows.length}件を一括シード中（部分辞書防止）…`;
    }
    const res = await postCityAliasesWithAutoRetry({
      mode: 'add_new',
      entries: payloadEntries,
      onRetryNote: (note) => { if (st) st.textContent = note; }
    });
    const addedCount = isUnseededKv ? selectedRows.length : (Number(res?.addedCount) || 0);
    const skippedCount = Number(res?.skippedCount) || 0;
    const kvWrites = Number(res?.kvWrites) || 0;
    const seedNote = isUnseededKv ? `（未シードKVへ内蔵${CITY_ALIAS_COUNT}件を同時シード）` : '';
    if (res?.version) {
      state.aliasesVersion = String(res.version);
      state.manifest.aliasesVersion = state.aliasesVersion;
    }
    if (res?.manifestVersion) {
      state.manifest.version = String(res.manifestVersion);
    }
    updateConnSummary();
    await loadCityDictFromServer({ silent: true });

    // Remove processed selected rows from raw queue; re-classify any remaining unchecked rows
    const processedPrimary = new Set(selectedRows.map((r) => String(r[0] || '').toLowerCase()));
    state.bulkCityAliasRawRows = (state.bulkCityAliasRawRows || []).filter(
      (r) => !processedPrimary.has(String(r[0] || '').toLowerCase())
    );
    refreshBulkCityAliasClassification({ preserveSelection: true });

    const retryNote = res.autoRetried ? ' · 自動再試行済' : '';
    const summary = addedCount > 0
      ? `都市辞書 +${addedCount}件追加${seedNote}${skippedCount > 0 ? ` / 重複 ${skippedCount}件スキップ` : ''}（合計 ${res.entryCount}件 · KV書込 ${kvWrites}回${retryNote}）`
      : `すべて既存辞書と重複のためスキップ（${skippedCount}件 · KV書込 0回）`;
    if (st) {
      st.className = 'status-msg is-ok';
      st.textContent = `✅ ${summary}`;
      st.hidden = false;
    }
    if (addedCount > 0) {
      recordOpLog({
        action: 'city_dict',
        target: `city_aliases.csv (+${addedCount}件)`,
        status: 'ok',
        detail: summary
      });
    }
    if (acquireLock) showToast(summary, 3800);
    return { ok: true, addedCount, skippedCount, kvWrites, summary };
  } catch (err) {
    const msg = err?.status === 404
      ? '接続先 Worker が未対応です（worker.js v1.5.5 をデプロイしてください）'
      : err.message;
    if (st) {
      st.className = 'status-msg is-err';
      st.textContent = `❌ 都市辞書追加エラー: ${msg}`;
      st.hidden = false;
    }
    if (acquireLock) showToast(`都市辞書追加エラー: ${msg}`, 4200);
    return { ok: false, error: msg };
  } finally {
    if (lockToken) releaseMutationLock(lockToken);
    renderBulkCityAliasesBox();
  }
}

function parseTruthyShiny(val) {
  const s = String(val || '').trim().toLowerCase();
  return s === 'yes' || s === 'true' || s === '1' || s === 'shiny' || s === 'y' || s === 'はい';
}

function detectShinyFromFilename(name) {
  return /(?:^|[_\-\s])shiny(?:[_\-\s.]|$)/i.test(String(name || ''));
}

function guessDexFromText(str) {
  const raw = String(str || '').trim();
  if (/^\d{1,4}$/.test(raw)) return parseInt(raw, 10) || 0;
  const clean = raw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  for (const tok of clean.split(/\s+/)) {
    if (COMMON_DEX_MAP[tok]) return COMMON_DEX_MAP[tok];
  }
  return 0;
}

function cleanLabelFromFilename(name) {
  return String(name || '')
    .replace(/\.[^.]+$/, '')
    .replace(/^0*\d+[_\-\s]+/, '')
    .replace(/^bg[_\-\s]+/i, '')
    .replace(/^(?:special|location)[_\-\s]+/i, '')
    .replace(/(?:^|[_\-\s])shiny(?=[_\-\s]|$)/gi, ' ')
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizePairKeyLabel(str) {
  return String(str || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(?:^|[_\-\s])shiny(?=[_\-\s]|$)/gi, ' ')
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, '');
}

function findDuplicateBgInManifest(label, excludeId = '') {
  const norm = normalizePairKeyLabel(label);
  if (!norm) return null;
  const items = state.manifest?.items || [];
  for (const it of items) {
    if (!it || it.kind !== 'bg') continue;
    if (excludeId && it.id === excludeId) continue;
    if (normalizePairKeyLabel(it.label) === norm) return it;
  }
  return null;
}

function findDuplicateCostumeInManifest(dex, label, excludeId = '') {
  const numDex = Math.max(0, parseInt(dex, 10) || 0);
  const norm = normalizePairKeyLabel(label);
  if (!numDex || !norm) return null;
  const items = state.manifest?.items || [];
  for (const it of items) {
    if (!it || it.kind !== 'costume') continue;
    if (excludeId && it.id === excludeId) continue;
    if (Number(it.dex) === numDex && normalizePairKeyLabel(it.label) === norm) return it;
  }
  return null;
}

function findDuplicateItemInManifest(it) {
  if (!it) return null;
  return it.kind === 'bg'
    ? findDuplicateBgInManifest(it.label)
    : findDuplicateCostumeInManifest(it.dex, it.label);
}

function applyBulkItemSelection(it, checked) {
  if (!it) return;
  it.selected = Boolean(checked);
  const dup = findDuplicateItemInManifest(it);
  if (dup) {
    if (!it.selected) {
      it.dupBgMode = 'skip';
      it.overwriteId = '';
    } else {
      // Default to overwriting the existing item whenever checked ON
      it.dupBgMode = 'overwrite';
      it.overwriteId = dup.id;
    }
    it.opRev = (Number(it.opRev) || 1) + 1;
  } else {
    it.dupBgMode = '';
    it.overwriteId = '';
  }
}

function mergeAliasStrings(a, b) {
  const seen = new Set();
  const list = [];
  for (const src of [a, b]) {
    for (const part of String(src || '').split(/[,、\n]/)) {
      const t = part.trim();
      if (!t) continue;
      const k = t.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        list.push(t);
      }
    }
  }
  return list.join(', ');
}

// -------------------- Bulk Chunk Planner (100+ items safe for Cloudflare KV) --------------------
const BULK_CHUNK_MAX_ITEMS = 10;       // Worker allows up to 12 items/chunk
const BULK_CHUNK_MAX_ASSET_PUTS = 28;  // Leave headroom for manifest + inline thumb-pack updates (<50 subrequests)
const BULK_CHUNK_MAX_BYTES = 5_000_000;// Keep chunk payload safely under Worker 8MB cap
const BULK_CHUNK_PACING_MS = 1200;     // Respect KV 1-write/sec per shared manifest key

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function estimateBulkItemKvPuts(it) {
  let puts = 0;
  if (it.thumbDataUrl) puts++;
  if (it.stdDataUrl) puts++;
  if (it.shinyThumbDataUrl) puts++;
  if (it.shinyStdDataUrl) puts++;
  return puts;
}

function estimateBulkItemBytes(it) {
  return (
    (it.thumbDataUrl ? it.thumbDataUrl.length : 0) +
    (it.stdDataUrl ? it.stdDataUrl.length : 0) +
    (it.shinyThumbDataUrl ? it.shinyThumbDataUrl.length : 0) +
    (it.shinyStdDataUrl ? it.shinyStdDataUrl.length : 0) +
    (it.label ? it.label.length * 3 : 0) +
    (it.aliases ? it.aliases.length * 3 : 0) +
    256
  );
}

function planBulkUploadChunks(items) {
  const chunks = [];
  let cur = [];
  let curPuts = 0;
  let curBytes = 0;
  let totalAssetPuts = 0;

  for (const it of items) {
    const puts = Math.max(1, estimateBulkItemKvPuts(it));
    const bytes = estimateBulkItemBytes(it);
    totalAssetPuts += puts;

    const exceeds =
      cur.length > 0 && (
        cur.length >= BULK_CHUNK_MAX_ITEMS ||
        curPuts + puts > BULK_CHUNK_MAX_ASSET_PUTS ||
        curBytes + bytes > BULK_CHUNK_MAX_BYTES
      );
    if (exceeds) {
      chunks.push(cur);
      cur = [];
      curPuts = 0;
      curBytes = 0;
    }
    cur.push(it);
    curPuts += puts;
    curBytes += bytes;
  }
  if (cur.length) chunks.push(cur);

  const batchKvWrites = totalAssetPuts + chunks.length;
  const legacyKvWrites = totalAssetPuts + items.length;
  return {
    chunks,
    totalAssetPuts,
    batchKvWrites,
    legacyKvWrites,
    savedWrites: Math.max(0, legacyKvWrites - batchKvWrites)
  };
}

function toBulkPayloadItem(it) {
  if (!it.opId) {
    it.opId = `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
  const opRev = Math.max(1, Number(it.opRev) || 1);
  it.opRev = opRev;
  let targetId = it.overwriteId || '';
  if (!targetId && it.dupBgMode !== 'new') {
    const dup = findDuplicateItemInManifest(it);
    if (dup) targetId = dup.id;
  }
  const onDuplicate = it.dupBgMode === 'new' ? 'allow' : (targetId ? 'overwrite' : 'skip');
  return {
    ...(targetId ? { id: targetId } : {}),
    onDuplicate,
    opId: it.opId,
    opRev,
    kind: it.kind,
    dex: it.kind === 'costume' ? it.dex : 0,
    bgKind: it.kind === 'bg' ? it.bgKind : '',
    label: it.label,
    aliases: it.aliases || it.label,
    thumbDataUrl: it.thumbDataUrl || undefined,
    stdDataUrl: it.stdDataUrl || undefined,
    shinyThumbDataUrl: it.shinyThumbDataUrl || undefined,
    shinyStdDataUrl: it.shinyStdDataUrl || undefined
  };
}

function renderBulkItemCard(it, idx) {
  const lockAttr = state.bulkUploading ? ' disabled' : '';
  const hasNorm = Boolean(it.thumbDataUrl);
  const hasSh = Boolean(it.shinyThumbDataUrl);
  const thumbHtml = hasNorm && hasSh
    ? `<div class="bulk-thumb-pair"><img class="cat-thumb" src="${it.thumbDataUrl}" alt=""><img class="cat-thumb is-shiny-thumb" src="${it.shinyThumbDataUrl}" alt=""></div>`
    : `<img class="cat-thumb ${it.kind === 'bg' ? 'is-bg' : ''} ${!hasNorm && hasSh ? 'is-shiny-thumb' : ''}" src="${it.thumbDataUrl || it.shinyThumbDataUrl}" alt="">`;
  const shinyBadge = hasNorm && hasSh
    ? '<span class="bulk-shiny-tag is-paired">✨通常+色違いペア</span>'
    : (!hasNorm && hasSh ? '<span class="bulk-shiny-tag is-only">✨色違いのみ</span>' : '');
  const dupExisting = findDuplicateItemInManifest(it);
  const dupMode = dupExisting
    ? (!it.selected ? 'skip' : (it.dupBgMode === 'new' ? 'new' : 'overwrite'))
    : '';
  const dupKindLabel = it.kind === 'bg' ? '背景' : '衣装';
  const dupTitle = dupExisting
    ? (it.kind === 'costume' ? `#${dupExisting.dex} ${dupExisting.label}` : dupExisting.label)
    : '';
  const dupBgHtml = dupExisting
    ? `<div class="bulk-dup-bg-box">
        <span class="bulk-dup-bg-tag">⚠️ 既存${dupKindLabel}と重複: ${escapeHtml(dupTitle)} (id:${escapeHtml(dupExisting.id)})</span>
        <select class="input bulk-dup-bg-select" data-b-dup-mode="${idx}" data-dup-bg-id="${escapeHtml(dupExisting.id)}"${lockAttr}>
          <option value="skip" ${dupMode === 'skip' ? 'selected' : ''}>スキップ（登録しない）</option>
          <option value="overwrite" ${dupMode === 'overwrite' ? 'selected' : ''}>既存を上書き更新（ON時既定 · id:${escapeHtml(dupExisting.id)}）</option>
          <option value="new" ${dupMode === 'new' ? 'selected' : ''}>別${dupKindLabel}として新規登録</option>
        </select>
      </div>`
    : '';
  const sizeText = hasNorm
    ? `縮小 ${kbStr(it.thumbDataUrl)} / 標準 ${kbStr(it.stdDataUrl)}${hasSh ? ` · ✨${kbStr(it.shinyStdDataUrl)}` : ''}`
    : `✨縮小 ${kbStr(it.shinyThumbDataUrl)} / 標準 ${kbStr(it.shinyStdDataUrl)}`;
  return `
    <div class="bulk-item ${it.selected ? '' : 'is-unchecked'}" data-bidx="${idx}">
      <input type="checkbox" data-b-sel="${idx}"${lockAttr} ${it.selected ? 'checked' : ''}>
      ${thumbHtml}
      <div class="bulk-item-fields">
        <div class="bulk-row-2">
          <select class="input" data-b-kind="${idx}"${lockAttr}>
            <option value="costume" ${it.kind === 'costume' ? 'selected' : ''}>🎀衣装</option>
            <option value="location" ${it.kind === 'bg' && it.bgKind === 'location' ? 'selected' : ''}>🗺️ロケ</option>
            <option value="special" ${it.kind === 'bg' && it.bgKind === 'special' ? 'selected' : ''}>🎆SP</option>
          </select>
          <input class="input" data-b-label="${idx}"${lockAttr} type="text" value="${escapeHtml(it.label)}" placeholder="ラベル">
        </div>
        ${shinyBadge}
        ${dupBgHtml}
        ${it.kind === 'costume' ? `<input class="input mono" data-b-dex="${idx}"${lockAttr} type="number" inputmode="numeric" value="${it.dex || ''}" placeholder="図鑑番号 (例: 25)">` : ''}
        <input class="input" data-b-aliases="${idx}"${lockAttr} type="text" value="${escapeHtml(it.aliases)}" placeholder="エイリアス (カンマ区切り)">
        <span class="cat-meta mono">${escapeHtml(it.fileName)} · ${sizeText}</span>
      </div>
    </div>
  `;
}

function summarizeSelectedBulkChunks(chunks) {
  const activeChunks = [];
  let selectedCount = 0;
  let totalAssetPuts = 0;

  chunks.forEach((chunk, cIdx) => {
    const selectedItems = chunk.filter((x) => x.selected);
    if (!selectedItems.length) return;
    let chunkAssetPuts = 0;
    for (const it of selectedItems) {
      chunkAssetPuts += Math.max(1, estimateBulkItemKvPuts(it));
    }
    selectedCount += selectedItems.length;
    totalAssetPuts += chunkAssetPuts;
    activeChunks.push({
      chunkNo: cIdx + 1,
      totalChunks: chunks.length,
      items: selectedItems,
      kvWrites: chunkAssetPuts + 1
    });
  });

  const batchKvWrites = totalAssetPuts + activeChunks.length;
  const legacyKvWrites = totalAssetPuts + selectedCount;
  return {
    activeChunks,
    selectedCount,
    totalAssetPuts,
    batchKvWrites,
    legacyKvWrites,
    savedWrites: Math.max(0, legacyKvWrites - batchKvWrites)
  };
}

function renderBulkQueue() {
  const wrap = $('#bulk-queue-wrap');
  const upBtn = $('#btn-bulk-upload');
  const planEl = $('#bulk-plan-summary');
  const bulkCityBtn = $('#btn-bulk-city-aliases');
  if (!state.bulkItems.length) {
    state.bulkChunks = [];
    state.bulkCollapsedChunks.clear();
    wrap.innerHTML = '';
    upBtn.hidden = true;
    if (planEl) planEl.hidden = true;
    if (bulkCityBtn) bulkCityBtn.hidden = true;
    renderBulkCityAliasesBox();
    return;
  }
  const totalQueueCount = state.bulkItems.length;
  if (bulkCityBtn) {
    bulkCityBtn.hidden = totalQueueCount === 0;
    bulkCityBtn.textContent = `🌐 投入キュー（${totalQueueCount}件・背景/衣装）へ都市名6言語を一括補完`;
    bulkCityBtn.disabled = isAnyCatalogMutationInFlight();
  }
  renderBulkCityAliasesBox();

  // Keep chunk boundaries fixed as partitioned on receipt (Option A: display == upload chunks)
  if (!state.bulkChunks.length) {
    state.bulkChunks = planBulkUploadChunks(state.bulkItems).chunks;
  }

  upBtn.hidden = false;
  const uploadPlan = summarizeSelectedBulkChunks(state.bulkChunks);
  const checkedCount = uploadPlan.selectedCount;
  const activeChunkCount = uploadPlan.activeChunks.length;

  upBtn.textContent = checkedCount > 0
    ? `☁️ 選択した ${checkedCount}件 を ${activeChunkCount}チャンクでKVへ一括登録`
    : '☁️ 登録対象を選択してください';
  upBtn.disabled = checkedCount === 0 || isAnyCatalogMutationInFlight();

  if (planEl) {
    if (checkedCount > 0) {
      const savedNote = uploadPlan.savedWrites > 0
        ? `（従来 ${uploadPlan.legacyKvWrites}回 → ${uploadPlan.savedWrites}回削減）`
        : '';
      const skipNote = activeChunkCount < state.bulkChunks.length
        ? `（全${state.bulkChunks.length}枠中）`
        : '';
      const estSec = Math.max(1, Math.ceil((activeChunkCount - 1) * (BULK_CHUNK_PACING_MS / 1000) + activeChunkCount * 0.6));
      planEl.hidden = false;
      planEl.textContent = `チャンク送信プラン: ${checkedCount}件 → ${activeChunkCount}チャンク${skipNote} / KV書込 約${uploadPlan.batchKvWrites}回${savedNote} · 目安 ${estSec}秒`;
    } else {
      planEl.hidden = true;
    }
  }

  wrap.innerHTML = state.bulkChunks.map((chunk, cIdx) => {
    const chunkSelectedCount = chunk.filter((x) => x.selected).length;
    const allChecked = chunkSelectedCount === chunk.length;
    const isSkip = chunkSelectedCount === 0;
    const chunkPuts = isSkip
      ? 0
      : chunk.reduce((s, it) => s + (it.selected ? Math.max(1, estimateBulkItemKvPuts(it)) : 0), 0) + 1;
    const missingDexCount = chunk.filter((x) => x.selected && x.kind === 'costume' && !x.dex).length;
    const isCollapsed = state.bulkCollapsedChunks.has(cIdx);
    const itemsHtml = chunk.map((it) => renderBulkItemCard(it, state.bulkItems.indexOf(it))).join('');

    const warnTag = missingDexCount > 0 ? ` · ⚠️図鑑番号未入力 ${missingDexCount}件` : '';
    const metaText = isSkip ? '送信スキップ' : `KV約${chunkPuts}回${warnTag}`;
    return `
      <div class="bulk-chunk-card ${isCollapsed ? 'is-collapsed' : ''} ${isSkip ? 'is-skip-chunk' : ''}" data-chunk-idx="${cIdx}">
        <div class="bulk-chunk-head">
          <div class="bulk-chunk-head-left">
            <input type="checkbox" data-b-chunk-sel="${cIdx}" ${allChecked ? 'checked' : ''} ${state.bulkUploading ? 'disabled' : ''} aria-label="チャンク ${cIdx + 1} 全選択">
            <span class="bulk-chunk-title">チャンク ${cIdx + 1}/${state.bulkChunks.length}（${chunkSelectedCount}/${chunk.length}件）</span>
            <span class="bulk-chunk-meta mono">${metaText}</span>
          </div>
          <button class="btn btn-secondary btn-xs" type="button" data-b-chunk-toggle="${cIdx}">${isCollapsed ? '開く ▸' : '畳む ▾'}</button>
        </div>
        <div class="bulk-chunk-body">
          ${itemsHtml}
        </div>
      </div>
    `;
  }).join('');
}

// -------------------- Event Binding --------------------
function bindEvents() {
  $('#btn-test-conn').addEventListener('click', async () => {
    const url = normalizeUrl($('#inp-worker-url').value);
    const key = $('#inp-admin-key').value.trim();
    const st = $('#conn-test-msg');
    if (!url || !key) {
      st.className = 'status-msg is-err';
      st.textContent = '⚠️ Worker URL と ADMIN_KEY を入力してください';
      st.hidden = false;
      return;
    }
    state.workerUrl = url;
    state.adminKey = key;
    st.className = 'status-msg';
    st.textContent = '接続を確認中…';
    st.hidden = false;
    try {
      const res = await adminFetch('/catalog/admin/ping');
      state.kvMode = res.kvMode || '';
      state.workerVersion = res.workerVersion || '';
      state.aliasesVersion = res.aliasesVersion || '';
      updateConnSummary();
      renderCityDictSummary();
      const wkNote = res.workerVersion ? ` Worker ${res.workerVersion}` : ' (旧Worker: v1.5.5更新推奨)';
      st.className = 'status-msg is-ok';
      st.textContent = `✅ 接続OK [${res.kvMode}]${wkNote} 登録数: ${res.itemCount}件 (v${res.manifestVersion})`;
    } catch (err) {
      st.className = 'status-msg is-err';
      st.textContent = `❌ 接続エラー: ${err.message}`;
    }
  });

  $('#form-conn').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = normalizeUrl($('#inp-worker-url').value);
    const key = $('#inp-admin-key').value.trim();
    if (!url || !key) {
      showToast('Worker URL と ADMIN_KEY を入力してください');
      return;
    }
    state.workerUrl = url;
    state.adminKey = key;
    saveConnToStorage();
    await loadManifestFromServer();
    $('#conn-details').open = false;
  });

  $('#btn-clear-admin-key').addEventListener('click', () => {
    if (isAnyCatalogMutationInFlight()) {
      showToast(`${getActiveMutationLabel()}の実行中はログアウトできません`);
      return;
    }
    clearAdminSessionKey();
    state.manifest = { version: '0', updatedAt: '', aliasesVersion: '', items: [], thumbPacks: {} };
    state.workerVersion = '';
    state.aliasesVersion = '';
    state.cityDict = { version: '', updatedAt: '', status: '', parseError: '', entries: null, byteLength: 0, loaded: false };
    setLiveCityTuples(null);
    renderCityDictSummary();
    state.thumbCache.clear();
    renderCatalogList();
    showToast('管理者キーを消去しました');
  });

  $('#btn-reload-manifest').addEventListener('click', () => loadManifestFromServer());

  $$('.seg-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // List filters
  $('#inp-list-search').addEventListener('input', (e) => {
    state.listQuery = e.target.value;
    renderCatalogList();
  });
  $$('[data-kind-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.listFilter = btn.dataset.kindFilter;
      $$('[data-kind-filter]').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderCatalogList();
    });
  });

  $('#btn-open-new-editor').addEventListener('click', () => {
    resetEditor();
    openEditorModal();
  });

  $('#catalog-list-wrap').addEventListener('click', (e) => {
    const rowBtn = e.target.closest('[data-open-edit-id]');
    if (!rowBtn) return;
    const it = state.manifest.items.find((x) => x.id === rowBtn.dataset.openEditId);
    if (it) openEditorForItem(it);
  });

  // Editor Modal close controls
  $('#btn-editor-close').addEventListener('click', () => closeEditorModal());
  $('#editor-modal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeEditorModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#img-zoom-modal').hidden) {
      $('#img-zoom-modal').hidden = true;
      syncModalBodyLock();
    } else if (!$('#editor-modal').hidden) {
      closeEditorModal();
    }
  });

  // Logs & Quota controls
  $('#btn-fetch-quota').addEventListener('click', () => fetchKvQuota({ silent: false }));
  $('#btn-rebuild-packs').addEventListener('click', () => runThumbPackRebuild());
  $('#btn-scan-orphan-packs')?.addEventListener('click', () => scanOrphanPacks());
  $('#btn-cleanup-orphan-packs')?.addEventListener('click', () => runOrphanPackCleanup());
  $('#btn-copy-orphan-keys')?.addEventListener('click', async () => {
    const txt = (state.orphanPacks?.keys || []).join('\n');
    if (!txt) return;
    try {
      await navigator.clipboard.writeText(txt);
      showToast('未削除パックキーをコピーしました');
    } catch {
      showToast('コピーに失敗しました（欄内から手動選択してください）');
    }
  });
  $('#btn-clear-orphan-keys')?.addEventListener('click', () => {
    if (!confirm('端末内の未削除パック記録をクリアしますか？（KV上のデータは削除されません）')) return;
    clearOrphanPacksState();
    showToast('未削除パック記録をクリアしました');
  });
  $('#btn-city-dict-load')?.addEventListener('click', () => loadCityDictFromServer({ silent: false }));
  $('#btn-city-dict-seed-merge')?.addEventListener('click', async () => {
    if (!confirm(`内蔵の公式都市名辞書 ${CITY_ALIAS_COUNT}件 を KV（cat_city_aliases_v1）へマージ反映しますか？\n（既存KV上のカスタム追加都市は保持されます / KV書込 2回）`)) return;
    await saveCityDictToServer(BUILTIN_CITY_TUPLES, 'merge', `内蔵${CITY_ALIAS_COUNT}件マージ反映`);
  });
  $('#btn-city-dict-seed-replace')?.addEventListener('click', async () => {
    if (!confirm(`KV上の都市名辞書（cat_city_aliases_v1）をクリーンな内蔵 ${CITY_ALIAS_COUNT}件 で完全置換（replace）しますか？\n※部分登録・破損・旧不要行を一掃できますが、内蔵外のカスタム都市も上書きされます（独自都市を残す場合は下のJSON編集欄から置換してください / KV書込 2回）。`)) return;
    await saveCityDictToServer(BUILTIN_CITY_TUPLES, 'replace', `内蔵${CITY_ALIAS_COUNT}件で完全置換`);
  });
  $('#btn-city-dict-fill-builtin')?.addEventListener('click', () => {
    const rawBox = $('#inp-city-dict-raw');
    if (rawBox) {
      rawBox.value = JSON.stringify(BUILTIN_CITY_TUPLES, null, 2);
    }
    showToast(`内蔵${CITY_ALIAS_COUNT}件をJSON編集欄へセットしました（必要なら独自都市を追記して置換保存できます）`, 3800);
  });
  $('#btn-city-dict-export')?.addEventListener('click', () => exportCityDictJson());
  $('#btn-city-dict-add')?.addEventListener('click', async () => {
    const raw = ($('#inp-city-dict-add')?.value || '').trim();
    if (!raw) {
      showToast('追加する都市名の行を入力してください');
      return;
    }
    const rows = raw.split(/\r?\n/).map(parseCityAliasLine).filter(Boolean);
    if (!rows.length) {
      showToast('有効な行がありません（1行にカンマ区切りで2語以上必要です）');
      return;
    }
    const ok = await saveCityDictToServer(rows, 'merge', `都市 ${rows.length}行マージ追加`);
    if (ok && $('#inp-city-dict-add')) $('#inp-city-dict-add').value = '';
  });
  $('#btn-city-dict-replace')?.addEventListener('click', async () => {
    const raw = ($('#inp-city-dict-raw')?.value || '').trim();
    if (!raw) {
      showToast('置換するJSONを入力してください');
      return;
    }
    let parsed;
    try {
      const obj = JSON.parse(raw);
      parsed = Array.isArray(obj) ? obj : (Array.isArray(obj?.entries) ? obj.entries : null);
    } catch {
      showToast('JSONの形式が不正です');
      return;
    }
    if (!Array.isArray(parsed)) {
      showToast('配列 [[...], ...] または { entries: [...] } 形式で入力してください');
      return;
    }
    const validRows = sanitizeCityAliasEntriesClient(parsed);
    if (validRows.length === 0) {
      showToast('有効な都市行が0件のため置換できません（空配列・全無効による辞書消去を防止しました）', 4200);
      return;
    }
    const dropNote = parsed.length > validRows.length ? `（無効 ${parsed.length - validRows.length}行は除外）` : '';
    if (!confirm(`KV上の都市名辞書をこの ${validRows.length}件${dropNote} で全件置換しますか？（KV書込 2回）`)) return;
    await saveCityDictToServer(validRows, 'replace', `都市辞書 全文置換 (${validRows.length}件)`);
  });
  $('#btn-desync-repair')?.addEventListener('click', () => {
    switchTab('logs');
    runThumbPackRebuild();
  });
  $('#btn-clear-logs').addEventListener('click', () => {
    if (!state.logs.length) return;
    if (!confirm('端末内の操作履歴（最大10件）をすべて消去しますか？')) return;
    state.logs = [];
    saveOpLogs();
    renderLogsList();
    showToast('操作履歴を消去しました');
  });

  // Delete inside Edit Modal
  $('#btn-ed-delete').addEventListener('click', async () => {
    if (isAnyCatalogMutationInFlight()) {
      showToast(`${getActiveMutationLabel()}の実行中は削除できません`);
      return;
    }
    const id = state.editor.editId;
    if (!id) return;
    const it = state.manifest.items.find((x) => x.id === id);
    const targetName = it
      ? (it.kind === 'costume' ? `#${it.dex} ${it.label}` : it.label)
      : id;
    if (!confirm(`「${targetName}」をカタログから削除しますか？`)) return;
    const lockToken = acquireMutationLock('single_delete');
    if (!lockToken) return;
    try {
      const delRes = await adminFetch(`/catalog/admin/item/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        timeoutMs: TIMEOUT_DEFAULT_MS
      });
      const cleanRep = await handleMutationCleanupReports(delRes);
      recordOpLog({
        action: 'delete',
        target: targetName,
        status: cleanRep.hasWarnings ? 'partial' : 'ok',
        detail: `カタログから削除しました (id: ${id})${cleanRep.summary}`
      });
      showToast(cleanRep.hasWarnings ? `削除完了（${cleanRep.notes.join(' / ')}）` : '削除しました', cleanRep.hasWarnings ? 4000 : 2600);
      closeEditorModal();
      resetEditor();
      await loadManifestFromServer({ silent: true });
    } catch (err) {
      const cleanRep = await handleMutationCleanupReports(err?.data);
      const errDetail = `${err.message}${cleanRep.summary}`;
      recordOpLog({
        action: 'delete',
        target: targetName,
        status: 'error',
        detail: errDetail
      });
      showToast(`削除失敗: ${errDetail}`, 4000);
    } finally {
      releaseMutationLock(lockToken);
    }
  });
  // Bulk Delete Costumes Only (preserves all background items)
  $('#btn-bulk-delete-costumes')?.addEventListener('click', async () => {
    if (isAnyCatalogMutationInFlight()) {
      showToast(`${getActiveMutationLabel()}の実行中は一括削除できません`);
      return;
    }
    if (!state.workerUrl || !state.adminKey) {
      showToast('先に Worker へ接続してください');
      return;
    }
    const costumeItems = (state.manifest.items || []).filter((x) => x && x.kind === 'costume');
    const bgItemsCount = (state.manifest.items || []).filter((x) => x && x.kind === 'bg').length;
    if (!costumeItems.length) {
      showToast('削除対象の衣装ポケモンがありません');
      return;
    }
    const msg1 = `背景画像（${bgItemsCount}件）は残し、登録済みの衣装ポケモン（全${costumeItems.length}件）と関連アセットを KV から削除しますか？`;
    if (!confirm(msg1)) return;
    const msg2 = `【最終確認】衣装ポケモン ${costumeItems.length}件 を一括削除します。
※KV の Delete / Write 枠を消費します。よろしいですか？`;
    if (!confirm(msg2)) return;

    const lockToken = acquireMutationLock('bulk_delete_costumes');
    if (!lockToken) return;
    const stEl = $('#bulk-delete-costumes-status');
    if (stEl) {
      stEl.className = 'status-msg';
      stEl.textContent = `衣装を一括削除中…（対象 ${costumeItems.length}件）`;
      stEl.hidden = false;
    }

    let totalDeleted = 0;
    let totalAssetsDeleted = 0;
    let stepGuard = 0;
    const warnNotes = [];

    try {
      while (stepGuard < 200) {
        stepGuard++;
        const res = await adminFetch('/catalog/admin/delete-by-kind', {
          method: 'POST',
          timeoutMs: TIMEOUT_UPSERT_BATCH_MS,
          body: { kind: 'costume', maxChunk: 6 }
        });
        const delStep = Number(res?.deletedCount) || 0;
        const assetStep = Number(res?.deletedAssetCount) || 0;
        totalDeleted += delStep;
        totalAssetsDeleted += assetStep;
        const cleanRep = await handleMutationCleanupReports(res);
        if (cleanRep.hasWarnings) warnNotes.push(...cleanRep.notes);

        const remCostume = Number(res?.remainingCostumeCount) || 0;
        if (stEl) {
          stEl.textContent = `衣装を一括削除中…（削除済 ${totalDeleted}件 / 残り ${remCostume}件）`;
        }
        if (remCostume <= 0 || delStep <= 0) break;
        await sleepMs(450);
      }

      await loadManifestFromServer({ silent: true });
      const uniqueWarns = Array.from(new Set(warnNotes));
      const warnSuffix = uniqueWarns.length ? ` · ${uniqueWarns.join(' / ')}` : '';
      const summaryMsg = `衣装 ${totalDeleted}件を削除完了（アセット削除 ${totalAssetsDeleted}回 · 背景 ${bgItemsCount}件保持）${warnSuffix}`;
      if (stEl) {
        stEl.className = uniqueWarns.length ? 'status-msg is-err' : 'status-msg is-ok';
        stEl.textContent = `${uniqueWarns.length ? '⚠️' : '✅'} ${summaryMsg}`;
      }
      recordOpLog({
        action: 'delete',
        target: `衣装一括削除 (${totalDeleted}件)`,
        status: uniqueWarns.length ? 'partial' : 'ok',
        detail: summaryMsg
      });
      showToast(`衣装 ${totalDeleted}件を削除しました（背景は保持されています）`, 3600);
    } catch (err) {
      const cleanRep = await handleMutationCleanupReports(err?.data);
      const errDetail = `${err.message}${cleanRep.summary}`;
      if (stEl) {
        stEl.className = 'status-msg is-err';
        stEl.textContent = `❌ 衣装一括削除中断（削除済 ${totalDeleted}件）: ${errDetail}`;
      }
      recordOpLog({
        action: 'delete',
        target: `衣装一括削除 (削除済 ${totalDeleted}件)`,
        status: 'error',
        detail: errDetail
      });
      await loadManifestFromServer({ silent: true });
      showToast(`衣装一括削除エラー: ${errDetail}`, 4200);
    } finally {
      releaseMutationLock(lockToken);
    }
  });

  $('#btn-kind-costume').addEventListener('click', () => {
    state.editor.kind = 'costume';
    renderEditorState();
  });
  $('#btn-kind-bg').addEventListener('click', () => {
    state.editor.kind = 'bg';
    renderEditorState();
  });
  $('#btn-bg-location').addEventListener('click', () => {
    state.editor.bgKind = 'location';
    renderEditorState();
  });
  $('#btn-bg-special').addEventListener('click', () => {
    state.editor.bgKind = 'special';
    renderEditorState();
  });
  $('#btn-ed-city-aliases')?.addEventListener('click', () => {
    const label = $('#inp-ed-label').value.trim();
    const curAliases = $('#inp-ed-aliases').value.trim();
    const res = enrichCityAliases(label, curAliases, { maxAliases: 24 });
    if (!res.matchedCities.length) {
      showToast(`一致する都市名が見つかりませんでした（${getCityAliasesSource() === 'kv' ? 'KV辞書' : getCityAliasesSource() === 'kv+builtin' ? 'KV+内蔵補完' : '内蔵辞書'} ${getActiveCityAliasCount()}件）`);
      return;
    }
    $('#inp-ed-aliases').value = res.merged;
    const truncNote = res.truncated ? '（上限24件で調整）' : '';
    const unTransNote = res.hasUntranslatedOnly ? '（一部は公式データに他言語訳なし）' : '';
    if (res.addedCount > 0) {
      showToast(`都市一致「${res.matchedCities.slice(0, 2).join('・')}」: +${res.addedCount}件補完${unTransNote}${truncNote}`, 3800);
    } else {
      showToast(`都市一致「${res.matchedCities.slice(0, 2).join('・')}」: 補完済みの状態です${unTransNote}${truncNote}`, 3200);
    }
  });
  $('#btn-bulk-city-aliases')?.addEventListener('click', () => {
    if (isAnyCatalogMutationInFlight()) return;
    let touched = 0;
    let totalAdded = 0;
    let truncItems = 0;
    for (const it of state.bulkItems) {
      const res = enrichCityAliases(it.label, it.aliases, { maxAliases: 24 });
      if (res.addedCount > 0) {
        it.aliases = res.merged;
        touched++;
        totalAdded += res.addedCount;
        if (res.truncated) truncItems++;
      }
    }
    renderBulkQueue();
    if (touched > 0) {
      const tNote = truncItems > 0 ? `（うち上限24件調整 ${truncItems}件）` : '';
      showToast(`${touched}件へ計 +${totalAdded}件の都市名エイリアスを補完しました${tNote}`, 3800);
    } else {
      showToast('新規に補完できる都市名はありませんでした（一致なしまたは補完済み）');
    }
  });
  $('#bulk-city-aliases-list')?.addEventListener('change', (e) => {
    const cb = e.target;
    if (cb?.dataset?.bCitySel === undefined) return;
    const idx = Number(cb.dataset.bCitySel);
    if (state.bulkCityAliases?.newItems?.[idx]) {
      state.bulkCityAliases.newItems[idx].selected = Boolean(cb.checked);
      renderBulkCityAliasesBox();
    }
  });
  $('#btn-bulk-city-save-now')?.addEventListener('click', () => saveSelectedBulkCityAliases({ acquireLock: true }));
  $('#btn-bulk-city-clear')?.addEventListener('click', () => {
    state.bulkCityAliasRawRows = [];
    state.bulkCityAliases = { newItems: [], duplicateItems: [], source: getCityAliasesSource(), activeCount: getActiveCityAliasCount() };
    const stEl = $('#bulk-city-aliases-status');
    if (stEl) stEl.hidden = true;
    renderBulkCityAliasesBox();
  });
  $$('[data-quick-dex]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('#inp-ed-dex').value = btn.dataset.quickDex;
    });
  });

  $('#btn-pick-main-img').addEventListener('click', () => {
    $('#inp-ed-img').value = '';
    $('#inp-ed-img').click();
  });
  $('#inp-ed-img').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const pair = await generateTwoStageFromBlob(file, state.editor.kind);
      state.editor.thumbDataUrl = pair.thumbDataUrl;
      state.editor.stdDataUrl = pair.stdDataUrl;
      if (!$('#inp-ed-label').value.trim()) {
        const cleaned = cleanLabelFromFilename(file.name);
        if (cleaned) $('#inp-ed-label').value = cleaned;
      }
      renderEditorState();
    } catch {
      showToast('画像の読み込みに失敗しました');
    }
  });

  $('#btn-pick-shiny-img').addEventListener('click', () => {
    $('#inp-ed-shiny-img').value = '';
    $('#inp-ed-shiny-img').click();
  });
  $('#inp-ed-shiny-img').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const pair = await generateTwoStageFromBlob(file, 'costume');
      state.editor.shinyThumbDataUrl = pair.thumbDataUrl;
      state.editor.shinyStdDataUrl = pair.stdDataUrl;
      state.editor.clearShiny = false;
      renderEditorState();
    } catch {
      showToast('色違い画像の読み込みに失敗しました');
    }
  });
  $('#btn-clear-shiny-img').addEventListener('click', () => {
    state.editor.shinyThumbDataUrl = '';
    state.editor.shinyStdDataUrl = '';
    state.editor.existingShinyThumbUrl = '';
    state.editor.existingShinyStdUrl = '';
    state.editor.loadingShiny = false;
    state.editor.clearShiny = true;
    renderEditorState();
  });

  [
    ['#prev-main-thumb', '#info-main-thumb'],
    ['#prev-main-std', '#info-main-std'],
    ['#prev-shiny-thumb', '#info-shiny-thumb'],
    ['#prev-shiny-std', '#info-shiny-std']
  ].forEach(([imgSel, infoSel]) => {
    $(imgSel)?.addEventListener('click', () => {
      openEditorImageZoom($(imgSel), $(infoSel)?.textContent || '');
    });
  });
  $('#btn-img-zoom-close')?.addEventListener('click', () => {
    $('#img-zoom-modal').hidden = true;
    syncModalBodyLock();
  });
  $('#img-zoom-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) {
      $('#img-zoom-modal').hidden = true;
      syncModalBodyLock();
    }
  });

  $('#btn-ed-submit').addEventListener('click', async () => {
    if (isAnyCatalogMutationInFlight()) {
      showToast(`${getActiveMutationLabel()}の実行中は登録・編集できません`);
      return;
    }
    const ed = state.editor;
    const label = $('#inp-ed-label').value.trim();
    const aliases = $('#inp-ed-aliases').value.trim();
    const dex = parseInt($('#inp-ed-dex').value, 10) || 0;
    if (ed.kind === 'costume' && !dex) {
      showToast('図鑑番号を入力してください');
      return;
    }
    if (!label && !aliases) {
      showToast('ラベルまたはエイリアスを入力してください');
      return;
    }
    const hasNormUpload = Boolean(ed.thumbDataUrl && ed.stdDataUrl);
    const hasShinyUpload = Boolean(ed.shinyThumbDataUrl && ed.shinyStdDataUrl);
    if (!ed.editId && !hasNormUpload && !(ed.kind === 'costume' && hasShinyUpload)) {
      showToast(ed.kind === 'costume' ? '通常画像または色違い画像を選択してください' : '画像を選択してください');
      return;
    }
    let effectiveEditId = ed.editId || '';
    if (!effectiveEditId) {
      const firstAlias = aliases.split(/[,、\n]+/).map((s) => s.trim()).find(Boolean) || '';
      if (ed.kind === 'bg') {
        const dupBg = findDuplicateBgInManifest(label || firstAlias);
        if (dupBg) {
          const okOverwrite = confirm(
            `「${dupBg.label}」(id: ${dupBg.id}) と同名の背景がすでにカタログに登録されています。\n\n・OK：既存アイテム（${dupBg.id}）を上書き更新する\n・キャンセル：登録を中止して戻る`
          );
          if (!okOverwrite) return;
          effectiveEditId = dupBg.id;
        }
      } else if (ed.kind === 'costume') {
        const dupCostume = findDuplicateCostumeInManifest(dex, label || firstAlias);
        if (dupCostume) {
          const okOverwrite = confirm(
            `「#${dupCostume.dex} ${dupCostume.label}」(id: ${dupCostume.id}) と同じ図鑑番号・ラベルの衣装がすでにカタログに登録されています。\n\n・OK：既存アイテム（${dupCostume.id}）を上書き更新する\n・キャンセル：登録を中止して戻る`
          );
          if (!okOverwrite) return;
          effectiveEditId = dupCostume.id;
        }
      }
    }
    const isEdit = Boolean(effectiveEditId);
    const targetName = ed.kind === 'costume' ? `#${dex} ${label || aliases}` : (label || aliases);
    const lockToken = acquireMutationLock('single_save');
    if (!lockToken) return;
    try {
      const res = await adminFetch('/catalog/admin/upsert', {
        method: 'POST',
        timeoutMs: TIMEOUT_UPSERT_SINGLE_MS,
        body: {
          id: effectiveEditId || undefined,
          kind: ed.kind,
          dex: ed.kind === 'costume' ? dex : 0,
          bgKind: ed.kind === 'bg' ? ed.bgKind : '',
          label,
          aliases,
          thumbDataUrl: ed.thumbDataUrl || undefined,
          stdDataUrl: ed.stdDataUrl || undefined,
          shinyThumbDataUrl: ed.shinyThumbDataUrl || undefined,
          shinyStdDataUrl: ed.shinyStdDataUrl || undefined,
          clearShiny: ed.clearShiny
        }
      });
      const cleanRep = await handleMutationCleanupReports(res);
      const imgSummary = hasNormUpload && hasShinyUpload
        ? '通常＋色違い画像更新'
        : hasNormUpload
          ? '通常画像更新'
          : hasShinyUpload
            ? '色違い画像更新'
            : ed.clearShiny
              ? '色違い画像解除'
              : 'テキスト項目のみ更新';
      const packWarn = res?.packSyncOk === false
        ? ` · ⚠️パック未同期（${(res.packWarnings || []).join(', ') || '再構築推奨'}）`
        : '';
      const hasAnyWarn = res?.packSyncOk === false || cleanRep.hasWarnings;
      recordOpLog({
        action: isEdit ? 'update' : 'create',
        target: targetName,
        status: hasAnyWarn ? 'partial' : 'ok',
        detail: `${isEdit ? '更新完了' : '新規登録完了'}（${imgSummary}${res?.item?.id ? ` · id:${res.item.id}` : ''}）${packWarn}${cleanRep.summary}`
      });
      showToast(
        res?.packSyncOk === false
          ? '登録は完了しましたが、サムネパックの更新に失敗しました（パック再構築を推奨）'
          : cleanRep.hasWarnings
            ? `保存完了（${cleanRep.notes.join(' / ')}）`
            : (isEdit ? '更新しました！' : 'カタログに登録しました！'),
        hasAnyWarn ? 4200 : 2400
      );
      closeEditorModal();
      resetEditor();
      await loadManifestFromServer({ silent: true });
    } catch (err) {
      const cleanRep = await handleMutationCleanupReports(err?.data);
      const errDetail = `${err.message}${cleanRep.summary}`;
      recordOpLog({
        action: isEdit ? 'update' : 'create',
        target: targetName,
        status: 'error',
        detail: errDetail
      });
      showToast(`保存エラー: ${errDetail}`, 4200);
    } finally {
      releaseMutationLock(lockToken);
    }
  });

  // Bulk ZIP + CSV
  const promptPre = $('#bulk-prompt-preview');
  if (promptPre) promptPre.textContent = getRoCatalogAssetPrompt();

  $('#btn-bulk-copy-prompt')?.addEventListener('click', async () => {
    const text = getRoCatalogAssetPrompt();
    try {
      await navigator.clipboard.writeText(text);
      showToast(`📋 ROアセット作成プロンプトをコピーしました（報告言語: ${getOsReportLanguageName()}）`, 3200);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('📋 プロンプトをコピーしました');
    }
  });

  $('#btn-bulk-pick').addEventListener('click', () => {
    if (isAnyCatalogMutationInFlight()) {
      showToast(`${getActiveMutationLabel()}の実行中はファイルを追加できません`);
      return;
    }
    $('#inp-bulk-files').value = '';
    $('#inp-bulk-files').click();
  });
  function parseCsvHintsText(csvText) {
    const csvByFile = new Map();
    let detectedFormat = '';
    if (!csvText) return { csvByFile, detectedFormat };
    const lines = csvText.replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      const cols = parseCsvLine(line);
      if (cols.length < 6) continue;
      const c0Low = (cols[0] || '').toLowerCase();
      const c1Low = (cols[1] || '').toLowerCase();

      if (c0Low === 'filename' || c0Low === 'file_name' || c0Low === 'type') continue;

      // Format A: Dedicated 7-col (or 6-col) RO Catalog CSV
      if ((c1Low === 'bg' || c1Low === 'costume') && /\.(png|jpe?g|webp)$/i.test(c0Low)) {
        detectedFormat = '7col';
        const fname = c0Low.split('/').pop();
        const kind = c1Low;
        const bgKindRaw = (cols[2] || '').toLowerCase();
        const bgKind = bgKindRaw.includes('special') ? 'special' : 'location';
        const dex = kind === 'costume' ? (parseInt(cols[3], 10) || guessDexFromText(fname)) : 0;
        let shiny = false;
        let label = '';
        let aliases = '';
        if (cols.length >= 7) {
          shiny = kind === 'costume' && (parseTruthyShiny(cols[4]) || detectShinyFromFilename(fname));
          label = cols[5] || cleanLabelFromFilename(fname);
          aliases = cols.slice(6).join(', ').trim() || label;
        } else {
          shiny = kind === 'costume' && detectShinyFromFilename(fname);
          label = cols[4] || cleanLabelFromFilename(fname);
          aliases = cols[5] || label;
        }
        csvByFile.set(fname, { kind, bgKind, dex, shiny, label, aliases });
        continue;
      }

      // Format B: Legacy 11-col PokéTrade CSV
      if (cols.length >= 10) {
        if (!detectedFormat) detectedFormat = '11col';
        const poke = cols[1] || '';
        const form = cols[2] || '';
        const shiny = parseTruthyShiny(cols[3]);
        const bgType = (cols[4] || '').toLowerCase();
        const note = cols[8] || '';
        const imgCol = (cols[9] || '').toLowerCase().split('/').pop();
        const bgCol = (cols[10] || '').toLowerCase().split('/').pop();
        if (imgCol) {
          csvByFile.set(imgCol, {
            kind: 'costume',
            bgKind: '',
            dex: guessDexFromText(poke),
            shiny: shiny || detectShinyFromFilename(imgCol),
            label: form && form.toLowerCase() !== 'normal' ? form : cleanLabelFromFilename(imgCol),
            aliases: [form, note, cleanLabelFromFilename(imgCol)].filter(Boolean).join(', ')
          });
        }
        if (bgCol) {
          csvByFile.set(bgCol, {
            kind: 'bg',
            bgKind: bgType.includes('special') || bgCol.includes('special') ? 'special' : 'location',
            dex: 0,
            shiny: false,
            label: note || cleanLabelFromFilename(bgCol),
            aliases: [note, cleanLabelFromFilename(bgCol)].filter(Boolean).join(', ')
          });
        }
      }
    }
    return { csvByFile, detectedFormat };
  }

  $('#inp-bulk-files').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    if (isAnyCatalogMutationInFlight()) {
      showToast(`${getActiveMutationLabel()}の実行中はキューを変更できません`);
      return;
    }
    const prog = $('#bulk-progress');
    prog.hidden = false;
    prog.className = 'status-msg';
    prog.textContent = 'ファイル展開・チャンク生成中…';

    // Support multiple ZIPs + standalone CSVs + loose images without cross-ZIP CSV collisions
    const rawEntries = []; // { name, blob, localCsvByFile, sourceZip, sourceBatchId }
    const globalCsvTexts = [];
    const extractedCityAliasRows = [];
    let cityAliasCsvCount = 0;
    let csvFileCount = 0;
    let detectedFormat = '';
    const batchTs = Date.now();
    const looseBatchId = `img_${batchTs}`;
    let zipSeq = 0;
    let looseImgCount = 0;

    for (const f of files) {
      if (/\.zip$/i.test(f.name) || f.type.includes('zip')) {
        zipSeq++;
        const zipBatchId = `zip_${batchTs}_${zipSeq}`;
        const res = await extractZip(f);
        if (res.cityAliasCsvTexts && res.cityAliasCsvTexts.length) {
          cityAliasCsvCount += res.cityAliasCsvTexts.length;
          for (const ct of res.cityAliasCsvTexts) {
            extractedCityAliasRows.push(...parseCityAliasCsvText(ct));
          }
        }
        let localCsvByFile = null;
        if (res.csvTexts && res.csvTexts.length) {
          csvFileCount += res.csvTexts.length;
          const joined = res.csvTexts.join('\n');
          globalCsvTexts.push(joined);
          const parsed = parseCsvHintsText(joined);
          localCsvByFile = parsed.csvByFile;
          if (parsed.detectedFormat === '7col' || !detectedFormat) {
            detectedFormat = parsed.detectedFormat;
          }
        }
        for (const im of res.images) {
          rawEntries.push({
            name: im.name,
            blob: im.blob,
            localCsvByFile,
            sourceZip: f.name,
            sourceBatchId: zipBatchId
          });
        }
      } else if (/\.csv$/i.test(f.name)) {
        const txt = (await f.text()).replace(/^\uFEFF/, '').trim();
        if (txt) {
          if (isCityAliasCsvFilename(f.name)) {
            cityAliasCsvCount += 1;
            extractedCityAliasRows.push(...parseCityAliasCsvText(txt));
          } else {
            csvFileCount += 1;
            globalCsvTexts.push(txt);
          }
        }
      } else if (f.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(f.name)) {
        looseImgCount++;
        rawEntries.push({
          name: f.name,
          blob: f,
          localCsvByFile: null,
          sourceZip: '',
          sourceBatchId: looseBatchId
        });
      }
    }
    if (looseImgCount > 0) {
      const looseLabel = `個別画像 (${looseImgCount}枚)`;
      for (const ent of rawEntries) {
        if (ent.sourceBatchId === looseBatchId) ent.sourceZip = looseLabel;
      }
    }

    const globalParsed = parseCsvHintsText(globalCsvTexts.join('\n'));
    if (globalParsed.detectedFormat === '7col' || !detectedFormat) {
      detectedFormat = globalParsed.detectedFormat;
    }

    // Generate two-stage images, auto-pair Normal+Shiny costumes, and deduplicate/guard backgrounds
    const prepared = [];
    const costumePairMap = new Map();
    const bgBatchMap = new Map();
    let pairedCount = 0;
    let bgBatchDedupCount = 0;
    let bgExistingDupCount = 0;
    let costumeExistingDupCount = 0;

    for (let i = 0; i < rawEntries.length; i++) {
      if (i === 0 || (i + 1) % 6 === 0 || i + 1 === rawEntries.length) {
        prog.textContent = `ファイル展開・チャンク生成中… (${i + 1}/${rawEntries.length})`;
        await sleepMs(0);
      }
      const ent = rawEntries[i];
      const baseName = ent.name.split('/').pop();
      const low = baseName.toLowerCase();
      const hint = ent.localCsvByFile?.get(low) || globalParsed.csvByFile.get(low);
      const isBg = hint ? hint.kind === 'bg' : /^bg(?:[_\-]|$)/i.test(baseName);
      const bgKind = hint?.bgKind || (low.includes('special') ? 'special' : 'location');
      const kind = isBg ? 'bg' : 'costume';
      const isShiny = kind === 'costume' && (hint ? Boolean(hint.shiny) : detectShinyFromFilename(baseName));
      const pair = await generateTwoStageFromBlob(ent.blob, kind);
      const cleanName = cleanLabelFromFilename(baseName);
      const dex = hint?.dex || (isBg ? 0 : guessDexFromText(baseName));
      const label = hint?.label || cleanName || baseName;
      const aliases = hint?.aliases || cleanName;

      if (kind === 'costume') {
        const pairKey = `${dex}:${normalizePairKeyLabel(label)}`;
        const existing = costumePairMap.get(pairKey);
        if (existing) {
          if (isShiny && !existing.shinyThumbDataUrl) {
            existing.shinyThumbDataUrl = pair.thumbDataUrl;
            existing.shinyStdDataUrl = pair.stdDataUrl;
            existing.fileName = `${existing.fileName} + ${baseName}`;
            existing.aliases = mergeAliasStrings(existing.aliases, aliases);
            pairedCount++;
            continue;
          }
          if (!isShiny && !existing.thumbDataUrl) {
            existing.thumbDataUrl = pair.thumbDataUrl;
            existing.stdDataUrl = pair.stdDataUrl;
            existing.fileName = `${baseName} + ${existing.fileName}`;
            existing.aliases = mergeAliasStrings(aliases, existing.aliases);
            pairedCount++;
            continue;
          }
        }
        const existingManifestCostume = findDuplicateCostumeInManifest(dex, label);
        if (existingManifestCostume) costumeExistingDupCount++;
        const entry = {
          selected: !existingManifestCostume,
          overwriteId: '',
          dupBgMode: existingManifestCostume ? 'skip' : '',
          fileName: baseName,
          sourceZip: ent.sourceZip || '一括投入',
          sourceBatchId: ent.sourceBatchId || looseBatchId,
          kind: 'costume',
          bgKind: '',
          dex,
          label,
          aliases,
          thumbDataUrl: isShiny ? '' : pair.thumbDataUrl,
          stdDataUrl: isShiny ? '' : pair.stdDataUrl,
          shinyThumbDataUrl: isShiny ? pair.thumbDataUrl : '',
          shinyStdDataUrl: isShiny ? pair.stdDataUrl : ''
        };
        if (pairKey !== '0:') costumePairMap.set(pairKey, entry);
        prepared.push(entry);
      } else {
        const bgKey = normalizePairKeyLabel(label);
        const batchExisting = bgKey ? bgBatchMap.get(bgKey) : null;
        if (batchExisting) {
          batchExisting.aliases = mergeAliasStrings(batchExisting.aliases, aliases);
          batchExisting.fileName = `${batchExisting.fileName} + ${baseName}`;
          bgBatchDedupCount++;
          continue;
        }
        const existingManifestBg = findDuplicateBgInManifest(label);
        if (existingManifestBg) bgExistingDupCount++;
        const bgEntry = {
          selected: !existingManifestBg,
          overwriteId: '',
          dupBgMode: existingManifestBg ? 'skip' : '',
          fileName: baseName,
          sourceZip: ent.sourceZip || '一括投入',
          sourceBatchId: ent.sourceBatchId || looseBatchId,
          kind: 'bg',
          bgKind,
          dex: 0,
          label,
          aliases,
          thumbDataUrl: pair.thumbDataUrl,
          stdDataUrl: pair.stdDataUrl,
          shinyThumbDataUrl: '',
          shinyStdDataUrl: ''
        };
        if (bgKey) bgBatchMap.set(bgKey, bgEntry);
        prepared.push(bgEntry);
      }
    }

    // Unconditionally partition into chunks immediately upon receipt
    state.bulkItems = prepared;
    state.bulkZipStats = {};
    for (const it of prepared) {
      const bid = it.sourceBatchId || looseBatchId;
      if (!state.bulkZipStats[bid]) {
        state.bulkZipStats[bid] = {
          zipName: it.sourceZip || '一括投入',
          totalInitial: 0,
          okCount: 0,
          errCount: 0,
          kvWrites: 0,
          lastErr: ''
        };
      }
      state.bulkZipStats[bid].totalInitial++;
    }
    const initPlan = planBulkUploadChunks(prepared);
    state.bulkChunks = initPlan.chunks;
    state.bulkCollapsedChunks.clear();
    if (initPlan.chunks.length > 3) {
      initPlan.chunks.forEach((ch, cIdx) => {
        const hasMissingDex = ch.some((x) => x.kind === 'costume' && !x.dex);
        if (cIdx > 0 && !hasMissingDex) {
          state.bulkCollapsedChunks.add(cIdx);
        }
      });
    }

    if (extractedCityAliasRows.length > 0 || cityAliasCsvCount > 0) {
      state.bulkCityAliasRawRows = extractedCityAliasRows;
      const cityStEl = $('#bulk-city-aliases-status');
      if (cityStEl) cityStEl.hidden = true;
      refreshBulkCityAliasClassification({ preserveSelection: false });
    }
    prog.hidden = true;
    renderBulkRetryGuide({ hasError: false, hasAmbiguous: false });
    renderBulkQueue();
    const csvCntSuffix = csvFileCount > 1 ? ` ${csvFileCount}件` : '';
    const fmtTag = detectedFormat === '7col'
      ? ` (専用7列CSV${csvCntSuffix}読込)`
      : detectedFormat === '11col'
        ? ` (11列CSV${csvCntSuffix}読込)`
        : '';
    const pairTag = pairedCount > 0 ? ` · 通常/色違い ${pairedCount}組を自動統合` : '';
    const bgBatchTag = bgBatchDedupCount > 0 ? ` · 同名背景 ${bgBatchDedupCount}件を統合` : '';
    const bgDupTag = (bgExistingDupCount > 0 ? ` · ⚠️既存重複背景 ${bgExistingDupCount}件をスキップ設定` : '') + (costumeExistingDupCount > 0 ? ` · ⚠️既存重複衣装 ${costumeExistingDupCount}件をスキップ設定` : '');
    const cityNewCnt = state.bulkCityAliases?.newItems?.length || 0;
    const cityDupCnt = state.bulkCityAliases?.duplicateItems?.length || 0;
    const cityTag = cityAliasCsvCount > 0
      ? ` · 🌐都市辞書 新規${cityNewCnt}件/重複スキップ${cityDupCnt}件`
      : '';
    if (prepared.length === 0 && cityAliasCsvCount > 0) {
      showToast(`city_aliases.csv を読込: 新規 ${cityNewCnt}件 / 既存重複 ${cityDupCnt}件スキップ`, 4200);
    } else {
      showToast(`${prepared.length}件を ${initPlan.chunks.length}チャンクへ分割しました${fmtTag}${pairTag}${bgBatchTag}${bgDupTag}${cityTag}`, 4400);
    }
  });

  $('#bulk-queue-wrap').addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('[data-b-chunk-toggle]');
    if (!toggleBtn) return;
    const cIdx = Number(toggleBtn.dataset.bChunkToggle);
    if (state.bulkCollapsedChunks.has(cIdx)) state.bulkCollapsedChunks.delete(cIdx);
    else state.bulkCollapsedChunks.add(cIdx);
    renderBulkQueue();
  });

  $('#bulk-queue-wrap').addEventListener('change', (e) => {
    if (state.bulkUploading) return;
    const t = e.target;
    if (t.dataset.bChunkSel !== undefined) {
      const cIdx = Number(t.dataset.bChunkSel);
      const chunk = state.bulkChunks[cIdx] || [];
      for (const it of chunk) applyBulkItemSelection(it, t.checked);
      renderBulkQueue();
    } else if (t.dataset.bSel !== undefined) {
      const it = state.bulkItems[Number(t.dataset.bSel)];
      applyBulkItemSelection(it, t.checked);
      renderBulkQueue();
    } else if (t.dataset.bDupMode !== undefined) {
      const it = state.bulkItems[Number(t.dataset.bDupMode)];
      const mode = t.value;
      const dupId = t.dataset.dupBgId || '';
      it.dupBgMode = mode;
      if (mode === 'skip') {
        it.selected = false;
        it.overwriteId = '';
      } else if (mode === 'overwrite') {
        it.selected = true;
        it.overwriteId = dupId;
      } else {
        it.selected = true;
        it.overwriteId = '';
      }
      it.opRev = (Number(it.opRev) || 1) + 1;
      renderBulkQueue();
    } else if (t.dataset.bKind !== undefined) {
      const it = state.bulkItems[Number(t.dataset.bKind)];
      if (t.value === 'costume') {
        it.kind = 'costume';
        applyBulkItemSelection(it, it.selected);
      } else {
        it.kind = 'bg';
        it.bgKind = t.value;
        applyBulkItemSelection(it, it.selected);
      }
      it.opRev = (Number(it.opRev) || 1) + 1;
      renderBulkQueue();
    } else if (t.dataset.bLabel !== undefined || t.dataset.bDex !== undefined) {
      const idxKey = t.dataset.bLabel !== undefined ? t.dataset.bLabel : t.dataset.bDex;
      const it = state.bulkItems[Number(idxKey)];
      if (it) {
        const dup = findDuplicateItemInManifest(it);
        if (dup) {
          if (it.selected && it.dupBgMode !== 'new') {
            it.dupBgMode = 'overwrite';
            it.overwriteId = dup.id;
          } else if (!it.selected) {
            it.dupBgMode = 'skip';
            it.overwriteId = '';
          }
        } else {
          it.dupBgMode = '';
          it.overwriteId = '';
        }
        renderBulkQueue();
      }
    }
  });
  $('#bulk-queue-wrap').addEventListener('input', (e) => {
    if (state.bulkUploading) return;
    const t = e.target;
    if (t.dataset.bLabel !== undefined) {
      const it = state.bulkItems[Number(t.dataset.bLabel)];
      it.label = t.value;
      it.opRev = (Number(it.opRev) || 1) + 1;
    }
    if (t.dataset.bDex !== undefined) {
      const it = state.bulkItems[Number(t.dataset.bDex)];
      it.dex = parseInt(t.value, 10) || 0;
      it.opRev = (Number(it.opRev) || 1) + 1;
    }
    if (t.dataset.bAliases !== undefined) {
      const it = state.bulkItems[Number(t.dataset.bAliases)];
      it.aliases = t.value;
      it.opRev = (Number(it.opRev) || 1) + 1;
    }
  });

  $('#btn-bulk-upload').addEventListener('click', async () => {
    if (isAnyCatalogMutationInFlight()) {
      showToast(`${getActiveMutationLabel()}の実行中は一括登録できません`);
      return;
    }
    const uploadPlan = summarizeSelectedBulkChunks(state.bulkChunks);
    if (!uploadPlan.selectedCount) return;
    for (const entry of uploadPlan.activeChunks) {
      for (const it of entry.items) {
        if (it.kind === 'costume' && !it.dex) {
          showToast(`チャンク ${entry.chunkNo} の衣装「${it.label}」の図鑑番号を入力してください`, 3500);
          return;
        }
      }
    }
    const lockToken = acquireMutationLock('bulk');
    if (!lockToken) return;
    const prog = $('#bulk-progress');
    renderBulkQueue();
    prog.hidden = false;
    prog.className = 'status-msg';

    // Option A: Upload strictly along the exact displayed chunk frames (skipping 0-selected chunks)
    const activeChunks = uploadPlan.activeChunks;
    const succeededSet = new Set();
    let okCount = 0;
    let mutatedTotal = 0;
    let dupSkippedTotal = 0;
    let errCount = 0;
    let totalKvWrites = 0;
    let packSyncWarnCount = 0;
    let hadAmbiguousError = false;
    let abortedUnsupported = false;
    let lastErrMsg = '';

    const touchedBatchIds = new Set();
    const runBatchResults = new Map(); // batchId -> { ok, mutated, dupSkipped, err, kvWrites, lastErr }
    const ensureRunBatch = (it) => {
      const bid = it.sourceBatchId || 'bulk_default';
      touchedBatchIds.add(bid);
      if (!runBatchResults.has(bid)) {
        runBatchResults.set(bid, { ok: 0, mutated: 0, dupSkipped: 0, err: 0, kvWrites: 0, lastErr: '' });
      }
      if (!state.bulkZipStats[bid]) {
        state.bulkZipStats[bid] = {
          zipName: it.sourceZip || '一括投入',
          totalInitial: 0,
          okCount: 0,
          dupSkippedCount: 0,
          errCount: 0,
          kvWrites: 0,
          lastErr: ''
        };
      }
      return { bid, cur: runBatchResults.get(bid) };
    };

    async function postChunkWithRetry(body) {
      let attempt = 0;
      while (true) {
        try {
          return await adminFetch('/catalog/admin/upsert-batch', {
            method: 'POST',
            body,
            timeoutMs: TIMEOUT_UPSERT_BATCH_MS
          });
        } catch (err) {
          // Never blindly auto-retry on timeout/network/502 because the server may have already written KV.
          // Only retry clear pre-commit throttling/unavailability (429 / 503).
          const isPreCommitRetry = err?.status === 429 || err?.status === 503;
          const maxRetries = isPreCommitRetry ? 2 : 0;
          if (attempt >= maxRetries) throw err;
          attempt++;
          const waitMs = attempt === 1 ? 2200 : 4000;
          prog.textContent = `混雑エラー (${err.status}) — ${(waitMs / 1000).toFixed(1)}秒後に自動リトライ (${attempt}/${maxRetries})…`;
          await sleepMs(waitMs);
        }
      }
    }

    for (let i = 0; i < activeChunks.length; i++) {
      const entry = activeChunks[i];
      const chunk = entry.items;
      prog.textContent = `チャンク ${entry.chunkNo}/${entry.totalChunks} を登録中… (${i + 1}/${activeChunks.length}送信目 · 今回 ${chunk.length}件 / 完了 ${okCount}件)`;
      try {
        const payloadItems = chunk.map(toBulkPayloadItem);
        const sentRevByItem = new Map();
        for (let j = 0; j < chunk.length; j++) {
          sentRevByItem.set(chunk[j], payloadItems[j].opRev);
        }
        const res = await postChunkWithRetry({
          items: payloadItems
        });
        const chunkKv = Number(res?.kvWrites) || 0;
        totalKvWrites += chunkKv;
        if (res?.packSyncOk === false) packSyncWarnCount++;
        const resClean = await handleMutationCleanupReports(res);
        if (resClean.hasWarnings) {
          packSyncWarnCount++;
          lastErrMsg = resClean.notes.join(' / ');
        }
        const resList = Array.isArray(res?.results) ? res.results : [];
        const chunkBatchSet = new Set();
        for (let j = 0; j < chunk.length; j++) {
          const r = resList[j];
          const { bid, cur } = ensureRunBatch(chunk[j]);
          chunkBatchSet.add(bid);
          if (r && r.ok) {
            const currentRev = Math.max(1, Number(chunk[j].opRev) || 1);
            if (currentRev === sentRevByItem.get(chunk[j])) {
              succeededSet.add(chunk[j]);
            }
            okCount++;
            cur.ok++;
            if (r.duplicateSkipped) {
              dupSkippedTotal++;
              cur.dupSkipped++;
            } else {
              mutatedTotal++;
              cur.mutated++;
            }
          } else {
            errCount++;
            cur.err++;
            if (r?.error) {
              lastErrMsg = r.error;
              cur.lastErr = r.error;
            }
          }
        }
        const perBatchKv = chunkBatchSet.size ? Math.round(chunkKv / chunkBatchSet.size) : 0;
        for (const bid of chunkBatchSet) {
          runBatchResults.get(bid).kvWrites += perBatchKv;
        }
      } catch (err) {
        if (err?.status === 404) {
          abortedUnsupported = true;
          lastErrMsg = '接続先 Worker がチャンク一括API未対応です（worker.js v1.5.5 をデプロイしてください）';
          for (let rem = i; rem < activeChunks.length; rem++) {
            for (const it of activeChunks[rem].items) {
              const { cur } = ensureRunBatch(it);
              cur.err++;
              cur.lastErr = lastErrMsg;
              errCount++;
            }
          }
          break;
        }
        const errClean = await handleMutationCleanupReports(err?.data);
        const isAmbiguous = Boolean(err?.isTimeout || err?.isNetwork || err?.status === 502);
        if (isAmbiguous) hadAmbiguousError = true;
        const baseMsg = isAmbiguous
          ? `${err?.message || '通信エラー'}（サーバー側で登録済みの可能性があります。一覧更新で確認してください／再送時は同一操作IDで重複登録を防止します）`
          : (err?.message || '通信エラー');
        const msg = `${baseMsg}${errClean.summary}`;
        lastErrMsg = msg;
        for (const it of chunk) {
          const { cur } = ensureRunBatch(it);
          cur.err++;
          cur.lastErr = msg;
          errCount++;
        }
      }
      if (i + 1 < activeChunks.length) {
        await sleepMs(BULK_CHUNK_PACING_MS);
      }
    }

    try {
      if (succeededSet.size > 0) {
        state.bulkItems = state.bulkItems.filter((it) => !succeededSet.has(it));
        state.bulkChunks = state.bulkItems.length ? planBulkUploadChunks(state.bulkItems).chunks : [];
        state.bulkCollapsedChunks.clear();
      }

      for (const bid of touchedBatchIds) {
        const st = state.bulkZipStats[bid];
        const cur = runBatchResults.get(bid) || { ok: 0, mutated: 0, dupSkipped: 0, err: 0, kvWrites: 0, lastErr: '' };
        st.okCount += cur.ok;
        st.dupSkippedCount = (st.dupSkippedCount || 0) + (cur.dupSkipped || 0);
        st.kvWrites += cur.kvWrites;
        const remainingInQueue = state.bulkItems.filter((it) => (it.sourceBatchId || 'bulk_default') === bid).length;
        st.errCount = cur.err > 0 ? cur.err : remainingInQueue;
        st.lastErr = cur.err > 0 ? (cur.lastErr || lastErrMsg) : '';

        const logStatus = st.errCount === 0 && st.okCount > 0 && packSyncWarnCount === 0
          ? 'ok'
          : st.okCount > 0
            ? 'partial'
            : 'error';
        const totalTag = st.totalInitial > 0 ? `全${st.totalInitial}件中 ` : '';
        const dupTag = st.dupSkippedCount > 0 ? `（重複スキップ ${st.dupSkippedCount}件含む）` : '';
        const packWarnTag = packSyncWarnCount > 0 ? ' · ⚠️パック未同期/掃除警告あり' : '';
        const errTag = st.lastErr ? ` · ${st.lastErr}` : '';
        recordOpLog({
          id: bid,
          action: 'bulk_zip',
          target: st.zipName,
          status: logStatus,
          detail: `${totalTag}成功 ${st.okCount}件${dupTag} / 未完了 ${st.errCount}件（KV書込 ${st.kvWrites}回）${packWarnTag}${errTag}`
        });
      }

      if (abortedUnsupported) {
        prog.className = 'status-msg is-err';
        prog.textContent = `❌ ${lastErrMsg}`;
        renderBulkRetryGuide({ hasError: true, hasAmbiguous: hadAmbiguousError });
      } else {
        const dupNote = dupSkippedTotal > 0 ? `（新規/更新 ${mutatedTotal}件 · 重複スキップ ${dupSkippedTotal}件）` : '';
        const packNote = packSyncWarnCount > 0 ? ' · ⚠️一部サムネパック未同期または掃除警告（再構築を推奨）' : '';
        const errNote = errCount > 0 ? ` — 失敗分 ${errCount}件は下に残っています${lastErrMsg ? ` [${lastErrMsg}]` : ''}` : '';
        prog.className = (errCount || packSyncWarnCount) ? 'status-msg is-err' : 'status-msg is-ok';
        prog.textContent = `完了: 成功 ${okCount}件${dupNote} / 失敗 ${errCount}件（${activeChunks.length}チャンク送信 · KV書込 ${totalKvWrites}回）${packNote}${errNote}`;
        renderBulkRetryGuide({ hasError: errCount > 0, hasAmbiguous: hadAmbiguousError });
        if (packSyncWarnCount > 0) {
          renderPackUnpackedGuide(0, true);
        }
      }

      if (okCount > 0) {
        await loadManifestFromServer({ silent: true });
      }
      const autoCity = Boolean($('#chk-bulk-city-auto')?.checked);
      const pendingCitySel = (state.bulkCityAliases?.newItems || []).filter((x) => x.selected).length;
      if (!abortedUnsupported && autoCity && pendingCitySel > 0) {
        const cityRes = await saveSelectedBulkCityAliases({ acquireLock: false });
        if (cityRes?.ok && cityRes.summary) {
          prog.textContent = `${prog.textContent} · 🌐 ${cityRes.summary}`;
        } else if (cityRes && !cityRes.ok && cityRes.error) {
          prog.textContent = `${prog.textContent} · ⚠️都市辞書保存未完了 (${cityRes.error})`;
        }
      }
    } finally {
      releaseMutationLock(lockToken);
      renderBulkQueue();
    }
  });

  // Tab 4: Chunk-safe Export / Import Migration Bundle (never exceeds Workers 50-subrequest limit)
  $('#btn-export-bundle').addEventListener('click', async () => {
    const lockToken = acquireMutationLock('export');
    if (!lockToken) return;
    const st = $('#migrate-status');
    st.className = 'status-msg';
    st.textContent = 'マニフェスト情報を取得中…';
    st.hidden = false;
    try {
      const head = await adminFetch('/catalog/admin/export-bundle', {
        method: 'POST',
        timeoutMs: TIMEOUT_DEFAULT_MS,
        body: { mode: 'manifest' }
      });
      const assetKeys = Array.isArray(head.assetKeys) ? head.assetKeys : [];
      const assets = {};
      const EXPORT_CHUNK = 25;
      let missingCount = 0;
      for (let i = 0; i < assetKeys.length; i += EXPORT_CHUNK) {
        const slice = assetKeys.slice(i, i + EXPORT_CHUNK);
        st.textContent = `アセットを分割収集中… (${Math.min(i + slice.length, assetKeys.length)}/${assetKeys.length}キー)`;
        const part = await adminFetch('/catalog/admin/export-bundle', {
          method: 'POST',
          timeoutMs: TIMEOUT_UPSERT_BATCH_MS,
          body: { mode: 'assets', keys: slice }
        });
        if (part?.assets && typeof part.assets === 'object') {
          Object.assign(assets, part.assets);
        }
        missingCount += Number(part?.missingCount) || 0;
      }
      const bundle = {
        app: 'PokeTradeRoCatalog',
        schema: 1,
        exportedAt: head.exportedAt || new Date().toISOString(),
        manifest: head.manifest || { schema: 1, version: '0', updatedAt: '', items: [] },
        assets
      };
      const blob = new Blob([JSON.stringify(bundle)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ro-catalog-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      const missNote = missingCount > 0 ? ` / 欠損 ${missingCount}キー` : '';
      st.className = 'status-msg is-ok';
      st.textContent = `✅ バックアップ書き出し完了（${bundle.manifest?.items?.length || 0}件 · ${Object.keys(assets).length}アセット${missNote}）`;
    } catch (err) {
      st.className = 'status-msg is-err';
      st.textContent = `❌ 書き出し失敗: ${err.message}`;
    } finally {
      releaseMutationLock(lockToken);
    }
  });

  $('#btn-import-bundle').addEventListener('click', () => {
    if (isAnyCatalogMutationInFlight()) {
      showToast(`${getActiveMutationLabel()}の実行中は復元・移行できません`);
      return;
    }
    $('#inp-import-bundle').value = '';
    $('#inp-import-bundle').click();
  });
  $('#inp-import-bundle').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (isAnyCatalogMutationInFlight()) {
      showToast(`${getActiveMutationLabel()}の実行中は復元・移行できません`);
      return;
    }
    const replace = Boolean($('#chk-import-replace').checked);
    if (replace && !confirm('接続先KVの既存カタログを置き換えますか？')) return;
    const lockToken = acquireMutationLock('import');
    if (!lockToken) return;
    const st = $('#migrate-status');
    st.className = 'status-msg';
    st.textContent = 'バックアップJSONを解析・事前検証中…';
    st.hidden = false;
    try {
      const parsed = JSON.parse(await file.text());
      const allItems = Array.isArray(parsed?.manifest?.items) ? parsed.manifest.items : [];
      const allAssets = parsed?.assets && typeof parsed.assets === 'object' ? parsed.assets : {};
      if (!allItems.length) throw new Error('バックアップ内にアイテムがありません');

      const seenIds = new Set();
      const seenBackupAssetKeys = new Set();
      for (let i = 0; i < allItems.length; i++) {
        const it = allItems[i];
        const id = typeof it?.id === 'string' ? it.id.trim() : '';
        if (!id) throw new Error(`バックアップ内 ${i + 1}件目のアイテムIDが不正です`);
        if (seenIds.has(id)) throw new Error(`バックアップ内に重複ID '${id}' が含まれています`);
        seenIds.add(id);
        const refKeys = [it.thumbKey, it.stdKey, it.shinyThumbKey, it.shinyStdKey].filter(Boolean);
        if (!refKeys.length) throw new Error(`アイテム '${id}' にアセットキーがありません`);
        for (const rk of refKeys) {
          if (seenBackupAssetKeys.has(rk)) {
            throw new Error(`バックアップ内でアセットキー '${rk}' が複数アイテム/スロット間で共有されています`);
          }
          seenBackupAssetKeys.add(rk);
          const val = allAssets[rk];
          if (typeof val !== 'string' || !val.startsWith('data:image/')) {
            throw new Error(`アイテム '${id}' のアセット '${rk}' がバックアップ内に不足または破損しています`);
          }
        }
      }

      const chunks = [];
      let curItems = [];
      let curAssets = {};
      let curAssetCnt = 0;
      let curBytes = 0;
      const flushChunk = () => {
        if (!curItems.length) return;
        chunks.push({ items: curItems, assets: curAssets });
        curItems = [];
        curAssets = {};
        curAssetCnt = 0;
        curBytes = 0;
      };
      for (const it of allItems) {
        const keys = [it.thumbKey, it.stdKey, it.shinyThumbKey, it.shinyStdKey].filter((k) => k && allAssets[k]);
        const addBytes = keys.reduce((s, k) => s + String(allAssets[k]).length, 400);
        if (curItems.length > 0 && (curItems.length >= 10 || curAssetCnt + keys.length > 24 || curBytes + addBytes > 5_000_000)) {
          flushChunk();
        }
        curItems.push(it);
        for (const k of keys) {
          if (!curAssets[k]) {
            curAssets[k] = allAssets[k];
            curAssetCnt++;
          }
        }
        curBytes += addBytes;
      }
      flushChunk();

      const acceptedItems = [];
      const stagedNewKeys = [];
      let baseManifestVersion = '';
      let importedCommitted = false;
      let totalAssetWrites = 0;
      try {
        for (let i = 0; i < chunks.length; i++) {
          st.textContent = `分割復元中… チャンク ${i + 1}/${chunks.length}（${chunks[i].items.length}件・新規キーで安全転送中）`;
          const cRes = await adminFetch('/catalog/admin/import-bundle', {
            method: 'POST',
            timeoutMs: TIMEOUT_UPSERT_BATCH_MS,
            body: {
              step: 'chunk',
              items: chunks[i].items,
              assets: chunks[i].assets
            }
          });
          totalAssetWrites += Number(cRes?.writtenAssets) || 0;
          if (!baseManifestVersion && cRes?.baseManifestVersion) {
            baseManifestVersion = String(cRes.baseManifestVersion);
          }
          if (Array.isArray(cRes?.acceptedItems)) {
            acceptedItems.push(...cRes.acceptedItems);
          }
          if (Array.isArray(cRes?.writtenNewKeys)) {
            stagedNewKeys.push(...cRes.writtenNewKeys);
          }
          if (i + 1 < chunks.length) await sleepMs(300);
        }

        // For >30 staged asset keys, run fresh step='verify' immediately before commit (<=30 keys are verified live inside commit)
        const verifyReceipts = [];
        const allStagedKeys = [];
        for (const it of acceptedItems) {
          for (const k of [it.thumbKey, it.stdKey, it.shinyThumbKey, it.shinyStdKey]) {
            if (k) allStagedKeys.push(k);
          }
        }
        if (allStagedKeys.length > 30) {
          const VERIFY_CHUNK = 35;
          const totalVChunks = Math.ceil(allStagedKeys.length / VERIFY_CHUNK);
          for (let vi = 0; vi < allStagedKeys.length; vi += VERIFY_CHUNK) {
            const slice = allStagedKeys.slice(vi, vi + VERIFY_CHUNK);
            const vNo = Math.floor(vi / VERIFY_CHUNK) + 1;
            st.textContent = `KV実体を直前検証中… (${vNo}/${totalVChunks} · ${Math.min(vi + slice.length, allStagedKeys.length)}/${allStagedKeys.length}キー)`;
            const vRes = await adminFetch('/catalog/admin/import-bundle', {
              method: 'POST',
              timeoutMs: TIMEOUT_DEFAULT_MS,
              body: {
                step: 'verify',
                baseManifestVersion,
                keys: slice
              }
            });
            if (typeof vRes?.verifyReceipt === 'string' && vRes.verifyReceipt) {
              verifyReceipts.push(vRes.verifyReceipt);
            }
          }
        }

        st.textContent = 'マニフェスト検証・確定＆旧データ掃除中…';
        const commitRes = await adminFetch('/catalog/admin/import-bundle', {
          method: 'POST',
          timeoutMs: TIMEOUT_MIGRATE_MS,
          body: {
            step: 'commit',
            replace,
            expectedCount: acceptedItems.length,
            baseManifestVersion,
            items: acceptedItems,
            ...(verifyReceipts.length ? { verifyReceipts } : {})
          }
        });
        importedCommitted = true;
        clearPackDesyncState();

        let uncleanedOldPacks = [];
        if (Array.isArray(commitRes?.remainingStalePacks) && commitRes.remainingStalePacks.length > 0) {
          const pc = await cleanupPackKeysLoop(commitRes.remainingStalePacks, {
            cleanupToken: String(commitRes?.cleanupToken || ''),
            expectedManifestVersion: String(commitRes?.manifestVersion || '')
          });
          uncleanedOldPacks = pc.remainingKeys;
        }
        let uncleanedOldAssets = [];
        if (Array.isArray(commitRes?.remainingOldAssetKeys) && commitRes.remainingOldAssetKeys.length > 0) {
          st.textContent = `旧アセット掃除中… (${commitRes.remainingOldAssetKeys.length}件)`;
          const ac = await cleanupAssetKeysLoop(commitRes.remainingOldAssetKeys, {
            expectedManifestVersion: String(commitRes?.manifestVersion || '')
          });
          uncleanedOldAssets = ac.remainingKeys;
        }
        const warnParts = [];
        if (uncleanedOldPacks.length > 0) warnParts.push(`⚠️旧パック未削除 ${uncleanedOldPacks.length}件`);
        if (uncleanedOldAssets.length > 0) warnParts.push(`⚠️旧アセット未削除 ${uncleanedOldAssets.length}件`);
        const staleWarn = warnParts.length ? ` · ${warnParts.join(' / ')}` : '';

        recordOpLog({
          action: 'import',
          target: file.name,
          status: warnParts.length > 0 ? 'partial' : 'ok',
          detail: `${replace ? '置換復元' : 'マージ復元'}完了 [${commitRes.kvMode}] ${commitRes.importedCount}件取込 / 合計 ${commitRes.totalItems}件（${chunks.length}チャンク · アセット書込 ${totalAssetWrites}回）${staleWarn}`
        });
        st.className = warnParts.length > 0 ? 'status-msg is-err' : 'status-msg is-ok';
        st.textContent = `${warnParts.length > 0 ? '⚠️' : '✅'} 復元完了 [${commitRes.kvMode}] ${commitRes.importedCount}件取込 / 合計 ${commitRes.totalItems}件${staleWarn}（※「📜 ログ・残量」からサムネパック構築を実行するとRead削減が有効になります）`;
        await loadManifestFromServer({ silent: true });
      } catch (innerErr) {
        if (!importedCommitted && stagedNewKeys.length > 0) {
          st.textContent = `復元中断 — 未確定の新規アセットを掃除中… (${stagedNewKeys.length}件)`;
          const remStaged = await cleanupAssetKeysLoop(stagedNewKeys);
          if (remStaged.remainingKeys.length > 0) {
            innerErr.message = `${innerErr.message} · ⚠️未確定アセット未削除 ${remStaged.remainingKeys.length}件`;
          }
        }
        throw innerErr;
      }
    } catch (err) {
      const cleanRep = await handleMutationCleanupReports(err?.data);
      const errDetail = `${err.message}${cleanRep.summary}`;
      recordOpLog({
        action: 'import',
        target: file.name,
        status: 'error',
        detail: errDetail
      });
      st.className = 'status-msg is-err';
      st.textContent = `❌ 復元失敗: ${errDetail}`;
    } finally {
      releaseMutationLock(lockToken);
    }
  });
}

// -------------------- Boot --------------------
initTheme();
loadConnFromStorage();
loadOpLogs();
loadPackDesyncState();
loadOrphanPacksState();
$('#inp-worker-url').value = state.workerUrl;
$('#inp-admin-key').value = state.adminKey;
bindEvents();
renderEditorState();
renderLogsList();
renderQuotaPanel();
renderPackSummary();
renderPackDesyncBanner();
renderOrphanPackBox();
renderCityDictSummary();
if (state.workerUrl && state.adminKey) {
  $('#conn-details').open = false;
  loadManifestFromServer({ silent: true });
} else {
  updateConnSummary();
  renderCatalogList();
}

// v1.5.15 -> v1.5.22: Metadata-only CSV bulk updater (no image KV writes/deletes)
//   - Supports 3-col ID (id,Label,"Aliases"), 4-col ID ext (id,Dex/BgKind,Label,"Aliases"),
//     5-6 col, and 7-col ro_catalog.csv formats
//   - Supports bgKind (location/special) & costume dex bulk correction
//   - Supports Aliases mode: replace / append (merge) / remove (strip specific terms)
//   - Skips unchanged rows automatically to conserve KV writes
(function initMetadataOnlyCsvUpdater() {
  let matchedUpdates = [];

  function normKey(s) {
    return String(s || '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function normAliasKey(s) {
    return String(s || '').normalize('NFKC').trim().toLowerCase();
  }

  function getAliasMode() {
    const v = $('#sel-meta-csv-alias-mode')?.value || 'replace';
    return v === 'append' || v === 'remove' ? v : 'replace';
  }

  function sanitizeMetaAliases(raw) {
    const arr = Array.isArray(raw)
      ? raw
      : String(raw || '').split(/[,、\n]+/).map((s) => s.trim());
    const out = [];
    const seen = new Set();
    for (const a of arr) {
      const s = String(a || '').trim().slice(0, 48);
      if (!s) continue;
      const low = normAliasKey(s);
      if (seen.has(low)) continue;
      seen.add(low);
      out.push(s);
      if (out.length >= 24) break;
    }
    return out;
  }

  function applyAliasMode(existingAliases, csvAliases, nextLabel, mode) {
    const cur = sanitizeMetaAliases(existingAliases);
    let out;
    if (mode === 'append') {
      out = sanitizeMetaAliases([...cur, ...csvAliases]);
    } else if (mode === 'remove') {
      const dropSet = new Set(csvAliases.map(normAliasKey));
      out = cur.filter((a) => !dropSet.has(normAliasKey(a)));
    } else {
      out = csvAliases.length ? [...csvAliases] : [...cur];
    }
    if (nextLabel && !out.some((a) => normAliasKey(a) === normAliasKey(nextLabel))) {
      out.unshift(nextLabel);
    }
    return out.slice(0, 24);
  }

  function arraysExactEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function parseMetaCsvRows(rawText, aliasMode = getAliasMode()) {
    const cleaned = String(rawText || '')
      .replace(/^\uFEFF/, '')
      .replace(/```[a-zA-Z]*\r?\n?/g, '')
      .replace(/```/g, '');
    const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const items = Array.isArray(state.manifest?.items) ? state.manifest.items : [];
    const byId = new Map(items.map((it) => [String(it.id || '').toLowerCase(), it]));
    const rows = [];

    for (const line of lines) {
      const cols = parseCsvLine(line).map((c) => String(c || '').trim());
      if (!cols.length) continue;
      const c0Low = cols[0].toLowerCase();
      if (c0Low === 'id' || c0Low === 'filename' || c0Low === 'file_name' || c0Low === 'kind') continue;

      let target = null;
      let label = '';
      let aliases = [];
      let nextDex = 0;
      let nextBgKind = '';

      if (byId.has(c0Low)) {
        target = byId.get(c0Low);
        if (target.kind === 'bg') {
          if (cols.length >= 2 && /^(location|special)$/i.test(cols[1])) {
            // Format A2 (BG 4-col ID ext): id,BgKind,Label,"Alias1, Alias2"
            nextBgKind = cols[1].toLowerCase();
            label = cols[2] || '';
            aliases = sanitizeMetaAliases(cols.slice(3).join(','));
          } else {
            // Format A1 (3-col ID): id,Label,"Alias1, Alias2"
            nextBgKind = target.bgKind || 'location';
            label = cols[1] || '';
            aliases = sanitizeMetaAliases(cols.slice(2).join(','));
          }
        } else {
          const mDex = (cols[1] || '').match(/^(?:dex:|#)?(\d{1,4})$/i);
          const candDex = mDex ? parseInt(mDex[1], 10) : 0;
          if (candDex >= 1 && candDex <= 2000) {
            // Format A2 (Costume 4-col ID ext): id,Dex,Label,"Alias1, Alias2"
            nextDex = candDex;
            label = cols[2] || '';
            aliases = sanitizeMetaAliases(cols.slice(3).join(','));
          } else {
            // Format A1 (3-col ID): id,Label,"Alias1, Alias2"
            nextDex = Number(target.dex) || 0;
            label = cols[1] || '';
            aliases = sanitizeMetaAliases(cols.slice(2).join(','));
          }
        }
      } else if (cols.length >= 5 && (c0Low === 'costume' || c0Low === 'bg')) {
        // Format B (5-6 cols):
        //   costume,Dex,Shiny,Label,"Aliases"
        //   costume,,Dex,Shiny,Label,"Aliases"
        //   bg,BgKind,0,no,Label,"Aliases"
        const kind = c0Low;
        let dex = 0;
        let shiny = false;
        let parsedBgKind = '';
        let labelIdx = 3;
        if (cols.length >= 6 && (cols[1] === '' || /^(location|special)$/i.test(cols[1]))) {
          parsedBgKind = /^(location|special)$/i.test(cols[1]) ? cols[1].toLowerCase() : '';
          dex = parseInt(cols[2], 10) || 0;
          shiny = /^(yes|true|1)$/i.test(cols[3] || '');
          labelIdx = 4;
        } else {
          dex = parseInt(cols[1], 10) || 0;
          shiny = /^(yes|true|1)$/i.test(cols[2] || '');
          labelIdx = 3;
        }
        label = cols[labelIdx] || '';
        aliases = sanitizeMetaAliases(cols.slice(labelIdx + 1).join(','));
        if (kind === 'costume') {
          target =
            items.find((it) => it.kind === 'costume' && Number(it.dex) === dex && Boolean(it.shinyThumbKey) === shiny && normKey(it.label) === normKey(label)) ||
            items.find((it) => it.kind === 'costume' && Number(it.dex) === dex && normKey(it.label) === normKey(label));
          if (target) nextDex = Number(target.dex) || dex;
        } else {
          target = items.find((it) => it.kind === 'bg' && normKey(it.label) === normKey(label));
          if (target) nextBgKind = parsedBgKind || target.bgKind || 'location';
        }
      } else if (cols.length >= 7 && /\.(png|jpe?g|webp)$/i.test(cols[0])) {
        // Format C (7-col ro_catalog.csv): FileName,Kind,BgKind,Dex,Shiny,Label,"Aliases"
        const kind = (cols[1] || '').toLowerCase();
        const parsedBgKind = /^(location|special)$/i.test(cols[2] || '') ? cols[2].toLowerCase() : '';
        const dex = parseInt(cols[3], 10) || 0;
        const shiny = /^(yes|true|1)$/i.test(cols[4] || '');
        label = cols[5] || '';
        aliases = sanitizeMetaAliases(cols.slice(6).join(','));
        if (kind === 'costume') {
          target =
            items.find((it) => it.kind === 'costume' && Number(it.dex) === dex && Boolean(it.shinyThumbKey) === shiny && normKey(it.label) === normKey(label)) ||
            items.find((it) => it.kind === 'costume' && Number(it.dex) === dex && normKey(it.label) === normKey(label));
          if (target) nextDex = Number(target.dex) || dex;
        } else if (kind === 'bg') {
          target = items.find((it) => it.kind === 'bg' && normKey(it.label) === normKey(label));
          if (target) nextBgKind = parsedBgKind || target.bgKind || 'location';
        }
      }

      if (!target) {
        rows.push({ ok: false, raw: line, reason: '既存アイテムに一致なし' });
        continue;
      }

      const prevLabel = String(target.label || '').trim();
      const prevAliases = sanitizeMetaAliases(target.aliases);
      const prevDex = target.kind === 'costume' ? (Number(target.dex) || 0) : 0;
      const prevBgKind = target.kind === 'bg' ? (target.bgKind || 'location') : '';

      const nextLabel = String(label || prevLabel).trim().slice(0, 48);
      const finalDex = target.kind === 'costume' ? (nextDex || prevDex) : 0;
      const finalBgKind = target.kind === 'bg' ? (nextBgKind || prevBgKind || 'location') : '';
      const nextAliases = applyAliasMode(prevAliases, aliases, nextLabel, aliasMode);

      const labelChanged = nextLabel !== prevLabel;
      const dexChanged = target.kind === 'costume' && finalDex !== prevDex;
      const bgKindChanged = target.kind === 'bg' && finalBgKind !== prevBgKind;
      const aliasesChanged = !arraysExactEqual(nextAliases, prevAliases);
      const changed = labelChanged || dexChanged || bgKindChanged || aliasesChanged;

      const prevSet = new Set(prevAliases.map(normAliasKey));
      const nextSet = new Set(nextAliases.map(normAliasKey));
      const addedAliases = nextAliases.filter((a) => !prevSet.has(normAliasKey(a)));
      const removedAliases = prevAliases.filter((a) => !nextSet.has(normAliasKey(a)));

      rows.push({
        ok: true,
        changed,
        id: target.id,
        kind: target.kind,
        prevLabel,
        label: nextLabel,
        prevDex,
        dex: finalDex,
        prevBgKind,
        bgKind: finalBgKind,
        aliases: nextAliases,
        labelChanged,
        dexChanged,
        bgKindChanged,
        addedAliases,
        removedAliases,
        payload: {
          id: target.id,
          kind: target.kind,
          ...(target.kind === 'costume' ? { dex: finalDex } : { bgKind: finalBgKind }),
          label: nextLabel,
          aliases: nextAliases
        }
      });
    }

    // Deduplicate by target item id (last row wins so Normal+Shiny pair updates once cleanly)
    const dedupOk = new Map();
    const out = [];
    for (const r of rows) {
      if (!r.ok) {
        out.push(r);
      } else {
        dedupOk.set(r.id, r);
      }
    }
    return [...dedupOk.values(), ...out];
  }

  function csvQuoteField(val) {
    const s = String(val ?? '');
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function buildExportCsv(scope, format) {
    const items = Array.isArray(state.manifest?.items) ? state.manifest.items : [];
    const filtered = items.filter((it) => {
      if (scope === 'bg') return it.kind === 'bg';
      if (scope === 'costume') return it.kind === 'costume';
      return true;
    });
    const lines = [];
    for (const it of filtered) {
      const id = String(it.id || '').trim();
      const label = String(it.label || '').trim();
      const aliasesStr = Array.isArray(it.aliases) ? it.aliases.join(', ') : String(it.aliases || '');
      const isBg = it.kind === 'bg';
      if (format === '7col') {
        const ext = isBg ? 'jpg' : 'png';
        const baseFn = `${id}.${ext}`;
        const bgKind = isBg ? (it.bgKind || 'location') : '';
        const dex = isBg ? '0' : String(Number(it.dex) || 0);
        if (isBg) {
          lines.push([baseFn, 'bg', bgKind, dex, 'no', label, aliasesStr].map(csvQuoteField).join(','));
        } else {
          // Normal row (or shiny-only if normal thumb is absent)
          const hasNormal = Boolean(it.thumbKey || it.stdKey);
          const hasShiny = Boolean(it.shinyThumbKey || it.shinyStdKey);
          if (hasNormal || !hasShiny) {
            lines.push([baseFn, 'costume', '', dex, 'no', label, aliasesStr].map(csvQuoteField).join(','));
          }
          if (hasShiny) {
            lines.push([`${id}_shiny.png`, 'costume', '', dex, 'yes', label, aliasesStr].map(csvQuoteField).join(','));
          }
        }
      } else if (format === 'id_ext') {
        // Extended 4-col ID format: id,DexOrBgKind,Label,"Alias1, Alias2"
        const catCol = isBg ? (it.bgKind || 'location') : String(Number(it.dex) || 0);
        lines.push([id, catCol, label, aliasesStr].map(csvQuoteField).join(','));
      } else {
        // 3-col ID format: id,Label,"Alias1, Alias2"
        lines.push([id, label, aliasesStr].map(csvQuoteField).join(','));
      }
    }
    return { count: filtered.length, rowCount: lines.length, csv: lines.join('\n') };
  }

  function updateApplyBtnState() {
    const applyBtn = $('#btn-meta-csv-apply');
    if (!applyBtn) return;
    applyBtn.disabled =
      isAnyCatalogMutationInFlight() ||
      matchedUpdates.length === 0 ||
      !state.workerUrl ||
      !state.adminKey;
  }

  document.addEventListener('input', (e) => {
    if (e.target && e.target.id === 'meta-csv-input') {
      matchedUpdates = [];
      updateApplyBtnState();
    }
  });

  document.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'sel-meta-csv-alias-mode') {
      matchedUpdates = [];
      updateApplyBtnState();
    }
  });

  document.addEventListener('click', async (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;

    if (target.closest('#btn-meta-csv-open')) {
      const panel = $('#meta-csv-panel');
      if (panel) panel.hidden = !panel.hidden;
      updateApplyBtnState();
      return;
    }

    if (target.closest('#btn-meta-csv-export-copy') || target.closest('#btn-meta-csv-export-dl')) {
      const isDl = Boolean(target.closest('#btn-meta-csv-export-dl'));
      const scope = $('#sel-meta-csv-scope')?.value || 'all';
      const format = $('#sel-meta-csv-format')?.value || 'id';
      const items = Array.isArray(state.manifest?.items) ? state.manifest.items : [];
      if (!items.length) {
        showToast('先に Worker へ接続して一覧を読み込んでください', 3000);
        return;
      }
      const { count, rowCount, csv } = buildExportCsv(scope, format);
      if (!rowCount) {
        showToast('該当するアイテムがありません', 2600);
        return;
      }
      const ta = $('#meta-csv-input');
      if (ta) {
        ta.value = csv;
        matchedUpdates = [];
        updateApplyBtnState();
      }
      if (isDl) {
        const blob = new Blob([csv + '\n'], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const ts = new Date().toISOString().slice(0, 10);
        a.href = url;
        a.download = `ro_catalog_${scope}_${format}_${ts}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast(`💾 ${count}件（${rowCount}行）をCSVダウンロードしました`, 3200);
      } else {
        try {
          await navigator.clipboard.writeText(csv);
          showToast(`📤 ${count}件（${rowCount}行）を欄へセットしコピーしました`, 3200);
        } catch {
          showToast(`📤 ${count}件（${rowCount}行）を欄へセットしました`, 3200);
        }
      }
      return;
    }

    if (target.closest('#btn-meta-csv-preview')) {
      if (!Array.isArray(state.manifest?.items) || state.manifest.items.length === 0) {
        showToast('先に Worker へ接続して一覧を読み込んでください', 3000);
      }
      const raw = $('#meta-csv-input')?.value || '';
      const mode = getAliasMode();
      const modeLabel = mode === 'append' ? '追記' : mode === 'remove' ? '指定語削除' : '差替';
      const rows = parseMetaCsvRows(raw, mode);
      const okRows = rows.filter((r) => r.ok);
      matchedUpdates = okRows.filter((r) => r.changed);
      const unchangedCnt = okRows.length - matchedUpdates.length;
      const ngRows = rows.filter((r) => !r.ok);
      const okCnt = matchedUpdates.length;
      const estWrites = Math.ceil(okCnt / 12);
      const prev = $('#meta-csv-preview');
      if (prev) {
        prev.hidden = false;
        prev.innerHTML =
          `<div>[${modeLabel}] 変更対象: <strong>${okCnt}件</strong>（推定マニフェスト書込: <strong>${estWrites}回</strong>・画像書込0回） / 変更なし: ${unchangedCnt}件 / 未一致: ${ngRows.length}件</div>` +
          matchedUpdates
            .slice(0, 30)
            .map((r) => {
              const tags = [];
              if (r.dexChanged) tags.push(`<span class="meta-csv-tag">dex ${r.prevDex}→${r.dex}</span>`);
              if (r.bgKindChanged) tags.push(`<span class="meta-csv-tag">${escapeHtml(r.prevBgKind)}→${escapeHtml(r.bgKind)}</span>`);
              const lblHtml = r.labelChanged
                ? `<span class="mono">${escapeHtml(r.prevLabel)}</span> → <strong>${escapeHtml(r.label)}</strong>`
                : `<strong>${escapeHtml(r.label)}</strong>`;
              let aliasDiffHtml = '';
              if (mode === 'append' && r.addedAliases.length) {
                aliasDiffHtml = ` <span class="meta-csv-tag is-add">+${escapeHtml(r.addedAliases.join(', '))}</span>`;
              } else if (mode === 'remove' && r.removedAliases.length) {
                aliasDiffHtml = ` <span class="meta-csv-tag is-del">-${escapeHtml(r.removedAliases.join(', '))}</span>`;
              } else {
                aliasDiffHtml = ` <span class="mono">(${escapeHtml(r.aliases.join(', '))})</span>`;
              }
              return `<div>✓ <code>${escapeHtml(r.id)}</code> ${tags.join(' ')} ${lblHtml}${aliasDiffHtml}</div>`;
            })
            .join('') +
          (matchedUpdates.length > 30 ? `<div>…ほか ${matchedUpdates.length - 30} 件</div>` : '') +
          ngRows
            .slice(0, 10)
            .map((r) => `<div>✕ ${escapeHtml(r.reason)}: <code>${escapeHtml(r.raw)}</code></div>`)
            .join('');
      }
      updateApplyBtnState();
      return;
    }

    if (target.closest('#btn-meta-csv-apply')) {
      if (!matchedUpdates.length) return;
      if (isAnyCatalogMutationInFlight()) {
        showToast(`${getActiveMutationLabel()}の実行中は反映できません`);
        return;
      }
      if (!state.workerUrl || !state.adminKey) {
        showToast('先に Worker URL と ADMIN_KEY を接続してください');
        return;
      }
      const lock = acquireMutationLock('meta-csv');
      if (!lock) return;
      const applyBtn = $('#btn-meta-csv-apply');
      if (applyBtn) applyBtn.disabled = true;
      const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
      const origBtnText = applyBtn ? applyBtn.textContent : '💾 文字情報のみ反映';
      const totalItems = matchedUpdates.length;
      const totalChunks = Math.ceil(totalItems / 12);
      const prevEl = $('#meta-csv-preview');
      try {
        let updated = 0;
        let writes = 0;
        for (let ci = 0; ci < totalChunks; ci++) {
          const chunk = matchedUpdates.slice(ci * 12, (ci + 1) * 12).map((r) => r.payload);
          if (applyBtn) {
            applyBtn.textContent = `⏳ 反映中… ${ci + 1}/${totalChunks} (${updated}/${totalItems}件)`;
          }
          let attempt = 0;
          while (true) {
            try {
              await adminFetch('/catalog/admin/upsert-batch', {
                method: 'POST',
                body: { items: chunk },
                timeoutMs: TIMEOUT_UPSERT_BATCH_MS
              });
              break;
            } catch (err) {
              const isRateLimit = err?.status === 429 || err?.status === 503 || /429|Too Many Requests/i.test(String(err?.message || ''));
              if (isRateLimit && attempt < 4) {
                attempt += 1;
                const backoff = 2200 * attempt;
                if (applyBtn) {
                  applyBtn.textContent = `⏳ 429待機中 (${Math.round(backoff / 1000)}秒) ${ci + 1}/${totalChunks}`;
                }
                await waitMs(backoff);
                continue;
              }
              throw err;
            }
          }
          updated += chunk.length;
          writes += 1;
          // Cloudflare KV allows max 1 write/sec to the same key (cat_manifest_v1)
          if (ci + 1 < totalChunks) {
            await waitMs(1350);
          }
        }
        showToast(`✅ 文字情報のみ ${updated}件 更新しました（書込 ${writes}回・画像書込0回）`, 3800);
        if (prevEl) {
          prevEl.hidden = false;
          prevEl.innerHTML = `<div>✅ 完了：<strong>${updated}件</strong>の文字情報を更新しました（マニフェスト書込 ${writes}回・画像書込0回）</div>`;
        }
        matchedUpdates = [];
        await loadManifestFromServer({ silent: true });
      } catch (err) {
        showToast(`❌ 文字情報更新エラー: ${err?.message || err}`, 4200);
      } finally {
        if (applyBtn) applyBtn.textContent = origBtnText;
        releaseMutationLock(lock);
        updateApplyBtnState();
      }
    }
  });
})();

// v1.5.21: Bulk delete by ID list
(() => {
  let verifiedTargets = [];

  function parseIdLines(raw) {
    const out = [];
    const seen = new Set();
    for (const line of String(raw || '').split(/\r?\n/)) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      const first = s.split(/[|,\t\s]+/)[0].trim();
      if (!first || seen.has(first)) continue;
      seen.add(first);
      out.push(first);
    }
    return out;
  }

  function setStatus(msg, isError = false) {
    const el = $('#bulk-delete-ids-status');
    if (!el) return;
    el.hidden = !msg;
    el.textContent = msg;
    el.style.color = isError ? 'var(--danger, #e55353)' : '';
  }

  const ta = $('#inp-bulk-delete-ids');
  const btnRun = $('#btn-bulk-delete-ids-run');
  if (ta && btnRun) {
    ta.addEventListener('input', () => {
      verifiedTargets = [];
      btnRun.disabled = true;
    });
  }

  document.addEventListener('click', async (e) => {
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;

    if (target.closest('#btn-bulk-delete-ids-check')) {
      const ids = parseIdLines($('#inp-bulk-delete-ids')?.value || '');
      if (!ids.length) {
        verifiedTargets = [];
        if (btnRun) btnRun.disabled = true;
        setStatus('IDが入力されていません。', true);
        return;
      }
      const items = Array.isArray(state.manifest?.items) ? state.manifest.items : [];
      if (!items.length) {
        verifiedTargets = [];
        if (btnRun) btnRun.disabled = true;
        setStatus('先に Worker へ接続して一覧を読み込んでください。', true);
        return;
      }
      const byId = new Map(items.map((it) => [it.id, it]));
      const matched = [];
      const missing = [];
      for (const id of ids) {
        const it = byId.get(id);
        if (it) matched.push(it);
        else missing.push(id);
      }
      verifiedTargets = matched;
      if (btnRun) btnRun.disabled = matched.length === 0 || Boolean(state.mutationLock);
      const preview = matched.slice(0, 5).map((it) => `${it.id}(${it.label})`).join(', ');
      const more = matched.length > 5 ? ` …他${matched.length - 5}件` : '';
      const missMsg = missing.length ? ` / 未登録・削除済 ${missing.length}件` : '';
      setStatus(
        matched.length
          ? `一致 ${matched.length}件${missMsg}：${preview}${more}`
          : `一致するIDがありませんでした（未登録 ${missing.length}件）`,
        matched.length === 0
      );
      return;
    }

    if (target.closest('#btn-bulk-delete-ids-run')) {
      if (!verifiedTargets.length) return;
      const total = verifiedTargets.length;
      const estSec = Math.ceil(total * 1.4);
      if (!confirm(`指定された ${total}件をカタログから順次削除しますか？\n（KV 429回避のため 1.35秒間隔で実行・目安 約${estSec}秒）`)) {
        return;
      }
      const lockToken = acquireMutationLock('bulk_delete_ids');
      if (!lockToken) return;
      let deleted = 0;
      let failed = 0;
      const failedIds = [];
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      try {
        for (let i = 0; i < total; i++) {
          const it = verifiedTargets[i];
          setStatus(`削除中… ${i + 1} / ${total}件 (${it.id}: ${it.label})`);
          let ok = false;
          for (let attempt = 0; attempt < 4; attempt++) {
            try {
              const delRes = await adminFetch(`/catalog/admin/item/${encodeURIComponent(it.id)}`, {
                method: 'DELETE',
                timeoutMs: TIMEOUT_DEFAULT_MS
              });
              await handleMutationCleanupReports(delRes);
              ok = true;
              break;
            } catch (err) {
              const is429 = err?.status === 429 || /429|rate|too many/i.test(String(err?.message || ''));
              if (is429 && attempt < 3) {
                const waitMs = 2000 + attempt * 1500;
                setStatus(`429制限のため待機中… (${i + 1}/${total}件・リトライ${attempt + 1}/3)`);
                await sleep(waitMs);
                continue;
              }
              break;
            }
          }
          if (ok) {
            deleted++;
          } else {
            failed++;
            failedIds.push(it.id);
          }
          if (i < total - 1) await sleep(1350);
        }
        recordOpLog({
          action: 'delete',
          target: `ID指定一括削除 (${deleted}/${total}件)`,
          status: failed ? 'partial' : 'ok',
          detail: failed ? `成功 ${deleted}件 / 失敗 ${failed}件 (${failedIds.join(', ')})` : `${deleted}件を削除しました`
        });
        if (failed === 0) {
          if (ta) ta.value = '';
          verifiedTargets = [];
          if (btnRun) btnRun.disabled = true;
          setStatus(`✅ ${deleted}件の一括削除が完了しました。`);
          showToast(`🗑️ ${deleted}件を一括削除しました`, 3200);
        } else {
          setStatus(`⚠️ 完了：成功 ${deleted}件 / 失敗 ${failed}件（${failedIds.join(', ')}）`, true);
          showToast(`一部失敗：成功 ${deleted}件 / 失敗 ${failed}件`, 4200);
        }
        await loadManifestFromServer({ silent: true });
      } finally {
        releaseMutationLock(lockToken);
      }
    }
  });
})();

// -------------------- AI Reference Dex (3 sheets) --------------------
// AI-oriented layout: species name only as heading, English labels only
// (no Japanese, no "Pattern"), thick black section/tile lines, solid white
// background, minimal margins. Sheets: costume Pikachu x2 (7x8 tiles,
// generated from the catalog) + Unown/Vivillon x1 (sectioned, form sprites
// fetched from PokeAPI — the same sprite source the app uses). Saved via
// POST /catalog/admin/dex; the Worker writes assets first and updates
// manifest.dex only after every sheet succeeded.
const DEX_COLS = 7;
const DEX_TILE_W = 256;
const DEX_TITLE_H = 44;
const DEX_PIKA_TILE_H = 208;
const DEX_FORM_TILE_H = 192;
const DEX_SPRITE_BASE = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/home/';
const DEX_UNOWN = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => [c, `201-${c.toLowerCase()}.png`])
  .concat([['!', '201-exclamation.png'], ['?', '201-question.png']]);
const DEX_VIVILLON = [
  'Archipelago', 'Continental', 'Elegant', 'Garden', 'High Plains', 'Icy Snow',
  'Jungle', 'Marine', 'Meadow', 'Modern', 'Monsoon', 'Ocean', 'Polar',
  'River', 'Sandstorm', 'Savanna', 'Sun', 'Tundra'
].map((label) => [label, label === 'Meadow' ? '666.png' : `666-${label.toLowerCase().replace(/ /g, '-')}.png`]);

function dexSetStatus(msg, isError = false) {
  const el = $('#dex-status');
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || '';
  el.classList.toggle('is-error', Boolean(isError));
}

function dexBlobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('画像ファイルを読めませんでした'));
    reader.readAsDataURL(blob);
  });
}

function dexLoadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('画像を読み込めませんでした'));
    img.src = dataUrl;
  });
}

// Crop transparent margins so the sprite fills its tile box.
function dexTrimmed(img) {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let minX = canvas.width, minY = canvas.height, maxX = -1, maxY = -1;
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        if (data[(y * canvas.width + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return img;
    const out = document.createElement('canvas');
    out.width = maxX - minX + 1;
    out.height = maxY - minY + 1;
    out.getContext('2d').drawImage(canvas, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
    return out;
  } catch {
    return img;
  }
}

function dexDrawHeading(ctx, y, text, width) {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, y, width, DEX_TITLE_H);
  ctx.fillStyle = '#111111';
  ctx.font = 'bold 32px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(text, 16, y + 34);
  ctx.fillRect(0, y + DEX_TITLE_H - 8, width, 8);
}

function dexDrawTile(ctx, x, y, tileH) {
  ctx.strokeStyle = '#111111';
  ctx.lineWidth = 4;
  ctx.strokeRect(x + 2, y + 2, DEX_TILE_W - 4, tileH - 4);
}

function dexDrawSprite(ctx, sprite, x, y, boxH) {
  const scale = Math.min((DEX_TILE_W - 24) / sprite.width, boxH / sprite.height);
  const w = Math.round(sprite.width * scale), h = Math.round(sprite.height * scale);
  ctx.drawImage(sprite, x + (DEX_TILE_W - w) / 2, y + (boxH - h) / 2, w, h);
}

function dexDrawWrapLabel(ctx, x, y, tileH, label) {
  const words = String(label || '').split(/\s+/).filter(Boolean);
  let lines = [], fontSize = 19;
  for (; fontSize >= 14; fontSize--) {
    ctx.font = `bold ${fontSize}px sans-serif`;
    lines = [];
    let cur = '';
    for (const w of words) {
      if (cur && ctx.measureText(`${cur} ${w}`).width > DEX_TILE_W - 16) { lines.push(cur); cur = w; }
      else cur = cur ? `${cur} ${w}` : w;
    }
    if (cur) lines.push(cur);
    if (lines.length <= 2 && lines.every((line) => ctx.measureText(line).width <= DEX_TILE_W - 16)) break;
  }
  ctx.fillStyle = '#111111';
  ctx.font = `bold ${fontSize}px sans-serif`;
  ctx.textAlign = 'center';
  const top = y + tileH - 10 - (lines.length - 1) * 22;
  lines.slice(0, 2).forEach((line, li) => {
    ctx.fillText(line, x + DEX_TILE_W / 2, top + li * 22);
  });
  ctx.textAlign = 'left';
}

async function dexFetchStdAssets(items) {
  const byKey = new Map();
  const keys = items.map((it) => it.stdKey).filter(Boolean);
  for (let i = 0; i < keys.length; i += 30) {
    const chunk = keys.slice(i, i + 30);
    const res = await adminFetch('/catalog/admin/assets', {
      method: 'POST',
      body: { keys: chunk },
      timeoutMs: TIMEOUT_MIGRATE_MS
    });
    const assets = res?.assets && typeof res.assets === 'object' ? res.assets : {};
    for (const k of chunk) {
      if (typeof assets[k] === 'string' && assets[k].startsWith('data:image/')) byKey.set(k, assets[k]);
    }
  }
  return byKey;
}

async function dexBuildPikachuSheets(items, assetByKey) {
  const perSheet = DEX_COLS * 8;
  const sheets = [];
  for (let s = 0; s * perSheet < items.length; s++) {
    const chunk = items.slice(s * perSheet, (s + 1) * perSheet);
    const rows = Math.ceil(chunk.length / DEX_COLS);
    const canvas = document.createElement('canvas');
    canvas.width = DEX_COLS * DEX_TILE_W;
    canvas.height = DEX_TITLE_H + rows * DEX_PIKA_TILE_H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    dexDrawHeading(ctx, 0, 'Pikachu', canvas.width);
    for (let n = 0; n < chunk.length; n++) {
      const it = chunk[n];
      const x = (n % DEX_COLS) * DEX_TILE_W;
      const y = DEX_TITLE_H + Math.floor(n / DEX_COLS) * DEX_PIKA_TILE_H;
      dexDrawTile(ctx, x, y, DEX_PIKA_TILE_H);
      const dataUrl = assetByKey.get(it.stdKey);
      if (dataUrl) {
        const sprite = dexTrimmed(await dexLoadImage(dataUrl));
        dexDrawSprite(ctx, sprite, x, y + 4, DEX_PIKA_TILE_H - 56);
      }
      dexDrawWrapLabel(ctx, x, y, DEX_PIKA_TILE_H, it.label);
    }
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);
    sheets.push({ kind: `pikachu-${s + 1}`, dataUrl: canvas.toDataURL('image/jpeg', 0.88) });
  }
  return sheets;
}

async function dexFetchFormSprites(defs) {
  const out = [];
  for (let i = 0; i < defs.length; i += 12) {
    const chunk = defs.slice(i, i + 12);
    const loaded = await Promise.all(chunk.map(async ([label, file]) => {
      const res = await fetch(DEX_SPRITE_BASE + file);
      if (!res.ok) throw new Error(`${label} の画像を取得できませんでした（${res.status}）`);
      const sprite = dexTrimmed(await dexLoadImage(await dexBlobToDataUrl(await res.blob())));
      return [label, sprite];
    }));
    out.push(...loaded);
  }
  return out;
}

async function dexBuildUnownVivillonSheet() {
  const sections = [
    ['Unown', await dexFetchFormSprites(DEX_UNOWN), 36],
    ['Vivillon', await dexFetchFormSprites(DEX_VIVILLON), 21]
  ];
  const canvas = document.createElement('canvas');
  canvas.width = DEX_COLS * DEX_TILE_W;
  canvas.height = sections.reduce(
    (sum, [, items]) => sum + DEX_TITLE_H + Math.ceil(items.length / DEX_COLS) * DEX_FORM_TILE_H, 0);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let y = 0;
  for (const [heading, items, labelSize] of sections) {
    dexDrawHeading(ctx, y, heading, canvas.width);
    y += DEX_TITLE_H;
    items.forEach(([label, sprite], n) => {
      const x = (n % DEX_COLS) * DEX_TILE_W;
      const ty = y + Math.floor(n / DEX_COLS) * DEX_FORM_TILE_H;
      dexDrawTile(ctx, x, ty, DEX_FORM_TILE_H);
      dexDrawSprite(ctx, sprite, x, ty + 4, DEX_FORM_TILE_H - 52);
      ctx.fillStyle = '#111111';
      ctx.font = `bold ${labelSize}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(label, x + DEX_TILE_W / 2, ty + DEX_FORM_TILE_H - 12);
      ctx.textAlign = 'left';
    });
    y += Math.ceil(items.length / DEX_COLS) * DEX_FORM_TILE_H;
  }
  ctx.strokeStyle = '#111111';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);
  return { kind: 'unown-vivillon', dataUrl: canvas.toDataURL('image/jpeg', 0.88) };
}

async function dexBuildAndSave() {
  if (isAnyCatalogMutationInFlight()) {
    showToast('他の保存処理の実行中は図鑑を保存できません');
    return;
  }
  const items = (state.manifest.items || [])
    .filter((it) => it && it.kind === 'costume' && Number(it.dex) === 25
      && !String(it.label || '').endsWith('(Female)') && it.stdKey);
  if (!items.length) {
    dexSetStatus('カタログに衣装ピカチュウがありません。先に接続して読み込んでください。', true);
    return;
  }
  const lockToken = acquireMutationLock('dex_save');
  if (!lockToken) return;
  try {
    dexSetStatus(`衣装ピカチュウ ${items.length}種の画像を取得中…`);
    const assetByKey = await dexFetchStdAssets(items);
    const missing = items.filter((it) => !assetByKey.has(it.stdKey));
    if (missing.length) {
      throw new Error(`画像を取得できない衣装が ${missing.length}件あります（${missing[0].label} 等）。図鑑は保存していません`);
    }
    dexSetStatus('図鑑を生成中…');
    const sheets = [
      ...await dexBuildPikachuSheets(items, assetByKey),
      await dexBuildUnownVivillonSheet()
    ];
    dexSetStatus(`図鑑 ${sheets.length}枚を保存中…`);
    const res = await adminFetch('/catalog/admin/dex', {
      method: 'POST',
      timeoutMs: TIMEOUT_MIGRATE_MS,
      body: { version: new Date().toISOString().slice(0, 10), sheets }
    });
    dexSetStatus(`✅ 図鑑 ${res.dex.sheets.length}枚を保存しました（版 ${res.dex.version}）`);
    recordOpLog({ action: 'update', target: 'AI参照図鑑', status: 'ok', detail: `${res.dex.sheets.length}枚保存（版 ${res.dex.version}）` });
    showToast('AI参照図鑑を保存しました');
    await loadManifestFromServer({ silent: true });
  } catch (err) {
    dexSetStatus(`エラー: ${err.message}`, true);
    recordOpLog({ action: 'update', target: 'AI参照図鑑', status: 'error', detail: err.message });
  } finally {
    releaseMutationLock(lockToken);
  }
}

$('#btn-dex-build')?.addEventListener('click', () => { dexBuildAndSave(); });

// -------------------- Silhouette Bulk Import (dedicated Worker + KV) --------------------
// Default-display silhouettes live on a separate Worker/KV from the catalog.
// The Worker URL is silhouette-specific (persisted in localStorage, URL only);
// the admin key reuses the catalog connection's ADMIN_KEY (set the same value
// as the silhouette Worker's ADMIN_KEY secret). ZIP extraction reuses the
// existing extractZip(); filenames must be 図鑑番号4桁_英語名.png
// (e.g. 0025_Pikachu.png) — the dex number is taken from the filename prefix.
const SIL_MAX_PNG_BYTES = 256 * 1024; // mirrors worker-silhouette.js
const SIL_CHUNK_ITEMS = 40; // mirrors worker MAX_ITEMS_PER_REQUEST
const SIL_CHUNK_BASE64_BYTES = 3_500_000;
const SIL_FILENAME_RE = /^(\d{1,4})(?:[_-].*)?\.png$/i;

function silSetStatus(msg, kind = '') {
  const el = $('#sil-status');
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || '';
  el.classList.toggle('is-ok', kind === 'ok');
  el.classList.toggle('is-err', kind === 'err');
}

function silSetFailures(lines) {
  const el = $('#sil-failures');
  if (!el) return;
  el.hidden = !lines.length;
  el.textContent = lines.join('\n');
}

function silWorkerBase() {
  return normalizeUrl($('#inp-sil-worker-url')?.value || state.silhouette.workerUrl);
}

function silSaveWorkerUrl() {
  const url = normalizeUrl($('#inp-sil-worker-url')?.value || '');
  state.silhouette.workerUrl = url;
  try {
    if (url) localStorage.setItem(STORAGE_SIL_CONN_KEY, JSON.stringify({ workerUrl: url }));
    else localStorage.removeItem(STORAGE_SIL_CONN_KEY);
  } catch {}
  return url;
}

function silLoadWorkerUrl() {
  try {
    const p = JSON.parse(localStorage.getItem(STORAGE_SIL_CONN_KEY) || 'null');
    state.silhouette.workerUrl = normalizeUrl(p?.workerUrl || '');
  } catch {
    state.silhouette.workerUrl = '';
  }
  const inp = $('#inp-sil-worker-url');
  if (inp) inp.value = state.silhouette.workerUrl;
}

function silRenderQueueSummary(extra = '') {
  const el = $('#sil-queue-summary');
  const queue = state.silhouette.queue;
  if (el) {
    el.hidden = !queue.length && !extra;
    el.textContent = queue.length
      ? `登録待ち ${queue.length}件（図鑑番号 ${Math.min(...queue.map((x) => x.dex))}〜${Math.max(...queue.map((x) => x.dex))}）${extra}`
      : extra;
  }
  syncMutationLockUi();
}

async function silFetch(path, { method = 'GET', body = null, withKey = false, timeoutMs = 30000 } = {}) {
  const base = silWorkerBase();
  if (!base) throw new Error('シルエットWorker URLを設定してください');
  if (withKey && !state.adminKey) {
    throw new Error('上の接続設定に管理者合言葉（ADMIN_KEY）を入力してください');
  }
  const headers = {};
  if (withKey) headers['X-Admin-Key'] = state.adminKey;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(3000, timeoutMs));
  let resp;
  try {
    resp = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
      signal: ctrl.signal
    });
  } catch (rawErr) {
    if (rawErr?.name === 'AbortError') throw new Error('タイムアウトしました（電波状況を確認して再試行してください）');
    throw new Error('シルエットWorkerに接続できません（URLを確認してください）');
  } finally {
    clearTimeout(timer);
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data.error || `HTTP ${resp.status}`);
    err.status = resp.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function silCheckManifest() {
  silSaveWorkerUrl();
  try {
    silSetStatus('登録状況を確認中…');
    const m = await silFetch('/silhouette/manifest');
    let authNote = '';
    if (state.adminKey) {
      try {
        await silFetch('/admin/silhouette/ping', { withKey: true });
        authNote = '・管理キー認証OK';
      } catch (err) {
        authNote = `・管理キー認証NG（${err.message}）`;
      }
    } else {
      authNote = '・管理キー未入力（登録には上の接続設定への入力が必要）';
    }
    silSetStatus(
      `登録済み ${m.count ?? 0}件（版 ${m.version ?? 0}${m.updatedAt ? `・更新 ${formatLogTime(m.updatedAt)}` : ''}）${authNote}`,
      authNote.includes('認証NG') ? 'err' : 'ok'
    );
  } catch (err) {
    silSetStatus(`エラー: ${err.message}`, 'err');
  }
}

async function silHandlePickedFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  silSetStatus('ファイルを確認中…');
  silSetFailures([]);
  const byDex = new Map(state.silhouette.queue.map((x) => [x.dex, x]));
  const skipped = [];
  let duplicateCount = 0;
  let addedCount = 0;

  const consider = (name, blob) => {
    const m = String(name || '').match(SIL_FILENAME_RE);
    const dex = m ? parseInt(m[1], 10) : 0;
    if (!dex || dex > 9999) {
      skipped.push(`${name}（ファイル名が 図鑑番号4桁_英語名.png 形式ではありません）`);
      return;
    }
    if (blob.size > SIL_MAX_PNG_BYTES) {
      skipped.push(`${name}（${Math.round(blob.size / 1024)}KB・上限 ${SIL_MAX_PNG_BYTES / 1024}KB 超過）`);
      return;
    }
    if (byDex.has(dex)) duplicateCount++;
    else addedCount++;
    byDex.set(dex, { dex, name, blob }); // last file wins per dex
  };

  for (const f of files) {
    if (/\.zip$/i.test(f.name) || f.type.includes('zip')) {
      const { images } = await extractZip(f);
      if (!images.length) skipped.push(`${f.name}（ZIP内に画像が見つかりません）`);
      for (const img of images) {
        if (/\.png$/i.test(img.name)) consider(img.name, img.blob);
        else skipped.push(`${img.name}（PNG以外は対象外）`);
      }
    } else if (/\.png$/i.test(f.name)) {
      consider(f.name, f);
    } else {
      skipped.push(`${f.name}（ZIP/PNG以外は対象外）`);
    }
  }

  state.silhouette.queue = Array.from(byDex.values()).sort((a, b) => a.dex - b.dex);
  silRenderQueueSummary(
    `／今回追加 ${addedCount}件${duplicateCount ? `・重複上書き ${duplicateCount}件` : ''}${skipped.length ? `・対象外 ${skipped.length}件` : ''}`
  );
  silSetStatus(
    skipped.length
      ? `対象外 ${skipped.length}件を除いてキューに入れました。内容を確認して「一括登録」を押してください。`
      : 'キューに入れました。内容を確認して「一括登録」を押してください。',
    skipped.length ? 'err' : 'ok'
  );
  silSetFailures(skipped.slice(0, 50));
}

function silBlobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(new Error('ファイルを読めませんでした'));
    reader.readAsDataURL(blob);
  });
}

async function silUploadQueue() {
  if (isAnyCatalogMutationInFlight()) {
    showToast(`${getActiveMutationLabel()}の実行中はシルエットを登録できません`);
    return;
  }
  const queue = state.silhouette.queue;
  if (!queue.length) return;
  silSaveWorkerUrl();
  if (!silWorkerBase()) {
    silSetStatus('シルエットWorker URLを設定してください。', 'err');
    return;
  }
  if (!state.adminKey) {
    silSetStatus('上の接続設定に管理者合言葉（ADMIN_KEY）を入力してください。', 'err');
    return;
  }
  if (!confirm(`シルエット ${queue.length}件を専用KVへ一括登録しますか？\n（同じ図鑑番号の既存シルエットは上書きされます）`)) return;

  const lockToken = acquireMutationLock('silhouette_import');
  if (!lockToken) return;
  const savedDex = new Set();
  const failureLines = [];
  let lastVersion = null;
  try {
    // Chunk by item count and approximate base64 size.
    const chunks = [];
    let chunk = [];
    let chunkBytes = 0;
    for (const item of queue) {
      const est = Math.ceil(item.blob.size * 1.37) + 64;
      if (chunk.length && (chunk.length >= SIL_CHUNK_ITEMS || chunkBytes + est > SIL_CHUNK_BASE64_BYTES)) {
        chunks.push(chunk);
        chunk = [];
        chunkBytes = 0;
      }
      chunk.push(item);
      chunkBytes += est;
    }
    if (chunk.length) chunks.push(chunk);

    for (let i = 0; i < chunks.length; i++) {
      silSetStatus(`登録中… ${savedDex.size}/${queue.length}件（${i + 1}/${chunks.length} チャンク）`);
      const items = [];
      for (const item of chunks[i]) {
        items.push({ dex: item.dex, pngBase64: await silBlobToBase64(item.blob) });
      }
      const res = await silFetch('/admin/silhouette', { method: 'POST', body: { items }, withKey: true });
      for (const dex of res.saved || []) savedDex.add(dex);
      if (res.version != null) lastVersion = res.version;
      const nameByDex = new Map(chunks[i].map((x) => [x.dex, x.name]));
      for (const f of res.failed || []) {
        failureLines.push(`${nameByDex.get(f.dex) || `#${f.dex}`}（${f.error}）`);
      }
    }

    // Keep only unsaved items in the queue so a retry sends just those.
    state.silhouette.queue = queue.filter((x) => !savedDex.has(x.dex));
    silRenderQueueSummary();
    const failCount = queue.length - savedDex.size;
    const summary = `シルエット登録: 成功 ${savedDex.size}件 / 失敗 ${failCount}件${lastVersion != null ? `（版 ${lastVersion}）` : ''}`;
    silSetStatus(failCount ? `⚠️ ${summary}。失敗分はキューに残しました。` : `✅ ${summary}`, failCount ? 'err' : 'ok');
    silSetFailures(failureLines.slice(0, 50));
    recordOpLog({
      action: 'silhouette',
      target: `シルエット一括登録（${queue.length}件）`,
      status: failCount ? (savedDex.size ? 'partial' : 'error') : 'ok',
      detail: summary
    });
    showToast(summary);
  } catch (err) {
    state.silhouette.queue = queue.filter((x) => !savedDex.has(x.dex));
    silRenderQueueSummary();
    silSetStatus(`エラー: ${err.message}（登録済み ${savedDex.size}件・残りはキューに保持）`, 'err');
    silSetFailures(failureLines.slice(0, 50));
    recordOpLog({
      action: 'silhouette',
      target: `シルエット一括登録（${queue.length}件）`,
      status: savedDex.size ? 'partial' : 'error',
      detail: `${err.message}（登録済み ${savedDex.size}件）`
    });
  } finally {
    releaseMutationLock(lockToken);
  }
}

silLoadWorkerUrl();
$('#inp-sil-worker-url')?.addEventListener('change', silSaveWorkerUrl);
$('#btn-sil-check')?.addEventListener('click', () => { silCheckManifest(); });
$('#btn-sil-pick')?.addEventListener('click', () => { $('#inp-sil-files')?.click(); });
$('#inp-sil-files')?.addEventListener('change', (e) => {
  silHandlePickedFiles(e.target.files).catch((err) => silSetStatus(`エラー: ${err.message}`, 'err'));
  e.target.value = '';
});
$('#btn-sil-upload')?.addEventListener('click', () => { silUploadQueue(); });
