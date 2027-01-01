// ==========================================================================
// PokéTrade Board — Server login & board sync (proto)
// Google login (Identity Services) + session cookie on the server Worker.
// Board (want/offer lists + profile) syncs with optimistic locking (rev).
// Not logged in: the app behaves exactly as before (local storage only).
// Registered images (custom/bg dataUrls) are NOT synced yet.
// ==========================================================================

import { t } from './i18n.js';
import { IS_PROTO, STATE_SCHEMA_VERSION } from './store.js';

export const SERVER_BASE_URL = 'https://sessions.poketrade-server-proto.workers.dev';
export const GOOGLE_CLIENT_ID = '23539175785-bdu7i0oufg2d235iv32tr511nlnr16e7.apps.googleusercontent.com';

const MARKER_KEY = IS_PROTO ? 'poketrade_proto_server_sync_v1' : 'poketrade_server_sync_v1';
const LOGGED_OUT_KEY = IS_PROTO ? 'poketrade_proto_server_logged_out_v1' : 'poketrade_server_logged_out_v1';
const MAX_BOARD_BYTES = 512 * 1024;
const MAX_READ_IMAGES = 3;
const MAX_READ_BASE64_BYTES = 10 * 1024 * 1024;
const SAVE_DEBOUNCE_MS = 2000;

// ---------------------------------------------------------------------------
// Board payload (pure helpers, exported for tests)
// ---------------------------------------------------------------------------

function stripInlineImages(val) {
  if (Array.isArray(val)) return val.map(stripInlineImages);
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (typeof v === 'string' && v.startsWith('data:image/')) continue;
      out[k] = stripInlineImages(v);
    }
    return out;
  }
  return val;
}

// Restorable board snapshot: lists + profile + image labels/kinds.
// Device-local settings (language, theme, connection info, secrets) and
// image dataUrls stay on the device.
export function buildBoardPayload(state) {
  const st = state || {};
  return stripInlineImages({
    kind: 'poketrade-board',
    schemaVersion: STATE_SCHEMA_VERSION,
    wants: Array.isArray(st.wants) ? st.wants : [],
    offers: Array.isArray(st.offers) ? st.offers : [],
    profile: {
      nickname: String(st.profile?.nickname || ''),
      trainerName: String(st.profile?.trainerName || ''),
      friendCode: String(st.profile?.friendCode || '')
    },
    bgImageKinds: st.bgImageKinds && typeof st.bgImageKinds === 'object' ? st.bgImageKinds : {},
    bgImageLabels: st.bgImageLabels && typeof st.bgImageLabels === 'object' ? st.bgImageLabels : {},
    customImageLabels: st.customImageLabels && typeof st.customImageLabels === 'object' ? st.customImageLabels : {}
  });
}

export function boardPayloadCounts(payload) {
  return {
    want: Array.isArray(payload?.wants) ? payload.wants.length : 0,
    offer: Array.isArray(payload?.offers) ? payload.offers.length : 0
  };
}

export function stableStringify(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val) ?? 'null';
  if (Array.isArray(val)) return `[${val.map(stableStringify).join(',')}]`;
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(val[k])}`).join(',')}}`;
}

// Compact fingerprint of a payload (two independent 32-bit hashes + length),
// stored locally to tell "this device changed since last sync" apart from
// "another device changed it".
export function payloadFingerprint(payload) {
  const s = stableStringify(payload);
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    fnv = Math.imul(fnv ^ c, 0x01000193) >>> 0;
    djb = (Math.imul(djb, 33) ^ c) >>> 0;
  }
  return `${s.length}:${fnv.toString(16)}:${djb.toString(16)}`;
}

// Decide what to do after login / on boot, given the server board.
// marker: { rev, hash } of the last state this device synced with this
// account, or null when this device has never synced with this account.
// Returns one of: 'upload' (send this device), 'apply' (show server data),
// 'choice' (ask the user; never merge automatically), 'none' (in sync).
export function decideBoardSync({ serverPayload, serverRev, localPayload, marker }) {
  if (!serverPayload) return 'upload';
  if (stableStringify(serverPayload) === stableStringify(localPayload)) return 'none';
  if (!marker || !Number.isInteger(marker.rev)) return 'choice';
  const localHash = payloadFingerprint(localPayload);
  const localChanged = localHash !== marker.hash;
  if (serverRev === marker.rev) {
    // Server has not moved since our last sync.
    return localChanged ? 'upload' : 'none';
  }
  if (serverRev > marker.rev) {
    // Another device saved. Only take it silently when this device has
    // no unsynced changes of its own.
    return localChanged ? 'choice' : 'apply';
  }
  // Server rev went backwards (e.g. server data was reset): this device
  // holds the newest known copy, so send it.
  return 'upload';
}

