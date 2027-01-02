import { detectSystemLang, SUPPORTED_LANGS } from './i18n.js';
import {
  configurePokemonImageDisplay,
  sanitizeSilhouetteBaseUrl,
  shouldUseSilhouette
} from './display-images.js';

const SUPPORTED_LANG_SET = new Set(SUPPORTED_LANGS.map((l) => l.code));

// ==========================================================================
// PokéTrade Board — Local-Only State, Guest Sync & Trade History (Phase 4)
// Zero Backend / No GAS. Calibrated from Phase 1.5 real-device tests.
// ==========================================================================

// Auto-detect prototype environment from URL path (e.g., /poketrade-proto/)
export const IS_PROTO = window.location.pathname.toLowerCase().includes('-proto');

// Centralized App & Schema Version Metadata
export const APP_VERSION = '1.9.5';
export const APP_PROTO_TAG = 'proto.8';
export const APP_BUILD_DATE = '2027-01-03';
export const STATE_SCHEMA_VERSION = 1;
export const APP_DISPLAY_VERSION = IS_PROTO
  ? `v${APP_VERSION}${APP_PROTO_TAG ? `-${APP_PROTO_TAG}` : ''}`
  : `v${APP_VERSION}`;

export const STORAGE_KEY = IS_PROTO
  ? 'poketrade_proto_v1_state'
  : 'poketrade_board_v1_state';

export const BACKUP_LITE_KEY = `${STORAGE_KEY}_lite_bak`;

export const THEME_STORAGE_KEY = IS_PROTO
  ? 'poketrade_proto_theme_mode'
  : 'poketrade_theme_mode';

// Confirmed in Phase 1.5 real-device 2-phone QR scan test
export const QR_LIMITS = {
  warn: 65,
  max: 80,
  ecc: 'M'
};

// Strict image dataUrl validation (proto.36, review C1). External data
// (share bundles, old KV media, catalog assets, imported backups, R2
// downloads) must never reach an <img src="..."> attribute unchecked:
// a prefix-only check let `data:image/png;base64,x" onerror="...` break
// out of the attribute. Only raster MIME types with a pure base64
// payload pass; SVG is excluded because it is scriptable.
export const IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpe?g|webp|gif|avif|bmp);base64,[A-Za-z0-9+/]+={0,2}$/;
export function isValidImageDataUrl(v) {
  return typeof v === 'string' && IMAGE_DATA_URL_RE.test(v);
}
// Registered-image ids are generated locally (uid('cimg') / bg_... /
// _ic<n> inline bundle ids); anything outside this charset came from a
// crafted payload and is dropped instead of rendered into data-*-id.
export const IMAGE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
export function isValidImageId(v) {
  return typeof v === 'string' && IMAGE_ID_RE.test(v);
}

function normalizeTextKey(str) {
  return String(str || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

let activeCustomImages = {};
let activeBgImages = {};
let activeBgImageLabels = {};
const activeRoAssets = {};
const activeRoBgLabels = {};
let activeRoCatalogEnabled = false;
let guestRoDisplayOverride = false;

export function setGuestRoDisplayOverride(enabled) {
  guestRoDisplayOverride = Boolean(enabled);
}

export function setActiveRoBgLabels(labelMap) {
  if (!labelMap || typeof labelMap !== 'object') return;
  for (const [id, lbl] of Object.entries(labelMap)) {
    if (typeof id === 'string' && id && typeof lbl === 'string' && lbl.trim()) {
      activeRoBgLabels[id] = lbl.trim().slice(0, 64);
    }
  }
}

export function setActiveRoAsset(key, dataUrl) {
  if (typeof key === 'string' && key && isValidImageDataUrl(dataUrl)) {
    activeRoAssets[key] = dataUrl;
  }
}

export function getActiveRoAsset(key) {
  if (!key) return '';
  return typeof activeRoAssets[key] === 'string' ? activeRoAssets[key] : '';
}

export function deleteActiveRoAsset(key) {
  if (typeof key === 'string' && key && Object.prototype.hasOwnProperty.call(activeRoAssets, key)) {
    delete activeRoAssets[key];
  }
}

export function extractImageKeyword(filename) {
  let raw = String(filename || '').trim();
  if (!raw) return '';
  raw = raw.replace(/^.*[\/\\]/, '');
  raw = raw.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
  if (!raw) return '';
  // Skip typical smartphone / OS auto-generated noise names
  if (/^(img|pxl|dsc|dsci|mvimg|screenshot|screen[_\s-]?shot|photo|pic|image|capture|download|received|line[_\s-]?album|trimmed)[_\s-]*\d*$/i.test(raw)) {
    return '';
  }
  if (/^(img|pxl|dsc|screenshot|photo|image)[_\s-]*\d{3,}/i.test(raw)) {
    return '';
  }
  if (/^[0-9_\-\s]+$/.test(raw)) return '';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) return '';
  if (/^[0-9a-f]{16,}$/i.test(raw)) return '';
  // Strip common prefixes (bg_, img_, custom_, poke_, etc.)
  raw = raw.replace(/^(?:bg|background|img|image|custom|costume|poke|pokemon)[_\-\s]+/i, '');
  raw = raw.replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!raw || /^[0-9\s]+$/.test(raw)) return '';
  return raw.slice(0, 28);
}

function sanitizeImageLabelsMap(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isValidImageId(k) && typeof v === 'string') {
      const cleaned = v.trim().slice(0, 28);
      if (cleaned) out[k] = cleaned;
    }
  }
  return out;
}

// Drop crafted inline images / image ids from list items (backup
// import, board payload, stored state). Rendering also escapes, but
// invalid values should not persist or re-sync to other devices.
export function sanitizeItemImages(items) {
  if (!Array.isArray(items)) return items;
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    if (it.customImage !== undefined && !isValidImageDataUrl(it.customImage)) delete it.customImage;
    if (it.bgImage !== undefined && !isValidImageDataUrl(it.bgImage)) delete it.bgImage;
    if (it.customImageId !== undefined && !isValidImageId(it.customImageId)) delete it.customImageId;
    if (it.bgImageId !== undefined && !isValidImageId(it.bgImageId)) delete it.bgImageId;
  }
  return items;
}

function sanitizeCustomImagesMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    if (isValidImageId(k) && isValidImageDataUrl(v)) {
      out[k] = v;
    }
  }
  return out;
}

export function resolveCustomImage(item) {
  if (!item) return '';
  // Inline customImage is an image received from the other side (guest
  // bundle / board payload), not one this user added: it follows the
  // silhouette-by-default display mode on every screen (guest, board,
  // catalog, lists). Images this user added live in customImages and
  // are referenced by customImageId (below) and always show.
  if (!shouldUseSilhouette() && isValidImageDataUrl(item.customImage)) {
    return item.customImage;
  }
  if (item.customImageId && isValidImageDataUrl(activeCustomImages[item.customImageId])) {
    return activeCustomImages[item.customImageId];
  }
  if (!activeRoCatalogEnabled && !guestRoDisplayOverride) {
    return '';
  }
  // Silhouette-by-default: catalog costume images show only after the
  // user opts in to Pokémon images. Images the user added themselves
  // (above) always show.
  if (shouldUseSilhouette()) {
    return '';
  }
  if (!item.roCostumePendingStd && item.roCostumeStdKey && isValidImageDataUrl(activeRoAssets[item.roCostumeStdKey])) {
    return activeRoAssets[item.roCostumeStdKey];
  }
  if (item.roCostumeThumbKey && isValidImageDataUrl(activeRoAssets[item.roCostumeThumbKey])) {
    return activeRoAssets[item.roCostumeThumbKey];
  }
  if (item.roCostumeStdKey && isValidImageDataUrl(activeRoAssets[item.roCostumeStdKey])) {
    return activeRoAssets[item.roCostumeStdKey];
  }
  return '';
}

export function resolveBgImage(item) {
  if (!item) return '';
  // Same as resolveCustomImage: inline bgImage is received from the
  // other side and follows the silhouette display mode; own images
  // are referenced by bgImageId and always show.
  if (!shouldUseSilhouette() && isValidImageDataUrl(item.bgImage)) {
    return item.bgImage;
  }
  if (item.bgImageId && isValidImageDataUrl(activeBgImages[item.bgImageId])) {
    return activeBgImages[item.bgImageId];
  }
  if (!activeRoCatalogEnabled && !guestRoDisplayOverride) {
    return '';
  }
  if (shouldUseSilhouette()) {
    return '';
  }
  if (!item.roBgPendingStd && item.roBgStdKey && isValidImageDataUrl(activeRoAssets[item.roBgStdKey])) {
    return activeRoAssets[item.roBgStdKey];
  }
  if (item.roBgThumbKey && isValidImageDataUrl(activeRoAssets[item.roBgThumbKey])) {
    return activeRoAssets[item.roBgThumbKey];
  }
  if (item.roBgStdKey && isValidImageDataUrl(activeRoAssets[item.roBgStdKey])) {
    return activeRoAssets[item.roBgStdKey];
  }
  return '';
}

export function resolveBgLabel(item) {
  if (!item) return '';
  if (typeof item.roBgLabel === 'string' && item.roBgLabel.trim()) {
    return item.roBgLabel.trim();
  }
  if (typeof item.bgLabel === 'string' && item.bgLabel.trim()) {
    return item.bgLabel.trim();
  }
  if (item.roBgId && typeof activeRoBgLabels[item.roBgId] === 'string' && activeRoBgLabels[item.roBgId]) {
    return activeRoBgLabels[item.roBgId];
  }
  if (item.bgImageId && typeof activeBgImageLabels[item.bgImageId] === 'string' && activeBgImageLabels[item.bgImageId]) {
    return activeBgImageLabels[item.bgImageId];
  }
  return '';
}

export function makeItemDedupKey(item) {
  return [
    Number(item?.dex) || 0,
    normalizeTextKey(item?.form || 'normal'),
    normalizeTextKey(item?.formLabel || ''),
    item?.gender === 'm' || item?.gender === 'f' ? item.gender : '',
    item?.shiny ? '1' : '0',
    item?.bg === 'location' || item?.bg === 'special' ? item.bg : 'none',
    item?.gmax ? '1' : '0',
    item?.move ? '1' : '0',
    normalizeTextKey(item?.note || ''),
    String(item?.customImageId || ''),
    String(item?.bgImageId || ''),
    String(item?.roCostumeId || ''),
    String(item?.roBgId || '')
  ].join('|');
}

function generateGuestId() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  return (
    letters[Math.floor(Math.random() * letters.length)] +
    digits[Math.floor(Math.random() * digits.length)]
  );
}

const QR_SNAPSHOT_HISTORY_LIMIT = 10;
const QR_PINNED_SNAPSHOT_LIMIT = 5;

