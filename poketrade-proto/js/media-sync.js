// ==========================================================================
// PokéTrade Board — Optional Cloudflare Worker + KV Media Sync (v1.3.4-proto.2)
// Opt-in only: Zero external requests unless Host configures a Worker URL.
// ==========================================================================


// Sharing mode owner (v1.8.8): set from prefs at startup/settings save.
// Only set while sharing mode is enabled; cleared when OFF so no
// X-PT-Owner header is sent in the unshared state.
// Sent as X-PT-Owner on host requests so the Worker can separate members.
let sharedKvOwnerId = '';
export function setSharedKvOwnerId(id) {
  const raw = String(id || '').trim().toLowerCase();
  sharedKvOwnerId = /^[a-z0-9][a-z0-9-]{3,31}$/.test(raw) ? raw : '';
}
export function getSharedKvOwnerId() { return sharedKvOwnerId; }
export function deriveSharedKvId(name) {
  const norm = String(name || '').trim().toLowerCase();
  if (!norm) return '';
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < norm.length; i++) {
    const c = norm.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `m-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}
function ownerHeaders() {
  return sharedKvOwnerId ? { 'X-PT-Owner': sharedKvOwnerId } : {};
}
// 403 from a sharing-started Worker without an owner header is NOT an
// auth failure: distinguish it so the UI can guide the user to turn
// sharing mode ON instead of blaming the passphrase.
async function hostAuthReason(resp) {
  if (resp.status === 403) {
    const data = await resp.clone().json().catch(() => null);
    if (data?.error === 'shared_owner_required') return 'shared_owner_required';
    if (data?.error === 'shared_registry_unavailable') return 'registry_unavailable';
  }
  if (resp.status === 503) {
    const data = await resp.clone().json().catch(() => null);
    if (data?.error === 'shared_registry_unavailable') return 'registry_unavailable';
  }
  return 'auth';
}
export async function checkSharedModeStarted({ workerUrl, apiKey }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  if (!base || !key) return { ok: false, reason: 'not_configured', started: false };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${base}/shared/members`, {
      method: 'GET',
      headers: { 'X-API-Key': key },
      cache: 'no-store',
      signal: ctrl.signal
    });
    if (resp.status === 401) return { ok: false, reason: 'auth', started: false };
    const data = await resp.json().catch(() => null);
    if (resp.status === 503 && data?.error === 'shared_registry_unavailable') {
      return { ok: false, reason: 'registry_unavailable', started: true };
    }
    if (!data || typeof data !== 'object') return { ok: false, reason: 'unsupported', started: false };
    if (!resp.ok || !data.ok) return { ok: false, reason: 'http', status: resp.status, started: false };
    const members = data.members && typeof data.members === 'object' ? data.members : {};
    return { ok: true, started: Object.keys(members).length > 0, members, legacyOwnerId: data.legacyOwnerId || '' };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network', started: false };
  } finally {
    clearTimeout(timer);
  }
}
export async function registerSharedMember({ workerUrl, apiKey, id, name }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  if (!base || !key) return { ok: false, reason: 'not_configured' };
  const call = async (method, body) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const resp = await fetch(`${base}/shared/members`, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
        ...(body ? { body: JSON.stringify(body) } : {}),
        cache: 'no-store',
        signal: ctrl.signal
      });
      const data = await resp.json().catch(() => null);
      return { resp, data };
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const { resp, data } = await call('POST', { id, name });
    if (resp.status === 401) return { ok: false, reason: 'auth', status: resp.status };
    if (resp.status === 409 && data) return { ok: false, reason: data?.error || 'conflict', members: data?.members || {} };
    if (resp.status === 503 && data?.error === 'shared_registry_unavailable') {
      return { ok: false, reason: 'registry_unavailable', status: resp.status };
    }
    // Old Workers answer unknown paths with 200 plain text (not 404), so a
    // non-JSON response means the Worker predates sharing mode.
    if (!data || typeof data !== 'object') return { ok: false, reason: 'unsupported', status: resp.status };
    if (!resp.ok || !data?.ok) return { ok: false, reason: 'http', status: resp.status };
    // Confirm the registration survived (KV has no CAS): re-read the
    // registry and check our member + legacy-owner assignment match.
    const conf = await call('GET');
    if (conf.resp.status === 503 && conf.data?.error === 'shared_registry_unavailable') {
      return { ok: false, reason: 'registry_unavailable', status: conf.resp.status };
    }
    if (!conf.data?.ok || !conf.data.members?.[id] || conf.data.legacyOwnerId !== data.legacyOwnerId) {
      return { ok: false, reason: 'registration_race', members: conf.data?.members || {} };
    }
    return { ok: true, legacyOwner: conf.data.legacyOwnerId === id, legacyOwnerId: conf.data.legacyOwnerId || '', members: conf.data.members || {} };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  }
}

// A cached inbox may only be reused/fetched by its owner. Owner-less
// entries (created before sharing) belong to the legacy owner.
export function inboxOwnerMatches(entryOwnerId, currentOwnerId, isLegacyOwner = false) {
  const entry = String(entryOwnerId || '');
  const current = String(currentOwnerId || '');
  if (entry === current) return true;
  return !entry && Boolean(current) && Boolean(isLegacyOwner);
}

const UPLOAD_TIMEOUT_MS = 20000;
const FETCH_TIMEOUT_MS = 6000;

function isLoopbackHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === '0.0.0.0' ||
    h === '::1' ||
    /^127(?:\.\d{1,3}){3}$/.test(h)
  );
}

