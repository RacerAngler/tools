// ==========================================================================
// PokéTrade Board — Server login & board sync (proto)
// Google login (Identity Services) + session cookie on the server Worker.
// Board (want/offer lists + profile) syncs with optimistic locking (rev).
// Not logged in: the app behaves exactly as before (local storage only).
// Registered images (custom/bg dataUrls) sync to R2 via /api/images
// (union sync with deletion propagation; see syncImages).
// ==========================================================================

import { t } from './i18n.js';
import { IS_PROTO, STATE_SCHEMA_VERSION, isValidImageDataUrl, isValidImageId, sanitizeItemImages } from './store.js';

export const SERVER_BASE_URL = 'https://sessions.poketrade-server.workers.dev';
export const GOOGLE_CLIENT_ID = '23539175785-bdu7i0oufg2d235iv32tr511nlnr16e7.apps.googleusercontent.com';

const MARKER_KEY = IS_PROTO ? 'poketrade_proto_server_sync_v1' : 'poketrade_server_sync_v1';
const LOGGED_OUT_KEY = IS_PROTO ? 'poketrade_proto_server_logged_out_v1' : 'poketrade_server_logged_out_v1';
const TOKEN_KEY = IS_PROTO ? 'poketrade_proto_server_token_v1' : 'poketrade_server_token_v1';
const IMAGE_SYNC_KEY = IS_PROTO ? 'poketrade_proto_server_images_v1' : 'poketrade_server_images_v1';
const LAST_AUTH_KEY = IS_PROTO ? 'poketrade_proto_last_auth_v1' : 'poketrade_last_auth_v1';
// Device-memory token: issued by the server on every successful login
// (Google / LINE / link) and sent back on the next login so the server
// can offer to link this login method to the account previously used
// on this device (or switch to the account this credential belongs
// to). Kept alongside the last-auth marker and, like it, NOT cleared
// on logout — that is the whole point. Assumes the device is not
// shared between people.
const DEVICE_TOKEN_KEY = IS_PROTO ? 'poketrade_proto_device_token_v1' : 'poketrade_device_token_v1';
const LINE_WAIT_KEY = IS_PROTO ? 'poketrade_proto_line_wait_v1' : 'poketrade_line_wait_v1';
const LINE_STARTED_KEY = 'poketrade_line_started_v1';
function loadLastAuth() {
  try { const v = window.localStorage.getItem(LAST_AUTH_KEY); return v === 'line' || v === 'google' ? v : null; }
  catch { return null; }
}
function saveLastAuth(method) {
  try { window.localStorage.setItem(LAST_AUTH_KEY, method); } catch {}
}
export function loadDeviceToken() {
  try { return window.localStorage.getItem(DEVICE_TOKEN_KEY) || ''; } catch { return ''; }
}
export function saveDeviceToken(token) {
  // Only ever store a fresh token; an absent/empty value in a response
  // must not erase the remembered device.
  if (typeof token !== 'string' || !token) return;
  try { window.localStorage.setItem(DEVICE_TOKEN_KEY, token); } catch {}
}
// A login response asking the user to confirm linking this credential
// to the account previously used on this device (kind 'link') or
// switching to the other account this credential belongs to
// (kind 'switch'). Exported for tests.
export function isDeviceConfirmResponse(data) {
  return Boolean(data?.ok === true && data?.status === 'confirm'
    && (data?.kind === 'link' || data?.kind === 'switch')
    && typeof data?.pendingToken === 'string' && data.pendingToken);
}
// Button order: last-used method first; otherwise LINE first for
// ja/zh-TW/th (where LINE is widespread), Google first elsewhere.
export function authMethodOrder(lang, last) {
  if (last === 'line' || last === 'google') {
    return last === 'line' ? ['line', 'google'] : ['google', 'line'];
  }
  return ['ja', 'zh-TW', 'th'].includes(lang) ? ['line', 'google'] : ['google', 'line'];
}

// Bearer token fallback: iOS PWA may not retain the cross-site session
// cookie, so the session id is also kept in localStorage and sent as
// Authorization. The cookie remains in use where it works.
function loadSessionToken() {
  try { return window.localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
}
function saveSessionToken(token) {
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {}
}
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
      if (typeof v === 'string' && v.startsWith('data:')) continue;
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
  // An empty device must never silently overwrite a non-empty server
  // board (e.g. list deleted while logged out, then logged back in):
  // always ask, whatever the marker says.
  if (isEmptyBoardPayload(localPayload) && !isEmptyBoardPayload(serverPayload)) return 'choice';
  if (!marker || !Number.isInteger(marker.rev)) return 'choice';
  const localHash = payloadFingerprint(localPayload);
  const localChanged = localHash !== marker.hash;
  if (serverRev === marker.rev) {
    // Same rev but different content. If the server copy is still exactly
    // what this device last synced (marker.serverHash), only this device
    // moved, so uploading is the normal offline-edit path. If the server
    // content itself differs from what was synced at this rev (e.g. the
    // server was reset and another device saved back up to the same rev),
    // it is a conflict: never overwrite silently. Markers written before
    // serverHash existed fall back to the local-changed check for one
    // boot, then get rewritten with a serverHash.
    if (marker.serverHash && payloadFingerprint(serverPayload) !== marker.serverHash) {
      return 'choice';
    }
    return localChanged ? 'upload' : 'none';
  }
  if (serverRev > marker.rev) {
    // Another device saved. Only take it silently when this device has
    // no unsynced changes of its own.
    return localChanged ? 'choice' : 'apply';
  }
  // Server rev went backwards (e.g. server data was reset and another
  // device already saved a new board at a lower rev). This device cannot
  // tell whether its copy is newer, so always ask instead of uploading
  // unconditionally.
  return 'choice';
}

// True when a payload carries no list items (profile-only counts as empty
// for the overwrite warning: sending it would erase the server lists).
export function isEmptyBoardPayload(payload) {
  const counts = boardPayloadCounts(payload);
  return counts.want === 0 && counts.offer === 0;
}

// One-line profile summary for the choice modal ('' when unset).
export function boardProfileSummary(payload) {
  const p = payload?.profile || {};
  return [p.nickname, p.trainerName, p.friendCode]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .join(' / ');
}

// Best-effort updated-at from a board API response (ISO string or epoch
// seconds/milliseconds, under any of the usual field names). Returns
// epoch milliseconds or null when the server did not send one.
export function boardUpdatedAtMs(data) {
  const raw = data?.updatedAt ?? data?.updated_at ?? data?.savedAt
    ?? data?.modifiedAt ?? data?.payload?.updatedAt ?? null;
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : null;
}


// ---------------------------------------------------------------------------
// Registered-image sync (pure helpers, exported for tests)
// Images live in state.customImages / state.bgImages as dataUrls keyed by
// id; labels/kinds already travel with the board payload. The server
// stores bytes in R2 under the same kind/id. Sync is a union with
// deletion propagation: prevKeys are the kind/id pairs this device
// confirmed on the server at the last successful sync for this account.
// A pair in prevKeys but now missing on one side was deleted on that
// side, so the deletion propagates; a pair missing on one side and not
// in prevKeys is new there and copies across. Same id with different
// content: this device wins (ids are unique per registration, so this
// is only a repair path).
// ---------------------------------------------------------------------------

export function collectLocalImages(state) {
  const out = [];
  const add = (kind, map) => {
    if (!map || typeof map !== 'object') return;
    for (const [id, dataUrl] of Object.entries(map)) {
      if (isValidImageId(id) && isValidImageDataUrl(dataUrl)) {
        out.push({ kind, id, dataUrl });
      }
    }
  };
  add('custom', state?.customImages);
  add('bg', state?.bgImages);
  return out;
}

export function imageSyncKey(kind, id) { return `${kind}/${id}`; }

export function planImageSync({ local = [], server = [], prevKeys = [], deviceWins = false } = {}) {
  const prev = new Set(prevKeys);
  const localMap = new Map(local.map((i) => [imageSyncKey(i.kind, i.id), i]));
  const serverMap = new Map(server.map((i) => [imageSyncKey(i.kind, i.id), i]));
  const upload = [];
  const download = [];
  const deleteServer = [];
  const deleteLocal = [];
  for (const [key, img] of localMap) {
    const srv = serverMap.get(key);
    if (!srv) {
      // deviceWins (user chose "use this device" at first login /
      // conflict): local images are the truth, so a local-only image
      // uploads even if a previous sync had confirmed it (it was
      // deleted on the server side, which the user just overrode).
      if (!deviceWins && prev.has(key)) deleteLocal.push(img);
      else upload.push(img);
    } else if (img.sha256 && srv.sha256) {
      if (img.sha256 !== srv.sha256) upload.push(img);
    } else if (Number.isInteger(img.size) && Number.isInteger(srv.size)
      && img.size !== srv.size) {
      upload.push(img);
    }
  }
  for (const [key, img] of serverMap) {
    if (localMap.has(key)) continue;
    // deviceWins: server-only images are deleted, never downloaded
    // (union download would mix the overridden account data back in).
    if (deviceWins || prev.has(key)) deleteServer.push(img);
    else download.push(img);
  }
  return { upload, download, deleteServer, deleteLocal };
}