function pruneQrSnapshots(list) {
  const arr = Array.isArray(list) ? list.filter((s) => s && Number(s.snapId) > 0) : [];
  const seenIds = new Set();
  const unique = [];
  for (const s of arr) {
    const id = Number(s.snapId) & 0xffff;
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    unique.push(s);
  }
  const timeVal = (s) => Date.parse(s?.generatedAt || s?.pinnedAt || 0) || 0;
  const pinnedTimeVal = (s) => Date.parse(s?.pinnedAt || s?.generatedAt || 0) || 0;
  const pinned = unique
    .filter((s) => Boolean(s.pinned))
    .sort((a, b) => pinnedTimeVal(b) - pinnedTimeVal(a))
    .slice(0, QR_PINNED_SNAPSHOT_LIMIT);
  const unpinned = unique
    .filter((s) => !s.pinned)
    .sort((a, b) => timeVal(b) - timeVal(a))
    .slice(0, QR_SNAPSHOT_HISTORY_LIMIT);
  return [...pinned, ...unpinned].sort((a, b) => timeVal(b) - timeVal(a));
}
export const APPROACH_QR_TTL_PRESETS = [21600, 86400, 259200, 604800];
export const DEFAULT_APPROACH_QR_TTL_SEC = 86400;

export function sanitizeApproachQrTtl(val) {
  const n = Number(val);
  return APPROACH_QR_TTL_PRESETS.includes(n) ? n : DEFAULT_APPROACH_QR_TTL_SEC;
}

export const CLOUD_BOARD_HISTORY_LIMIT = 10;

function generateHostUid() {
  try {
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      window.crypto.getRandomValues(buf);
      return (buf[0] >>> 0) || 1;
    }
  } catch {
    // Fallback below
  }
  return ((Math.floor(Math.random() * 0xfffffffe) + 1) >>> 0);
}

export function formatHostUidHex(val) {
  const n = Number(val) >>> 0;
  return n ? n.toString(16).toUpperCase().padStart(8, '0') : '--------';
}