export function isAppRunningOnLocalhost() {
  try {
    return typeof window !== 'undefined' && isLoopbackHostname(window.location?.hostname);
  } catch {
    return false;
  }
}

export function normalizeWorkerBaseUrl(raw, { allowLocalhost = true } = {}) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  try {
    const u = new URL(s);
    const isLocal = isLoopbackHostname(u.hostname);
    if (isLocal && !allowLocalhost) return '';
    if (u.protocol !== 'https:' && !(isLocal && u.protocol === 'http:')) return '';
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

export function encodeMediaRef(workerUrl, id) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const cleanId = String(id || '').trim();
  if (!base || !cleanId) return '';
  try {
    const u = new URL(base);
    if (u.protocol === 'https:' && u.hostname.endsWith('.workers.dev') && (!u.pathname || u.pathname === '/')) {
      const sub = u.hostname.slice(0, -'.workers.dev'.length);
      return `w:${sub}/${cleanId}`;
    }
  } catch {
    // fallback
  }
  return `u:${base}|${cleanId}`;
}

export function decodeMediaRef(ref) {
  const s = String(ref || '').trim();
  if (!s) return null;
  if (s.startsWith('w:')) {
    const body = s.slice(2);
    const slash = body.lastIndexOf('/');
    if (slash <= 0) return null;
    const sub = body.slice(0, slash);
    const id = body.slice(slash + 1);
    if (!/^[a-zA-Z0-9.-]+$/.test(sub) || !/^[a-zA-Z0-9_-]+$/.test(id)) return null;
    return { baseUrl: `https://${sub}.workers.dev`, id };
  }
  if (s.startsWith('u:')) {
    const body = s.slice(2);
    const pipe = body.lastIndexOf('|');
    if (pipe <= 0) return null;
    const baseUrl = normalizeWorkerBaseUrl(body.slice(0, pipe), { allowLocalhost: isAppRunningOnLocalhost() });
    const id = body.slice(pipe + 1);
    if (!baseUrl || !/^[a-zA-Z0-9_-]+$/.test(id)) return null;
    return { baseUrl, id };
  }
  return null;
}

export function buildMediaBundle({ wants = [], offers = [], customImages = {}, bgImages = {} }) {
  const imgs = {};
  const w = [];
  const o = [];
  let inlineSeq = 0;

  const collect = (list, target) => {
    list.forEach((it, idx) => {
      let cId = it?.customImageId && typeof customImages[it.customImageId] === 'string' ? it.customImageId : '';
      let bId = it?.bgImageId && typeof bgImages[it.bgImageId] === 'string' ? it.bgImageId : '';
      if (cId) {
        imgs[cId] = customImages[cId];
      } else if (!it?.roCostumeId && typeof it?.customImage === 'string' && it.customImage.startsWith('data:image/')) {
        cId = `_ic${inlineSeq++}`;
        imgs[cId] = it.customImage;
      }
      if (bId) {
        imgs[bId] = bgImages[bId];
      } else if (!it?.roBgId && typeof it?.bgImage === 'string' && it.bgImage.startsWith('data:image/')) {
        bId = `_ib${inlineSeq++}`;
        imgs[bId] = it.bgImage;
      }
      if (!cId && !bId) return;
      target.push([idx, cId, bId]);
    });
  };

  collect(wants, w);
  collect(offers, o);

  if (Object.keys(imgs).length === 0) return null;
  return { v: 1, imgs, w, o };
}

function canvasHasTransparency(ctx, w, h) {
  try {
    const data = ctx.getImageData(0, 0, w, h).data;
    for (let i = 3; i < data.length; i += 16) {
      if (data[i] < 250) return true;
    }
  } catch {
    // Ignore readback errors
  }
  return false;
}

function compressImageForRelay(dataUrl, { maxDim = 240, quality = 0.72, preserveAlpha = false } = {}) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return Promise.resolve(dataUrl);
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return Promise.resolve(dataUrl);
  if (dataUrl.length <= 28000) return Promise.resolve(dataUrl);

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (!w || !h) return resolve(dataUrl);
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const tw = Math.max(1, Math.round(w * scale));
        const th = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return resolve(dataUrl);
        ctx.clearRect(0, 0, tw, th);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, tw, th);

        const keepAlpha = preserveAlpha || canvasHasTransparency(ctx, tw, th);

        let out = '';
        try {
          out = canvas.toDataURL('image/webp', keepAlpha ? Math.max(quality, 0.8) : quality);
        } catch {
          out = '';
        }
        if (!out || !out.startsWith('data:image/webp')) {
          try {
            out = keepAlpha
              ? canvas.toDataURL('image/png')
              : canvas.toDataURL('image/jpeg', quality);
          } catch {
            out = '';
          }
        }
        resolve(out && out.length < dataUrl.length ? out : dataUrl);
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

async function compressBundleForUpload(bundle) {
  if (!bundle || !bundle.imgs) return bundle;
  const costumeIds = new Set();
  for (const list of [bundle.w, bundle.o]) {
    if (!Array.isArray(list)) continue;
    for (const row of list) {
      if (Array.isArray(row) && row[1]) costumeIds.add(row[1]);
    }
  }
  const outImgs = {};
  const entries = Object.entries(bundle.imgs);
  for (const [k, v] of entries) {
    const isCostume = costumeIds.has(k);
    outImgs[k] = await compressImageForRelay(v, isCostume
      ? { maxDim: 192, quality: 0.8, preserveAlpha: true }
      : { maxDim: 240, quality: 0.72, preserveAlpha: false }
    );
  }
  return { ...bundle, imgs: outImgs };
}