// Marker keys after an image sync: confirmed-on-server AND present
// locally, plus keepKeys whose server deletion failed (they must stay
// in prevKeys so the next sync retries the delete instead of treating
// the surviving server copy as new and downloading it back).
export function computeImageSyncMarker({ confirmed = [], localNow = [], keepKeys = [] } = {}) {
  const local = new Set(localNow);
  const out = new Set([...confirmed].filter((k) => local.has(k)));
  for (const k of keepKeys) out.add(k);
  return [...out];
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

// Best-effort extraction of uncertainty notes from a server reading
// result: lines outside the CSV that say something was unclear. The
// exact wording comes from the server-side prompt and is not a stable
// contract, so this only feeds row marking in the preview; when no
// line matches, the count alone is still shown.
const UNCERTAIN_LINE_RE = /不明|要確認|確認が必要|自信が|不確定|不明確|不明确|待確認|待确认|需要確認|需要确认|불명확|확인 필요|ไม่ชัดเจน|ต้องตรวจสอบ|uncertain|unclear|unsure|ambiguous|unklar|zu prüfen/i;
export function extractUncertainNotes(text) {
  const notes = [];
  let inFence = false;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^```/.test(line)) { inFence = !inFence; continue; }
    if (inFence || !line || /^(WANT|OFFER),/.test(line)) continue;
    if (!UNCERTAIN_LINE_RE.test(line)) continue;
    const cleaned = line.replace(/^[\s>\-*•・]+/, '').replace(/^\d+[.)]\s*/, '').trim();
    if (cleaned && !notes.includes(cleaned)) notes.push(cleaned.slice(0, 200));
    if (notes.length >= 50) break;
  }
  return notes;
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
  syncedHash: null, // fingerprint of what the server holds (in-memory)
  pendingChoice: null, // { serverPayload, serverRev, serverUpdatedAt, kind, generation, userId }
  choiceConfirmArmed: false, // empty-device overwrite needs a 2nd tap
  saving: false,
  savingGeneration: null,
  dirty: false,
  applying: false,
  localSaveFailed: false, // last localStorage write of the board failed
  generation: 0, // bumped on logout / session expiry / login start
  needsMeCheck: false, // boot /api/me failed; retry on online/visible/edit
  needsReconcile: false, // GET /api/board failed; sync not established yet
  reconciling: false,
  reconcileGeneration: null,
  retryTimer: null,
  failureNotified: false,
  saveTimer: null,
  loginStatusKey: null, // overrides the default login status line
  syncStatusKey: null,
  readFiles: [],
  reading: false,
  readStartedAt: 0,
  readTimer: null,
  readStatusKey: null,
  readStatusVars: {},
  readPointsUsed: null, // points deducted by the last read attempt
  onLoginStateChanged: () => {},
  deletingAccount: false, // account deletion in flight; blocks saves/logout
  sharePanel: null, // { shares, inbox, unreadCount, loading, error } settings list
  imageSyncing: false,
  imageSyncTimer: null,
  imageSyncDirty: false,
  imageStatusKey: null, // settings-card line for image sync
  imageFailureNotified: false,
  imageDeviceWinsUserId: null, // next image sync: this device is truth (M6)
  imageRetryTimer: null,
  pushBusy: false,
  pushConfigured: null, // null = not checked yet, false = VAPID unset on server
  pushSubscribed: false, // this device is registered for the signed-in account
  pushEndpoint: '',
  pushStatusKey: null, // overrides the derived push status line
  pushCheckedUserId: null,
  providers: [],
  lineConfigured: null,
  gisReady: false,
  gisLang: null,
  gisTheme: null
};

const $ = (sel) => document.querySelector(sel);

// AI points follow the device's local calendar month (proto v1.9.4).
// The IANA time zone goes to the server, which validates it and
// counts personal usage in that month; display dates are local too.
function deviceTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; }
  catch { return ''; }
}
const DATE_LOCALES = {
  ja: 'ja-JP', en: 'en-US', 'zh-TW': 'zh-TW', 'zh-CN': 'zh-CN',
  ko: 'ko-KR', th: 'th-TH', de: 'de-DE'
};
function formatLocalMonthDate(lang, which) {
  const now = new Date();
  const d = which === 'next'
    ? new Date(now.getFullYear(), now.getMonth() + 1, 1)
    : new Date(now.getFullYear(), now.getMonth() + 1, 0);
  try {
    return new Intl.DateTimeFormat(DATE_LOCALES[lang] || lang || 'en', {
      month: 'long', day: 'numeric'
    }).format(d);
  } catch {
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }
}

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
    return true;
  } catch {
    return false;
  }
}

function markerForCurrentUser() {
  return S.marker && S.userId && S.marker.userId === S.userId ? S.marker : null;
}

// True while `generation`/`userId` still describe the live session. Async
// completions (PUT 409, board fetch, image reading) check this before
// touching the UI, so a response that lands after logout or an account
// switch cannot open the choice modal or replace the local board.
function sessionIsCurrent(generation, userId) {
  return S.loggedIn && S.generation === generation
    && (userId === undefined || S.userId === userId);
}

// Record a successful sync. The persisted marker is what protects the
// next boot: if the local board itself could not be written to
// localStorage, the marker must NOT advance, otherwise a reload would
// resurrect the old board next to a new marker and it would look like a
// fresh local edit that overwrites the server. In that case only the
// in-memory rev/syncedHash move, and the caller shows the local-save
// failure instead of "saved". Returns true when the marker persisted.
function setMarker(rev, payloadForHash = null, serverPayloadForHash = null) {
  S.rev = rev;
  const hash = payloadFingerprint(payloadForHash || buildBoardPayload(S.store.getState()));
  S.syncedHash = hash;
  if (S.localSaveFailed) return false;
  S.marker = {
    userId: S.userId,
    rev,
    hash,
    // Fingerprint of the payload as the server holds it (before local
    // label union / normalization), for the same-rev conflict check.
    serverHash: payloadFingerprint(
      serverPayloadForHash || payloadForHash || buildBoardPayload(S.store.getState())
    ),
    at: Date.now()
  };
  return saveMarker();
}

async function api(path, { method = 'GET', body = null } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  const token = loadSessionToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${SERVER_BASE_URL}${path}`, {
    method,
    credentials: 'include',
    headers: Object.keys(headers).length ? headers : undefined,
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
        limit: S.limit ?? '-',
        date: formatLocalMonthDate(L, 'end')
      });
    } else statusEl.textContent = t('serverLoginOut', L);
  }
  const syncEl = $('#server-sync-status');
  if (syncEl) {
    syncEl.textContent = S.loggedIn && S.syncStatusKey ? t(S.syncStatusKey, L) : '';
    syncEl.hidden = !syncEl.textContent;
  }
  const imageEl = $('#server-image-status');
  if (imageEl) {
    imageEl.textContent = S.loggedIn && S.imageStatusKey ? t(S.imageStatusKey, L) : '';
    imageEl.hidden = !imageEl.textContent;
  }
  const googleWrap = $('#server-google-btn-wrap');
  if (googleWrap) googleWrap.hidden = S.loggedIn;
  renderAuthButtons(L);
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
  const deleteWrap = $('#server-delete-account-wrap');
  if (deleteWrap) deleteWrap.hidden = !S.loggedIn;
  const deleteHint = $('#server-delete-account-hint');
  if (deleteHint) deleteHint.textContent = t('serverDeleteAccountHint', L);
  const deleteBtn = $('#btn-server-delete-account');
  if (deleteBtn) {
    deleteBtn.textContent = t('serverDeleteAccountBtn', L);
    deleteBtn.disabled = S.deletingAccount;
  }
  renderDeleteAccountModal(L);
  renderServerPushUi(L);
  if (S.gisReady && (S.gisLang !== L || S.gisTheme !== currentGisTheme())) renderGoogleButton(L);

  // List-image reading box
  const pickBtn = $('#btn-server-read-pick');
  if (pickBtn) {
    pickBtn.textContent = t('serverReadPickBtn', L);
    pickBtn.disabled = S.reading;
  }
  const readBtn = $('#btn-server-read');
  if (readBtn) {
    // The read button is always shown so the step order is visible.
    // Before login it is disabled (pale) with the monthly free quota,
    // and the login box sits directly below it; after login it shows
    // this month's remaining count.
    readBtn.hidden = false;
    readBtn.textContent = S.loggedIn
      ? t('serverReadBtn', L, { remaining: S.remaining ?? '-', date: formatLocalMonthDate(L, 'end') })
      : t('serverReadBtnLoggedOut', L);
    readBtn.disabled = !S.loggedIn || S.reading || !S.readFiles.length || S.remaining === 0;
    readBtn.classList.toggle('is-logged-out', !S.loggedIn);
    readBtn.setAttribute('aria-disabled', String(readBtn.disabled));
  }
  const readBox = $('#server-read-box');
  if (readBox) readBox.classList.toggle('is-logged-out', !S.loggedIn);
  const readStatus = $('#server-read-status');
  if (readStatus) {
    // Elapsed-seconds updates every second while reading; keep them
    // out of the live region so screen readers are not spammed.
    readStatus.setAttribute('aria-live', S.reading ? 'off' : 'polite');
    const statusText = $('#server-read-status-text') || readStatus;
    const spinner = $('#server-read-spinner');
    if (spinner) spinner.hidden = !S.reading;
    if (S.readStatusKey) {
      const statusVars = S.readStatusKey === 'serverReadLimit'
        ? { ...S.readStatusVars, date: formatLocalMonthDate(L, 'next'), limit: S.limit ?? 30 }
        : S.readStatusVars;
      statusText.textContent = t(S.readStatusKey, L, statusVars);
      // Show what the last attempt actually deducted (points), on
      // success and on a billed failure alike; 0 means no deduction
      // (provider failure), which is worth stating too.
      if (Number.isInteger(S.readPointsUsed)
          && S.readStatusKey !== 'serverReadReading') {
        statusText.textContent += ' '
          + t('serverReadPointsUsed', L, { points: S.readPointsUsed });
      }
    }
    else if (S.readFiles.length) statusText.textContent = t('serverReadSelected', L, { n: S.readFiles.length });
    else statusText.textContent = '';
  }
  const hintEl = $('#server-read-hint');
  if (hintEl) hintEl.textContent = t('serverReadHint', L);
  const pointsHintEl = $('#server-read-points-hint');
  if (pointsHintEl) pointsHintEl.textContent = t('serverReadPointsHint', L);
  // Inline login directly below the (disabled) read button: choosing
  // images comes first, the login wall only appears where it is
  // needed (not in Settings).
  const inlineLogin = $('#server-read-login-wrap');
  if (inlineLogin) inlineLogin.hidden = S.loggedIn;
  const loginTitle = $('#server-read-login-title');
  if (loginTitle) loginTitle.textContent = t('serverLoginTitle', L);
  const loginHint = $('#server-read-login-hint');
  if (loginHint) loginHint.textContent = t('serverReadLoginHint', L);
  const openExtBtn = $('#btn-server-read-open-ext');
  if (openExtBtn) {
    openExtBtn.textContent = t('serverReadOpenExtAi', L);
    openExtBtn.hidden = !(S.loggedIn
      && (S.remaining === 0 || S.readStatusKey === 'serverReadLimit'));
  }
  renderServerSharePanel(L);
}

// The GIS button is intentionally always the light "outline" variant,
// presented on a white card (see design.css) in both app themes. Trying
// to theme-match it left white corners in dark mode on real devices.
function currentGisTheme() {
  return 'outline';
}

function renderAuthButtons(L) {
  const order = authMethodOrder(L, loadLastAuth());
  const last = loadLastAuth();
  for (const stack of document.querySelectorAll('.auth-btn-stack')) {
    const opts = [...stack.querySelectorAll('.auth-option')];
    // Reorder the DOM itself (not CSS order) so visual, tab, and
    // screen-reader order agree. Only move nodes when the order
    // actually changes: moving the Google slot reloads its GIS
    // iframe, so force a GIS re-render in that case (the caller
    // re-renders GIS right after this when gisLang is cleared).
    const current = opts.map((opt) => opt.dataset.authOption);
    if (current.join() !== order.join()) {
      for (const method of order) {
        const opt = opts.find((o) => o.dataset.authOption === method);
        if (opt) stack.appendChild(opt);
      }
      if (S.gisReady) S.gisLang = null;
    }
    for (const opt of opts) {
      opt.style.order = '';
      const badge = opt.querySelector('.auth-last-badge');
      if (badge) {
        badge.hidden = last !== opt.dataset.authOption;
        badge.textContent = t('authLastUsed', L);
      }
    }
  }
  for (const btn of document.querySelectorAll('.btn-line-login')) {
    btn.textContent = t('lineLoginBtn', L);
    btn.disabled = S.checking;
  }
  for (const note of document.querySelectorAll('.auth-privacy-note')) {
    note.textContent = t('authPrivacyNote', L);
  }
  const linkWrap = $('#server-line-link-wrap');
  if (linkWrap) {
    const hasLine = S.providers.includes('line');
    linkWrap.hidden = !S.loggedIn;
    const status = $('#server-line-link-status');
    if (status) status.textContent = hasLine ? t('lineLinkedStatus', L) : '';
    const linkBtn = $('#btn-line-link');
    if (linkBtn) { linkBtn.hidden = hasLine; linkBtn.textContent = t('lineLinkBtn', L); }
  }
}

function isStandalonePwa() {
  try {
    return window.navigator.standalone === true
      || window.matchMedia('(display-mode: standalone)').matches;
  } catch { return false; }
}

let lineWaitState = null;
function closeLineWait() {
  if (lineWaitState?.timer) clearInterval(lineWaitState.timer);
  if (lineWaitState?.onVisible) {
    document.removeEventListener('visibilitychange', lineWaitState.onVisible);
    window.removeEventListener('focus', lineWaitState.onVisible);
    window.removeEventListener('pageshow', lineWaitState.onVisible);
  }
  lineWaitState?.overlay?.remove();
  lineWaitState = null;
  try { window.localStorage.removeItem(LINE_WAIT_KEY); } catch {}
}
// Confirmation code from /auth/line/start (wait mode): 8 alphanumeric
// chars the user compares with the code shown on the post-callback
// allow screen before approving. Anything else is ignored (older
// servers send none; the wait screen then shows no code).
function normalizeConfirmCode(value) {
  const code = String(value || '').trim();
  return /^[A-Za-z0-9]{4,16}$/.test(code) ? code : '';
}

function showLineWaitOverlay(onCancel, confirmCode = '') {
  closeLineWait();
  const L = S.getLang();
  const overlay = document.createElement('div');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:20px';
  const card = document.createElement('div');
  card.style.cssText = 'max-width:360px;width:100%;background:var(--card,#fff);color:var(--ink,#111);border-radius:16px;padding:24px;text-align:center';
  const title = document.createElement('h2');
  title.textContent = t('lineWaitTitle', L);
  title.style.cssText = 'font-size:1.05rem;margin:0 0 12px';
  const body = document.createElement('p');
  body.textContent = t('lineWaitBody', L);
  body.style.cssText = 'margin:0 0 20px;line-height:1.6';
  card.append(title, body);
  const code = normalizeConfirmCode(confirmCode);
  if (code) {
    const hint = document.createElement('p');
    hint.textContent = t('lineWaitConfirmHint', L);
    hint.style.cssText = 'margin:0 0 8px;line-height:1.6;font-weight:700';
    const codeEl = document.createElement('p');
    codeEl.textContent = code;
    // Spelled out for screen readers; visual text stays one token.
    codeEl.setAttribute('aria-label', code.split('').join(' '));
    codeEl.style.cssText = 'margin:0 0 20px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:2rem;font-weight:800;letter-spacing:.18em;line-height:1.2;user-select:all';
    card.append(hint, codeEl);
  }
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn btn-secondary';
  cancel.textContent = t('lineWaitCancel', L);
  cancel.addEventListener('click', onCancel);
  card.append(cancel);
  overlay.append(card);
  document.body.append(overlay);
  return overlay;
}

// Modal for the device-memory confirmation. Resolves true when the
// user accepts (link / switch), false on decline / cancel / Escape.
// Same overlay pattern as the LINE wait screen.
export function showDeviceConfirmModal(kind) {
  const L = S.getLang();
  const isLink = kind === 'link';
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:20px';
    const card = document.createElement('div');
    card.style.cssText = 'max-width:360px;width:100%;background:var(--card,#fff);color:var(--ink,#111);border-radius:16px;padding:24px;text-align:center';
    const title = document.createElement('h2');
    title.textContent = t(isLink ? 'deviceLinkTitle' : 'deviceSwitchTitle', L);
    title.style.cssText = 'font-size:1.05rem;margin:0 0 12px';
    const body = document.createElement('p');
    body.textContent = t(isLink ? 'deviceLinkBody' : 'deviceSwitchBody', L);
    body.style.cssText = 'margin:0 0 20px;line-height:1.6';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:10px;justify-content:center;flex-wrap:wrap';
    const acceptBtn = document.createElement('button');
    acceptBtn.type = 'button';
    acceptBtn.className = 'btn btn-accent';
    acceptBtn.textContent = t(isLink ? 'deviceLinkAccept' : 'deviceSwitchAccept', L);
    const declineBtn = document.createElement('button');
    declineBtn.type = 'button';
    declineBtn.className = 'btn btn-secondary';
    declineBtn.textContent = t(isLink ? 'deviceLinkDecline' : 'deviceConfirmCancel', L);
    let settled = false;
    const finish = (accept) => {
      if (settled) return;
      settled = true;
      acceptBtn.disabled = true;
      declineBtn.disabled = true;
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      resolve(accept);
    };
    const onKey = (e) => { if (e.key === 'Escape') finish(false); };
    acceptBtn.addEventListener('click', () => finish(true));
    declineBtn.addEventListener('click', () => finish(false));
    document.addEventListener('keydown', onKey);
    row.append(acceptBtn, declineBtn);
    card.append(title, body, row);
    overlay.append(card);
    document.body.append(overlay);
    acceptBtn.focus?.();
  });
}

// Ask the user, then POST the answer. Returns the success payload
// (session + deviceToken) to apply as a normal login, or null when
// the server cancelled (stay logged out). Throws on error so callers
// show their usual login-failure message.
async function resolveDeviceConfirm(data) {
  const accept = await showDeviceConfirmModal(data.kind);
  const { status, data: res } = await api('/auth/device/confirm', {
    method: 'POST', body: { pendingToken: data.pendingToken, accept }
  });
  if (status === 200 && res?.status === 'cancelled') return null;
  if (status !== 200 || !res?.sessionToken) throw new Error(`device confirm ${status}`);
  return res;
}

async function completeLineLogin(sessionToken, deviceToken) {
  clearSessionState();
  const generation = S.generation;
  S.checking = true;
  renderServerSyncUi();
  try {
    saveSessionToken(sessionToken);
    saveDeviceToken(deviceToken);
    saveLastAuth('line');
    try { window.localStorage.removeItem(LOGGED_OUT_KEY); } catch {}
    const ok = await refreshMe(generation);
    if (generation !== S.generation) return;
    if (!ok) throw new Error('me after line auth');
    S.checking = false;
    renderServerSyncUi();
    await reconcileBoard();
  } catch {
    if (generation !== S.generation) return;
    S.checking = false;
    S.loggedIn = false;
    S.loginStatusKey = 'serverLoginFailed';
    renderServerSyncUi();
  }
}