// Extract the CSV rows from a server reading result. The result text also
// contains a scan log and uncertainty notes; only the CSV goes to the
// existing paste-preview path.
export function extractCsvText(text) {
  const src = String(text || '');
  const blocks = [...src.matchAll(/```(?:csv)?\n([\s\S]*?)```/g)];
  for (let i = blocks.length - 1; i >= 0; i--) {
    const lines = blocks[i][1].split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length && lines.every((l) => /^(WANT|OFFER),/.test(l))) return lines.join('\n');
  }
  const rows = src.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^(WANT|OFFER),/.test(l));
  return rows.length ? rows.join('\n') : '';
}

// ---------------------------------------------------------------------------
// Runtime state
// ---------------------------------------------------------------------------

const S = {
  store: null,
  showToast: () => {},
  onBoardApplied: () => {},
  syncModalLock: () => {},
  getLang: () => 'ja',
  initialized: false,
  checking: false,
  loggedIn: false,
  userId: null,
  remaining: null,
  limit: null,
  rev: null,
  marker: null,
  pendingChoice: null, // { serverPayload, serverRev, kind: 'first' | 'conflict' }
  saving: false,
  dirty: false,
  applying: false,
  saveTimer: null,
  loginStatusKey: null, // overrides the default login status line
  syncStatusKey: null,
  readFiles: [],
  reading: false,
  readStatusKey: null,
  readStatusVars: {},
  gisReady: false,
  gisLang: null
};

const $ = (sel) => document.querySelector(sel);

function loadMarker() {
  try {
    const raw = window.localStorage.getItem(MARKER_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed.userId === 'string' && Number.isInteger(parsed.rev)) return parsed;
  } catch {}
  return null;
}

function saveMarker() {
  try {
    if (S.marker) window.localStorage.setItem(MARKER_KEY, JSON.stringify(S.marker));
  } catch {}
}

function markerForCurrentUser() {
  return S.marker && S.userId && S.marker.userId === S.userId ? S.marker : null;
}

function setMarker(rev, payloadForHash = null) {
  S.rev = rev;
  S.marker = {
    userId: S.userId,
    rev,
    // Hash what the server actually holds, not the current local state:
    // edits made while a save was in flight must stay "unsaved".
    hash: payloadFingerprint(payloadForHash || buildBoardPayload(S.store.getState()))
  };
  saveMarker();
}