// Compressed bundle for embedding in a server share payload (proto.19):
// same { v, imgs, w, o } shape the personal-KV media upload used, so the
// guest-side applyMediaBundleToPayload is shared. Null when the lists
// use no custom/background images.
export async function buildCompressedMediaBundle({ wants = [], offers = [], customImages = {}, bgImages = {} } = {}) {
  const bundle = buildMediaBundle({ wants, offers, customImages, bgImages });
  if (!bundle) return null;
  return compressBundleForUpload(bundle);
}

export function computeMediaBundleSignature(baseUrl, bundle) {
  const raw = `${baseUrl}|${JSON.stringify(bundle)}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}-${raw.length}`;
}

export async function uploadMediaBundle({
  workerUrl,
  apiKey = '',
  wants = [],
  offers = [],
  customImages = {},
  bgImages = {},
  ttlSeconds = 86400,
  previousId = '',
  cachedEntry = null,
  reuseWindowMs = 0,
  minRemainingMs = 0
}) {
  const baseUrl = normalizeWorkerBaseUrl(workerUrl);
  if (!baseUrl) return { ok: false, skipped: true, reason: 'no_url' };

  const bundle = buildMediaBundle({ wants, offers, customImages, bgImages });
  if (!bundle) return { ok: false, skipped: true, reason: 'no_media' };
  if (!String(apiKey || '').trim()) return { ok: false, skipped: false, reason: 'no_key' };

  const reqTtl = Math.max(60, Math.min(2592000, Math.round(Number(ttlSeconds) || 86400)));
  const hash = computeMediaBundleSignature(baseUrl, bundle);
  const now = Date.now();
  const cachedTtl = Number(cachedEntry?.ttlSeconds || 0);
  if (
    cachedEntry &&
    typeof cachedEntry.id === 'string' &&
    cachedEntry.id &&
    cachedEntry.baseUrl === baseUrl &&
    cachedEntry.hash === hash &&
    cachedTtl === reqTtl &&
    Number(cachedEntry.expiresAt) > now &&
    (minRemainingMs <= 0 || (Number(cachedEntry.expiresAt) - now) >= minRemainingMs) &&
    (reuseWindowMs <= 0 || (now - Number(cachedEntry.createdAt || 0)) < reuseWindowMs)
  ) {
    return {
      ok: true,
      reused: true,
      id: cachedEntry.id,
      mediaRef: encodeMediaRef(baseUrl, cachedEntry.id),
      hash,
      baseUrl,
      createdAt: Number(cachedEntry.createdAt || now),
      expiresAt: Number(cachedEntry.expiresAt),
      ttlSeconds: cachedTtl,
      imageCount: Object.keys(bundle.imgs).length
    };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (String(apiKey || '').trim()) {
      headers['X-API-Key'] = String(apiKey).trim();
      Object.assign(headers, ownerHeaders());
    }
    const relayBundle = await compressBundleForUpload(bundle);
    const resp = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...relayBundle,
        _ttl: reqTtl,
        ...(previousId ? { _prevId: String(previousId).trim() } : {})
      }),
      signal: ctrl.signal
    });
    clearTimeout(timer);
    if (!resp.ok) {
      return { ok: false, status: resp.status, reason: (resp.status === 401 || resp.status === 403 || resp.status === 503) ? await hostAuthReason(resp) : resp.status === 413 ? 'too_large' : 'http' };
    }
    const data = await resp.json();
    if (!data || !data.id) return { ok: false, reason: 'bad_response' };
    const effectiveTtl = Number(data.ttlSeconds) > 0 ? Number(data.ttlSeconds) : reqTtl;
    return {
      ok: true,
      reused: false,
      id: String(data.id),
      mediaRef: encodeMediaRef(baseUrl, data.id),
      hash,
      baseUrl,
      createdAt: now,
      expiresAt: now + effectiveTtl * 1000,
      ttlSeconds: effectiveTtl,
      imageCount: Object.keys(bundle.imgs).length
    };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  }
}