function beginLineWait(requestId, pollToken, deadline, confirmCode = '') {
  const code = normalizeConfirmCode(confirmCode);
  let polling = false;
  const finish = async (result) => {
    closeLineWait();
    const L = S.getLang();
    if (result.status === 'done' && result.sessionToken) {
      await completeLineLogin(result.sessionToken, result.deviceToken);
    } else if (isDeviceConfirmResponse(result)) {
      try {
        const res = await resolveDeviceConfirm(result);
        if (res) await completeLineLogin(res.sessionToken, res.deviceToken);
        else S.showToast(t('deviceConfirmCancelled', L));
      } catch { S.showToast(t('lineAuthError', L)); }
    } else if (result.status === 'linked') {
      saveDeviceToken(result.deviceToken);
      saveLastAuth('line');
      S.showToast(t('lineAuthLinked', L));
      await refreshMe(S.generation);
      renderServerSyncUi();
    } else if (result.status === 'cancelled') S.showToast(t('lineAuthCancelled', L));
    else if (result.status === 'conflict') S.showToast(t('lineAuthConflict', L));
    else if (result.status === 'already') S.showToast(t('lineAuthAlready', L));
    else if (result.status === 'expired') S.showToast(t('lineAuthExpired', L));
    else S.showToast(t('lineAuthError', L));
  };
  const pollOnce = async () => {
    if (polling || !lineWaitState) return;
    if (Date.now() > deadline) { await finish({ status: 'expired' }); return; }
    polling = true;
    try {
      const { status: ps, data: pd } = await api('/auth/line/poll', {
        method: 'POST', body: { requestId, pollToken }
      });
      if (ps === 200 && pd?.status && pd.status !== 'pending') await finish(pd);
    } catch { /* keep polling until deadline */ }
    polling = false;
  };
  const overlay = showLineWaitOverlay(async () => {
    closeLineWait();
    try {
      await api('/auth/line/cancel', { method: 'POST', body: { requestId, pollToken } });
    } catch {}
    S.showToast(t('lineAuthCancelled', S.getLang()));
  }, code);
  const onVisible = () => { if (!document.hidden) pollOnce(); };
  lineWaitState = { overlay, timer: setInterval(pollOnce, 3000), onVisible };
  try {
    // confirmCode rides along so a restarted PWA shows the same code
    // while it resumes polling.
    window.localStorage.setItem(LINE_WAIT_KEY,
      JSON.stringify({ requestId, pollToken, deadline, confirmCode: code }));
  } catch {}
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onVisible);
  window.addEventListener('pageshow', onVisible);
  pollOnce();
}

function resumeLineWait() {
  let saved = null;
  try { saved = JSON.parse(window.localStorage.getItem(LINE_WAIT_KEY) || 'null'); } catch {}
  if (!saved?.requestId || !saved?.pollToken || !saved?.deadline) return false;
  if (Date.now() > saved.deadline) {
    try { window.localStorage.removeItem(LINE_WAIT_KEY); } catch {}
    return false;
  }
  beginLineWait(saved.requestId, saved.pollToken, saved.deadline, saved.confirmCode);
  return true;
}

async function startLineAuth(mode) {
  const returnUrl = IS_PROTO
    ? 'https://racerangler.github.io/tools/poketrade-proto/'
    : 'https://poketradeboard.pages.dev/';
  const wait = isStandalonePwa();
  try {
    const deviceToken = loadDeviceToken();
    const { status, data } = await api('/auth/line/start', {
      method: 'POST',
      body: { returnUrl, mode, wait, ...(deviceToken ? { deviceToken } : {}) }
    });
    if (status === 503) { S.showToast(t('lineNotConfigured', S.getLang())); return; }
    if (status !== 200 || !data?.url) throw new Error(`line start ${status}`);
    if (!wait || !data.requestId || !data.pollToken) {
      // Mark that THIS browser started the flow; handleLineReturn only
      // exchanges a code when the mark is present (login CSRF guard).
      try { window.sessionStorage.setItem(LINE_STARTED_KEY, String(Date.now())); } catch {}
      window.location.assign(data.url);
      return;
    }
    beginLineWait(data.requestId, data.pollToken,
      Date.now() + (data.expiresIn || 600) * 1000, data.confirmCode);
    // Do NOT window.open(): in an iOS standalone PWA that leaves a blank
    // in-app browser sheet (white page with an x) on top of the app after
    // the LINE app takes over. Navigating to the external authorize URL
    // hands off to LINE/Safari and keeps this PWA page underneath.
    window.location.assign(data.url);
  } catch {
    closeLineWait();
    S.showToast(t('lineAuthError', S.getLang()));
  }
}

async function handleLineReturn() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('line_code');
  const result = params.get('line_auth');
  if (!code && !result) return false;
  params.delete('line_code'); params.delete('line_auth');
  const clean = window.location.pathname + (params.toString() ? `?${params}` : '')
    + window.location.hash;
  try { window.history.replaceState(null, '', clean); } catch {}
  let startedAt = 0;
  try {
    startedAt = Number(window.sessionStorage.getItem(LINE_STARTED_KEY) || 0);
    window.sessionStorage.removeItem(LINE_STARTED_KEY);
  } catch {}
  if (!startedAt || Date.now() - startedAt > 15 * 60 * 1000) return true; // not started here: ignore
  if (result === 'cancelled') { S.showToast(t('lineAuthCancelled', S.getLang())); return true; }
  if (result === 'linked') { S.showToast(t('lineAuthLinked', S.getLang())); saveLastAuth('line'); return true; }
  if (result === 'conflict') { S.showToast(t('lineAuthConflict', S.getLang())); return true; }
  if (result === 'already') { S.showToast(t('lineAuthAlready', S.getLang())); return true; }
  if (result) { S.showToast(t('lineAuthError', S.getLang())); return true; }
  // One-time code exchange -> session token (never in the URL itself).
  try {
    const { status, data } = await api('/auth/line/exchange', {
      method: 'POST', body: { code }
    });
    if (status === 200 && isDeviceConfirmResponse(data)) {
      const res = await resolveDeviceConfirm(data);
      if (res) await completeLineLogin(res.sessionToken, res.deviceToken);
      else S.showToast(t('deviceConfirmCancelled', S.getLang()));
      return true;
    }
    if (status === 200 && data?.status === 'linked') {
      saveDeviceToken(data.deviceToken);
      saveLastAuth('line');
      S.showToast(t('lineAuthLinked', S.getLang()));
      await refreshMe(S.generation);
      renderServerSyncUi();
      return true;
    }
    if (status !== 200 || !data?.sessionToken) throw new Error(`line exchange ${status}`);
    await completeLineLogin(data.sessionToken, data.deviceToken);
  } catch {
    S.checking = false;
    S.loggedIn = false;
    S.loginStatusKey = 'serverLoginFailed';
    renderServerSyncUi();
  }
  return true;
}