function sameIdList(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function makeLightItemSnap(item) {
  if (!item) return null;
  return {
    id: item.id,
    dex: Number(item.dex) || 0,
    name: item.name ? { ...item.name } : undefined,
    form: item.form || 'normal',
    formLabel: item.formLabel || '',
    ...(item.gender === 'm' || item.gender === 'f' ? { gender: item.gender } : {}),
    shiny: Boolean(item.shiny),
    bg: item.bg === 'location' || item.bg === 'special' ? item.bg : 'none',
    gmax: Boolean(item.gmax),
    move: Boolean(item.move),
    note: item.note || ''
  };
}

function pickRoFields(data) {
  if (!data || typeof data !== 'object') return {};
  const out = {};
  if (data.roCostumeId) {
    out.roCostumeId = String(data.roCostumeId);
    if (data.roCostumeThumbKey) out.roCostumeThumbKey = String(data.roCostumeThumbKey);
    if (data.roCostumeStdKey) out.roCostumeStdKey = String(data.roCostumeStdKey);
    if (data.roCostumeVer) out.roCostumeVer = Number(data.roCostumeVer) || 1;
    if (data.roCostumePendingStd) out.roCostumePendingStd = true;
  }
  if (data.roBgId) {
    out.roBgId = String(data.roBgId);
    if (data.roBgThumbKey) out.roBgThumbKey = String(data.roBgThumbKey);
    if (data.roBgStdKey) out.roBgStdKey = String(data.roBgStdKey);
    if (data.roBgVer) out.roBgVer = Number(data.roBgVer) || 1;
    if (data.roBgPendingStd) out.roBgPendingStd = true;
    if (data.roBgLabel) out.roBgLabel = String(data.roBgLabel).trim().slice(0, 64);
  }
  return out;
}

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function sanitizeSortDirPrefs(prefs) {
  for (const key of ['sortDirWant', 'sortDirOffer', 'sortDirGuestHost', 'sortDirGuestYou']) {
    prefs[key] = prefs[key] === 'desc' ? 'desc' : 'asc';
  }
  return prefs;
}

function sanitizeSharedKvPrefs(prefs) {
  prefs.sharedKvName = String(prefs.sharedKvName || '').trim().slice(0, 24);
  const id = String(prefs.sharedKvId || '').trim().toLowerCase();
  prefs.sharedKvId = /^[a-z0-9][a-z0-9-]{3,31}$/.test(id) ? id : '';
  prefs.sharedKvEnabled = Boolean(prefs.sharedKvEnabled && prefs.sharedKvName && prefs.sharedKvId);
  prefs.sharedKvLegacyOwner = Boolean(prefs.sharedKvLegacyOwner && prefs.sharedKvId);
  return prefs;
}

// proto.16: personal-KV issuance and sharing mode were abolished by user
// decision. Stored Worker URL/key/name values are left untouched (no data
// loss, guest-side reading of printed b=/ib= QRs needs none of them), but
// every enable flag is forced off on load/import so no code path can
// issue to the personal Worker again.
function disableLegacyPersonalKvPrefs(prefs) {
  prefs.cloudSyncEnabled = false;
  prefs.sharedKvEnabled = false;
  prefs.showLegacyCloud = false;
  return prefs;
}

function sanitizePokemonImagePrefs(prefs) {
  prefs.pokemonImagesOptIn = Boolean(prefs.pokemonImagesOptIn);
  // Invariant (proto.18): the costume/background catalog cannot be on
  // while Pokémon images are off — catalog images would be suppressed
  // by silhouette mode and the catalog would look broken. Existing
  // saved combinations migrate to images-on (the user already opted
  // in to seeing catalog images).
  if (prefs.roCatalogEnabled) prefs.pokemonImagesOptIn = true;
  prefs.silhouetteBaseUrl = sanitizeSilhouetteBaseUrl(prefs.silhouetteBaseUrl);
  return prefs;
}

function syncPokemonImageDisplay(prefs) {
  configurePokemonImageDisplay({
    optIn: Boolean(prefs?.pokemonImagesOptIn),
    baseUrl: prefs?.silhouetteBaseUrl || ''
  });
}

function createEmptyState() {
  const sysLang = detectSystemLang();
  return {
    version: STATE_SCHEMA_VERSION,
    prefs: {
      hostLang: sysLang,
      hostLangMode: 'system',
      partnerLang: sysLang === 'en' ? 'ja' : 'en',
      sortWant: 'recent',
      sortOffer: 'recent',
      sortDirWant: 'asc',
      sortDirOffer: 'asc',
      sortDirGuestHost: 'asc',
      sortDirGuestYou: 'asc',
      hostViewMode: 'list',
      catalogViewMode: 'tile',
      themeMode: 'system',
      showTestButtons: IS_PROTO,
      showLegacyCloud: false,
      serverReadEffort: 'medium', // test-mode AI reading effort switch
      cloudSyncEnabled: false,
      useCloudBoardQr: false,
      useCloudBoardQrAutoOnDone: false,
      approachQrTtlSeconds: DEFAULT_APPROACH_QR_TTL_SEC,
      mediaWorkerUrl: '',
      mediaApiKey: '',
      roCatalogEnabled: false,
      catalogWorkerUrl: '',
      sharedKvEnabled: false,
      sharedKvName: '',
      sharedKvId: '',
      sharedKvLegacyOwner: false,
      // Silhouette-by-default Pokémon image display (opt-in to show
      // sprites + costume/background). silhouetteBaseUrl empty means
      // the built-in silhouette Worker.
      pokemonImagesOptIn: false,
      silhouetteBaseUrl: ''
    },
    profile: {
      nickname: '',
      trainerName: '',
      friendCode: ''
    },
    meta: {
      hostUid: generateHostUid(),
      nextSnapId: 1,
      qrSnapshots: [],
      pokedexCount: 0,
      pokedexSource: 'builtin',
      pokedexUpdatedAt: null,
      tutorialSeen: false,
      nextStepDismissed: false,
      bulkGuideSeen: false,
      lastBoardMediaId: '',
      mediaCache: { qr: null, board: null },
      cloudBoardHistory: [],
      lastQrSnapshot: {
        snapId: 0,
        wantIds: [],
        offerIds: [],
        generatedAt: null
      }
    },
    customImages: {},
    bgImages: {},
    bgImageKinds: {},
    bgImageLabels: {},
    customImageLabels: {},
    wants: [],
    offers: [],
    guests: [],
    completedTrades: [],
    translationHistory: [],
    guestSession: {
      id: generateGuestId(),
      nickname: ''
    }
  };
}

function createSampleData(existing = null) {
  const base = createEmptyState();
  return {
    ...base,
    prefs: existing?.prefs ? { ...base.prefs, ...existing.prefs } : base.prefs,
    profile: existing?.profile ? { ...base.profile, ...existing.profile } : base.profile,
    meta: {
      ...base.meta,
      hostUid: (Number(existing?.meta?.hostUid) >>> 0) || base.meta.hostUid,
      nextSnapId: Math.max(1, Number(existing?.meta?.nextSnapId) || 1),
      qrSnapshots: [],
      pokedexCount: existing?.meta?.pokedexCount || 0,
      pokedexSource: existing?.meta?.pokedexSource || 'builtin',
      pokedexUpdatedAt: existing?.meta?.pokedexUpdatedAt || null,
      tutorialSeen: Boolean(existing?.meta?.tutorialSeen)
    },
    wants: [
      {
        id: 'w_unown_g',
        dex: 201,
        name: { ja: 'アンノーン', en: 'Unown', 'zh-TW': '未知圖騰', 'zh-CN': '未知图腾', ko: '안농', th: 'อันโนน', de: 'Icognito' },
        form: 'G',
        formLabel: 'G',
        shiny: true,
        bg: 'none',
        gmax: false,
        move: false,
        note: '',
        paused: false
      },
      {
        id: 'w_zapdos_g',
        dex: 145,
        name: { ja: 'サンダー', en: 'Zapdos', 'zh-TW': '閃電鳥', 'zh-CN': '闪电鸟', ko: '썬더', th: 'ธันเดอร์', de: 'Zapdos' },
        form: 'galar',
        formLabel: '',
        shiny: false,
        bg: 'none',
        gmax: false,
        move: false,
        note: '',
        paused: false
      }
    ],
    offers: [
      {
        id: 'o_rayquaza',
        dex: 384,
        name: { ja: 'レックウザ', en: 'Rayquaza', 'zh-TW': '烈空坐', 'zh-CN': '烈空坐', ko: '레쿠쟈', th: 'เร็คควอซา', de: 'Rayquaza' },
        form: 'normal',
        formLabel: '',
        shiny: true,
        bg: 'location',
        gmax: false,
        move: true,
        qty: 2,
        note: 'Osaka BG',
        paused: false
      },
      {
        id: 'o_lapras_gmax',
        dex: 131,
        name: { ja: 'ラプラス', en: 'Lapras', 'zh-TW': '拉普拉斯', 'zh-CN': '拉普拉斯', ko: '라프라스', th: 'ลาพลาส', de: 'Lapras' },
        form: 'normal',
        formLabel: '',
        shiny: false,
        bg: 'none',
        gmax: true,
        move: false,
        qty: 1,
        note: '',
        paused: false
      },
      {
        id: 'o_pikachu_costume',
        dex: 25,
        name: { ja: 'ピカチュウ', en: 'Pikachu', 'zh-TW': '皮卡丘', 'zh-CN': '皮卡丘', ko: '피카츄', th: 'พิคาชู', de: 'Pikachu' },
        form: 'costume',
        formLabel: 'Safari Hat',
        shiny: true,
        bg: 'none',
        gmax: false,
        move: false,
        qty: 1,
        note: '',
        paused: false
      }
    ],
    guests: [],
    completedTrades: [],
    translationHistory: [],
    guestSession: {
      id: generateGuestId(),
      nickname: ''
    }
  };
}

export class Store {
  constructor() {
    this._loadCorruptGuard = false;
    this.state = this._load();
    this._syncActiveGlobals();
    // Raw payload this tab last saw/wrote. _save() compares against
    // it to detect another tab's newer save (cross-tab data loss,
    // proto v1.9.4): a stale tab must merge, never silently overwrite.
    try { this._lastKnownRaw = window.localStorage.getItem(STORAGE_KEY); }
    catch { this._lastKnownRaw = null; }
    try {
      window.addEventListener('storage', (e) => {
        if (e.key !== STORAGE_KEY || !e.newValue) return;
        if (e.newValue === this._lastKnownRaw) return;
        if (this._loadCorruptGuard) return;
        try {
          const parsed = JSON.parse(e.newValue);
          this.state = this._normalizeLoadedState(parsed).merged;
        } catch { return; } // corrupt payload: keep this tab's state
        this._lastKnownRaw = e.newValue;
        this._syncActiveGlobals();
        try {
          window.dispatchEvent(new CustomEvent('poketrade:cross-tab-reloaded'));
        } catch {}
      });
    } catch {}
  }

  _syncActiveGlobals() {
    activeRoCatalogEnabled = Boolean(this.state.prefs?.roCatalogEnabled);
    activeCustomImages = this.state.customImages || {};
    activeBgImages = this.state.bgImages || {};
    activeBgImageLabels = this.state.bgImageLabels || {};
    syncPokemonImageDisplay(this.state.prefs);
  }

  // Union wants/offers by id with a newer stored state this tab had
  // not seen. Loss prevention wins over deletion revival: items the
  // other tab added survive even if this tab then deletes something
  // else. Returns how many items were merged in.
  _mergeStoredLists(raw) {
    let stored;
    try { stored = this._normalizeLoadedState(JSON.parse(raw)).merged; }
    catch { return 0; }
    let added = 0;
    for (const key of ['wants', 'offers']) {
      const mine = Array.isArray(this.state[key]) ? this.state[key] : [];
      const ids = new Set(mine.map((it) => it && it.id).filter(Boolean));
      const extra = (Array.isArray(stored[key]) ? stored[key] : [])
        .filter((it) => it && it.id && !ids.has(it.id));
      if (extra.length) {
        this.state[key] = [...mine, ...extra];
        added += extra.length;
      }
    }
    return added;
  }

  _buildLiteStateSnapshot(st) {
    return {
      version: st.version || STATE_SCHEMA_VERSION,
      prefs: { ...(st.prefs || {}) },
      profile: { ...(st.profile || {}) },
      meta: { ...(st.meta || {}) },
      customImages: {},
      bgImages: {},
      bgImageKinds: { ...(st.bgImageKinds || {}) },
      bgImageLabels: { ...(st.bgImageLabels || {}) },
      customImageLabels: { ...(st.customImageLabels || {}) },
      wants: Array.isArray(st.wants) ? st.wants : [],
      offers: Array.isArray(st.offers) ? st.offers : [],
      guests: Array.isArray(st.guests) ? st.guests : [],
      completedTrades: Array.isArray(st.completedTrades) ? st.completedTrades : [],
      translationHistory: Array.isArray(st.translationHistory) ? st.translationHistory : [],
      guestSession: { ...(st.guestSession || {}) }
    };
  }

  _normalizeLoadedState(parsed) {
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Invalid state root');
    }
    const base = createEmptyState();
    const existingHostUid = Number(parsed.meta?.hostUid) >>> 0;
    const hostUid = existingHostUid || base.meta.hostUid;
    const qrSnapshots = pruneQrSnapshots(parsed.meta?.qrSnapshots);
    const cloudBoardHistory = Array.isArray(parsed.meta?.cloudBoardHistory)
      ? parsed.meta.cloudBoardHistory.slice(0, CLOUD_BOARD_HISTORY_LIMIT)
      : [];
    const nextSnapId = Math.max(1, Number(parsed.meta?.nextSnapId) || (qrSnapshots.length + 1));

    const merged = {
      ...base,
      ...parsed,
      prefs: (() => {
        const sysLang = detectSystemLang();
        const mergedPrefs = { ...base.prefs, ...(parsed.prefs || {}) };
        const rawHost = parsed.prefs?.hostLang;
        const validHost = SUPPORTED_LANG_SET.has(rawHost) ? rawHost : '';
        const rawMode = parsed.prefs?.hostLangMode;
        if (rawMode === 'system' || rawMode === 'manual') {
          mergedPrefs.hostLangMode = rawMode;
        } else if (validHost && validHost !== sysLang) {
          mergedPrefs.hostLangMode = 'manual';
        } else {
          mergedPrefs.hostLangMode = 'system';
        }
        if (mergedPrefs.hostLangMode === 'system' || !validHost) {
          mergedPrefs.hostLang = sysLang;
          if (!validHost) mergedPrefs.hostLangMode = 'system';
        } else {
          mergedPrefs.hostLang = validHost;
        }
        if (!SUPPORTED_LANG_SET.has(mergedPrefs.partnerLang)) {
          mergedPrefs.partnerLang = sysLang === 'en' ? 'ja' : 'en';
        }
        mergedPrefs.approachQrTtlSeconds = sanitizeApproachQrTtl(mergedPrefs.approachQrTtlSeconds);
        sanitizeSharedKvPrefs(mergedPrefs);
        disableLegacyPersonalKvPrefs(mergedPrefs);
        sanitizeSortDirPrefs(mergedPrefs);
        sanitizePokemonImagePrefs(mergedPrefs);
        return mergedPrefs;
      })(),
      profile: { ...base.profile, ...(parsed.profile || {}) },
      meta: {
        ...base.meta,
        ...(parsed.meta || {}),
        hostUid,
        nextSnapId,
        qrSnapshots,
        cloudBoardHistory,
        lastQrSnapshot: {
          ...base.meta.lastQrSnapshot,
          ...(parsed.meta?.lastQrSnapshot || {})
        }
      },
      customImages: sanitizeCustomImagesMap(parsed.customImages),
      bgImages: sanitizeCustomImagesMap(parsed.bgImages),
      bgImageKinds: parsed.bgImageKinds && typeof parsed.bgImageKinds === 'object'
        ? Object.fromEntries(Object.entries(parsed.bgImageKinds).filter(([k, v]) => isValidImageId(k) && (v === 'location' || v === 'special')))
        : {},
      bgImageLabels: sanitizeImageLabelsMap(parsed.bgImageLabels),
      customImageLabels: sanitizeImageLabelsMap(parsed.customImageLabels),
      wants: Array.isArray(parsed.wants) ? parsed.wants : [],
      offers: Array.isArray(parsed.offers) ? parsed.offers : [],
      guests: Array.isArray(parsed.guests) ? parsed.guests : [],
      completedTrades: Array.isArray(parsed.completedTrades) ? parsed.completedTrades : [],
      translationHistory: Array.isArray(parsed.translationHistory) ? parsed.translationHistory : [],
      guestSession: {
        id: parsed.guestSession?.id || generateGuestId(),
        nickname: parsed.guestSession?.nickname || ''
      }
    };
    const migratedPrefs = parsed.prefs?.hostLangMode !== merged.prefs.hostLangMode
      || parsed.prefs?.hostLang !== merged.prefs.hostLang;
    return { merged, existingHostUid, migratedPrefs };
  }

  _archiveCorruptRaw(raw) {
    if (!raw) return;
    try {
      const prefix = `${STORAGE_KEY}_corrupt_`;
      const existingKeys = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith(prefix)) existingKeys.push(k);
      }
      existingKeys.sort();
      while (existingKeys.length >= 2) {
        const oldest = existingKeys.shift();
        if (oldest) window.localStorage.removeItem(oldest);
      }
      window.localStorage.setItem(`${prefix}${Date.now()}`, raw);
    } catch {
      // Ignore quota errors while archiving corrupt payload
    }
  }

  _tryLoadLiteBackup() {
    try {
      const liteRaw = window.localStorage.getItem(BACKUP_LITE_KEY);
      if (!liteRaw) return null;
      const parsed = JSON.parse(liteRaw);
      if (!parsed || (!Array.isArray(parsed.wants) && !Array.isArray(parsed.offers))) return null;
      return this._normalizeLoadedState(parsed).merged;
    } catch {
      return null;
    }
  }

  _load() {
    let raw = null;
    try {
      raw = window.localStorage.getItem(STORAGE_KEY);
    } catch (err) {
      console.error('Failed to read localStorage:', err);
      this._loadCorruptGuard = true;
      return createEmptyState();
    }

    if (!raw) {
      const recovered = this._tryLoadLiteBackup();
      if (recovered && (recovered.wants.length > 0 || recovered.offers.length > 0)) {
        console.warn('[PokéTrade] Recovered lists from lightweight backup snapshot.');
        return recovered;
      }
      return createEmptyState();
    }

    try {
      const parsed = JSON.parse(raw);
      const { merged, existingHostUid, migratedPrefs } = this._normalizeLoadedState(parsed);
      if (!existingHostUid || migratedPrefs) {
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
          window.localStorage.setItem(BACKUP_LITE_KEY, JSON.stringify(this._buildLiteStateSnapshot(merged)));
        } catch {}
      }
      return merged;
    } catch (err) {
      console.error('[PokéTrade] State parse failed; preserving original storage and archiving raw payload:', err);
      this._archiveCorruptRaw(raw);
      this._loadCorruptGuard = true;
      const recovered = this._tryLoadLiteBackup();
      if (recovered) {
        console.warn('[PokéTrade] Loaded fallback lists from lightweight backup while keeping original storage intact.');
        return recovered;
      }
      return createEmptyState();
    }
  }

  // Returns true only when the main state actually reached localStorage.
  // Callers that advance sync markers / claim "saved" must check this:
  // on quota failure the stored board stays old, and treating the save
  // as done lets that stale board overwrite newer data after a reload.
  _save() {
    this._syncActiveGlobals();
    if (this._loadCorruptGuard) {
      console.warn('[PokéTrade] Skipped automatic overwrite while corrupt-state guard is active.');
      return false;
    }
    // Another tab saved something this tab never saw: merge its
    // wants/offers in before writing, and tell the user it happened.
    let mergedCount = 0;
    try {
      const currentRaw = window.localStorage.getItem(STORAGE_KEY);
      if (currentRaw && currentRaw !== this._lastKnownRaw) {
        mergedCount = this._mergeStoredLists(currentRaw);
        this._syncActiveGlobals();
      }
    } catch {}
    let saved = true;
    const serialized = JSON.stringify(this.state);
    try {
      window.localStorage.setItem(STORAGE_KEY, serialized);
      this._lastKnownRaw = serialized;
    } catch (err) {
      console.error('Failed to persist state to localStorage:', err);
      saved = false;
    }
    if (mergedCount > 0) {
      try {
        window.dispatchEvent(new CustomEvent('poketrade:cross-tab-merged', {
          detail: { count: mergedCount }
        }));
      } catch {}
    }
    try {
      window.localStorage.setItem(BACKUP_LITE_KEY, JSON.stringify(this._buildLiteStateSnapshot(this.state)));
    } catch {
      // Ignore quota errors on secondary backup
    }
    return saved;
  }

  getState() {
    return this.state;
  }

  setLanguages({ hostLang, hostLangMode, partnerLang }) {
    if (hostLangMode === 'system' || hostLang === 'system') {
      this.state.prefs.hostLangMode = 'system';
      this.state.prefs.hostLang = detectSystemLang();
    } else if (hostLang) {
      this.state.prefs.hostLangMode = 'manual';
      this.state.prefs.hostLang = hostLang;
    } else if (hostLangMode === 'manual') {
      this.state.prefs.hostLangMode = 'manual';
    }
    if (partnerLang) this.state.prefs.partnerLang = partnerLang;
    this._save();
  }

  syncSystemHostLang() {
    if (this.state.prefs?.hostLangMode !== 'system') return false;
    const sysLang = detectSystemLang();
    if (this.state.prefs.hostLang === sysLang) return false;
    this.state.prefs.hostLang = sysLang;
    this._save();
    return true;
  }

  setThemeMode(mode) {
    const clean = mode === 'light' || mode === 'dark' ? mode : 'system';
    this.state.prefs.themeMode = clean;
    this._save();
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, clean);
    } catch {}
  }

  setShowTestButtons(enabled) {
    this.state.prefs.showTestButtons = Boolean(enabled);
    this._save();
  }

  // Legacy personal-Worker (external connection) section visibility.
  // Default hidden; settings/data are kept regardless of visibility.
  setShowLegacyCloud(enabled) {
    this.state.prefs.showLegacyCloud = false; // proto.16: legacy section removed
    this._save();
  }

  // Test-mode AI reading effort (medium/high). Only honored while test
  // mode is on; the server default is medium.
  setServerReadEffort(effort) {
    this.state.prefs.serverReadEffort = effort === 'high' ? 'high' : 'medium';
    this._save();
  }

  setViewMode(scope, mode) {
    const clean = mode === 'tile' ? 'tile' : 'list';
    if (scope === 'catalog') {
      this.state.prefs.catalogViewMode = clean;
    } else {
      this.state.prefs.hostViewMode = clean;
    }
    this._save();
  }

  setSort(type, sortKey) {
    if (type === 'want') this.state.prefs.sortWant = sortKey || 'recent';
    else if (type === 'offer') this.state.prefs.sortOffer = sortKey || 'recent';
    this._save();
  }

  setSortDir(type, sortDir) {
    const dir = sortDir === 'desc' ? 'desc' : 'asc';
    if (type === 'want') this.state.prefs.sortDirWant = dir;
    else if (type === 'offer') this.state.prefs.sortDirOffer = dir;
    else if (type === 'guest-host') this.state.prefs.sortDirGuestHost = dir;
    else if (type === 'guest-you') this.state.prefs.sortDirGuestYou = dir;
    else return;
    this._save();
  }

  updateProfile({ nickname, trainerName, friendCode }) {
    this.state.profile = {
      nickname: nickname ?? this.state.profile.nickname,
      trainerName: trainerName ?? this.state.profile.trainerName,
      friendCode: friendCode ?? this.state.profile.friendCode
    };
    this._save();
  }

  setRoCatalogEnabled(enabled) {
    this.state.prefs.roCatalogEnabled = Boolean(enabled);
    // Catalog ON forces Pokémon image display ON (see invariant in
    // sanitizePokemonImagePrefs). Enforced here so every UI path
    // (Settings, preview, guest load bar, editor picker) is covered.
    if (enabled) this.state.prefs.pokemonImagesOptIn = true;
    this._save();
  }

  // Opt-in to showing Pokémon sprites + costume/background images.
  // Default off: silhouettes. One opt-in covers preview and lists.
  setPokemonImagesOptIn(enabled) {
    this.state.prefs.pokemonImagesOptIn = Boolean(enabled);
    // Reverse direction of the invariant: images OFF also turns the
    // catalog OFF, so Settings can never show catalog-ON/images-OFF.
    if (!enabled) this.state.prefs.roCatalogEnabled = false;
    this._save();
  }

  // Silhouette source base URL override (empty = built-in Worker).
  // No settings UI; returns false for a non-https / invalid URL.
  setSilhouetteBaseUrl(url) {
    const raw = String(url || '').trim();
    if (raw && !sanitizeSilhouetteBaseUrl(raw)) return false;
    this.state.prefs.silhouetteBaseUrl = sanitizeSilhouetteBaseUrl(raw);
    this._save();
    return true;
  }

  setCatalogWorkerUrl(catalogWorkerUrl) {
    const raw = String(catalogWorkerUrl || '').trim().replace(/\/+$/, '');
    if (!raw) {
      this.state.prefs.catalogWorkerUrl = '';
      this._save();
      return true;
    }
    try {
      const u = new URL(raw);
      const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
      if (u.protocol !== 'https:' && !(isLocal && u.protocol === 'http:')) return false;
      this.state.prefs.catalogWorkerUrl = `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
      this._save();
      return true;
    } catch {
      return false;
    }
  }

  updateMediaSettings({ workerUrl = '', apiKey = '', catalogWorkerUrl, enabled } = {}) {
    this.state.prefs.mediaWorkerUrl = String(workerUrl || '').trim().replace(/\/+$/, '');
    this.state.prefs.mediaApiKey = String(apiKey || '').trim();
    if (catalogWorkerUrl !== undefined) {
      this.state.prefs.catalogWorkerUrl = String(catalogWorkerUrl || '').trim().replace(/\/+$/, '');
    }
    if (typeof enabled === 'boolean') {
      this.state.prefs.cloudSyncEnabled = false; // proto.16: personal KV abolished
    } else if (!this.state.prefs.mediaWorkerUrl || !this.state.prefs.mediaApiKey) {
      this.state.prefs.cloudSyncEnabled = false;
    }
    this._save();
  }

  setCloudSyncEnabled(enabled) {
    // proto.16: personal KV abolished; never re-enable.
    this.state.prefs.cloudSyncEnabled = false;
    this._save();
  }

  setUseCloudBoardQr(enabled) {
    this.state.prefs.useCloudBoardQr = Boolean(enabled);
    // An explicit choice (on or off) must never be overridden by the
    // server-login auto-enable below.
    this.state.prefs.useCloudBoardQrAutoOnDone = true;
    this._save();
  }

  // Server login turns the link-QR setting on once (proto.8). Existing
  // saved prefs cannot distinguish the old default false from an
  // explicit off, so the first server login after this change turns it
  // on; any later explicit off is preserved via the done flag.
  applyServerLoginDefaults() {
    if (this.state.prefs.useCloudBoardQrAutoOnDone) return false;
    this.state.prefs.useCloudBoardQrAutoOnDone = true;
    const changed = this.state.prefs.useCloudBoardQr !== true;
    this.state.prefs.useCloudBoardQr = true;
    this._save();
    return changed;
  }

  setSharedKv({ enabled, name, id, legacyOwner } = {}) {
    if (name !== undefined) this.state.prefs.sharedKvName = String(name || '').trim().slice(0, 24);
    if (id !== undefined) this.state.prefs.sharedKvId = String(id || '').trim().toLowerCase();
    if (enabled !== undefined) this.state.prefs.sharedKvEnabled = false; // proto.16: sharing mode abolished
    if (legacyOwner !== undefined) this.state.prefs.sharedKvLegacyOwner = Boolean(legacyOwner);
    sanitizeSharedKvPrefs(this.state.prefs);
    sanitizeSortDirPrefs(this.state.prefs);
    this._save();
  }

  setApproachQrTtlSeconds(ttlSeconds) {
    this.state.prefs.approachQrTtlSeconds = sanitizeApproachQrTtl(ttlSeconds);
    this._save();
  }

  getCloudBoardHistory() {
    const arr = this.state?.meta?.cloudBoardHistory;
    return Array.isArray(arr) ? arr : [];
  }

  recordCloudBoardPublish(entry, maxHistory = CLOUD_BOARD_HISTORY_LIMIT) {
    if (!entry || !entry.boardId) return [];
    if (!this.state.meta) this.state.meta = {};
    const list = Array.isArray(this.state.meta.cloudBoardHistory)
      ? this.state.meta.cloudBoardHistory.filter((x) => x && x.boardId !== entry.boardId)
      : [];
    list.unshift({
      boardId: String(entry.boardId),
      hash: String(entry.hash || ''),
      baseUrl: String(entry.baseUrl || ''),
      createdAt: Number(entry.createdAt || Date.now()),
      expiresAt: Number(entry.expiresAt || 0),
      ttlSeconds: Number(entry.ttlSeconds || 0)
    });
    const limit = Math.max(1, Number(maxHistory) || CLOUD_BOARD_HISTORY_LIMIT);
    const evicted = list.slice(limit);
    this.state.meta.cloudBoardHistory = list.slice(0, limit);
    this._save();
    return evicted;
  }

  updatePokedexMeta({ count, source, updatedAt }) {
    this.state.meta.pokedexCount = count;
    this.state.meta.pokedexSource = source;
    this.state.meta.pokedexUpdatedAt = updatedAt;
    this._save();
  }

  markTutorialSeen() {
    this.state.meta.tutorialSeen = true;
    this._save();
  }

  dismissNextStepBanner() {
    this.state.meta.nextStepDismissed = true;
    this._save();
  }

  markBulkGuideSeen() {
    this.state.meta.bulkGuideSeen = true;
    this._save();
  }

  getLastBoardMediaId() {
    return String(this.state?.meta?.lastBoardMediaId || '');
  }

  setLastBoardMediaId(id) {
    if (!this.state.meta) this.state.meta = {};
    this.state.meta.lastBoardMediaId = String(id || '').trim();
    this._save();
  }

  getMediaCache(scope) {
    const mc = this.state?.meta?.mediaCache;
    if (!mc || typeof mc !== 'object') return null;
    const ent = mc[scope];
    return ent && typeof ent === 'object' ? ent : null;
  }

  setMediaCache(scope, entry) {
    if (!this.state.meta) this.state.meta = {};
    if (!this.state.meta.mediaCache || typeof this.state.meta.mediaCache !== 'object') {
      this.state.meta.mediaCache = { qr: null, board: null };
    }
    this.state.meta.mediaCache[scope] = entry && typeof entry === 'object' ? { ...entry } : null;
    this._save();
  }

  saveQrSnapshot({ pinned = false } = {}) {
    const activeWants = this.state.wants.filter((w) => !w.paused);
    const activeOffers = this.state.offers.filter((o) => !o.paused && (Number(o.qty) || 0) >= 1);
    const wantIds = activeWants.map((w) => w.id);
    const offerIds = activeOffers.map((o) => o.id);
    const wantSnaps = {};
    for (const w of activeWants) wantSnaps[w.id] = makeLightItemSnap(w);
    const offerSnaps = {};
    for (const o of activeOffers) offerSnaps[o.id] = makeLightItemSnap(o);
    const now = new Date().toISOString();

    if (!(Number(this.state.meta.hostUid) >>> 0)) {
      this.state.meta.hostUid = generateHostUid();
    }
    if (!Array.isArray(this.state.meta.qrSnapshots)) {
      this.state.meta.qrSnapshots = [];
    }

    const latest = this.state.meta.qrSnapshots[0];
    let snapId;
    if (latest && sameIdList(latest.wantIds, wantIds) && sameIdList(latest.offerIds, offerIds)) {
      snapId = latest.snapId;
      latest.wantSnaps = wantSnaps;
      latest.offerSnaps = offerSnaps;
      latest.generatedAt = now;
      if (pinned) {
        latest.pinned = true;
        latest.pinnedAt = now;
      }
      this.state.meta.qrSnapshots = pruneQrSnapshots(this.state.meta.qrSnapshots);
    } else {
      snapId = ((Number(this.state.meta.nextSnapId) || 1) & 0xffff) || 1;
      const next = snapId >= 0xffff ? 1 : snapId + 1;
      this.state.meta.nextSnapId = next;
      this.state.meta.qrSnapshots.unshift({
        snapId,
        wantIds,
        offerIds,
        wantSnaps,
        offerSnaps,
        generatedAt: now,
        ...(pinned ? { pinned: true, pinnedAt: now } : {})
      });
      this.state.meta.qrSnapshots = pruneQrSnapshots(this.state.meta.qrSnapshots);
    }

    this.state.meta.lastQrSnapshot = {
      snapId,
      wantIds,
      offerIds,
      wantSnaps,
      offerSnaps,
      generatedAt: now
    };
    this._save();
    return {
      hostUid: this.state.meta.hostUid >>> 0,
      snapId,
      activeWants,
      activeOffers
    };
  }

  setGuestNickname(nickname) {
    this.state.guestSession.nickname = String(nickname || '').slice(0, 20);
    this._save();
  }

  getQrTargetStats() {
    const activeWants = this.state.wants.filter((w) => !w.paused).length;
    const activeOffers = this.state.offers.filter((o) => !o.paused && (Number(o.qty) || 0) >= 1).length;
    const total = activeWants + activeOffers;
    return {
      activeWants,
      activeOffers,
      total,
      warn: QR_LIMITS.warn,
      max: QR_LIMITS.max,
      ecc: QR_LIMITS.ecc,
      isWarn: total >= QR_LIMITS.warn && total <= QR_LIMITS.max,
      isOverMax: total > QR_LIMITS.max
    };
  }

  addCustomImage(dataUrl, label = '') {
    if (!isValidImageDataUrl(dataUrl)) return '';
    if (!this.state.customImages || typeof this.state.customImages !== 'object') {
      this.state.customImages = {};
    }
    if (!this.state.customImageLabels || typeof this.state.customImageLabels !== 'object') {
      this.state.customImageLabels = {};
    }
    const cleanLabel = String(label || '').trim().slice(0, 28);
    for (const [id, existing] of Object.entries(this.state.customImages)) {
      if (existing === dataUrl) {
        if (cleanLabel && !this.state.customImageLabels[id]) {
          this.state.customImageLabels[id] = cleanLabel;
          this._save();
        }
        return id;
      }
    }
    const id = uid('cimg');
    this.state.customImages[id] = dataUrl;
    if (cleanLabel) {
      this.state.customImageLabels[id] = cleanLabel;
    }
    activeCustomImages = this.state.customImages;
    this._save();
    return id;
  }

  getCustomImage(id) {
    if (!id || !this.state.customImages) return '';
    return this.state.customImages[id] || '';
  }

  getCustomImageLabel(id) {
    if (!id) return '';
    const stored = this.state.customImageLabels?.[id];
    if (stored) return stored;
    for (const it of [...(this.state.wants || []), ...(this.state.offers || [])]) {
      if (it?.customImageId === id) {
        const cand = String(it.formLabel || it.note || '').trim();
        if (cand) return cand.slice(0, 28);
      }
    }
    return '';
  }

  getCustomImagesList() {
    const map = this.state.customImages || {};
    return Object.entries(map).map(([id, dataUrl]) => ({
      id,
      dataUrl,
      label: this.getCustomImageLabel(id)
    }));
  }

  _pruneUnusedCustomImages() {
    const map = this.state.customImages;
    if (!map || typeof map !== 'object') return;
    const used = new Set();
    for (const it of [...(this.state.wants || []), ...(this.state.offers || [])]) {
      if (it?.customImageId) used.add(it.customImageId);
    }
    for (const id of Object.keys(map)) {
      if (!used.has(id)) {
        delete map[id];
        if (this.state.customImageLabels) delete this.state.customImageLabels[id];
      }
    }
    activeCustomImages = map;
  }

  addBgImage(dataUrl, kind = '', label = '') {
    if (!isValidImageDataUrl(dataUrl)) return '';
    if (!this.state.bgImages || typeof this.state.bgImages !== 'object') {
      this.state.bgImages = {};
    }
    if (!this.state.bgImageKinds || typeof this.state.bgImageKinds !== 'object') {
      this.state.bgImageKinds = {};
    }
    if (!this.state.bgImageLabels || typeof this.state.bgImageLabels !== 'object') {
      this.state.bgImageLabels = {};
    }
    const cleanLabel = String(label || '').trim().slice(0, 28);
    for (const [id, existing] of Object.entries(this.state.bgImages)) {
      if (existing === dataUrl) {
        if (kind === 'location' || kind === 'special') {
          this.state.bgImageKinds[id] = kind;
        }
        if (cleanLabel && !this.state.bgImageLabels[id]) {
          this.state.bgImageLabels[id] = cleanLabel;
        }
        return id;
      }
    }
    const id = `bg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    this.state.bgImages[id] = dataUrl;
    if (kind === 'location' || kind === 'special') {
      this.state.bgImageKinds[id] = kind;
    }
    if (cleanLabel) {
      this.state.bgImageLabels[id] = cleanLabel;
    }
    activeBgImages = this.state.bgImages;
    activeBgImageLabels = this.state.bgImageLabels;
    return id;
  }

  getBgImageLabel(id) {
    if (!id) return '';
    const stored = this.state.bgImageLabels?.[id];
    if (stored) return stored;
    for (const it of [...(this.state.wants || []), ...(this.state.offers || [])]) {
      if (it?.bgImageId === id) {
        const cand = String(it.note || '').trim();
        if (cand) return cand.slice(0, 28);
      }
    }
    return '';
  }

  setBgImageKind(id, kind) {
    if (!id || (kind !== 'location' && kind !== 'special')) return;
    if (!this.state.bgImageKinds || typeof this.state.bgImageKinds !== 'object') {
      this.state.bgImageKinds = {};
    }
    this.state.bgImageKinds[id] = kind;
    this._save();
  }

  getBgImageKind(id) {
    if (!id) return '';
    const k = this.state.bgImageKinds?.[id];
    if (k === 'location' || k === 'special') return k;
    for (const it of [...(this.state.wants || []), ...(this.state.offers || [])]) {
      if (it?.bgImageId === id && (it.bg === 'location' || it.bg === 'special')) {
        return it.bg;
      }
    }
    return '';
  }

  getBgImage(id) {
    if (!id || !this.state.bgImages) return '';
    return this.state.bgImages[id] || '';
  }

  getBgImagesList() {
    const map = this.state.bgImages || {};
    return Object.entries(map).map(([id, dataUrl]) => ({
      id,
      dataUrl,
      kind: this.getBgImageKind(id),
      label: this.getBgImageLabel(id)
    }));
  }

  _pruneUnusedBgImages() {
    const map = this.state.bgImages;
    if (!map || typeof map !== 'object') return;
    const used = new Set();
    for (const it of [...(this.state.wants || []), ...(this.state.offers || [])]) {
      if (it?.bgImageId) used.add(it.bgImageId);
    }
    for (const id of Object.keys(map)) {
      if (!used.has(id)) {
        delete map[id];
        if (this.state.bgImageKinds) delete this.state.bgImageKinds[id];
        if (this.state.bgImageLabels) delete this.state.bgImageLabels[id];
      }
    }
    activeBgImages = map;
    activeBgImageLabels = this.state.bgImageLabels || {};
  }


  addItem(type, data) {
    this._loadCorruptGuard = false;
    const list = type === 'want' ? this.state.wants : this.state.offers;
    const normalized = {
      dex: Number(data.dex),
      name: data.name,
      form: data.form || 'normal',
      formLabel: String(data.formLabel || '').trim().slice(0, 64),
      ...(data.gender === 'm' || data.gender === 'f' ? { gender: data.gender } : {}),
      shiny: Boolean(data.shiny),
      bg: data.bg === 'location' || data.bg === 'special' ? data.bg : 'none',
      gmax: Boolean(data.gmax),
      move: Boolean(data.move),
      note: String(data.note || '').trim().slice(0, 24),
      ...(data.customImageId ? { customImageId: String(data.customImageId) } : {}),
      ...(data.bgImageId ? { bgImageId: String(data.bgImageId) } : {}),
      ...pickRoFields(data),
      ...(type === 'offer' ? { qty: Math.max(0, Number(data.qty) || 1) } : {})
    };
    const key = makeItemDedupKey(normalized);
    const existing = list.find((x) => makeItemDedupKey(x) === key);

    if (existing) {
      if (type === 'offer') {
        existing.qty = (Number(existing.qty) || 0) + Math.max(0, Number(normalized.qty) || 1);
      }
      this._save();
      return { item: existing, merged: true };
    }

    const item = {
      id: uid(type === 'want' ? 'w' : 'o'),
      ...normalized,
      paused: false
    };
    list.unshift(item);
    this._save();
    return { item, merged: false };
  }

  addItemsBatch(entries, { mode = 'append', replaceTargets = [] } = {}) {
    this._loadCorruptGuard = false;
    if (mode === 'replace') {
      const targetSet = new Set(replaceTargets);
      if (targetSet.has('want')) this.state.wants = [];
      if (targetSet.has('offer')) this.state.offers = [];
    }

    const indexByType = {
      want: new Map(this.state.wants.map((x) => [makeItemDedupKey(x), x])),
      offer: new Map(this.state.offers.map((x) => [makeItemDedupKey(x), x]))
    };

    let added = 0;
    let merged = 0;

    for (const { type, data } of entries) {
      const list = type === 'want' ? this.state.wants : this.state.offers;
      const map = indexByType[type];
      const normalized = {
        dex: Number(data.dex),
        name: data.name,
        form: data.form || 'normal',
        formLabel: String(data.formLabel || '').trim().slice(0, 64),
        ...(data.gender === 'm' || data.gender === 'f' ? { gender: data.gender } : {}),
        shiny: Boolean(data.shiny),
        bg: data.bg === 'location' || data.bg === 'special' ? data.bg : 'none',
        gmax: Boolean(data.gmax),
        move: Boolean(data.move),
        note: String(data.note || '').trim().slice(0, 24),
        ...(data.customImageId ? { customImageId: String(data.customImageId) } : {}),
        ...(data.bgImageId ? { bgImageId: String(data.bgImageId) } : {}),
        ...pickRoFields(data),
        ...(type === 'offer' ? { qty: Math.max(1, Number(data.qty) || 1) } : {})
      };
      const key = makeItemDedupKey(normalized);
      const existing = map.get(key);

      if (existing) {
        if (type === 'offer') {
          existing.qty = (Number(existing.qty) || 0) + normalized.qty;
        }
        merged++;
      } else {
        const item = {
          id: uid(type === 'want' ? 'w' : 'o'),
          ...normalized,
          paused: false
        };
        list.unshift(item);
        map.set(key, item);
        added++;
      }
    }

    if (mode === 'replace') this._pruneUnusedCustomImages();
    this._pruneUnusedBgImages();
    this._save();
    return { added, merged, total: added + merged };
  }

  updateItem(type, id, patch) {
    const list = type === 'want' ? this.state.wants : this.state.offers;
    const item = list.find((x) => x.id === id);
    if (!item) return null;
    item.dex = Number(patch.dex ?? item.dex);
    if (patch.name) item.name = patch.name;
    item.form = patch.form ?? item.form;
    item.formLabel = String(patch.formLabel ?? item.formLabel).trim().slice(0, 64);
    if (patch.gender !== undefined) {
      if (patch.gender === 'm' || patch.gender === 'f') item.gender = patch.gender;
      else delete item.gender;
    }
    item.shiny = Boolean(patch.shiny);
    item.bg = patch.bg === 'location' || patch.bg === 'special' ? patch.bg : 'none';
    item.gmax = Boolean(patch.gmax);
    item.move = Boolean(patch.move);
    item.note = String(patch.note ?? item.note).trim().slice(0, 24);
    if (patch.customImageId !== undefined) {
      if (patch.customImageId) item.customImageId = String(patch.customImageId);
      else delete item.customImageId;
    }
    if (patch.bgImageId !== undefined) {
      if (patch.bgImageId) item.bgImageId = String(patch.bgImageId);
      else delete item.bgImageId;
    }
    if (patch.roCostumeId !== undefined) {
      if (patch.roCostumeId) {
        item.roCostumeId = String(patch.roCostumeId);
        if (patch.roCostumeThumbKey) item.roCostumeThumbKey = String(patch.roCostumeThumbKey);
        if (patch.roCostumeStdKey) item.roCostumeStdKey = String(patch.roCostumeStdKey);
        item.roCostumeVer = Number(patch.roCostumeVer) || 1;
        item.roCostumePendingStd = Boolean(patch.roCostumePendingStd);
      } else {
        delete item.roCostumeId;
        delete item.roCostumeThumbKey;
        delete item.roCostumeStdKey;
        delete item.roCostumeVer;
        delete item.roCostumePendingStd;
      }
    }
    if (patch.roBgId !== undefined) {
      if (patch.roBgId) {
        item.roBgId = String(patch.roBgId);
        if (patch.roBgThumbKey) item.roBgThumbKey = String(patch.roBgThumbKey);
        if (patch.roBgStdKey) item.roBgStdKey = String(patch.roBgStdKey);
        item.roBgVer = Number(patch.roBgVer) || 1;
        item.roBgPendingStd = Boolean(patch.roBgPendingStd);
        if (patch.roBgLabel !== undefined) {
          const cleanBgLbl = String(patch.roBgLabel || '').trim().slice(0, 64);
          if (cleanBgLbl) item.roBgLabel = cleanBgLbl;
          else delete item.roBgLabel;
        }
      } else {
        delete item.roBgId;
        delete item.roBgThumbKey;
        delete item.roBgStdKey;
        delete item.roBgVer;
        delete item.roBgPendingStd;
        delete item.roBgLabel;
      }
    }
    this._pruneUnusedCustomImages();
    this._pruneUnusedBgImages();
    if (type === 'offer' && patch.qty !== undefined) {
      item.qty = Math.max(0, Number(patch.qty) || 0);
    }
    this._save();
    return item;
  }

  deleteItem(type, id) {
    const key = type === 'want' ? 'wants' : 'offers';
    const before = this.state[key].length;
    this.state[key] = this.state[key].filter((x) => x.id !== id);
    if (this.state[key].length !== before) {
      this._pruneUnusedCustomImages();
    this._pruneUnusedBgImages();
      this._save();
      return true;
    }
    return false;
  }

  adjustOfferQty(id, delta) {
    const item = this.state.offers.find((o) => o.id === id);
    if (!item) return;
    item.qty = Math.max(0, (Number(item.qty) || 0) + delta);
    this._save();
  }

  toggleItemPaused(type, id) {
    const list = type === 'want' ? this.state.wants : this.state.offers;
    const item = list.find((x) => x.id === id);
    if (!item) return;
    item.paused = !item.paused;
    this._save();
  }

  // -------------------- Guest Requests & Dynamic Live Matching --------------------
  upsertScannedGuest(decodedReturn) {
    const myHostUid = Number(this.state.meta.hostUid) >>> 0;
    const snapshots = Array.isArray(this.state.meta.qrSnapshots) ? this.state.meta.qrSnapshots : [];
    const latestSnapId = snapshots[0]?.snapId || 0;

    let offerIdList;
    let wantIdList;
    let snapOfferMap = {};
    let snapWantMap = {};
    let restoredFromHistory = false;

    if ((decodedReturn.version || 1) >= 2 || Number(decodedReturn.hostUid) > 0) {
      const incomingUid = Number(decodedReturn.hostUid) >>> 0;
      if (!incomingUid || incomingUid !== myHostUid) {
        return { ok: false, reason: 'host_mismatch' };
      }
      const incomingSnapId = Number(decodedReturn.snapId) & 0xffff;
      const matchedSnap = snapshots.find((s) => s.snapId === incomingSnapId);
      if (!matchedSnap) {
        return { ok: false, reason: 'snapshot_expired' };
      }
      offerIdList = Array.isArray(matchedSnap.offerIds) ? matchedSnap.offerIds : [];
      wantIdList = Array.isArray(matchedSnap.wantIds) ? matchedSnap.wantIds : [];
      snapOfferMap = matchedSnap.offerSnaps || {};
      snapWantMap = matchedSnap.wantSnaps || {};
      restoredFromHistory = Boolean(latestSnapId && incomingSnapId !== latestSnapId);
    } else {
      // Backward compatibility for legacy QR v1 payloads
      const snap = this.state.meta.lastQrSnapshot || {};
      const currentActiveOffers = this.state.offers.filter((o) => !o.paused && (Number(o.qty) || 0) >= 1);
      const currentActiveWants = this.state.wants.filter((w) => !w.paused);
      offerIdList =
        Array.isArray(snap.offerIds) && snap.offerIds.length > 0
          ? snap.offerIds
          : currentActiveOffers.map((o) => o.id);
      wantIdList =
        Array.isArray(snap.wantIds) && snap.wantIds.length > 0
          ? snap.wantIds
          : currentActiveWants.map((w) => w.id);
      snapOfferMap = snap.offerSnaps || {};
      snapWantMap = snap.wantSnaps || {};
    }

    const requestedOfferIds = Array.from(
      new Set((decodedReturn.wantOfferIndices || []).map((idx) => offerIdList[idx]).filter(Boolean))
    );
    const matchedWantIds = Array.from(
      new Set((decodedReturn.haveWantIndices || []).map((idx) => wantIdList[idx]).filter(Boolean))
    );

    const liveOfferMap = new Map(this.state.offers.map((o) => [o.id, o]));
    const liveWantMap = new Map(this.state.wants.map((w) => [w.id, w]));
    const offerSnaps = {};
    for (const id of requestedOfferIds) {
      const snap = snapOfferMap[id] || makeLightItemSnap(liveOfferMap.get(id));
      if (snap) offerSnaps[id] = snap;
    }
    const wantSnaps = {};
    for (const id of matchedWantIds) {
      const snap = snapWantMap[id] || makeLightItemSnap(liveWantMap.get(id));
      if (snap) wantSnaps[id] = snap;
    }

    const record = {
      guestId: String(decodedReturn.guestId || 'A1').trim(),
      nickname: String(decodedReturn.guestNickname || '').trim(),
      lang: decodedReturn.guestLang || 'en',
      source: 'qr',
      scannedAt: new Date().toISOString(),
      requestedOfferIds,
      matchedWantIds,
      offerSnaps,
      wantSnaps,
      customOffers: (decodedReturn.customOffers || []).map((c, idx) => ({
        id: `gc_${decodedReturn.guestId}_${idx}_${c.dex}`,
        dex: Number(c.dex),
        form: c.form || 'normal',
        formLabel: c.formLabel || '',
        ...(c.gender === 'm' || c.gender === 'f' ? { gender: c.gender } : {}),
        shiny: Boolean(c.shiny),
        bg: c.bg || 'none',
        gmax: Boolean(c.gmax),
        move: Boolean(c.move),
        note: c.note || ''
      }))
    };

    const existingIdx = this.state.guests.findIndex((g) => g.guestId === record.guestId);
    if (existingIdx >= 0) {
      this.state.guests[existingIdx] = record;
    } else {
      this.state.guests.unshift(record);
    }
    this._save();
    const evaluated = this.evaluateGuestMatch(record);
    return {
      ok: true,
      guest: record,
      restoredFromHistory,
      unavailableCount: evaluated.stats.unavailableCount
    };
  }

  saveCatalogPendingGuest({
    requestedOfferIds = [],
    matchedWantIds = [],
    partnerLang = null,
    existingGuestId = null
  } = {}) {
    const lang = partnerLang || this.state.prefs.partnerLang || 'en';
    const offerMap = new Map(this.state.offers.map((o) => [o.id, o]));
    const wantMap = new Map(this.state.wants.map((w) => [w.id, w]));

    const offerSnaps = {};
    for (const id of requestedOfferIds) {
      const it = offerMap.get(id);
      if (it) offerSnaps[id] = makeLightItemSnap(it);
    }
    const wantSnaps = {};
    for (const id of matchedWantIds) {
      const it = wantMap.get(id);
      if (it) wantSnaps[id] = makeLightItemSnap(it);
    }

    let targetGuest = existingGuestId
      ? this.state.guests.find((g) => g.guestId === existingGuestId && g.source === 'catalog')
      : null;

    if (targetGuest) {
      targetGuest.lang = lang;
      targetGuest.scannedAt = new Date().toISOString();
      targetGuest.requestedOfferIds = [...requestedOfferIds];
      targetGuest.matchedWantIds = [...matchedWantIds];
      targetGuest.offerSnaps = offerSnaps;
      targetGuest.wantSnaps = wantSnaps;
      const idx = this.state.guests.indexOf(targetGuest);
      if (idx > 0) {
        this.state.guests.splice(idx, 1);
        this.state.guests.unshift(targetGuest);
      }
    } else {
      let maxSeq = 0;
      for (const g of this.state.guests || []) {
        if (g.source === 'catalog') {
          const n = Number(g.inPersonSeq) || 0;
          if (n > maxSeq) maxSeq = n;
        }
      }
      for (const tr of this.state.completedTrades || []) {
        if (tr.source === 'catalog') {
          const n = Number(tr.archivedGuest?.inPersonSeq) || 0;
          if (n > maxSeq) maxSeq = n;
        }
      }
      const nextSeq = maxSeq + 1;
      const guestId = `C${nextSeq}`;
      targetGuest = {
        guestId,
        inPersonSeq: nextSeq,
        nickname: '',
        memo: '',
        lang,
        source: 'catalog',
        scannedAt: new Date().toISOString(),
        requestedOfferIds: [...requestedOfferIds],
        matchedWantIds: [...matchedWantIds],
        offerSnaps,
        wantSnaps,
        customOffers: []
      };
      this.state.guests.unshift(targetGuest);
    }

    this._save();
    return {
      guest: targetGuest,
      entry: this.evaluateGuestMatch(targetGuest)
    };
  }

  updateGuestMemo(guestId, memo) {
    const g = this.state.guests.find((x) => x.guestId === guestId);
    if (!g) return false;
    g.memo = String(memo || '').trim().slice(0, 60);
    this._save();
    return true;
  }

  deleteGuest(guestId) {
    const before = this.state.guests.length;
    this.state.guests = this.state.guests.filter((g) => g.guestId !== guestId);
    if (this.state.guests.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  _findHistoricalSnap(kind, id) {
    const key = kind === 'offer' ? 'offerSnaps' : 'wantSnaps';
    const snaps = Array.isArray(this.state.meta?.qrSnapshots) ? this.state.meta.qrSnapshots : [];
    for (const s of snaps) {
      if (s?.[key]?.[id]) return s[key][id];
    }
    return this.state.meta?.lastQrSnapshot?.[key]?.[id] || null;
  }

  evaluateGuestMatch(guest) {
    const offerMap = new Map(this.state.offers.map((o) => [o.id, o]));
    const wantMap = new Map(this.state.wants.map((w) => [w.id, w]));
    const activeWantDexSet = new Set(
      this.state.wants.filter((w) => !w.paused).map((w) => Number(w.dex))
    );

    const requestedOffers = (guest.requestedOfferIds || [])
      .map((id) => {
        const live = offerMap.get(id);
        if (live) {
          const qty = Number(live.qty) || 0;
          return {
            item: live,
            available: qty >= 1 && !live.paused,
            outOfStock: qty === 0,
            paused: Boolean(live.paused) && qty >= 1,
            deleted: false
          };
        }
        const fallback = guest.offerSnaps?.[id] || this._findHistoricalSnap('offer', id);
        if (fallback) {
          return {
            item: fallback,
            available: false,
            outOfStock: false,
            paused: false,
            deleted: true
          };
        }
        return null;
      })
      .filter(Boolean);

    requestedOffers.sort((a, b) => Number(b.available) - Number(a.available));

    const matchedWants = (guest.matchedWantIds || [])
      .map((id) => {
        const live = wantMap.get(id);
        if (live) {
          return {
            item: live,
            isExactWantMatch: true,
            paused: Boolean(live.paused),
            deleted: false
          };
        }
        const fallback = guest.wantSnaps?.[id] || this._findHistoricalSnap('want', id);
        if (fallback) {
          return {
            item: fallback,
            isExactWantMatch: true,
            paused: false,
            deleted: true
          };
        }
        return null;
      })
      .filter(Boolean);

    const customOffers = (guest.customOffers || []).map((c) => ({
      item: c,
      isSpeciesMatch: activeWantDexSet.has(Number(c.dex))
    }));

    const availHostOfferCount = requestedOffers.filter((x) => x.available).length;
    const outOfStockCount = requestedOffers.filter((x) => x.outOfStock).length;
    const pausedCount = requestedOffers.filter((x) => x.paused).length;
    const deletedCount = requestedOffers.filter((x) => x.deleted).length;
    const unavailableCount = outOfStockCount + pausedCount + deletedCount;
    const activeMatchedWantCount = matchedWants.filter((w) => !w.deleted).length;
    const matchedWantCount = matchedWants.length;
    const customCount = customOffers.length;
    const customSpeciesMatchCount = customOffers.filter((x) => x.isSpeciesMatch).length;

    const mutualCount = Math.min(availHostOfferCount, activeMatchedWantCount);
    const score =
      mutualCount * 100 +
      (availHostOfferCount > 0 ? customSpeciesMatchCount * 35 : 0) +
      (availHostOfferCount > 0 && customCount > 0 ? 20 : 0) +
      availHostOfferCount * 10 +
      activeMatchedWantCount * 8 +
      customCount * 3;

    return {
      guest,
      requestedOffers,
      matchedWants,
      customOffers,
      stats: {
        availHostOfferCount,
        totalRequestedCount: requestedOffers.length,
        outOfStockCount,
        pausedCount,
        deletedCount,
        unavailableCount,
        matchedWantCount,
        customCount,
        customSpeciesMatchCount,
        mutualCount,
        score
      }
    };
  }

  getRankedGuests() {
    return this.state.guests
      .map((g) => this.evaluateGuestMatch(g))
      .sort((a, b) => {
        if (b.stats.score !== a.stats.score) return b.stats.score - a.stats.score;
        return String(b.guest.scannedAt).localeCompare(String(a.guest.scannedAt));
      });
  }

  // -------------------- Completed Trade History, Migration & Undo --------------------
  completeTrade({
    guestId,
    guestNickname = '',
    guestLabel,
    guestLang,
    hostNickname,
    hostOfferId,
    hostOfferSnap,
    guestOfferSnap,
    source = 'qr',
    catalogSnapshot = null
  }) {
    let stockDecremented = false;
    let stockBefore = null;
    let stockAfter = null;

    if (hostOfferId && hostOfferId !== '__other__') {
      const offer = this.state.offers.find((o) => o.id === hostOfferId);
      if (offer && offer.qty > 0) {
        stockBefore = offer.qty;
        offer.qty -= 1;
        stockAfter = offer.qty;
        stockDecremented = true;
      }
    }

    // Automatically migrate active guest from state.guests -> completedTrades
    let archivedGuest = null;
    let migratedFromActive = false;
    let resolvedSource = source || 'qr';
    let resolvedNickname = String(guestNickname || '').trim();

    const activeIdx = this.state.guests.findIndex((g) => g.guestId === guestId);
    if (activeIdx >= 0) {
      const [removed] = this.state.guests.splice(activeIdx, 1);
      archivedGuest = JSON.parse(JSON.stringify(removed));
      migratedFromActive = true;
      resolvedSource = removed.source || resolvedSource || 'qr';
      if (!resolvedNickname && removed.nickname) resolvedNickname = removed.nickname;
    } else if (catalogSnapshot) {
      resolvedSource = 'catalog';
      archivedGuest = {
        guestId: guestId || 'CAT',
        nickname: resolvedNickname,
        lang: guestLang || this.state.prefs.partnerLang || 'en',
        source: 'catalog',
        scannedAt: new Date().toISOString(),
        requestedOfferIds: Array.isArray(catalogSnapshot.requestedOfferIds)
          ? [...catalogSnapshot.requestedOfferIds]
          : [],
        matchedWantIds: Array.isArray(catalogSnapshot.matchedWantIds)
          ? [...catalogSnapshot.matchedWantIds]
          : [],
        customOffers: []
      };
    }

    const record = {
      id: uid('tr'),
      completedAt: new Date().toISOString(),
      source: resolvedSource,
      guestId,
      guestNickname: resolvedNickname,
      guestLabel,
      guestLang: guestLang || this.state.prefs.partnerLang || 'en',
      hostNickname: hostNickname || this.state.profile.nickname || 'Host',
      hostOfferId: hostOfferId || '__other__',
      hostOfferSnap: hostOfferSnap || { isOther: true },
      guestOfferSnap: guestOfferSnap || { isOther: true },
      stockDecremented,
      stockBefore,
      stockAfter,
      migratedFromActive,
      archivedGuest
    };

    this.state.completedTrades.unshift(record);
    this._save();
    return record;
  }

  undoCompletedTrade(tradeId) {
    const idx = this.state.completedTrades.findIndex((tr) => tr.id === tradeId);
    if (idx === -1) return { ok: false, restoredGuest: false };

    const [record] = this.state.completedTrades.splice(idx, 1);
    if (record.stockDecremented && record.hostOfferId !== '__other__') {
      const offer = this.state.offers.find((o) => o.id === record.hostOfferId);
      if (offer) offer.qty += 1;
    }

    // Fully reversible: restore migrated guest back into Active Negotiations
    let restoredGuest = false;
    if (record.migratedFromActive && record.archivedGuest) {
      const alreadyExists = this.state.guests.some(
        (g) => g.guestId === record.archivedGuest.guestId
      );
      if (!alreadyExists) {
        this.state.guests.unshift(JSON.parse(JSON.stringify(record.archivedGuest)));
        restoredGuest = true;
      }
    }

    this._save();
    return { ok: true, restoredGuest };
  }

  // Reopen negotiation with the same partner for a 2nd+ trade
  reopenNegotiationFromTrade(tradeId) {
    const record = this.state.completedTrades.find((tr) => tr.id === tradeId);
    if (!record) return null;

    const partnerLang = record.guestLang || this.state.prefs.partnerLang || 'en';
    const source = record.source || (record.guestId === 'CAT' ? 'catalog' : 'qr');

    // Catalog-origin trades: if multiple candidates remain open Board, otherwise launch Trade Catalog
    if (source === 'catalog') {
      if (record.archivedGuest) {
        const evalEntry = this.evaluateGuestMatch(record.archivedGuest);
        const remainingOffers = evalEntry.requestedOffers.filter((r) => r.available);
        const hasMultipleChoices =
          remainingOffers.length >= 2 ||
          (remainingOffers.length >= 1 && evalEntry.matchedWants.length >= 2);
        if (hasMultipleChoices) {
          return { action: 'board', entry: evalEntry, partnerLang };
        }
      }
      return { action: 'catalog', partnerLang };
    }

    // QR-origin trades: restore guest into Active Negotiations (if migrated) & evaluate with live stock
    let guest = this.state.guests.find((g) => g.guestId === record.guestId);
    if (!guest && record.archivedGuest) {
      guest = JSON.parse(JSON.stringify(record.archivedGuest));
      guest.source = guest.source || 'qr';
      this.state.guests.unshift(guest);
      this._save();
    }
    if (guest) {
      return {
        action: 'board',
        entry: this.evaluateGuestMatch(guest),
        partnerLang: guest.lang || partnerLang
      };
    }

    return { action: 'catalog', partnerLang };
  }

  addTranslationHistory(entry) {
    if (!Array.isArray(this.state.translationHistory)) {
      this.state.translationHistory = [];
    }
    this.state.translationHistory.unshift({
      src: String(entry.src || '').slice(0, 160),
      out: String(entry.out || '').slice(0, 200),
      srcLang: entry.srcLang || 'ja',
      outLang: entry.outLang || 'en',
      at: new Date().toISOString()
    });
    if (this.state.translationHistory.length > 5) {
      this.state.translationHistory = this.state.translationHistory.slice(0, 5);
    }
    this._save();
  }

  exportBackupJson() {
    return JSON.stringify(
      {
        app: 'PokeTradeBoard',
        appVersion: APP_DISPLAY_VERSION,
        buildDate: APP_BUILD_DATE,
        schemaVersion: STATE_SCHEMA_VERSION,
        env: IS_PROTO ? 'proto' : 'prod',
        exportedAt: new Date().toISOString(),
        data: {
          ...this.state,
          prefs: {
            ...this.state.prefs,
            mediaApiKey: '',
            // Sharing identity is device-local: never export it, so a
            // restored backup cannot impersonate another member.
            sharedKvEnabled: false,
            sharedKvId: '',
            sharedKvLegacyOwner: false
          }
        }
      },
      null,
      2
    );
  }

  exportCloudBackupJson({ label = '' } = {}) {
    const stripInlineImages = (val) => {
      if (Array.isArray(val)) return val.map(stripInlineImages);
      if (val && typeof val === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(val)) {
          if (typeof v === 'string' && v.startsWith('data:')) continue;
          out[k] = stripInlineImages(v);
        }
        return out;
      }
      return val;
    };
    const cleanLabel = String(label || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24);
    const cleanData = stripInlineImages({
      ...this.state,
      customImages: {},
      bgImages: {},
      prefs: {
        ...this.state.prefs,
        mediaApiKey: '',
        sharedKvEnabled: false,
        sharedKvId: '',
        sharedKvLegacyOwner: false
      }
    });
    return JSON.stringify({
      app: 'PokeTradeBoard',
      appVersion: APP_DISPLAY_VERSION,
      buildDate: APP_BUILD_DATE,
      schemaVersion: STATE_SCHEMA_VERSION,
      env: IS_PROTO ? 'proto' : 'prod',
      exportedAt: new Date().toISOString(),
      backupLabel: cleanLabel,
      cloudLite: true,
      data: cleanData
    });
  }

  importBackupJson(jsonText, { preserveLocalImages = false, preserveConnection = false, listsOnly = false, mergeLocalImages = false } = {}) {
    const parsed = JSON.parse(jsonText);
    const payload = parsed?.app === 'PokeTradeBoard' && parsed?.data ? parsed.data : parsed;
    if (!payload || !Array.isArray(payload.wants) || !Array.isArray(payload.offers)) {
      throw new Error('Invalid backup structure');
    }
    sanitizeItemImages(payload.wants);
    sanitizeItemImages(payload.offers);
    this._loadCorruptGuard = false;
    if (listsOnly) {
      this.state.wants = Array.isArray(payload.wants) ? payload.wants : [];
      this.state.offers = Array.isArray(payload.offers) ? payload.offers : [];
      if (payload.bgImageKinds && typeof payload.bgImageKinds === 'object') {
        const incKinds = Object.fromEntries(
          Object.entries(payload.bgImageKinds).filter(([k, v]) => isValidImageId(k) && (v === 'location' || v === 'special'))
        );
        this.state.bgImageKinds = { ...incKinds, ...(this.state.bgImageKinds || {}) };
      }
      if (payload.bgImageLabels && typeof payload.bgImageLabels === 'object') {
        this.state.bgImageLabels = { ...sanitizeImageLabelsMap(payload.bgImageLabels), ...(this.state.bgImageLabels || {}) };
      }
      if (payload.customImageLabels && typeof payload.customImageLabels === 'object') {
        this.state.customImageLabels = { ...sanitizeImageLabelsMap(payload.customImageLabels), ...(this.state.customImageLabels || {}) };
      }
      this._save();
      return;
    }
    const base = createEmptyState();
    const keepHostUid =
      (Number(payload.meta?.hostUid) >>> 0) ||
      (Number(this.state?.meta?.hostUid) >>> 0) ||
      base.meta.hostUid;
    const qrSnapshots = pruneQrSnapshots(payload.meta?.qrSnapshots);
    this.state = {
      ...base,
      ...payload,
      customImages: (() => {
        const inc = sanitizeCustomImagesMap(payload.customImages);
        // mergeLocalImages (file import while logged in): keep this
        // device's images so the import cannot trigger R2 deletion
        // propagation for images the file does not contain.
        if (mergeLocalImages) return { ...sanitizeCustomImagesMap(this.state?.customImages), ...inc };
        return preserveLocalImages && Object.keys(inc).length === 0
          ? sanitizeCustomImagesMap(this.state?.customImages)
          : inc;
      })(),
      bgImages: (() => {
        const inc = sanitizeCustomImagesMap(payload.bgImages);
        if (mergeLocalImages) return { ...sanitizeCustomImagesMap(this.state?.bgImages), ...inc };
        return preserveLocalImages && Object.keys(inc).length === 0
          ? sanitizeCustomImagesMap(this.state?.bgImages)
          : inc;
      })(),
      bgImageKinds: payload.bgImageKinds && typeof payload.bgImageKinds === 'object' ? Object.fromEntries(Object.entries(payload.bgImageKinds).filter(([k, v]) => isValidImageId(k) && (v === 'location' || v === 'special'))) : {},
      bgImageLabels: mergeLocalImages
        ? { ...sanitizeImageLabelsMap(this.state?.bgImageLabels), ...sanitizeImageLabelsMap(payload.bgImageLabels) }
        : sanitizeImageLabelsMap(payload.bgImageLabels),
      customImageLabels: mergeLocalImages
        ? { ...sanitizeImageLabelsMap(this.state?.customImageLabels), ...sanitizeImageLabelsMap(payload.customImageLabels) }
        : sanitizeImageLabelsMap(payload.customImageLabels),
      prefs: (() => {
        const sysLang = detectSystemLang();
        const merged = {
          ...base.prefs,
          ...(payload.prefs || {}),
          mediaWorkerUrl: preserveConnection
            ? String(this.state?.prefs?.mediaWorkerUrl || '')
            : ((payload.prefs && payload.prefs.mediaWorkerUrl) ? String(payload.prefs.mediaWorkerUrl) : String(this.state?.prefs?.mediaWorkerUrl || '')),
          mediaApiKey: preserveConnection
            ? String(this.state?.prefs?.mediaApiKey || '')
            : ((payload.prefs && payload.prefs.mediaApiKey) ? String(payload.prefs.mediaApiKey) : String(this.state?.prefs?.mediaApiKey || '')),
          ...(preserveConnection ? {
            cloudSyncEnabled: Boolean(this.state?.prefs?.cloudSyncEnabled),
            useCloudBoardQr: Boolean(this.state?.prefs?.useCloudBoardQr)
          } : {})
        };
        const rawHost = payload.prefs?.hostLang;
        const validHost = SUPPORTED_LANG_SET.has(rawHost) ? rawHost : '';
        const rawMode = payload.prefs?.hostLangMode;
        if (rawMode === 'system' || rawMode === 'manual') {
          merged.hostLangMode = rawMode;
        } else if (validHost && validHost !== sysLang) {
          merged.hostLangMode = 'manual';
        } else {
          merged.hostLangMode = 'system';
        }
        if (merged.hostLangMode === 'system' || !validHost) {
          merged.hostLang = sysLang;
          if (!validHost) merged.hostLangMode = 'system';
        } else {
          merged.hostLang = validHost;
        }
        if (!SUPPORTED_LANG_SET.has(merged.partnerLang)) {
          merged.partnerLang = sysLang === 'en' ? 'ja' : 'en';
        }
        merged.approachQrTtlSeconds = sanitizeApproachQrTtl(merged.approachQrTtlSeconds);
        // Sharing identity belongs to this device, not to the backup:
        // always keep the current device's settings on restore.
        merged.sharedKvEnabled = Boolean(this.state?.prefs?.sharedKvEnabled);
        merged.sharedKvName = String(this.state?.prefs?.sharedKvName || '');
        merged.sharedKvId = String(this.state?.prefs?.sharedKvId || '');
        merged.sharedKvLegacyOwner = Boolean(this.state?.prefs?.sharedKvLegacyOwner);
        sanitizeSharedKvPrefs(merged);
        disableLegacyPersonalKvPrefs(merged);
        sanitizeSortDirPrefs(merged);
        sanitizePokemonImagePrefs(merged);
        return merged;
      })(),
      profile: { ...base.profile, ...(payload.profile || {}) },
      meta: {
        ...base.meta,
        ...(payload.meta || {}),
        hostUid: keepHostUid,
        qrSnapshots,
        nextSnapId: Math.max(1, Number(payload.meta?.nextSnapId) || (qrSnapshots.length + 1)),
        lastQrSnapshot: {
          ...base.meta.lastQrSnapshot,
          ...(payload.meta?.lastQrSnapshot || {})
        }
      }
    };
    this._save();
  }

  clearLists(target = 'both') {
    this._loadCorruptGuard = false;
    const wantCleared = target === 'want' || target === 'both' ? this.state.wants.length : 0;
    const offerCleared = target === 'offer' || target === 'both' ? this.state.offers.length : 0;
    if (target === 'want' || target === 'both') this.state.wants = [];
    if (target === 'offer' || target === 'both') this.state.offers = [];
    if (wantCleared > 0 || offerCleared > 0) {
      this._pruneUnusedCustomImages();
    this._pruneUnusedBgImages();
      this._save();
    }
    return { wantCleared, offerCleared, total: wantCleared + offerCleared };
  }

  resetToSampleData() {
    this._loadCorruptGuard = false;
    this.state = createSampleData(this.state);
    this._save();
  }
}