export async function fetchMediaBundle(mediaRef) {
  const parsed = decodeMediaRef(mediaRef);
  if (!parsed) return { ok: false, reason: 'invalid_ref' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${parsed.baseUrl}/media/${encodeURIComponent(parsed.id)}`, {
      method: 'GET',
      signal: ctrl.signal
    });
    clearTimeout(timer);
    if (!resp.ok) return { ok: false, status: resp.status, reason: resp.status === 404 ? 'expired' : 'http' };
    const data = await resp.json();
    if (!data || typeof data !== 'object' || typeof data.imgs !== 'object') return { ok: false, reason: 'bad_response' };
    return { ok: true, bundle: data };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  }
}

export function applyMediaBundleToPayload(payload, bundle) {
  if (!payload || !bundle || typeof bundle.imgs !== 'object') return 0;
  let applied = 0;

  const applyList = (items, entries) => {
    if (!Array.isArray(items) || !Array.isArray(entries)) return;
    for (const row of entries) {
      if (!Array.isArray(row)) continue;
      const [idx, cId, bId] = row;
      const item = items[idx];
      if (!item) continue;
      if (cId && typeof bundle.imgs[cId] === 'string' && bundle.imgs[cId].startsWith('data:image/')) {
        item.customImage = bundle.imgs[cId];
        applied++;
      }
      if (bId && typeof bundle.imgs[bId] === 'string' && bundle.imgs[bId].startsWith('data:image/')) {
        item.bgImage = bundle.imgs[bId];
        applied++;
      }
    }
  };

  applyList(payload.wants, bundle.w);
  applyList(payload.offers, bundle.o);
  return applied;
}


// ==========================================================================
// One-Way QR + Host Inbox Relay (v1.4.0)
// ==========================================================================
export function encodeInboxRef(workerUrl, inboxId, writeToken) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const id = String(inboxId || '').trim();
  const wt = String(writeToken || '').trim();
  if (!base || !id || !wt) return '';
  try {
    const u = new URL(base);
    if (u.protocol === 'https:' && u.hostname.endsWith('.workers.dev') && (!u.pathname || u.pathname === '/')) {
      const sub = u.hostname.slice(0, -'.workers.dev'.length);
      return `w:${sub}/${id}:${wt}`;
    }
  } catch {
    // fallback
  }
  return `u:${base}|${id}:${wt}`;
}

export function decodeInboxRef(ref) {
  const s = String(ref || '').trim();
  if (!s) return null;
  let baseUrl = '';
  let pair = '';
  if (s.startsWith('w:')) {
    const body = s.slice(2);
    const slash = body.lastIndexOf('/');
    if (slash <= 0) return null;
    const sub = body.slice(0, slash);
    pair = body.slice(slash + 1);
    if (!/^[a-zA-Z0-9.-]+$/.test(sub)) return null;
    baseUrl = `https://${sub}.workers.dev`;
  } else if (s.startsWith('u:')) {
    const body = s.slice(2);
    const pipe = body.lastIndexOf('|');
    if (pipe <= 0) return null;
    baseUrl = normalizeWorkerBaseUrl(body.slice(0, pipe), { allowLocalhost: isAppRunningOnLocalhost() });
    pair = body.slice(pipe + 1);
  } else {
    return null;
  }
  const colon = pair.indexOf(':');
  if (colon <= 0) return null;
  const inboxId = pair.slice(0, colon);
  const writeToken = pair.slice(colon + 1);
  if (!baseUrl || !/^[a-zA-Z0-9_-]{4,32}$/.test(inboxId) || !/^[a-zA-Z0-9_-]{4,32}$/.test(writeToken)) {
    return null;
  }
  return { baseUrl, inboxId, writeToken };
}

export async function createHostInbox({ workerUrl, apiKey, ttlSeconds = 86400 }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  if (!base || !key) return { ok: false, reason: 'not_configured' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const resp = await fetch(`${base}/inbox/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': key, ...ownerHeaders() },
      body: JSON.stringify({ ttlSeconds }),
      signal: ctrl.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 503) return { ok: false, reason: await hostAuthReason(resp) };
    if (!resp.ok) return { ok: false, reason: `http_${resp.status}` };
    const data = await resp.json();
    if (!data?.inboxId || !data?.writeToken) return { ok: false, reason: 'bad_response' };
    const effTtl = Number(data.ttlSeconds) > 0 ? Number(data.ttlSeconds) : ttlSeconds;
    return {
      ok: true,
      baseUrl: base,
      inboxId: String(data.inboxId),
      writeToken: String(data.writeToken),
      ttlSeconds: effTtl,
      expiresAt: Number(data.expiresAt) || (Date.now() + effTtl * 1000),
      inboxRef: encodeInboxRef(base, data.inboxId, data.writeToken)
    };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export async function submitToHostInbox({ inboxRef, returnPayload }) {
  const parsed = decodeInboxRef(inboxRef);
  if (!parsed || !returnPayload) return { ok: false, reason: 'invalid_ref' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const resp = await fetch(`${parsed.baseUrl}/inbox/${encodeURIComponent(parsed.inboxId)}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ writeToken: parsed.writeToken, raw: String(returnPayload) }),
      signal: ctrl.signal
    });
    if (!resp.ok) return { ok: false, status: resp.status, reason: resp.status === 429 ? 'rate_limit' : `http_${resp.status}` };
    const data = await resp.json();
    return {
      ok: Boolean(data?.ok),
      duplicate: Boolean(data?.duplicate),
      id: String(data?.id || ''),
      count: Number(data?.count || 0)
    };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchHostInbox({ workerUrl, apiKey, inboxId }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  const id = String(inboxId || '').trim();
  if (!base || !key || !id) return { ok: false, reason: 'not_configured', items: [] };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${base}/inbox/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: { 'X-API-Key': key, ...ownerHeaders() },
      signal: ctrl.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 503) return { ok: false, reason: await hostAuthReason(resp), items: [] };
    if (!resp.ok) return { ok: false, reason: `http_${resp.status}`, items: [] };
    const data = await resp.json();
    return {
      ok: true,
      expired: Boolean(data?.expired),
      items: Array.isArray(data?.items) ? data.items : []
    };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network', items: [] };
  } finally {
    clearTimeout(timer);
  }
}