function renderGoogleButton(lang) {
  if (!window.google?.accounts?.id) return;
  const theme = currentGisTheme();
  let rendered = false;
  // Settings card and the inline slot in the list-image card.
  for (const wrap of document.querySelectorAll('.server-google-btn-slot')) {
    // The GIS iframe document uses the light colour scheme; if the
    // embedder is dark, browsers paint an opaque white canvas behind
    // the iframe (the white corners in dark mode). Pinning the slot
    // to light keeps the iframe transparent. Also set inline so a
    // stale cached stylesheet cannot undo it.
    wrap.style.colorScheme = 'light';
    wrap.innerHTML = '';
    try {
      window.google.accounts.id.renderButton(wrap, {
        type: 'standard',
        theme,
        size: 'large',
        text: 'signin_with',
        shape: 'pill',
        locale: lang,
        width: 300
      });
      rendered = true;
    } catch {}
  }
  if (rendered) {
    S.gisLang = lang;
    S.gisTheme = theme;
  } else {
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

function applyServerPayload(payload, rev, generation = S.generation, userId = S.userId) {
  if (!sessionIsCurrent(generation, userId)) return false;
  if (!payload || !Array.isArray(payload.wants) || !Array.isArray(payload.offers)) return false;
  const state = S.store.getState();
  let saved = false;
  S.applying = true;
  try {
    state.wants = sanitizeItemImages(payload.wants);
    state.offers = sanitizeItemImages(payload.offers);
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
    saved = S.store._save() === true;
  } finally {
    S.applying = false;
  }
  S.localSaveFailed = !saved;
  S.dirty = false;
  S.choiceConfirmArmed = false;
  if (!saved) {
    // The board is only in memory; a reload brings back the old board.
    // Do not advance the marker and do not claim "saved": with the old
    // marker kept, the next boot re-applies the server board or asks
    // again instead of uploading the stale board over the server.
    // pendingChoice stays so the user can retry from the review button.
    S.rev = rev;
    S.syncedHash = payloadFingerprint(buildBoardPayload(state));
    if (!S.pendingChoice) {
      S.pendingChoice = {
        serverPayload: payload, serverRev: rev, serverUpdatedAt: null,
        kind: 'conflict', generation: S.generation, userId: S.userId
      };
    }
    S.syncStatusKey = 'serverSyncLocalSaveFailed';
    S.onBoardApplied();
    renderServerSyncUi();
    S.showToast(t('serverSyncLocalSaveFailed', S.getLang()));
    return false;
  }
  S.pendingChoice = null;
  scheduleImageSync(0);
  const markerPersisted = setMarker(rev, null, payload);
  S.syncStatusKey = markerPersisted ? 'serverSyncSaved' : 'serverSyncLocalSaveFailed';
  S.onBoardApplied();
  renderServerSyncUi();
  return true;
}

function formatUpdatedAt(ms, lang) {
  if (!Number.isFinite(ms)) return t('serverChoiceUnknownTime', lang);
  try {
    return new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' })
      .format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

function openChoiceModal() {
  const pending = S.pendingChoice;
  const modal = $('#modal-server-choice');
  if (!pending || !modal) return;
  if (!sessionIsCurrent(pending.generation, pending.userId)) return;
  const lang = S.getLang();
  const localPayload = buildBoardPayload(S.store.getState());
  const server = boardPayloadCounts(pending.serverPayload);
  const local = boardPayloadCounts(localPayload);
  const marker = markerForCurrentUser();
  $('#server-choice-title').textContent = t(
    pending.kind === 'conflict' ? 'serverConflictTitle' : 'serverChoiceTitle', lang
  );
  const lines = [
    t('serverChoiceBody', lang, {
      sw: server.want, so: server.offer, lw: local.want, lo: local.offer,
      supdated: formatUpdatedAt(pending.serverUpdatedAt, lang),
      lupdated: formatUpdatedAt(marker?.at, lang),
      sprofile: boardProfileSummary(pending.serverPayload) || t('serverChoiceNoProfile', lang),
      lprofile: boardProfileSummary(localPayload) || t('serverChoiceNoProfile', lang)
    }),
    // Both directions destroy the other side; say so before the buttons.
    t('serverChoiceDestructive', lang),
    t('serverChoiceImagesNote', lang)
  ];
  if (S.choiceConfirmArmed) lines.push(t('serverChoiceEmptyOverwriteWarn', lang));
  $('#server-choice-body').textContent = lines.join('\n\n');
  $('#btn-server-choice-server').textContent = t('serverChoiceUseServer', lang);
  $('#btn-server-choice-device').textContent = t(
    S.choiceConfirmArmed ? 'serverChoiceConfirmOverwrite' : 'serverChoiceUseDevice', lang
  );
  $('#btn-server-choice-later').textContent = t('serverChoiceLater', lang);
  modal.hidden = false;
  S.syncModalLock();
}

function closeChoiceModal() {
  S.choiceConfirmArmed = false;
  const modal = $('#modal-server-choice');
  if (modal) modal.hidden = true;
  S.syncModalLock();
  renderServerSyncUi();
}

async function putBoard(rev) {
  if (S.deletingAccount) { S.dirty = true; return; }
  if (!S.loggedIn || S.saving || S.pendingChoice || S.needsReconcile) {
    if (S.loggedIn && !S.pendingChoice) S.dirty = true;
    return;
  }
  const generation = S.generation;
  const userId = S.userId;
  const payload = buildBoardPayload(S.store.getState());
  if (new TextEncoder().encode(JSON.stringify(payload)).length > MAX_BOARD_BYTES) {
    S.syncStatusKey = 'serverSyncTooLarge';
    S.dirty = true;
    renderServerSyncUi();
    return;
  }
  S.saving = true;
  S.savingGeneration = generation;
  S.dirty = false;
  S.syncStatusKey = 'serverSyncSaving';
  renderServerSyncUi();
  let savedOk = false;
  try {
    const { status, data } = await api('/api/board', {
      method: 'PUT',
      body: { rev, payload }
    });
    // Logged out / account switched while saving: drop the result
    // entirely (a late 409 must not open the choice modal logged-out).
    if (!sessionIsCurrent(generation, userId)) return;
    if (status === 200 && Number.isInteger(data?.rev)) {
      const markerPersisted = setMarker(data.rev, payload);
      savedOk = true;
      // Server has it, but if this device could not persist the board
      // (or the marker), do not claim "saved" and keep the old marker.
      S.syncStatusKey = markerPersisted && !S.localSaveFailed
        ? 'serverSyncSaved' : 'serverSyncLocalSaveFailed';
      if (S.syncStatusKey === 'serverSyncLocalSaveFailed') {
        S.showToast(t('serverSyncLocalSaveFailed', S.getLang()));
      }
      scheduleImageSync(0);
    } else if (status === 409) {
      clearTimeout(S.saveTimer);
      S.pendingChoice = {
        serverPayload: data?.payload || null,
        serverRev: Number.isInteger(data?.rev) ? data.rev : rev,
        serverUpdatedAt: boardUpdatedAtMs(data),
        kind: 'conflict',
        generation,
        userId
      };
      S.choiceConfirmArmed = false;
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
    if (!sessionIsCurrent(generation, userId)) return;
    S.syncStatusKey = 'serverSyncFailed';
    S.dirty = true;
  } finally {
    if (S.savingGeneration === generation) {
      S.saving = false;
      S.savingGeneration = null;
    }
    renderServerSyncUi();
  }
  // Changes that landed while saving go out in a follow-up save.
  if (savedOk && S.dirty && sessionIsCurrent(generation, userId) && !S.pendingChoice) {
    scheduleSave(0);
  }
}

function scheduleSave(delay = SAVE_DEBOUNCE_MS) {
  if (S.applying) return;
  // No save may start while the account is being deleted: a PUT landing
  // after the server-side deletion could resurrect a board row. The
  // edit stays dirty and is rescheduled if the deletion fails.
  if (S.deletingAccount) { S.dirty = true; return; }
  // Boot check failed earlier: an edit is a chance to re-establish sync
  // instead of silently staying local-only for the whole session.
  if (S.needsMeCheck) {
    scheduleSyncRetry();
    return;
  }
  if (!S.loggedIn) return;
  if (S.pendingChoice) {
    if (S.syncStatusKey !== 'serverSyncLocalSaveFailed') {
      S.syncStatusKey = 'serverSyncConflict';
    }
    renderServerSyncUi();
    return;
  }
  if (S.needsReconcile || S.rev === null) {
    // The board fetch never succeeded, so there is no rev to save
    // against. Mark dirty, show the failure, and retry the fetch;
    // reconcile will upload/apply/ask once it gets through.
    S.dirty = true;
    S.syncStatusKey = 'serverSyncFailed';
    renderServerSyncUi();
    scheduleSyncRetry();
    return;
  }
  const hash = payloadFingerprint(buildBoardPayload(S.store.getState()));
  if (S.syncedHash !== null && S.syncedHash === hash) {
    if (S.localSaveFailed) {
      S.syncStatusKey = 'serverSyncLocalSaveFailed';
      renderServerSyncUi();
    }
    return;
  }
  S.dirty = true;
  S.syncStatusKey = 'serverSyncUnsaved';
  renderServerSyncUi();
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(() => {
    if (!S.pendingChoice && !S.needsReconcile) putBoard(S.rev);
  }, delay);
}

// Retry whichever boot step failed (login check, then board fetch).
// Called on online / visibility-visible / edit; in-flight calls coalesce.
function scheduleSyncRetry(immediate = false) {
  if (!S.needsMeCheck && !S.needsReconcile) return;
  clearTimeout(S.retryTimer);
  S.retryTimer = setTimeout(() => { retrySync(); }, immediate ? 0 : 800);
}

async function retrySync() {
  if (S.needsMeCheck) {
    const generation = S.generation;
    try {
      const ok = await refreshMe(generation);
      if (generation !== S.generation) return;
      S.needsMeCheck = false;
      S.failureNotified = false;
      renderServerSyncUi();
      if (ok) await reconcileBoard();
    } catch {
      if (generation !== S.generation) return;
      S.needsMeCheck = true;
      S.loginStatusKey = 'serverLoginCheckFailed';
      notifySyncFailure('serverLoginCheckFailed');
      renderServerSyncUi();
    }
    return;
  }
  if (S.needsReconcile && S.loggedIn) await reconcileBoard();
}

function notifySyncFailure(key) {
  if (S.failureNotified) return;
  S.failureNotified = true;
  S.showToast(t(key, S.getLang()));
}

async function reconcileBoard() {
  if (!S.loggedIn || S.reconciling) return;
  const generation = S.generation;
  const userId = S.userId;
  S.reconciling = true;
  S.reconcileGeneration = generation;
  let res;
  try {
    res = await api('/api/board');
  } catch {
    if (S.reconcileGeneration === generation) {
      S.reconciling = false;
      S.reconcileGeneration = null;
    }
    if (!sessionIsCurrent(generation, userId)) return;
    // Keep sync visibly broken and retryable (online / visible / edit)
    // instead of silently disabling it for the rest of the session.
    S.needsReconcile = true;
    S.syncStatusKey = 'serverSyncFailed';
    notifySyncFailure('serverSyncFailed');
    renderServerSyncUi();
    return;
  }
  if (S.reconcileGeneration === generation) {
    S.reconciling = false;
    S.reconcileGeneration = null;
  }
  if (!sessionIsCurrent(generation, userId)) return;
  if (res.status === 401) {
    handleSessionExpired();
    return;
  }
  if (!res.ok) {
    S.needsReconcile = true;
    S.syncStatusKey = 'serverSyncFailed';
    notifySyncFailure('serverSyncFailed');
    renderServerSyncUi();
    return;
  }
  S.needsReconcile = false;
  S.failureNotified = false;
  const serverPayload = res.data?.payload || null;
  const serverRev = Number.isInteger(res.data?.rev) ? res.data.rev : 0;
  const localPayload = buildBoardPayload(S.store.getState());
  const marker = markerForCurrentUser();
  const action = decideBoardSync({
    serverPayload,
    serverRev,
    localPayload,
    marker
  });
  if (action === 'upload') {
    S.rev = serverRev;
    // First login with no server board: this device is the source of
    // truth for images too (no union download of orphan server images).
    if (!serverPayload && !marker) S.imageDeviceWinsUserId = userId;
    await putBoard(serverRev);
  } else if (action === 'apply') {
    if (applyServerPayload(serverPayload, serverRev, generation, userId)) {
      S.showToast(t('serverBoardApplied', S.getLang()));
    }
  } else if (action === 'choice') {
    S.rev = serverRev;
    S.pendingChoice = {
      serverPayload,
      serverRev,
      serverUpdatedAt: boardUpdatedAtMs(res.data),
      kind: marker ? 'conflict' : 'first',
      generation,
      userId
    };
    S.choiceConfirmArmed = false;
    S.syncStatusKey = 'serverSyncConflict';
    renderServerSyncUi();
    openChoiceModal();
  } else {
    scheduleImageSync(0);
    const markerPersisted = setMarker(serverRev, localPayload, serverPayload);
    S.syncStatusKey = markerPersisted && !S.localSaveFailed
      ? 'serverSyncSaved' : 'serverSyncLocalSaveFailed';
    renderServerSyncUi();
  }
}

function clearSessionState() {
  S.generation += 1;
  clearTimeout(S.saveTimer);
  clearTimeout(S.retryTimer);
  S.loggedIn = false;
  S.userId = null;
  S.rev = null;
  S.syncedHash = null;
  S.pendingChoice = null;
  S.choiceConfirmArmed = false;
  S.dirty = false;
  S.saving = false;
  S.savingGeneration = null;
  S.reconciling = false;
  S.reconcileGeneration = null;
  S.needsMeCheck = false;
  S.needsReconcile = false;
  S.failureNotified = false;
  clearTimeout(S.imageSyncTimer);
  clearTimeout(S.imageRetryTimer);
  S.imageDeviceWinsUserId = null;
  S.sharePanel = null;
  S.imageSyncing = false;
  S.imageSyncDirty = false;
  S.imageStatusKey = null;
  S.imageFailureNotified = false;
  S.pushBusy = false;
  S.pushConfigured = null;
  S.pushSubscribed = false;
  S.pushEndpoint = '';
  S.pushStatusKey = null;
  S.pushCheckedUserId = null;
  const modal = $('#modal-server-choice');
  if (modal) modal.hidden = true;
  const deleteModal = $('#modal-server-delete-account');
  if (deleteModal) deleteModal.hidden = true;
  S.deletingAccount = false;
  S.syncModalLock();
}

function handleSessionExpired(generation, userId) {
  // A 401 from a request issued under a previous account must not drop
  // the current session (account-switch race, review M3).
  if (generation !== undefined && !sessionIsCurrent(generation, userId)) return;
  saveSessionToken('');
  clearSessionState();
  S.loginStatusKey = 'serverLoginFailed';
  S.syncStatusKey = null;
  renderServerSyncUi();
  S.onLoginStateChanged(S.loggedIn);
}

async function refreshMe(generation = S.generation) {
  const { status, data } = await api(`/api/me?tz=${encodeURIComponent(deviceTimeZone())}`);
  if (generation !== S.generation) return false;
  if (status === 200 && data?.userId) {
    S.loggedIn = true;
    S.userId = data.userId;
    S.providers = Array.isArray(data.providers) ? data.providers : [];
    S.lineConfigured = data.lineConfigured ?? null;
    S.remaining = Number.isInteger(data.read?.remaining) ? data.read.remaining : null;
    S.limit = Number.isInteger(data.read?.limit) ? data.read.limit : null;
    S.loginStatusKey = null;
    S.onLoginStateChanged(S.loggedIn);
    refreshServerPushState();
    return true;
  }
  if (status === 401) {
    S.loggedIn = false;
    S.userId = null;
    saveSessionToken('');
    S.onLoginStateChanged(S.loggedIn);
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
  // New session generation: any in-flight save/fetch/read from the
  // previous account must not touch the UI after this point.
  clearSessionState();
  const generation = S.generation;
  S.checking = true;
  S.loginStatusKey = null;
  S.syncStatusKey = null;
  renderServerSyncUi();
  try {
    const deviceToken = loadDeviceToken();
    const { status, data: authData } = await api('/auth/google', {
      method: 'POST',
      body: { credential, ...(deviceToken ? { deviceToken } : {}) }
    });
    if (generation !== S.generation) return;
    let data = authData;
    if (status === 200 && isDeviceConfirmResponse(data)) {
      data = await resolveDeviceConfirm(data);
      if (generation !== S.generation) return;
      if (!data) {
        // Cancelled: stay logged out, back to the login buttons.
        S.checking = false;
        S.loggedIn = false;
        S.loginStatusKey = null;
        renderServerSyncUi();
        S.showToast(t('deviceConfirmCancelled', S.getLang()));
        return;
      }
    }
    if (status === 200 && data?.sessionToken) {
      saveSessionToken(data.sessionToken);
      saveDeviceToken(data.deviceToken);
      saveLastAuth('google');
    }
    if (status !== 200) throw new Error(`auth ${status}`);
    try { window.localStorage.removeItem(LOGGED_OUT_KEY); } catch {}
    const ok = await refreshMe(generation);
    if (generation !== S.generation) return;
    if (!ok) throw new Error('me after auth');
    S.checking = false;
    renderServerSyncUi();
    await reconcileBoard();
  } catch {
    if (generation !== S.generation) return;
    S.checking = false;
    S.loggedIn = false;
    S.needsMeCheck = true;
    S.loginStatusKey = 'serverLoginFailed';
    renderServerSyncUi();
  }
}

async function handleLogout() {
  if (S.deletingAccount) return;
  // Clear the local session first (generation bump makes every in-flight
  // completion a no-op), then tell the server to drop the session cookie.
  // The local logged-out flag also stops the automatic login check until
  // the user logs in again with the Google button, even if the POST
  // cannot reach the server.
  try { window.localStorage.setItem(LOGGED_OUT_KEY, '1'); } catch {}
  // Drop the sync marker: after an explicit logout the next login must
  // compare against the server afresh (choice modal when they differ),
  // not treat edits made while logged out as a normal offline upload.
  S.marker = null;
  try { window.localStorage.removeItem(MARKER_KEY); } catch {}
  try { window.google?.accounts?.id?.disableAutoSelect(); } catch {}
  const logoutToken = loadSessionToken();
  clearSessionState();
  S.remaining = null;
  S.limit = null;
  S.loginStatusKey = null;
  S.syncStatusKey = null;
  S.readStatusKey = null;
  S.sharePanel = null;
  renderServerSyncUi();
  S.onLoginStateChanged(S.loggedIn);
  try {
    await api('/auth/logout', { method: 'POST', body: {} });
  } catch {
    // Local logout already done; the flag above covers a dead network.
  } finally {
    // Only clear the token we logged out with: if a new account has
    // already logged in, its token must survive this late completion.
    if (loadSessionToken() === logoutToken) saveSessionToken('');
  }
}


// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Web Push subscription (server inbox arrival notices)
// The toggle lives in the settings server card and only works while
// logged in. Subscribing registers this device with the server
// (POST /api/push/subscriptions); the server sends the notice when a
// guest submission lands in the inbox (notifyInboxPush in worker.js).
// When VAPID keys are not configured on the server the toggle is
// disabled with an explanation instead of failing silently.
// ---------------------------------------------------------------------------

const PUSH_PREF_KEY = IS_PROTO ? 'poketrade_proto_server_push_v1' : 'poketrade_server_push_v1';

function loadPushDesired() {
  try {
    const raw = JSON.parse(window.localStorage.getItem(PUSH_PREF_KEY) || 'null');
    return Boolean(raw?.desired);
  } catch { return false; }
}

function savePushDesired(desired) {
  try {
    window.localStorage.setItem(PUSH_PREF_KEY, JSON.stringify({ desired: Boolean(desired), at: Date.now() }));
  } catch {}
}

// Pure support check (exported for tests). iOS only exposes Web Push
// to installed PWAs, so that case gets the Home Screen guidance.
export function pushSupportState({ isIos = false, standalone = false, hasNotification = false,
  hasServiceWorker = false, hasPushManager = false, permission = 'default' } = {}) {
  if (isIos && !standalone) return 'ios_pwa_required';
  if (!hasNotification || !hasServiceWorker || !hasPushManager) return 'unsupported';
  if (permission === 'denied') return 'denied';
  return 'supported';
}

function currentPushSupport() {
  const ua = navigator.userAgent || '';
  const isIos = /iPhone|iPad|iPod/i.test(ua)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = Boolean(
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
    || window.navigator.standalone === true
  );
  return pushSupportState({
    isIos,
    standalone,
    hasNotification: 'Notification' in window,
    hasServiceWorker: 'serviceWorker' in navigator,
    hasPushManager: 'PushManager' in window,
    permission: 'Notification' in window ? Notification.permission : 'default'
  });
}

export function urlBase64ToUint8Array(base64String) {
  const str = String(base64String || '').trim();
  const padding = '='.repeat((4 - (str.length % 4)) % 4);
  const b64 = (str + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function applicationServerKeyMatches(subscription, publicKeyBytes) {
  try {
    const existing = subscription?.options?.applicationServerKey;
    if (!existing) return false;
    const bytes = new Uint8Array(existing);
    if (bytes.length !== publicKeyBytes.length) return false;
    return bytes.every((b, i) => b === publicKeyBytes[i]);
  } catch { return false; }
}

async function pushRegistration() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration('./');
    if (existing?.pushManager) return existing;
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve) => setTimeout(() => resolve(null), 6000))
    ]);
  } catch { return null; }
}

function renderServerPushUi(lang) {
  const L = lang || S.getLang();
  const toggle = $('#toggle-server-push');
  const statusEl = $('#server-push-status');
  if (!toggle && !statusEl) return;
  const support = currentPushSupport();
  let statusKey = S.pushStatusKey;
  if (!statusKey) {
    if (!S.loggedIn) statusKey = 'serverPushNeedLogin';
    else if (S.pushConfigured === false) statusKey = 'serverPushNotConfigured';
    else if (support === 'ios_pwa_required') statusKey = 'webPushStatusIosPwa';
    else if (support === 'unsupported') statusKey = 'webPushStatusUnsupported';
    else if (support === 'denied') statusKey = 'webPushStatusDenied';
    else if (S.pushSubscribed) statusKey = 'webPushStatusOn';
    else statusKey = 'serverPushHint';
  }
  if (statusEl) statusEl.textContent = t(statusKey, L);
  if (toggle) {
    toggle.checked = Boolean(S.loggedIn && S.pushSubscribed);
    toggle.disabled = Boolean(
      S.pushBusy || !S.loggedIn || S.pushConfigured === false
      || support === 'ios_pwa_required' || support === 'unsupported' || support === 'denied'
    );
  }
  const testBtn = $('#btn-server-push-test');
  if (testBtn) {
    testBtn.textContent = t('btnServerPushTest', L);
    testBtn.hidden = !(S.loggedIn && S.pushSubscribed && S.pushConfigured !== false);
    testBtn.disabled = Boolean(S.pushBusy);
  }
}

async function handleServerPushTest() {
  if (S.pushBusy || !S.loggedIn || !S.pushSubscribed) return;
  const generation = S.generation;
  const userId = S.userId;
  S.pushBusy = true;
  renderServerPushUi();
  try {
    const { status } = await api('/api/push/test', { method: 'POST', body: {} });
    if (!sessionIsCurrent(generation, userId)) return;
    S.pushStatusKey = (status === 200 || status === 201)
      ? 'serverPushTestSent' : 'serverPushTestFailed';
  } catch {
    if (sessionIsCurrent(generation, userId)) S.pushStatusKey = 'serverPushTestFailed';
  } finally {
    S.pushBusy = false;
    renderServerPushUi();
  }
}

// Fetch the server VAPID public key. Returns the key string, or null
// when push is not configured on the server (toggle disabled then).
async function fetchServerPushPublicKey() {
  const { status, data } = await api('/api/push/public-key');
  if (status === 200 && data?.publicKey) {
    S.pushConfigured = true;
    return data.publicKey;
  }
  if (status === 503 && data?.configured === false) {
    S.pushConfigured = false;
    return null;
  }
  throw new Error(`push public-key ${status}`);
}

async function registerPushSubscription(subscription) {
  const json = typeof subscription.toJSON === 'function'
    ? subscription.toJSON()
    : { endpoint: subscription.endpoint, keys: subscription.keys || {} };
  const { status, data } = await api('/api/push/subscriptions', {
    method: 'POST',
    body: { subscription: json, label: navigator.platform || '' }
  });
  if (status === 503 && data?.configured === false) {
    S.pushConfigured = false;
    return false;
  }
  if (status !== 200 && status !== 201) throw new Error(`push subscribe ${status}`);
  S.pushConfigured = true;
  S.pushSubscribed = true;
  S.pushEndpoint = subscription.endpoint || '';
  return true;
}

// Ensure this device has a browser subscription for the server VAPID
// key and that it is registered to the signed-in account. A leftover
// subscription from the old personal-Worker era carries a different
// applicationServerKey and must be dropped before re-subscribing.
async function ensurePushSubscription() {
  const publicKey = await fetchServerPushPublicKey();
  if (!publicKey) return false;
  const keyBytes = urlBase64ToUint8Array(publicKey);
  const reg = await pushRegistration();
  if (!reg?.pushManager) throw new Error('no service worker registration');
  let sub = await reg.pushManager.getSubscription().catch(() => null);
  if (sub && !applicationServerKeyMatches(sub, keyBytes)) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes
    });
  }
  return registerPushSubscription(sub);
}