async function api(path, { method = 'GET', body = null } = {}) {
  const res = await fetch(`${SERVER_BASE_URL}${path}`, {
    method,
    credentials: 'include',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch {}
  return { status: res.status, ok: res.ok, data };
}

// ---------------------------------------------------------------------------
// Rendering (settings card + list-image read box + choice modal labels)
// ---------------------------------------------------------------------------

export function renderServerSyncUi(lang) {
  const L = lang || S.getLang();
  const statusEl = $('#server-login-status');
  if (statusEl) {
    if (S.checking) statusEl.textContent = t('serverLoginChecking', L);
    else if (S.loginStatusKey) statusEl.textContent = t(S.loginStatusKey, L);
    else if (S.loggedIn) {
      statusEl.textContent = t('serverLoginIn', L, {
        remaining: S.remaining ?? '-',
        limit: S.limit ?? '-'
      });
    } else statusEl.textContent = t('serverLoginOut', L);
  }
  const syncEl = $('#server-sync-status');
  if (syncEl) {
    syncEl.textContent = S.loggedIn && S.syncStatusKey ? t(S.syncStatusKey, L) : '';
    syncEl.hidden = !syncEl.textContent;
  }
  const googleWrap = $('#server-google-btn-wrap');
  if (googleWrap) googleWrap.hidden = S.loggedIn;
  const logoutBtn = $('#btn-server-logout');
  if (logoutBtn) {
    logoutBtn.hidden = !S.loggedIn;
    logoutBtn.textContent = t('serverLogoutBtn', L);
  }
  const reviewBtn = $('#btn-server-choice-review');
  if (reviewBtn) {
    reviewBtn.hidden = !(S.loggedIn && S.pendingChoice);
    reviewBtn.textContent = t('serverChoiceReviewBtn', L);
  }
  if (S.gisReady && !S.loggedIn && S.gisLang !== L) renderGoogleButton(L);

  // List-image reading box
  const pickBtn = $('#btn-server-read-pick');
  if (pickBtn) {
    pickBtn.textContent = t('serverReadPickBtn', L);
    pickBtn.disabled = !S.loggedIn || S.reading;
  }
  const readBtn = $('#btn-server-read');
  if (readBtn) {
    readBtn.textContent = t('serverReadBtn', L, { remaining: S.remaining ?? '-' });
    readBtn.disabled = !S.loggedIn || S.reading || !S.readFiles.length || S.remaining === 0;
  }
  const readStatus = $('#server-read-status');
  if (readStatus) {
    if (S.readStatusKey) readStatus.textContent = t(S.readStatusKey, L, S.readStatusVars);
    else if (!S.loggedIn) readStatus.textContent = t('serverReadNeedLogin', L);
    else if (S.readFiles.length) readStatus.textContent = t('serverReadSelected', L, { n: S.readFiles.length });
    else readStatus.textContent = '';
  }
  const hintEl = $('#server-read-hint');
  if (hintEl) hintEl.textContent = t('serverReadHint', L);
}

function renderGoogleButton(lang) {
  const wrap = $('#server-google-btn');
  if (!wrap || !window.google?.accounts?.id) return;
  wrap.innerHTML = '';
  try {
    window.google.accounts.id.renderButton(wrap, {
      type: 'standard',
      theme: 'outline',
      size: 'large',
      text: 'signin_with',
      shape: 'pill',
      locale: lang,
      width: 300
    });
    S.gisLang = lang;
  } catch {
    S.loginStatusKey = 'serverLoginFailed';
  }
}

function loadGoogleIdentity() {
  return new Promise((resolve) => {
    if (window.google?.accounts?.id) return resolve(true);
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = () => resolve(Boolean(window.google?.accounts?.id));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

// ---------------------------------------------------------------------------
// Board sync
// ---------------------------------------------------------------------------

function applyServerPayload(payload, rev) {
  if (!payload || !Array.isArray(payload.wants) || !Array.isArray(payload.offers)) return false;
  const state = S.store.getState();
  S.applying = true;
  try {
    state.wants = payload.wants;
    state.offers = payload.offers;
    state.profile = {
      nickname: String(payload.profile?.nickname || ''),
      trainerName: String(payload.profile?.trainerName || ''),
      friendCode: String(payload.profile?.friendCode || '')
    };
    // Keep this device's image labels; server labels win on the same id so
    // items arriving from another device keep their names.
    state.bgImageKinds = { ...(state.bgImageKinds || {}), ...(payload.bgImageKinds || {}) };
    state.bgImageLabels = { ...(state.bgImageLabels || {}), ...(payload.bgImageLabels || {}) };
    state.customImageLabels = { ...(state.customImageLabels || {}), ...(payload.customImageLabels || {}) };
    S.store._save();
  } finally {
    S.applying = false;
  }
  S.pendingChoice = null;
  S.dirty = false;
  setMarker(rev);
  S.syncStatusKey = 'serverSyncSaved';
  S.onBoardApplied();
  renderServerSyncUi();
  return true;
}

function openChoiceModal() {
  const pending = S.pendingChoice;
  const modal = $('#modal-server-choice');
  if (!pending || !modal) return;
  const lang = S.getLang();
  const server = boardPayloadCounts(pending.serverPayload);
  const local = boardPayloadCounts(buildBoardPayload(S.store.getState()));
  $('#server-choice-title').textContent = t(
    pending.kind === 'conflict' ? 'serverConflictTitle' : 'serverChoiceTitle', lang
  );
  $('#server-choice-body').textContent = t('serverChoiceBody', lang, {
    sw: server.want, so: server.offer, lw: local.want, lo: local.offer
  });
  $('#btn-server-choice-server').textContent = t('serverChoiceUseServer', lang);
  $('#btn-server-choice-device').textContent = t('serverChoiceUseDevice', lang);
  $('#btn-server-choice-later').textContent = t('serverChoiceLater', lang);
  modal.hidden = false;
  S.syncModalLock();
}

function closeChoiceModal() {
  const modal = $('#modal-server-choice');
  if (modal) modal.hidden = true;
  S.syncModalLock();
  renderServerSyncUi();
}

async function putBoard(rev) {
  if (!S.loggedIn || S.saving) {
    if (S.loggedIn) S.dirty = true;
    return;
  }
  const payload = buildBoardPayload(S.store.getState());
  if (new TextEncoder().encode(JSON.stringify(payload)).length > MAX_BOARD_BYTES) {
    S.syncStatusKey = 'serverSyncTooLarge';
    S.dirty = true;
    renderServerSyncUi();
    return;
  }
  S.saving = true;
  S.dirty = false;
  S.syncStatusKey = 'serverSyncSaving';
  renderServerSyncUi();
  try {
    const { status, data } = await api('/api/board', {
      method: 'PUT',
      body: { rev, payload }
    });
    if (status === 200 && Number.isInteger(data?.rev)) {
      setMarker(data.rev, payload);
      S.syncStatusKey = 'serverSyncSaved';
    } else if (status === 409) {
      S.pendingChoice = {
        serverPayload: data?.payload || null,
        serverRev: Number.isInteger(data?.rev) ? data.rev : rev,
        kind: 'conflict'
      };
      S.syncStatusKey = 'serverSyncConflict';
      renderServerSyncUi();
      openChoiceModal();
      return;
    } else if (status === 401) {
      handleSessionExpired();
      return;
    } else if (status === 413) {
      S.syncStatusKey = 'serverSyncTooLarge';
      S.dirty = true;
    } else {
      S.syncStatusKey = 'serverSyncFailed';
      S.dirty = true;
    }
  } catch {
    S.syncStatusKey = 'serverSyncFailed';
    S.dirty = true;
  } finally {
    S.saving = false;
    renderServerSyncUi();
  }
  // Changes that landed while saving go out in a follow-up save.
  if (S.dirty && S.loggedIn && !S.pendingChoice && S.syncStatusKey === 'serverSyncSaved') {
    scheduleSave(0);
  }
}

function scheduleSave(delay = SAVE_DEBOUNCE_MS) {
  if (!S.loggedIn || S.applying) return;
  if (S.pendingChoice) {
    S.syncStatusKey = 'serverSyncConflict';
    renderServerSyncUi();
    return;
  }
  if (S.rev === null) return;
  const marker = markerForCurrentUser();
  const hash = payloadFingerprint(buildBoardPayload(S.store.getState()));
  if (marker && marker.rev === S.rev && marker.hash === hash) return;
  S.dirty = true;
  S.syncStatusKey = 'serverSyncUnsaved';
  renderServerSyncUi();
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(() => putBoard(S.rev), delay);
}

async function reconcileBoard() {
  let res;
  try {
    res = await api('/api/board');
  } catch {
    S.syncStatusKey = 'serverSyncFailed';
    renderServerSyncUi();
    return;
  }
  if (res.status === 401) {
    handleSessionExpired();
    return;
  }
  if (!res.ok) {
    S.syncStatusKey = 'serverSyncFailed';
    renderServerSyncUi();
    return;
  }
  const serverPayload = res.data?.payload || null;
  const serverRev = Number.isInteger(res.data?.rev) ? res.data.rev : 0;
  const localPayload = buildBoardPayload(S.store.getState());
  const action = decideBoardSync({
    serverPayload,
    serverRev,
    localPayload,
    marker: markerForCurrentUser()
  });
  if (action === 'upload') {
    S.rev = serverRev;
    await putBoard(serverRev);
  } else if (action === 'apply') {
    if (applyServerPayload(serverPayload, serverRev)) {
      S.showToast(t('serverBoardApplied', S.getLang()));
    }
  } else if (action === 'choice') {
    S.rev = serverRev;
    S.pendingChoice = { serverPayload, serverRev, kind: 'first' };
    S.syncStatusKey = 'serverSyncConflict';
    renderServerSyncUi();
    openChoiceModal();
  } else {
    setMarker(serverRev);
    S.syncStatusKey = 'serverSyncSaved';
    renderServerSyncUi();
  }
}

function handleSessionExpired() {
  S.loggedIn = false;
  S.userId = null;
  S.rev = null;
  S.pendingChoice = null;
  S.loginStatusKey = 'serverLoginFailed';
  S.syncStatusKey = null;
  renderServerSyncUi();
}

async function refreshMe() {
  const { status, data } = await api('/api/me');
  if (status === 200 && data?.userId) {
    S.loggedIn = true;
    S.userId = data.userId;
    S.remaining = Number.isInteger(data.read?.remaining) ? data.read.remaining : null;
    S.limit = Number.isInteger(data.read?.limit) ? data.read.limit : null;
    S.loginStatusKey = null;
    return true;
  }
  if (status === 401) {
    S.loggedIn = false;
    S.userId = null;
    return false;
  }
  throw new Error(`me ${status}`);
}

async function handleGoogleCredential(response) {
  const credential = response?.credential;
  if (!credential) {
    S.loginStatusKey = 'serverLoginFailed';
    renderServerSyncUi();
    return;
  }
  S.checking = true;
  S.loginStatusKey = null;
  renderServerSyncUi();
  try {
    const { status } = await api('/auth/google', { method: 'POST', body: { credential } });
    if (status !== 200) throw new Error(`auth ${status}`);
    try { window.localStorage.removeItem(LOGGED_OUT_KEY); } catch {}
    const ok = await refreshMe();
    if (!ok) throw new Error('me after auth');
    S.checking = false;
    renderServerSyncUi();
    await reconcileBoard();
  } catch {
    S.checking = false;
    S.loggedIn = false;
    S.loginStatusKey = 'serverLoginFailed';
    renderServerSyncUi();
  }
}

function handleLogout() {
  // The server has no logout endpoint yet, so the session cookie stays.
  // Remember the logout on this device and skip the automatic login check
  // until the user logs in again with the Google button.
  try { window.localStorage.setItem(LOGGED_OUT_KEY, '1'); } catch {}
  try { window.google?.accounts?.id?.disableAutoSelect(); } catch {}
  clearTimeout(S.saveTimer);
  S.loggedIn = false;
  S.userId = null;
  S.rev = null;
  S.remaining = null;
  S.limit = null;
  S.pendingChoice = null;
  S.dirty = false;
  S.loginStatusKey = null;
  S.syncStatusKey = null;
  S.readStatusKey = null;
  closeChoiceModal();
  renderServerSyncUi();
}

// ---------------------------------------------------------------------------
// Server image reading
// ---------------------------------------------------------------------------

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// Re-encode through canvas (for formats the server does not accept, e.g.
// HEIC, or when the originals are too large to send).
async function fileToJpegDataUrl(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    const maxSide = 2048;
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.88);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function parseDataUrl(dataUrl) {
  const m = String(dataUrl).match(/^data:(image\/[a-z+]+);base64,(.+)$/);
  return m ? { mediaType: m[1], data: m[2] } : null;
}

async function filesToReadImages(files) {
  const allowed = /^image\/(jpeg|png|webp|gif)$/;
  let images = [];
  for (const file of files) {
    images.push(parseDataUrl(await fileToDataUrl(file)));
  }
  const total = images.reduce((sum, im) => sum + (im ? im.data.length : 0), 0);
  const needsConvert = images.some((im) => !im || !allowed.test(im.mediaType))
    || total > MAX_READ_BASE64_BYTES;
  if (needsConvert) {
    images = [];
    for (const file of files) {
      images.push(parseDataUrl(await fileToJpegDataUrl(file)));
    }
  }
  if (images.some((im) => !im)) throw new Error('bad image');
  if (images.reduce((sum, im) => sum + im.data.length, 0) > MAX_READ_BASE64_BYTES) {
    throw new Error('images too large');
  }
  return images;
}

async function handleServerRead() {
  if (!S.loggedIn || S.reading || !S.readFiles.length) return;
  S.reading = true;
  S.readStatusKey = 'serverReadReading';
  S.readStatusVars = {};
  renderServerSyncUi();
  try {
    const images = await filesToReadImages(S.readFiles);
    const { status, data } = await api('/api/read', { method: 'POST', body: { images } });
    if (status === 200 && data?.ok) {
      if (Number.isInteger(data.limit) && Number.isInteger(data.used)) {
        S.limit = data.limit;
        S.remaining = Math.max(0, data.limit - data.used);
      }
      const csv = extractCsvText(data.text);
      const textarea = $('#input-bulk-csv');
      if (textarea) {
        textarea.value = csv || String(data.text || '');
        // Same path as pasting the AI answer: preview renders from input.
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        setTimeout(() => {
          $('#bulk-csv-preview')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 900);
      }
      S.readStatusKey = csv ? 'serverReadDone' : 'serverReadNoCsv';
      S.readStatusVars = { n: Number.isInteger(data.uncertainCount) ? data.uncertainCount : 0 };
    } else if (status === 429) {
      S.remaining = 0;
      if (Number.isInteger(data?.limit)) S.limit = data.limit;
      S.readStatusKey = 'serverReadLimit';
      S.readStatusVars = {};
    } else if (status === 401) {
      handleSessionExpired();
      S.readStatusKey = 'serverReadNeedLogin';
      S.readStatusVars = {};
    } else {
      S.readStatusKey = 'serverReadFailed';
      S.readStatusVars = {};
    }
  } catch {
    S.readStatusKey = 'serverReadFailed';
    S.readStatusVars = {};
  } finally {
    S.reading = false;
    renderServerSyncUi();
  }
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

export async function initServerSync({ store, showToast, onBoardApplied, syncModalLock, getLang }) {
  if (S.initialized) return;
  S.initialized = true;
  S.store = store;
  if (typeof showToast === 'function') S.showToast = showToast;
  if (typeof onBoardApplied === 'function') S.onBoardApplied = onBoardApplied;
  if (typeof syncModalLock === 'function') S.syncModalLock = syncModalLock;
  if (typeof getLang === 'function') S.getLang = getLang;
  S.marker = loadMarker();

  // Any store save may be a board change; scheduleSave compares the payload
  // fingerprint, so settings-only saves do not hit the server.
  const originalSave = store._save.bind(store);
  store._save = (...args) => {
    const result = originalSave(...args);
    scheduleSave();
    return result;
  };

  $('#btn-server-logout')?.addEventListener('click', handleLogout);
  $('#btn-server-choice-review')?.addEventListener('click', openChoiceModal);
  $('#btn-server-choice-server')?.addEventListener('click', () => {
    const pending = S.pendingChoice;
    closeChoiceModal();
    if (pending && applyServerPayload(pending.serverPayload, pending.serverRev)) {
      S.showToast(t('serverBoardApplied', S.getLang()));
    }
  });
  $('#btn-server-choice-device')?.addEventListener('click', async () => {
    const pending = S.pendingChoice;
    S.pendingChoice = null;
    closeChoiceModal();
    if (pending) await putBoard(pending.serverRev);
  });
  $('#btn-server-choice-later')?.addEventListener('click', closeChoiceModal);

  const fileInput = $('#input-server-read-images');
  $('#btn-server-read-pick')?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', () => {
    const files = Array.from(fileInput.files || []);
    if (files.length > MAX_READ_IMAGES) {
      S.readFiles = [];
      S.readStatusKey = 'serverReadTooMany';
      S.readStatusVars = {};
    } else {
      S.readFiles = files;
      S.readStatusKey = null;
      S.readStatusVars = {};
    }
    renderServerSyncUi();
  });
  $('#btn-server-read')?.addEventListener('click', handleServerRead);

  window.addEventListener('online', () => {
    if (S.loggedIn && S.dirty && !S.pendingChoice) scheduleSave(0);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && S.loggedIn && S.dirty && !S.pendingChoice && !S.saving) {
      clearTimeout(S.saveTimer);
      putBoard(S.rev);
    }
  });

  renderServerSyncUi();

  // Google button (loaded lazily; failure leaves the origin hint visible).
  loadGoogleIdentity().then((ok) => {
    if (!ok) {
      if (!S.loggedIn) S.loginStatusKey = 'serverLoginFailed';
      renderServerSyncUi();
      return;
    }
    try {
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: handleGoogleCredential,
        auto_select: false
      });
      S.gisReady = true;
      S.gisLang = null;
      renderServerSyncUi();
    } catch {
      if (!S.loggedIn) S.loginStatusKey = 'serverLoginFailed';
      renderServerSyncUi();
    }
  });

  // Restore an existing session, unless the user logged out on this device.
  let loggedOutLocally = false;
  try { loggedOutLocally = Boolean(window.localStorage.getItem(LOGGED_OUT_KEY)); } catch {}
  if (loggedOutLocally) {
    renderServerSyncUi();
    return;
  }
  S.checking = true;
  renderServerSyncUi();
  try {
    const ok = await refreshMe();
    S.checking = false;
    renderServerSyncUi();
    if (ok) await reconcileBoard();
  } catch {
    S.checking = false;
    S.loggedIn = false;
    S.loginStatusKey = 'serverLoginCheckFailed';
    renderServerSyncUi();
  }
}