export async function testWorkerConnection({ workerUrl, apiKey }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  if (!base || !key) return { ok: false, reason: 'missing' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${base}/inbox/__ping__`, {
      method: 'GET',
      headers: { 'X-API-Key': key, ...ownerHeaders() },
      signal: ctrl.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 503) return { ok: false, reason: await hostAuthReason(resp) };
    if (!resp.ok) return { ok: false, reason: 'unsupported' };
    const data = await resp.json().catch(() => null);
    if (data && Array.isArray(data.items)) {
      return { ok: true };
    }
    return { ok: false, reason: 'unsupported' };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}


// ==========================================================================
// Cloud Board Share (v1.6.0 — 80+ Pokémon / Immutable Link QR Mode, Plan B)
//   - POST /board/publish : Host publishes fresh boardId (+ evictBoardIds)
//   - GET  /board/:id     : Guest fetches read-only board payload
// ==========================================================================
const BOARD_FETCH_TIMEOUT_MS = 10000;
const BOARD_MAX_RESP_BYTES = 1_000_000; // 1MB safety cap on guest fetch

export function encodeBoardRef(workerUrl, boardId) {
  return encodeMediaRef(workerUrl, boardId);
}

export function decodeBoardRef(ref) {
  const parsed = decodeMediaRef(ref);
  if (!parsed || !/^[a-zA-Z0-9_-]{8,32}$/.test(parsed.id)) return null;
  return { baseUrl: parsed.baseUrl, boardId: parsed.id };
}

export function isWorkersDevUrl(baseUrl) {
  try {
    const u = new URL(baseUrl);
    return u.protocol === 'https:' && u.hostname.endsWith('.workers.dev');
  } catch {
    return false;
  }
}

export function computeBoardPayloadHash(baseUrl, payloadToken) {
  const raw = `${baseUrl}|${String(payloadToken || '')}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}-${raw.length}`;
}

export async function publishCloudBoard({
  workerUrl,
  apiKey = '',
  payloadToken = '',
  catalogRef = '',
  history = [],
  maxHistory = 10,
  ttlSeconds = 604800,
  minRemainingMs = 0
}) {
  const baseUrl = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  const rawToken = String(payloadToken || '').trim();
  const cleanCatRef = String(catalogRef || '').trim();
  if (!baseUrl) return { ok: false, reason: 'no_url' };
  if (!key) return { ok: false, reason: 'no_key' };
  if (!rawToken) return { ok: false, reason: 'no_payload' };
  const payload = cleanCatRef ? JSON.stringify({ v: 2, d: rawToken, c: cleanCatRef }) : rawToken;

  const reqTtl = Math.max(60, Math.min(7776000, Math.round(Number(ttlSeconds) || 604800)));
  const effMinRem = Math.max(60000, Number(minRemainingMs) || Math.round(reqTtl * 0.7 * 1000));
  const hash = computeBoardPayloadHash(baseUrl, payload);
  const now = Date.now();
  const list = Array.isArray(history) ? history : [];

  // Reuse existing immutable boardId only if identical snapshot, same TTL preset, & sufficient remaining lifetime
  const existing = list.find(
    (ent) =>
      ent &&
      ent.baseUrl === baseUrl &&
      ent.hash === hash &&
      Number(ent.ttlSeconds || 0) === reqTtl &&
      typeof ent.boardId === 'string' &&
      ent.boardId &&
      Number(ent.expiresAt) > now + effMinRem
  );
  if (existing) {
    return {
      ok: true,
      reused: true,
      boardId: existing.boardId,
      boardRef: encodeBoardRef(baseUrl, existing.boardId),
      hash,
      baseUrl,
      createdAt: Number(existing.createdAt || now),
      expiresAt: Number(existing.expiresAt),
      ttlSeconds: Number(existing.ttlSeconds || reqTtl)
    };
  }

  // Compute oldest boardIds that will be evicted once this new board is added
  const limit = Math.max(1, Number(maxHistory) || 10);
  const evictBoardIds = list
    .slice(Math.max(0, limit - 1))
    .filter((ent) => ent && ent.baseUrl === baseUrl && typeof ent.boardId === 'string' && ent.boardId)
    .map((ent) => ent.boardId);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const resp = await fetch(`${baseUrl}/board/publish`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': key,
        ...ownerHeaders()
      },
      body: JSON.stringify({
        payload,
        ttlSeconds: reqTtl,
        ...(evictBoardIds.length ? { evictBoardIds } : {})
      }),
      signal: ctrl.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 503) return { ok: false, status: resp.status, reason: await hostAuthReason(resp) };
    if (resp.status === 413) return { ok: false, status: 413, reason: 'too_large' };
    if (resp.status === 404 || resp.status === 405) return { ok: false, status: resp.status, reason: 'unsupported' };
    if (!resp.ok) return { ok: false, status: resp.status, reason: 'http' };
    const data = await resp.json().catch(() => null);
    if (!data?.ok || !data?.boardId) return { ok: false, reason: 'bad_response' };
    const createdAt = Number(data.createdAt) || now;
    const effectiveTtl = Number(data.ttlSeconds) || reqTtl;
    const expiresAt = Number(data.expiresAt) || (createdAt + effectiveTtl * 1000);
    return {
      ok: true,
      reused: false,
      boardId: String(data.boardId),
      boardRef: encodeBoardRef(baseUrl, data.boardId),
      hash,
      baseUrl,
      createdAt,
      expiresAt,
      ttlSeconds: effectiveTtl
    };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchCloudBoard(boardRef) {
  const parsed = decodeBoardRef(boardRef);
  if (!parsed) return { ok: false, reason: 'invalid_ref' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), BOARD_FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${parsed.baseUrl}/board/${encodeURIComponent(parsed.boardId)}`, {
      method: 'GET',
      credentials: 'omit',
      signal: ctrl.signal
    });
    if (resp.status === 404) return { ok: false, status: 404, reason: 'expired' };
    if (resp.status === 429) return { ok: false, status: 429, reason: 'rate_limit' };
    if (!resp.ok) return { ok: false, status: resp.status, reason: 'http' };
    const rawText = await resp.text();
    if (rawText.length > BOARD_MAX_RESP_BYTES) {
      return { ok: false, reason: 'too_large' };
    }
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return { ok: false, reason: 'bad_response' };
    }
    const rawPayload = typeof data?.payload === 'string' ? data.payload.trim() : '';
    if (!rawPayload) return { ok: false, reason: 'bad_response' };
    let payload = rawPayload;
    let catalogRef = '';
    if (rawPayload.startsWith('{')) {
      try {
        const inner = JSON.parse(rawPayload);
        if (inner && typeof inner.d === 'string' && inner.d.trim()) {
          payload = inner.d.trim();
          catalogRef = typeof inner.c === 'string' ? inner.c.trim() : '';
        }
      } catch {
        // Fallback to rawPayload
      }
    }
    return {
      ok: true,
      payload,
      catalogRef,
      boardId: parsed.boardId,
      baseUrl: parsed.baseUrl,
      createdAt: Number(data.createdAt || 0),
      expiresAt: Number(data.expiresAt || 0)
    };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}