// Refresh toggle state from the server + this device. When the user
// previously turned notifications on, re-register silently (heals
// subscription rotation and account switches on a shared device).
export async function refreshServerPushState({ force = false } = {}) {
  if (!S.loggedIn) { renderServerPushUi(); return; }
  if (S.pushBusy) return;
  if (!force && S.pushCheckedUserId === S.userId && S.pushConfigured !== null) {
    renderServerPushUi();
    return;
  }
  const generation = S.generation;
  const userId = S.userId;
  try {
    const { status, data } = await api('/api/push/subscriptions');
    if (!sessionIsCurrent(generation, userId)) return;
    if (status === 200) S.pushConfigured = Boolean(data?.configured);
    S.pushCheckedUserId = userId;
    if (S.pushConfigured && loadPushDesired()
      && currentPushSupport() === 'supported'
      && Notification.permission === 'granted') {
      await ensurePushSubscription().catch(() => {});
      if (!sessionIsCurrent(generation, userId)) return;
    } else if (!loadPushDesired()) {
      S.pushSubscribed = false;
      S.pushEndpoint = '';
    }
  } catch {
    // Offline etc.: keep the last known state; next foreground retries.
    S.pushCheckedUserId = null;
  }
  renderServerPushUi();
}

async function handleServerPushToggle(event) {
  const toggle = event.currentTarget;
  const wantOn = Boolean(toggle.checked);
  if (S.pushBusy) { renderServerPushUi(); return; }
  if (!S.loggedIn) { renderServerPushUi(); return; }
  const generation = S.generation;
  const userId = S.userId;
  S.pushBusy = true;
  S.pushStatusKey = null;
  renderServerPushUi();
  try {
    if (wantOn) {
      const support = currentPushSupport();
      if (support !== 'supported') {
        S.pushStatusKey = support === 'ios_pwa_required' ? 'webPushStatusIosPwa'
          : support === 'denied' ? 'webPushStatusDenied' : 'webPushStatusUnsupported';
        return;
      }
      const permission = await Notification.requestPermission();
      if (!sessionIsCurrent(generation, userId)) return;
      if (permission !== 'granted') {
        S.pushStatusKey = permission === 'denied' ? 'webPushStatusDenied' : 'serverPushHint';
        return;
      }
      const ok = await ensurePushSubscription();
      if (!sessionIsCurrent(generation, userId)) return;
      if (!ok) {
        S.pushStatusKey = 'serverPushNotConfigured';
        return;
      }
      savePushDesired(true);
      S.pushStatusKey = 'webPushStatusOn';
      S.showToast(t('toastWebPushEnabled', S.getLang()));
    } else {
      savePushDesired(false);
      const reg = await pushRegistration();
      const sub = reg?.pushManager
        ? await reg.pushManager.getSubscription().catch(() => null) : null;
      const endpoint = sub?.endpoint || S.pushEndpoint;
      if (endpoint) {
        await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint } }).catch(() => {});
      }
      if (sub) await sub.unsubscribe().catch(() => {});
      if (!sessionIsCurrent(generation, userId)) return;
      S.pushSubscribed = false;
      S.pushEndpoint = '';
      S.pushStatusKey = 'webPushStatusOff';
      S.showToast(t('toastWebPushDisabled', S.getLang()));
    }
  } catch {
    if (sessionIsCurrent(generation, userId)) {
      S.pushStatusKey = 'serverPushFailed';
      S.pushSubscribed = loadPushDesired() && S.pushSubscribed;
    }
  } finally {
    S.pushBusy = false;
    renderServerPushUi();
  }
}

// ---------------------------------------------------------------------------
// Registered-image sync (R2 via /api/images)
// Runs after board reconcile and (debounced) after local edits while
// logged in. Not logged in: images stay on this device only, as before.
// Failures never block board sync; they surface as a status line + one
// toast, and the next edit / login retries.
// ---------------------------------------------------------------------------

// Image-sync markers are kept per account (proto.26, review M6): a
// single slot lost account A's prevKeys after A->B->A, so images
// deleted elsewhere union-downloaded back. Legacy single-slot shape
// { userId, keys } migrates into byUser on first read/write.
function loadImageSyncMarkers() {
  try {
    const raw = JSON.parse(window.localStorage.getItem(IMAGE_SYNC_KEY) || 'null');
    if (raw && raw.byUser && typeof raw.byUser === 'object') return raw.byUser;
    if (raw && typeof raw.userId === 'string' && Array.isArray(raw.keys)) {
      return { [raw.userId]: raw.keys };
    }
  } catch {}
  return {};
}

function loadImageSyncMarker(userId) {
  const keys = loadImageSyncMarkers()[userId];
  return Array.isArray(keys) ? keys.filter((k) => typeof k === 'string') : [];
}

function saveImageSyncMarker(userId, keys) {
  try {
    const byUser = loadImageSyncMarkers();
    delete byUser[userId]; // re-insert to refresh recency order
    byUser[userId] = keys;
    const ids = Object.keys(byUser);
    while (ids.length > 8) delete byUser[ids.shift()];
    window.localStorage.setItem(IMAGE_SYNC_KEY, JSON.stringify({ byUser }));
    return true;
  } catch {
    return false;
  }
}