// ==========================================================================
// Personal Cloud Backup (v1.8.0 — Fixed 5 Slots on User's Own KV)
//   - GET    /backup/slots    : List metadata for slots 1..5 (0 writes, 5 reads)
//   - PUT    /backup/slots/:n : Save/overwrite slot JSON + label/metadata (1 write)
//   - GET    /backup/slots/:n : Download slot backup JSON (0 writes, 1 read)
//   - DELETE /backup/slots/:n : Delete slot from KV (1 delete)
//   All endpoints strictly require X-API-Key (UPLOAD_KEY).
// ==========================================================================
function normalizeBackupSlot(slot) {
  const n = Number(slot);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : 0;
}

export async function fetchCloudBackupSlots({ workerUrl, apiKey }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  if (!base || !key) return { ok: false, reason: 'missing', slots: [] };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${base}/backup/slots`, {
      method: 'GET',
      headers: { 'X-API-Key': key, ...ownerHeaders() },
      cache: 'no-store',
      signal: ctrl.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 503) return { ok: false, status: resp.status, reason: await hostAuthReason(resp), slots: [] };
    if (resp.status === 404 || resp.status === 405) return { ok: false, status: resp.status, reason: 'unsupported', slots: [] };
    if (!resp.ok) return { ok: false, status: resp.status, reason: 'http', slots: [] };
    const data = await resp.json().catch(() => null);
    if (!data || !data.ok || !Array.isArray(data.slots)) return { ok: false, reason: 'unsupported', slots: [] };
    const normalized = [1, 2, 3, 4, 5].map((n) => {
      const found = data.slots.find((s) => Number(s?.slot) === n);
      const exists = Boolean(found?.exists);
      return { slot: n, exists, metadata: exists ? (found.metadata || {}) : null };
    });
    return { ok: true, slots: normalized };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network', slots: [] };
  } finally {
    clearTimeout(timer);
  }
}

export async function uploadCloudBackupSlot({ workerUrl, apiKey, slot, label = '', backupJson }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  const s = normalizeBackupSlot(slot);
  if (!base || !key) return { ok: false, reason: 'missing' };
  if (!s) return { ok: false, reason: 'invalid_slot' };
  if (!backupJson || typeof backupJson !== 'string') return { ok: false, reason: 'no_payload' };

  const cleanLabel = String(label || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const resp = await fetch(`${base}/backup/slots/${s}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-API-Key': key,
        ...ownerHeaders(),
        'X-Backup-Label': encodeURIComponent(cleanLabel)
      },
      body: backupJson,
      signal: ctrl.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 503) return { ok: false, status: resp.status, reason: await hostAuthReason(resp) };
    if (resp.status === 413) return { ok: false, status: 413, reason: 'too_large' };
    if (resp.status === 404 || resp.status === 405) return { ok: false, status: resp.status, reason: 'unsupported' };
    if (!resp.ok) return { ok: false, status: resp.status, reason: 'http' };
    const data = await resp.json().catch(() => null);
    if (!data?.ok) return { ok: false, reason: 'bad_response' };
    return { ok: true, slot: s, metadata: data.metadata || null };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export async function downloadCloudBackupSlot({ workerUrl, apiKey, slot }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  const s = normalizeBackupSlot(slot);
  if (!base || !key) return { ok: false, reason: 'missing' };
  if (!s) return { ok: false, reason: 'invalid_slot' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const resp = await fetch(`${base}/backup/slots/${s}`, {
      method: 'GET',
      headers: { 'X-API-Key': key, ...ownerHeaders() },
      cache: 'no-store',
      signal: ctrl.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 503) return { ok: false, status: resp.status, reason: await hostAuthReason(resp) };
    if (resp.status === 404) {
      const ct = resp.headers.get('Content-Type') || '';
      if (ct.includes('application/json')) return { ok: false, status: 404, reason: 'not_found' };
      return { ok: false, status: 404, reason: 'unsupported' };
    }
    if (resp.status === 405) return { ok: false, status: 405, reason: 'unsupported' };
    if (!resp.ok) return { ok: false, status: resp.status, reason: 'http' };
    const text = await resp.text();
    let label = '';
    const rawLbl = resp.headers.get('X-Backup-Label') || '';
    if (rawLbl) {
      try { label = decodeURIComponent(rawLbl); } catch { label = rawLbl; }
    }
    return {
      ok: true,
      slot: s,
      jsonText: text,
      updatedAt: resp.headers.get('X-Backup-Updated-At') || '',
      label
    };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export async function deleteCloudBackupSlot({ workerUrl, apiKey, slot }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  const s = normalizeBackupSlot(slot);
  if (!base || !key) return { ok: false, reason: 'missing' };
  if (!s) return { ok: false, reason: 'invalid_slot' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${base}/backup/slots/${s}`, {
      method: 'DELETE',
      headers: { 'X-API-Key': key, ...ownerHeaders() },
      signal: ctrl.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 503) return { ok: false, status: resp.status, reason: await hostAuthReason(resp) };
    if (resp.status === 404 || resp.status === 405) return { ok: false, status: resp.status, reason: 'unsupported' };
    if (!resp.ok) return { ok: false, status: resp.status, reason: 'http' };
    return { ok: true, slot: s };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}


// ============================================================================
// Web Push Subscription & Test Client Helpers (v1.8.2)
// ============================================================================
export function urlBase64ToUint8Array(base64String) {
  const s = String(base64String || '').trim();
  const padding = '='.repeat((4 - (s.length % 4)) % 4);
  const b64 = (s + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function fetchPushPublicKey({ workerUrl, apiKey }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  if (!base || !key) return { ok: false, reason: 'not_configured' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${base}/push/public-key`, {
      method: 'GET',
      headers: { 'X-API-Key': key, ...ownerHeaders() },
      cache: 'no-store',
      signal: ctrl.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 503) return { ok: false, reason: await hostAuthReason(resp) };
    if (resp.status === 404) return { ok: false, reason: 'unsupported' };
    if (!resp.ok) return { ok: false, reason: `http_${resp.status}` };
    const data = await resp.json();
    if (!data?.ok || !data?.publicKey) return { ok: false, reason: 'bad_response' };
    return { ok: true, publicKey: String(data.publicKey), subCount: Number(data.subCount || 0) };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export async function registerPushSubscription({ workerUrl, apiKey, subscription }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  const subJson = subscription && typeof subscription.toJSON === 'function' ? subscription.toJSON() : subscription;
  if (!base || !key || !subJson?.endpoint) return { ok: false, reason: 'invalid' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const resp = await fetch(`${base}/push/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': key, ...ownerHeaders() },
      body: JSON.stringify({
        subscription: { endpoint: subJson.endpoint },
        ua: String(navigator.userAgent || '').slice(0, 64)
      }),
      signal: ctrl.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 503) return { ok: false, reason: await hostAuthReason(resp) };
    if (resp.status === 404) return { ok: false, reason: 'unsupported' };
    if (!resp.ok) return { ok: false, reason: `http_${resp.status}` };
    const data = await resp.json();
    return { ok: Boolean(data?.ok), subCount: Number(data?.subCount || 0) };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export async function unregisterPushSubscription({ workerUrl, apiKey, endpoint = '', all = false }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  if (!base || !key) return { ok: false, reason: 'not_configured' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${base}/push/unsubscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': key, ...ownerHeaders() },
      body: JSON.stringify(all ? { all: true } : { endpoint: String(endpoint || '') }),
      signal: ctrl.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 503) return { ok: false, reason: await hostAuthReason(resp) };
    if (!resp.ok) return { ok: false, reason: `http_${resp.status}` };
    const data = await resp.json();
    return { ok: Boolean(data?.ok), subCount: Number(data?.subCount || 0) };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export async function sendTestPushNotification({ workerUrl, apiKey }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  if (!base || !key) return { ok: false, reason: 'not_configured' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const resp = await fetch(`${base}/push/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': key, ...ownerHeaders() },
      body: '{}',
      signal: ctrl.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 503) return { ok: false, reason: await hostAuthReason(resp), status: resp.status };
    if (resp.status === 404) return { ok: false, reason: 'unsupported', status: resp.status };
    if (!resp.ok) {
      const errData = await resp.json().catch(() => null);
      return {
        ok: false,
        reason: `http_${resp.status}`,
        status: resp.status,
        error: String(errData?.error || '').slice(0, 140)
      };
    }
    const data = await resp.json();
    return {
      ok: Boolean(data?.ok),
      sent: Number(data?.sent || 0),
      failed: Number(data?.failed || 0),
      pruned: Number(data?.pruned || 0),
      total: Number(data?.total || 0),
      details: Array.isArray(data?.details) ? data.details : []
    };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}


export async function checkPushSubscriptionStatus({ workerUrl, apiKey, endpoint }) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  const ep = String(endpoint || '').trim();
  if (!base || !key || !ep) return { ok: false, reason: 'not_configured', registered: false };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${base}/push/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': key, ...ownerHeaders() },
      body: JSON.stringify({ endpoint: ep }),
      cache: 'no-store',
      signal: ctrl.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 503) return { ok: false, reason: await hostAuthReason(resp), registered: false };
    if (resp.status === 404) return { ok: false, reason: 'unsupported', registered: false };
    if (!resp.ok) return { ok: false, reason: `http_${resp.status}`, registered: false };
    const data = await resp.json();
    return {
      ok: Boolean(data?.ok),
      registered: Boolean(data?.registered),
      ownerId: String(data?.ownerId || ''),
      subCount: Number(data?.subCount || 0),
      publicKey: String(data?.publicKey || '')
    };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network', registered: false };
  } finally {
    clearTimeout(timer);
  }
}


// ============================================================================
// 30-Day Printed Board Inbox Storage Helpers (separate from 24h screen inbox)
// ============================================================================
const BOARD_INBOX_MAX_STORED = 8;

export function getBoardInboxesStorageKey(isProto = false) {
  return isProto ? 'poketrade_proto_board_inboxes_v1' : 'poketrade_board_inboxes_v1';
}

export function loadBoardInboxes(isProto = false) {
  try {
    const raw = window.localStorage.getItem(getBoardInboxesStorageKey(isProto));
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    const now = Date.now();
    const seen = new Set();
    const valid = [];
    for (const ent of arr) {
      if (!ent || !ent.inboxId || !ent.writeToken || !ent.baseUrl) continue;
      const exp = Number(ent.expiresAt) || 0;
      if (exp && now > exp - 60000) continue;
      const id = String(ent.inboxId);
      if (seen.has(id)) continue;
      seen.add(id);
      valid.push({
        baseUrl: normalizeWorkerBaseUrl(ent.baseUrl),
        inboxId: id,
        writeToken: String(ent.writeToken),
        createdAt: Number(ent.createdAt || 0),
        expiresAt: exp,
        ttlSeconds: Number(ent.ttlSeconds || 0),
        ownerId: String(ent.ownerId || '')
      });
      if (valid.length >= BOARD_INBOX_MAX_STORED) break;
    }
    return valid;
  } catch {
    return [];
  }
}

function canPersistBoardInboxes(isProto = false) {
  try {
    const probeKey = `${getBoardInboxesStorageKey(isProto)}__probe`;
    window.localStorage.setItem(probeKey, '1');
    const ok = window.localStorage.getItem(probeKey) === '1';
    window.localStorage.removeItem(probeKey);
    return ok;
  } catch {
    return false;
  }
}

export function saveBoardInboxes(isProto = false, list = []) {
  try {
    const now = Date.now();
    const seen = new Set();
    const clean = [];
    for (const ent of Array.isArray(list) ? list : []) {
      if (!ent || !ent.inboxId || !ent.writeToken || !ent.baseUrl) continue;
      const exp = Number(ent.expiresAt) || 0;
      if (exp && now > exp - 60000) continue;
      const id = String(ent.inboxId);
      if (seen.has(id)) continue;
      seen.add(id);
      clean.push({
        baseUrl: normalizeWorkerBaseUrl(ent.baseUrl),
        inboxId: id,
        writeToken: String(ent.writeToken),
        createdAt: Number(ent.createdAt || now),
        expiresAt: exp,
        ttlSeconds: Number(ent.ttlSeconds || 0),
        ownerId: String(ent.ownerId || '')
      });
      if (clean.length >= BOARD_INBOX_MAX_STORED) break;
    }
    const storageKey = getBoardInboxesStorageKey(isProto);
    const serialized = JSON.stringify(clean);
    window.localStorage.setItem(storageKey, serialized);
    if (window.localStorage.getItem(storageKey) !== serialized) {
      return { ok: false, reason: 'storage_failed', list: [] };
    }
    return { ok: true, list: clean };
  } catch {
    return { ok: false, reason: 'storage_failed', list: [] };
  }
}

export function pruneBoardInboxById(isProto = false, inboxId = '') {
  const target = String(inboxId || '').trim();
  if (!target) return;
  const cur = loadBoardInboxes(isProto);
  const next = cur.filter((ent) => ent.inboxId !== target);
  if (next.length !== cur.length) {
    saveBoardInboxes(isProto, next);
  }
}

export async function ensureBoardInbox({
  isProto = false,
  workerUrl,
  apiKey,
  ttlSeconds = 604800,
  minRemainingMs = 0,
  legacyOwner = false
} = {}) {
  const base = normalizeWorkerBaseUrl(workerUrl);
  const key = String(apiKey || '').trim();
  if (!base || !key) return { ok: false, reason: 'not_configured' };

  const reqTtl = Math.max(60, Math.min(2592000, Math.round(Number(ttlSeconds) || 604800)));
  const effMinRem = Math.max(60000, Number(minRemainingMs) || Math.round(reqTtl * 0.7 * 1000));
  const now = Date.now();
  const list = loadBoardInboxes(isProto);
  const currentOwnerId = getSharedKvOwnerId();
  const reusable = list.find((ent) => {
    if (!inboxOwnerMatches(ent.ownerId, currentOwnerId, legacyOwner)) return false;
    if (ent.baseUrl !== base) return false;
    if (Number(ent.ttlSeconds || 0) !== reqTtl) return false;
    const rem = (Number(ent.expiresAt) || 0) - now;
    return rem >= effMinRem;
  });
  if (reusable) {
    return {
      ok: true,
      reused: true,
      baseUrl: base,
      inboxId: reusable.inboxId,
      writeToken: reusable.writeToken,
      expiresAt: reusable.expiresAt,
      ttlSeconds: Number(reusable.ttlSeconds || reqTtl),
      inboxRef: encodeInboxRef(base, reusable.inboxId, reusable.writeToken)
    };
  }

  // Pre-flight check: abort BEFORE creating a KV inbox if localStorage is blocked/full
  if (!canPersistBoardInboxes(isProto)) {
    return { ok: false, reason: 'storage_failed' };
  }

  const created = await createHostInbox({ workerUrl: base, apiKey: key, ttlSeconds: reqTtl });
  if (!created.ok) return created;

  const entry = {
    baseUrl: base,
    inboxId: created.inboxId,
    writeToken: created.writeToken,
    createdAt: now,
    expiresAt: created.expiresAt,
    ttlSeconds: Number(created.ttlSeconds || reqTtl),
    ownerId: currentOwnerId
  };
  const saved = saveBoardInboxes(isProto, [entry, ...list.filter((x) => x.inboxId !== entry.inboxId)]);
  const persisted = Boolean(
    saved?.ok &&
    loadBoardInboxes(isProto).some((x) => x.inboxId === entry.inboxId)
  );
  if (!persisted) {
    // Refuse to return inboxRef if local persistence failed — prevents permanent orphaned printed QR
    return { ok: false, reason: 'storage_failed' };
  }
  return {
    ok: true,
    reused: false,
    ...entry,
    ttlSeconds: created.ttlSeconds,
    inboxRef: created.inboxRef
  };
}