function dataUrlBytes(dataUrl) {
  const m = String(dataUrl || '').match(/^data:image\/[a-z+]+;base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  try {
    const binary = atob(m[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch { return null; }
}

async function sha256HexOfBytes(bytes) {
  if (!bytes || !window.crypto?.subtle) return '';
  try {
    const digest = await window.crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch { return ''; }
}

function scheduleImageSync(delay = SAVE_DEBOUNCE_MS) {
  if (!S.loggedIn || S.deletingAccount || S.applying) return;
  S.imageSyncDirty = true;
  clearTimeout(S.imageSyncTimer);
  S.imageSyncTimer = setTimeout(() => { syncImages(); }, delay);
}

async function syncImages() {
  if (!S.loggedIn || S.deletingAccount || S.pendingChoice || S.needsReconcile) return;
  if (S.imageSyncing) { S.imageSyncDirty = true; return; }
  const generation = S.generation;
  const userId = S.userId;
  const deviceWins = S.imageDeviceWinsUserId === userId;
  S.imageSyncing = true;
  S.imageSyncDirty = false;
  let changedLocal = false;
  let partialFailure = false;
  try {
    const listRes = await api('/api/images');
    if (!sessionIsCurrent(generation, userId)) return;
    if (listRes.status === 401) { handleSessionExpired(generation, userId); return; }
    if (!listRes.ok || !Array.isArray(listRes.data?.images)) {
      throw new Error(`images list ${listRes.status}`);
    }
    const serverImages = listRes.data.images.filter((i) => i
      && (i.kind === 'custom' || i.kind === 'bg') && isValidImageId(i.id));
    const localImages = [];
    for (const img of collectLocalImages(S.store.getState())) {
      const bytes = dataUrlBytes(img.dataUrl);
      localImages.push({
        ...img,
        size: bytes ? bytes.length : null,
        sha256: await sha256HexOfBytes(bytes)
      });
      if (!sessionIsCurrent(generation, userId)) return;
    }
    const initialLocalKeys = new Set(
      localImages.map((i) => imageSyncKey(i.kind, i.id))
    );
    const prevKeys = loadImageSyncMarker(userId);
    const plan = planImageSync({ local: localImages, server: serverImages, prevKeys, deviceWins });
    const confirmed = new Set(
      serverImages.map((i) => imageSyncKey(i.kind, i.id))
    );
    const keepInMarker = new Set(); // failed server deletions: retry next sync
    let quotaHit = false;

    for (const img of plan.deleteServer) {
      const key = imageSyncKey(img.kind, img.id);
      const res = await api(`/api/images/${img.kind}/${encodeURIComponent(img.id)}`,
        { method: 'DELETE' });
      if (!sessionIsCurrent(generation, userId)) return;
      if (res.ok || res.status === 404) confirmed.delete(key);
      else {
        // Do not swallow: keep the key in the marker so the next sync
        // retries the delete instead of downloading the image back.
        keepInMarker.add(key);
        partialFailure = true;
      }
    }
    for (const img of plan.upload) {
      const res = await api(`/api/images/${img.kind}/${encodeURIComponent(img.id)}`,
        { method: 'PUT', body: { dataUrl: img.dataUrl } });
      if (!sessionIsCurrent(generation, userId)) return;
      if (res.ok) confirmed.add(imageSyncKey(img.kind, img.id));
      else if (res.status === 413) { quotaHit = true; break; }
      else throw new Error(`image upload ${res.status}`);
    }
    const state = S.store.getState();
    const downloadedKeys = new Set();
    for (const img of plan.download) {
      const res = await api(`/api/images/${img.kind}/${encodeURIComponent(img.id)}`);
      if (!sessionIsCurrent(generation, userId)) return;
      if (!res.ok || !isValidImageDataUrl(res.data?.dataUrl)) {
        // One bad/failed download must not block the rest, and must
        // not be confirmed: it retries next sync.
        partialFailure = true;
        continue;
      }
      const mapName = img.kind === 'bg' ? 'bgImages' : 'customImages';
      if (!state[mapName] || typeof state[mapName] !== 'object') state[mapName] = {};
      state[mapName][img.id] = res.data.dataUrl;
      confirmed.add(imageSyncKey(img.kind, img.id));
      downloadedKeys.add(imageSyncKey(img.kind, img.id));
      changedLocal = true;
    }
    for (const img of plan.deleteLocal) {
      const mapName = img.kind === 'bg' ? 'bgImages' : 'customImages';
      if (state[mapName] && img.id in state[mapName]) {
        delete state[mapName][img.id];
        changedLocal = true;
      }
      confirmed.delete(imageSyncKey(img.kind, img.id));
    }
    let localSaved = true;
    if (changedLocal) {
      // Persist without re-entering sync scheduling (applying guard in
      // scheduleSave/scheduleImageSync via the store._save wrapper).
      S.applying = true;
      try { localSaved = S.store._save() === true; } finally { S.applying = false; }
      S.onBoardApplied();
    }
    // Deleted while syncing: an image that was local (or just
    // downloaded) and confirmed on the server, but is gone locally
    // now, must be deleted on the server too — otherwise the next
    // sync downloads it back (resurrection).
    const localNowKeys = collectLocalImages(S.store.getState())
      .map((i) => imageSyncKey(i.kind, i.id));
    const localNow = new Set(localNowKeys);
    for (const key of [...confirmed]) {
      if (localNow.has(key)) continue;
      if (!initialLocalKeys.has(key) && !downloadedKeys.has(key)) continue;
      const slash = key.indexOf('/');
      const kind = key.slice(0, slash);
      const id = key.slice(slash + 1);
      const res = await api(`/api/images/${kind}/${encodeURIComponent(id)}`,
        { method: 'DELETE' });
      if (!sessionIsCurrent(generation, userId)) return;
      if (res.ok || res.status === 404) confirmed.delete(key);
      else { keepInMarker.add(key); partialFailure = true; }
    }
    if (!localSaved || S.localSaveFailed) {
      // The local image set did not reach localStorage. Advancing the
      // marker would make a reload look like "deleted on this device"
      // and propagate deletions to R2. Keep the old marker; the next
      // sync re-downloads / re-deletes locally instead.
      S.imageStatusKey = 'serverImagesSyncFailed';
      if (!S.imageFailureNotified) {
        S.imageFailureNotified = true;
        S.showToast(t('serverSyncLocalSaveFailed', S.getLang()));
      }
      return;
    }
    // Marker = confirmed on server AND present locally, plus failed
    // deletions to retry. Quota-blocked uploads stay out, so they
    // retry instead of being treated as deleted elsewhere.
    const markerSaved = saveImageSyncMarker(userId, computeImageSyncMarker({
      confirmed: [...confirmed], localNow: localNowKeys, keepKeys: [...keepInMarker]
    }));
    if (!markerSaved) partialFailure = true;
    if (deviceWins && !partialFailure && !quotaHit) {
      S.imageDeviceWinsUserId = null;
    }
    if (quotaHit) {
      S.imageStatusKey = 'serverImagesTooLarge';
      if (!S.imageFailureNotified) {
        S.imageFailureNotified = true;
        S.showToast(t('serverImagesTooLarge', S.getLang()));
      }
    } else if (partialFailure) {
      S.imageStatusKey = 'serverImagesSyncFailed';
      if (!S.imageFailureNotified) {
        S.imageFailureNotified = true;
        S.showToast(t('serverImagesSyncFailed', S.getLang()));
      }
      // Delayed retry so a transient delete/download failure heals
      // without waiting for the next edit; not immediate (no loop).
      clearTimeout(S.imageRetryTimer);
      S.imageRetryTimer = setTimeout(() => {
        if (sessionIsCurrent(generation, userId)) scheduleImageSync(0);
      }, 30000);
    } else {
      S.imageStatusKey = 'serverImagesSynced';
      S.imageFailureNotified = false;
    }
  } catch {
    if (!sessionIsCurrent(generation, userId)) return;
    S.imageStatusKey = 'serverImagesSyncFailed';
    if (!S.imageFailureNotified) {
      S.imageFailureNotified = true;
      S.showToast(t('serverImagesSyncFailed', S.getLang()));
    }
  } finally {
    if (sessionIsCurrent(generation, userId)) {
      S.imageSyncing = false;
      renderServerSyncUi();
      if (S.imageSyncDirty) scheduleImageSync(0);
    }
  }
}

// ---------------------------------------------------------------------------
// Account deletion (settings card -> confirmation modal -> logged out)
// ---------------------------------------------------------------------------

function renderDeleteAccountModal(lang) {
  const L = lang || S.getLang();
  const title = $('#server-delete-account-title');
  if (title) title.textContent = t('serverDeleteAccountTitle', L);
  const body = $('#server-delete-account-body');
  if (body) body.textContent = t('serverDeleteAccountBody', L);
  const understandLabel = $('#server-delete-account-understand-label');
  if (understandLabel) understandLabel.textContent = t('serverDeleteAccountUnderstand', L);
  const chk = $('#chk-server-delete-account-understand');
  if (chk) chk.disabled = S.deletingAccount;
  const confirmBtn = $('#btn-server-delete-account-confirm');
  if (confirmBtn) {
    confirmBtn.textContent = t(
      S.deletingAccount ? 'serverDeleteAccountDeleting' : 'serverDeleteAccountConfirmBtn', L
    );
    confirmBtn.disabled = S.deletingAccount || !(chk && chk.checked);
  }
  const cancelBtn = $('#btn-server-delete-account-cancel');
  if (cancelBtn) {
    cancelBtn.textContent = t('btnCancel', L);
    cancelBtn.disabled = S.deletingAccount;
  }
}

function openDeleteAccountModal() {
  if (!S.loggedIn || S.deletingAccount) return;
  const modal = $('#modal-server-delete-account');
  if (!modal) return;
  const chk = $('#chk-server-delete-account-understand');
  if (chk) chk.checked = false;
  const errorEl = $('#server-delete-account-error');
  if (errorEl) { errorEl.hidden = true; errorEl.textContent = ''; }
  renderDeleteAccountModal();
  modal.hidden = false;
  S.syncModalLock();
}

function closeDeleteAccountModal() {
  if (S.deletingAccount) return; // never dismiss mid-deletion
  const modal = $('#modal-server-delete-account');
  if (modal) modal.hidden = true;
  S.syncModalLock();
}

async function handleDeleteAccount() {
  if (!S.loggedIn || S.deletingAccount) return;
  const chk = $('#chk-server-delete-account-understand');
  if (!chk?.checked) return;
  const generation = S.generation;
  const userId = S.userId;
  S.deletingAccount = true;
  const errorEl = $('#server-delete-account-error');
  if (errorEl) { errorEl.hidden = true; errorEl.textContent = ''; }
  renderServerSyncUi();
  // Stop pending/in-flight writes from landing after the deletion
  // (scheduleSave/putBoard also refuse to start while deletingAccount).
  clearTimeout(S.saveTimer);
  clearTimeout(S.imageSyncTimer);
  while (S.saving || S.reading || S.imageSyncing) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (!sessionIsCurrent(generation, userId)) return;
  }
  let res = null;
  try {
    res = await api('/api/account', { method: 'DELETE', body: { confirm: 'DELETE' } });
  } catch { /* network failure: handled below as a retryable failure */ }
  if (!sessionIsCurrent(generation, userId)) return;
  if (res?.ok) {
    // Same local cleanup as an explicit logout (the server already
    // invalidated every session and cleared the cookie): drop the
    // token/marker and suppress the automatic login check until the
    // user signs in again, which creates a fresh empty account. The
    // list on this device is intentionally left untouched.
    try { window.localStorage.setItem(LOGGED_OUT_KEY, '1'); } catch {}
    S.marker = null;
    try { window.localStorage.removeItem(MARKER_KEY); } catch {}
    try { window.localStorage.removeItem(IMAGE_SYNC_KEY); } catch {}
    try { window.google?.accounts?.id?.disableAutoSelect(); } catch {}
    saveSessionToken('');
    clearSessionState(); // also closes the modal, bumps generation
    S.remaining = null;
    S.limit = null;
    S.loginStatusKey = 'serverDeleteAccountDone';
    S.syncStatusKey = null;
    S.readStatusKey = null;
    S.sharePanel = null;
    renderServerSyncUi();
    S.onLoginStateChanged(S.loggedIn);
    S.showToast(t('serverDeleteAccountDone', S.getLang()));
    return;
  }
  S.deletingAccount = false;
  if (res?.status === 401) {
    // Session already dead (e.g. deleted on another device): fall back
    // to the logged-out state instead of offering a retry that cannot
    // authenticate. The account may or may not be gone, so no "done".
    closeDeleteAccountModal();
    handleSessionExpired();
    S.showToast(t('serverDeleteAccountFailed', S.getLang()));
    return;
  }
  // Retryable failure: keep the modal open with the error, and resume
  // syncing any edits that were held back during the attempt.
  if (errorEl) {
    errorEl.textContent = t('serverDeleteAccountFailed', S.getLang());
    errorEl.hidden = false;
  }
  renderServerSyncUi();
  if (S.dirty && !S.pendingChoice) scheduleSave(0);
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
  const generation = S.generation;
  const userId = S.userId;
  S.reading = true;
  S.readStartedAt = Date.now();
  S.readStatusKey = 'serverReadReading';
  S.readStatusVars = { sec: 0 };
  S.readPointsUsed = null;
  renderServerSyncUi();
  clearInterval(S.readTimer);
  S.readTimer = setInterval(() => {
    if (!S.reading) return;
    S.readStatusVars = { sec: Math.floor((Date.now() - S.readStartedAt) / 1000) };
    renderServerSyncUi();
  }, 1000);
  try {
    const images = await filesToReadImages(S.readFiles);
    if (!sessionIsCurrent(generation, userId)) return;
    // Reading effort is fixed server-side (proto.26); the client no
    // longer sends an effort switch.
    const { status, data } = await api('/api/read', { method: 'POST', body: { images, tz: deviceTimeZone() } });
    if (!sessionIsCurrent(generation, userId)) return;
    if (status === 200 && data?.ok) {
      if (Number.isInteger(data.limit)) S.limit = data.limit;
      if (Number.isInteger(data.remaining)) S.remaining = data.remaining;
      else if (Number.isInteger(data.limit) && Number.isInteger(data.used)) {
        S.remaining = Math.max(0, data.limit - data.used);
      }
      S.readPointsUsed = Number.isInteger(data.pointsUsed) ? data.pointsUsed : null;
      const csv = extractCsvText(data.text);
      const textarea = $('#input-bulk-csv');
      if (textarea) {
        textarea.value = csv || String(data.text || '');
        // Same path as pasting the AI answer: preview renders from input.
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        // Same as pasting the AI answer: jump to the preview list once it
        // has rendered (parsing is debounced and async, so poll briefly).
        // Primary scroll happens in ui-host after the preview renders
        // (pending flag on the result event below); this is a fallback
        // that waits for actual preview rows, up to ~15s for slow parses.
        let tries = 0;
        const scrollToPreview = () => {
          const preview = $('#bulk-csv-preview');
          if (preview && preview.querySelector('.csv-row')) {
            ($('#bulk-import-row-top') || preview).scrollIntoView({ behavior: 'smooth', block: 'start' });
          } else if (++tries < 60) {
            setTimeout(scrollToPreview, 250);
          }
        };
        setTimeout(scrollToPreview, 800);
      }
      const uncertainCount = Number.isInteger(data.uncertainCount) ? data.uncertainCount : 0;
      S.readStatusKey = !csv ? 'serverReadNoCsv'
        : uncertainCount > 0 ? 'serverReadDoneUncertain' : 'serverReadDone';
      S.readStatusVars = { n: uncertainCount };
      // Hand the uncertainty notes to the preview so it can mark the
      // rows they refer to (ui-host listens for this event).
      try {
        window.dispatchEvent(new CustomEvent('poketrade:server-read-result', {
          detail: { uncertainCount, uncertainNotes: extractUncertainNotes(data.text) }
        }));
      } catch {}
    } else if (status === 429) {
      // A failure-limit 429 can still have points remaining.
      S.remaining = Number.isInteger(data?.remaining) ? data.remaining : 0;
      if (Number.isInteger(data?.limit)
          && !String(data?.error || '').includes('failure')) S.limit = data.limit;
      S.readStatusKey = 'serverReadLimit';
      S.readStatusVars = {};
    } else if (status === 401) {
      handleSessionExpired();
      S.readStatusKey = 'serverReadNeedLogin';
      S.readStatusVars = {};
    } else if (status === 413) {
      S.readStatusKey = 'serverReadTooLarge';
      S.readStatusVars = {};
    } else if (status === 400) {
      S.readStatusKey = 'serverReadBadImage';
      S.readStatusVars = {};
    } else if (status === 502 || status === 503) {
      if (Number.isInteger(data?.remaining)) S.remaining = data.remaining;
      if (Number.isInteger(data?.limit)) S.limit = data.limit;
      S.readPointsUsed = Number.isInteger(data?.pointsUsed) ? data.pointsUsed : null;
      S.readStatusKey = 'serverReadServerError';
      S.readStatusVars = {};
    } else {
      S.readStatusKey = 'serverReadFailed';
      S.readStatusVars = {};
    }
  } catch (err) {
    if (!sessionIsCurrent(generation, userId)) return;
    S.readStatusKey = err?.message === 'images too large' ? 'serverReadTooLarge'
      : err?.message === 'bad image' ? 'serverReadBadImage'
      : 'serverReadFailed';
    S.readStatusVars = {};
  } finally {
    S.reading = false;
    clearInterval(S.readTimer);
    S.readTimer = null;
    renderServerSyncUi();
  }
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Server share QR + guest inbox (proto.15, phase 3)
// A logged-in host issues a share: the frozen host-QR token snapshot is
// stored on the server under an unguessable share_id (22 chars, 128-bit)
// and the QR carries only ?s=<shareId>. Guests need no login: the same id
// is the capability for viewing the board and submitting to the host's
// server inbox. The synced board payload is never shared as-is (it holds
// trainer name / friend code); only the privacy-strict host token goes up.
// Personal-KV issuance was abolished in proto.16; guest-side reading of
// already-printed b=/ib= QRs remains in ui-guest/media-sync.
// ---------------------------------------------------------------------------

export const SHARE_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const SHARE_CACHE_KEY = IS_PROTO ? 'poketrade_proto_server_share_v1' : 'poketrade_server_share_v1';

export function isServerLoggedIn() { return Boolean(S.loggedIn); }
export function hasPendingServerChoice() {
  return Boolean(S.loggedIn && S.pendingChoice
    && sessionIsCurrent(S.pendingChoice.generation, S.pendingChoice.userId));
}
export function getServerUserId() { return S.loggedIn ? S.userId : null; }
export function isValidShareId(id) { return SHARE_ID_RE.test(String(id || '')); }

// Snapshot stored in a share: same shape the personal-KV cloud board used
// ({ v:2, d:<host token>, c:<catalogRef> }), so guest decoding is shared.
// proto.19 adds m:<media bundle> — the host's custom/background images
// for the listed items, in the personal-KV media bundle shape — so the
// guest screen shows them again (silhouette mode still hides them:
// resolveCustomImage/resolveBgImage gate inline images). Shares issued
// before proto.19 have no m and parse exactly as before.
export const MAX_SHARE_PAYLOAD_BYTES = 512 * 1024;

export function sanitizeShareMediaBundle(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!raw.imgs || typeof raw.imgs !== 'object' || Array.isArray(raw.imgs)) return null;
  const imgs = {};
  for (const [k, v] of Object.entries(raw.imgs)) {
    if (isValidImageId(k) && isValidImageDataUrl(v)) imgs[k] = v;
  }
  if (!Object.keys(imgs).length) return null;
  const rows = (list) => (Array.isArray(list) ? list : [])
    .filter((r) => Array.isArray(r) && Number.isInteger(r[0]) && r[0] >= 0)
    .map((r) => [r[0], imgs[r[1]] ? String(r[1]) : '', imgs[r[2]] ? String(r[2]) : ''])
    .filter((r) => r[1] || r[2]);
  const w = rows(raw.w);
  const o = rows(raw.o);
  if (!w.length && !o.length) return null;
  const used = new Set([...w, ...o].flatMap((r) => [r[1], r[2]]).filter(Boolean));
  for (const k of Object.keys(imgs)) if (!used.has(k)) delete imgs[k];
  return { v: 1, imgs, w, o };
}

export function buildSharePayload(token, catalogRef = '', mediaBundle = null) {
  const payload = { v: 2, d: String(token || ''), c: String(catalogRef || '') };
  const m = sanitizeShareMediaBundle(mediaBundle);
  if (m) payload.m = m;
  return payload;
}

function sharePayloadBytes(payload) {
  return new TextEncoder().encode(JSON.stringify(payload)).length;
}

// Fit the media bundle into the server's 512KB share-payload cap.
// Overflow policy: images are compressed first (caller), then dropped
// largest-first until the payload fits; the QR itself is always issued
// (a share without some images beats no QR / a 413). Returns the fitted
// bundle (or null) plus included/dropped image counts for the host toast.
export function fitShareMediaBundle(token, catalogRef, mediaBundle) {
  const bundle = sanitizeShareMediaBundle(mediaBundle);
  if (!bundle) return { bundle: null, included: 0, dropped: 0 };
  const total = Object.keys(bundle.imgs).length;
  const work = { v: 1, imgs: { ...bundle.imgs }, w: bundle.w.map((r) => [...r]), o: bundle.o.map((r) => [...r]) };
  let dropped = 0;
  while (Object.keys(work.imgs).length
      && sharePayloadBytes(buildSharePayload(token, catalogRef, work)) > MAX_SHARE_PAYLOAD_BYTES) {
    const largest = Object.entries(work.imgs).sort((a, b) => b[1].length - a[1].length)[0][0];
    delete work.imgs[largest];
    dropped++;
    for (const list of [work.w, work.o]) {
      for (const row of list) {
        if (row[1] === largest) row[1] = '';
        if (row[2] === largest) row[2] = '';
      }
    }
    work.w = work.w.filter((r) => r[1] || r[2]);
    work.o = work.o.filter((r) => r[1] || r[2]);
  }
  const fitted = sanitizeShareMediaBundle(work);
  return { bundle: fitted, included: fitted ? Object.keys(fitted.imgs).length : 0, dropped: total - (fitted ? Object.keys(fitted.imgs).length : 0) };
}
export function parseSharePayload(payload) {
  if (typeof payload === 'string') {
    const raw = payload.trim();
    if (raw.startsWith('{')) {
      try {
        const inner = JSON.parse(raw);
        if (inner && typeof inner.d === 'string' && inner.d.trim()) {
          return { token: inner.d.trim(), catalogRef: typeof inner.c === 'string' ? inner.c.trim() : '', mediaBundle: sanitizeShareMediaBundle(inner.m) };
        }
      } catch { /* fall through: treat as bare token */ }
    }
    return raw ? { token: raw, catalogRef: '', mediaBundle: null } : null;
  }
  if (payload && typeof payload === 'object' && typeof payload.d === 'string' && payload.d.trim()) {
    return { token: payload.d.trim(), catalogRef: typeof payload.c === 'string' ? payload.c.trim() : '', mediaBundle: sanitizeShareMediaBundle(payload.m) };
  }
  return null;
}

function shareReason(status) {
  if (status === 401) return 'login_required';
  if (status === 410) return 'expired';
  if (status === 404) return 'not_found';
  if (status === 429) return 'too_many';
  if (status === 413) return 'too_large';
  return 'http';
}

async function authedApi(path, opts) {
  const generation = S.generation;
  const userId = S.userId;
  try {
    const { status, ok, data } = await api(path, opts);
    const stale = !sessionIsCurrent(generation, userId);
    // 401 for the previous account must not drop the new session.
    if (status === 401 && !stale) handleSessionExpired(generation, userId);
    return { status, ok, data, stale };
  } catch {
    return { status: 0, ok: false, data: null, stale: !sessionIsCurrent(generation, userId) };
  }
}

// Guest endpoints: no session cookie / bearer token is sent, so a guest
// who happens to be logged in does not identify themselves to the host's
// share. share_id alone is the capability.
async function guestApi(path, { method = 'GET', body = null } = {}) {
  try {
    const res = await fetch(`${SERVER_BASE_URL}${path}`, {
      method,
      credentials: 'omit',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    let data = null;
    try { data = await res.json(); } catch {}
    return { status: res.status, ok: res.ok, data };
  } catch {
    return { status: 0, ok: false, data: null };
  }
}

export async function createServerShare({ payload, ttlSeconds, label = null } = {}) {
  if (!S.loggedIn) return { ok: false, reason: 'login_required' };
  const ttl = Math.max(60, Math.min(90 * 24 * 60 * 60, Math.round(Number(ttlSeconds) || 86400)));
  const { status, ok, data, stale } = await authedApi('/api/shares', {
    method: 'POST',
    body: { payload, ttlSeconds: ttl, ...(label ? { label: String(label).slice(0, 100) } : {}) }
  });
  if (stale) return { ok: false, status, reason: 'session_changed' };
  if (!ok || !isValidShareId(data?.shareId)) {
    return { ok: false, status, reason: status ? shareReason(status) : 'network' };
  }
  return {
    ok: true, shareId: data.shareId, rev: data.rev ?? null,
    createdAt: Number(data.createdAt) || Date.now(),
    expiresAt: Number(data.expiresAt) || (Date.now() + ttl * 1000),
    ttlSeconds: Number(data.ttlSeconds) || ttl
  };
}

function loadShareCache() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SHARE_CACHE_KEY) || 'null');
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch { return null; }
}
function saveShareCache(entry) {
  try { window.localStorage.setItem(SHARE_CACHE_KEY, JSON.stringify(entry)); } catch {}
}

// Issue (or reuse) a share for this exact snapshot + TTL. Reuse mirrors
// the cloud-board rule (identical payload, same TTL, >=70% lifetime left)
// so reopening the QR modal does not burn the 50-active-share cap. The
// cache is keyed by account, so an account switch never reuses a share
// owned by the previous login.
export async function ensureServerShare({ payloadToken, catalogRef = '', mediaBundle = null, ttlSeconds, minRemainingMs = 0, label = null } = {}) {
  if (!S.loggedIn) return { ok: false, reason: 'login_required' };
  const generation = S.generation;
  const userId = S.userId;
  const token = String(payloadToken || '').trim();
  if (!token) return { ok: false, reason: 'no_payload' };
  const ttl = Math.max(60, Math.min(90 * 24 * 60 * 60, Math.round(Number(ttlSeconds) || 86400)));
  const fitted = fitShareMediaBundle(token, catalogRef, mediaBundle);
  const payload = buildSharePayload(token, catalogRef, fitted.bundle);
  const mediaInfo = { mediaIncluded: fitted.included, mediaDropped: fitted.dropped };
  const hash = payloadFingerprint({ payload, ttl });
  const now = Date.now();
  const minRem = Math.max(60000, Number(minRemainingMs) || Math.round(ttl * 0.7 * 1000));
  const cached = loadShareCache();
  if (cached && cached.userId === userId && cached.hash === hash
      && isValidShareId(cached.shareId) && Number(cached.expiresAt) - now >= minRem) {
    return {
      ok: true, reused: true, shareId: cached.shareId, ...mediaInfo,
      createdAt: Number(cached.createdAt) || now,
      expiresAt: Number(cached.expiresAt), ttlSeconds: ttl
    };
  }
  const created = await createServerShare({ payload, ttlSeconds: ttl, label });
  if (!sessionIsCurrent(generation, userId)) {
    // Issued under the previous account; never hand it to (or cache it
    // for) the new session — its inbox would go to the old account.
    return { ok: false, reason: 'session_changed', ...mediaInfo };
  }
  if (created.ok) {
    saveShareCache({
      userId, hash, shareId: created.shareId,
      createdAt: created.createdAt, expiresAt: created.expiresAt, ttlSeconds: ttl
    });
  }
  return { ...created, ...mediaInfo };
}

export async function listServerShares(limit = 50) {
  const { status, ok, data, stale } = await authedApi(`/api/shares?limit=${limit}`);
  if (stale) return { ok: false, status, reason: 'session_changed', shares: [] };
  if (!ok || !Array.isArray(data?.shares)) {
    return { ok: false, status, reason: status ? shareReason(status) : 'network', shares: [] };
  }
  return { ok: true, shares: data.shares };
}

export async function revokeServerShare(shareId) {
  if (!isValidShareId(shareId)) return { ok: false, reason: 'not_found' };
  const { status, ok, stale } = await authedApi(`/api/shares/${encodeURIComponent(shareId)}`, { method: 'DELETE' });
  if (stale) return { ok: false, status, reason: 'session_changed' };
  if (ok) {
    const cached = loadShareCache();
    if (cached?.shareId === shareId) saveShareCache({ ...cached, expiresAt: 0 });
  }
  return { ok, status, reason: ok ? '' : (status ? shareReason(status) : 'network') };
}

export async function fetchServerShare(shareId) {
  if (!isValidShareId(shareId)) return { ok: false, reason: 'invalid_ref' };
  const { status, ok, data } = await guestApi(`/api/shares/${encodeURIComponent(shareId)}`);
  if (!ok) return { ok: false, status, reason: status ? shareReason(status) : 'network' };
  const parsed = parseSharePayload(data?.payload);
  if (!parsed) return { ok: false, status, reason: 'bad_response' };
  return {
    ok: true, shareId, payload: parsed.token, catalogRef: parsed.catalogRef, mediaBundle: parsed.mediaBundle || null,
    label: data.label ?? null,
    createdAt: Number(data.createdAt) || 0, expiresAt: Number(data.expiresAt) || 0
  };
}

export async function submitServerShareInbox(shareId, returnPayload) {
  if (!isValidShareId(shareId)) return { ok: false, reason: 'invalid_ref' };
  const { status, ok, data } = await guestApi(
    `/api/shares/${encodeURIComponent(shareId)}/inbox`,
    { method: 'POST', body: { payload: String(returnPayload || '') } }
  );
  if (!ok) return { ok: false, status, reason: status ? shareReason(status) : 'network' };
  return { ok: true, id: data?.id || '', duplicate: Boolean(data?.duplicate) };
}

export async function listServerInbox({ limit = 200, unreadOnly = false } = {}) {
  const q = `limit=${Math.max(1, Math.min(200, limit))}${unreadOnly ? '&unreadOnly=1' : ''}`;
  const { status, ok, data, stale } = await authedApi(`/api/inbox?${q}`);
  if (stale) return { ok: false, status, reason: 'session_changed', items: [], unreadCount: 0 };
  if (!ok || !Array.isArray(data?.items)) {
    return { ok: false, status, reason: status ? shareReason(status) : 'network', items: [], unreadCount: 0 };
  }
  return { ok: true, items: data.items, unreadCount: Number(data.unreadCount) || 0 };
}

export async function markServerInboxRead(id) {
  const { status, ok, stale } = await authedApi(`/api/inbox/${encodeURIComponent(id)}/read`, { method: 'POST', body: {} });
  if (stale) return { ok: false, status, reason: 'session_changed' };
  return { ok, status, reason: ok ? '' : (status ? shareReason(status) : 'network') };
}

export async function deleteServerInbox(id) {
  const { status, ok, stale } = await authedApi(`/api/inbox/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (stale) return { ok: false, status, reason: 'session_changed' };
  return { ok, status, reason: ok ? '' : (status ? shareReason(status) : 'network') };
}


// --- Server backup slots (proto.16; replaces personal-KV cloud backup) ---
// The payload is the same cloud-lite backup JSON object the personal-KV
// slots stored (inline images stripped by store.exportCloudBackupJson).
// Listing returns metadata only; restore fetches one slot's payload.
function backupReason(status) {
  if (status === 401) return 'login_required';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 413) return 'too_large';
  return 'http';
}

// Server backup cap (lowered server-side to ~1.9MB in proto.26).
// Pre-check locally so the reason is shown without a round trip.
export const MAX_BACKUP_BYTES = 1900000;

export async function listServerBackups() {
  if (!S.loggedIn) return { ok: false, reason: 'login_required', slots: [] };
  const { status, ok, data, stale } = await authedApi('/api/backup');
  if (stale) return { ok: false, status, reason: 'session_changed', slots: [] };
  if (!ok || !Array.isArray(data?.slots)) {
    return { ok: false, status, reason: status ? backupReason(status) : 'network', slots: [] };
  }
  // Normalize rev (optimistic lock) into metadata wherever the server
  // puts it (slot.rev or slot.metadata.rev).
  const slots = data.slots.map((slot) => {
    if (!slot || typeof slot !== 'object') return slot;
    const rev = Number.isInteger(slot.rev) ? slot.rev
      : (Number.isInteger(slot.metadata?.rev) ? slot.metadata.rev : null);
    return rev === null ? slot : { ...slot, metadata: { ...(slot.metadata || {}), rev } };
  });
  return { ok: true, slots };
}

export async function saveServerBackup(slot, { label = '', backupJson = '', rev = null } = {}) {
  if (!S.loggedIn) return { ok: false, reason: 'login_required' };
  let payload = null;
  try { payload = JSON.parse(String(backupJson || '')); } catch { return { ok: false, reason: 'bad_payload' }; }
  if (!payload || typeof payload !== 'object') return { ok: false, reason: 'bad_payload' };
  const bytes = new TextEncoder().encode(JSON.stringify(payload)).length;
  if (bytes > MAX_BACKUP_BYTES) {
    return { ok: false, status: 413, reason: 'too_large', bytes, limit: MAX_BACKUP_BYTES };
  }
  const { status, ok, data, stale } = await authedApi(`/api/backup/${slot}`, {
    method: 'PUT',
    body: {
      label: String(label || '').slice(0, 100),
      payload,
      // Optimistic lock: send the rev seen at listing time (both
      // field spellings; the server picks the one it checks). A 409
      // means another device saved first — caller refreshes + guides.
      ...(Number.isInteger(rev) ? { rev, expectedRev: rev } : {})
    }
  });
  if (stale) return { ok: false, status, reason: 'session_changed' };
  if (!ok) return { ok: false, status, reason: status ? backupReason(status) : 'network', bytes, limit: MAX_BACKUP_BYTES };
  const wants = payload.data?.wants;
  const offers = payload.data?.offers;
  return {
    ok: true,
    metadata: {
      label: data?.label || label || '',
      savedAt: Number(data?.updatedAt) || Date.now(),
      updatedAt: Number(data?.updatedAt) || Date.now(),
      wantCount: Array.isArray(wants) ? wants.length : 0,
      offerCount: Array.isArray(offers) ? offers.length : 0,
      bytes,
      rev: Number.isInteger(data?.rev) ? data.rev : null
    }
  };
}

export async function downloadServerBackup(slot) {
  if (!S.loggedIn) return { ok: false, reason: 'login_required' };
  const { status, ok, data, stale } = await authedApi(`/api/backup/${slot}`);
  if (stale) return { ok: false, status, reason: 'session_changed' };
  if (!ok) return { ok: false, status, reason: status ? backupReason(status) : 'network' };
  if (!data?.payload || typeof data.payload !== 'object') return { ok: false, reason: 'not_found' };
  return {
    ok: true,
    jsonText: JSON.stringify(data.payload),
    label: data.label || data.payload.backupLabel || '',
    updatedAt: Number(data.updatedAt) || 0,
    rev: Number.isInteger(data.rev) ? data.rev : null
  };
}

export async function deleteServerBackup(slot) {
  if (!S.loggedIn) return { ok: false, reason: 'login_required' };
  const { status, ok, stale } = await authedApi(`/api/backup/${slot}`, { method: 'DELETE' });
  if (stale) return { ok: false, status, reason: 'session_changed' };
  return { ok, status, reason: ok ? '' : (status ? backupReason(status) : 'network') };
}

// --- Settings panel: issued shares (revoke) + server inbox (read/delete) ---
function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
function fmtPanelDate(ms) {
  const d = new Date(Number(ms) || 0);
  if (Number.isNaN(d.getTime()) || !ms) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export async function refreshServerSharePanel() {
  if (!S.loggedIn) { S.sharePanel = null; renderServerSharePanel(); return; }
  const generation = S.generation;
  const userId = S.userId;
  S.sharePanel = {
    ...(S.sharePanel?.userId === userId ? S.sharePanel : {}),
    userId, loading: true, error: false
  };
  renderServerSharePanel();
  const [sharesRes, inboxRes] = await Promise.all([listServerShares(50), listServerInbox({ limit: 50 })]);
  if (!sessionIsCurrent(generation, userId)) return;
  S.sharePanel = {
    userId,
    loading: false,
    error: !(sharesRes.ok && inboxRes.ok),
    shares: sharesRes.shares || [],
    inbox: inboxRes.items || [],
    unreadCount: inboxRes.unreadCount || 0
  };
  renderServerSharePanel();
}

async function handleSharePanelClick(e) {
  const btn = e.target.closest('[data-share-action]');
  if (!btn || btn.disabled) return;
  const action = btn.dataset.shareAction;
  const id = btn.dataset.shareId || '';
  btn.disabled = true;
  const generation = S.generation;
  const userId = S.userId;
  try {
    if (action === 'revoke') {
      if (!window.confirm(t('serverShareRevokeConfirm', S.getLang()))) return;
      await revokeServerShare(id);
    } else if (action === 'read') {
      await markServerInboxRead(id);
    } else if (action === 'delete') {
      if (!window.confirm(t('serverInboxDeleteConfirm', S.getLang()))) return;
      await deleteServerInbox(id);
    } else return;
    if (!sessionIsCurrent(generation, userId)) return;
    await refreshServerSharePanel();
  } finally {
    btn.disabled = false;
  }
}

function renderServerSharePanel(lang) {
  const panel = $('#server-share-panel');
  if (!panel) return;
  const L = lang || S.getLang();
  panel.hidden = !S.loggedIn;
  if (!S.loggedIn) return;
  const title = $('#server-share-title');
  if (title) title.textContent = t('serverShareTitle', L);
  const hint = $('#server-share-hint');
  if (hint) hint.textContent = t('serverShareHint', L);
  const refreshBtn = $('#btn-server-share-refresh');
  if (refreshBtn) {
    refreshBtn.textContent = t('serverShareRefreshBtn', L);
    refreshBtn.disabled = Boolean(S.sharePanel?.loading);
  }
  const body = $('#server-share-body');
  if (!body) return;
  const st = S.sharePanel;
  if (!st || st.userId !== S.userId) { body.innerHTML = ''; return; }
  if (st.loading && !st.shares) {
    body.innerHTML = `<p class="field-help">${escHtml(t('serverShareLoading', L))}</p>`;
    return;
  }
  if (st.error) {
    body.innerHTML = `<p class="field-help">${escHtml(t('serverShareLoadError', L))}</p>`;
    return;
  }
  const shares = (st.shares || []).filter((x) => x.status === 'active');
  const inbox = st.inbox || [];
  const shareRows = shares.length ? shares.map((x) => `
    <div class="server-share-row">
      <span>${escHtml(t('serverShareRow', L, { dt: fmtPanelDate(x.expiresAt), n: x.inboxCount || 0 }))}${x.unreadCount ? ` · ${escHtml(t('serverInboxUnreadBadge', L, { n: x.unreadCount }))}` : ''}</span>
      <button class="btn btn-ghost btn-sm" type="button" data-share-action="revoke" data-share-id="${escHtml(x.shareId)}">${escHtml(t('serverShareRevokeBtn', L))}</button>
    </div>`).join('')
    : `<p class="field-help">${escHtml(t('serverShareEmpty', L))}</p>`;
  const inboxRows = inbox.length ? inbox.map((x) => `
    <div class="server-share-row">
      <span>${escHtml(fmtPanelDate(x.createdAt))}${x.readAt ? '' : ` · ${escHtml(t('serverInboxUnreadBadge', L, { n: 1 }))}`}</span>
      <span class="server-share-row-btns">
        ${x.readAt ? '' : `<button class="btn btn-ghost btn-sm" type="button" data-share-action="read" data-share-id="${escHtml(x.id)}">${escHtml(t('serverInboxReadBtn', L))}</button>`}
        <button class="btn btn-ghost btn-sm" type="button" data-share-action="delete" data-share-id="${escHtml(x.id)}">${escHtml(t('serverInboxDeleteBtn', L))}</button>
      </span>
    </div>`).join('')
    : `<p class="field-help">${escHtml(t('serverInboxEmpty', L))}</p>`;
  body.innerHTML = `
    <div class="field-label">${escHtml(t('serverShareListTitle', L, { n: shares.length }))}</div>
    ${shareRows}
    <div class="field-label" style="margin-top:8px;">${escHtml(t('serverInboxListTitle', L, { n: st.unreadCount || 0 }))}</div>
    ${inboxRows}`;
}

export async function initServerSync({ store, showToast, onBoardApplied, syncModalLock, getLang, onLoginStateChanged }) {
  if (S.initialized) return;
  S.initialized = true;
  S.store = store;
  if (typeof showToast === 'function') S.showToast = showToast;
  if (typeof onBoardApplied === 'function') S.onBoardApplied = onBoardApplied;
  if (typeof syncModalLock === 'function') S.syncModalLock = syncModalLock;
  if (typeof getLang === 'function') S.getLang = getLang;
  if (typeof onLoginStateChanged === 'function') S.onLoginStateChanged = onLoginStateChanged;
  S.marker = loadMarker();

  // Any store save may be a board change; scheduleSave compares the payload
  // fingerprint, so settings-only saves do not hit the server.
  const originalSave = store._save.bind(store);
  store._save = (...args) => {
    const result = originalSave(...args);
    // Track whether the board actually reached localStorage; marker
    // advancement and the "saved" label depend on it (see setMarker).
    S.localSaveFailed = result !== true;
    scheduleSave();
    scheduleImageSync();
    return result;
  };

  $('#btn-server-logout')?.addEventListener('click', handleLogout);
  for (const btn of document.querySelectorAll('.btn-line-login')) {
    btn.addEventListener('click', () => startLineAuth('login'));
  }
  $('#btn-line-link')?.addEventListener('click', () => startLineAuth('link'));
  $('#toggle-server-push')?.addEventListener('change', handleServerPushToggle);
  $('#btn-server-push-test')?.addEventListener('click', handleServerPushTest);
  $('#btn-server-delete-account')?.addEventListener('click', openDeleteAccountModal);
  $('#btn-server-delete-account-cancel')?.addEventListener('click', closeDeleteAccountModal);
  $('#btn-server-delete-account-confirm')?.addEventListener('click', handleDeleteAccount);
  $('#chk-server-delete-account-understand')?.addEventListener('change', () => renderDeleteAccountModal());
  $('#modal-server-delete-account')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeDeleteAccountModal();
  });
  $('#btn-server-share-refresh')?.addEventListener('click', () => refreshServerSharePanel());
  $('#server-share-panel')?.addEventListener('click', handleSharePanelClick);
  $('#btn-server-choice-review')?.addEventListener('click', openChoiceModal);
  $('#btn-server-choice-server')?.addEventListener('click', () => {
    const pending = S.pendingChoice;
    if (!pending || !sessionIsCurrent(pending.generation, pending.userId)) {
      closeChoiceModal();
      return;
    }
    closeChoiceModal();
    if (applyServerPayload(
      pending.serverPayload, pending.serverRev, pending.generation, pending.userId
    )) {
      S.showToast(t('serverBoardApplied', S.getLang()));
    }
  });
  $('#btn-server-choice-device')?.addEventListener('click', async () => {
    const pending = S.pendingChoice;
    if (!pending || !sessionIsCurrent(pending.generation, pending.userId)) {
      closeChoiceModal();
      return;
    }
    // An empty device overwriting a non-empty server board (the classic
    // new-phone accident) needs a second, explicit confirmation tap.
    const localPayload = buildBoardPayload(S.store.getState());
    if (!S.choiceConfirmArmed
      && isEmptyBoardPayload(localPayload)
      && !isEmptyBoardPayload(pending.serverPayload)) {
      S.choiceConfirmArmed = true;
      openChoiceModal();
      return;
    }
    S.pendingChoice = null;
    S.choiceConfirmArmed = false;
    // "Use this device" also wins for images/labels: the next image
    // sync deletes server-only images instead of union-downloading
    // them, and the board payload (with device labels) overwrites.
    S.imageDeviceWinsUserId = pending.userId;
    closeChoiceModal();
    await putBoard(pending.serverRev);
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
  $('#btn-server-read-open-ext')?.addEventListener('click', () => {
    const details = $('#bulk-other-methods');
    if (!details) return;
    details.open = true;
    ($('#bulk-ext-ai-section') || details).scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  window.addEventListener('online', () => {
    if (S.needsMeCheck || S.needsReconcile) scheduleSyncRetry(true);
    else if (S.loggedIn && S.dirty && !S.pendingChoice) scheduleSave(0);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (S.needsMeCheck || S.needsReconcile) scheduleSyncRetry(true);
      else if (S.loggedIn && S.dirty && !S.pendingChoice) scheduleSave(0);
    } else if (document.visibilityState === 'hidden'
      && S.loggedIn && S.dirty && !S.pendingChoice && !S.needsReconcile && !S.saving) {
      clearTimeout(S.saveTimer);
      putBoard(S.rev);
    }
  });

  renderServerSyncUi();

  // Re-render the GIS button when the app theme flips (manual toggle or
  // system change), so it never stays in the wrong color scheme.
  if (typeof MutationObserver === 'function' && document.documentElement) {
    new MutationObserver(() => {
      if (S.gisReady && S.gisTheme !== currentGisTheme()) {
        renderGoogleButton(S.getLang());
      }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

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

  // LINE callback return (one-time code or result) takes priority.
  const lineHandled = await handleLineReturn();
  resumeLineWait();
  if (lineHandled && S.loggedIn) { renderServerSyncUi(); return; }
  // Restore an existing session, unless the user logged out on this device.
  let loggedOutLocally = false;
  try { loggedOutLocally = Boolean(window.localStorage.getItem(LOGGED_OUT_KEY)); } catch {}
  if (loggedOutLocally) {
    renderServerSyncUi();
    return;
  }
  S.checking = true;
  renderServerSyncUi();
  const generation = S.generation;
  try {
    const ok = await refreshMe(generation);
    if (generation !== S.generation) return;
    S.checking = false;
    renderServerSyncUi();
    if (ok) await reconcileBoard();
  } catch {
    if (generation !== S.generation) return;
    S.checking = false;
    S.loggedIn = false;
    // Not a definitive logout: retry on online / visible / edit.
    S.needsMeCheck = true;
    S.loginStatusKey = 'serverLoginCheckFailed';
    notifySyncFailure('serverLoginCheckFailed');
    renderServerSyncUi();
  }
}
