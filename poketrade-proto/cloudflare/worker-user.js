// ==========================================================================
// PokéTrade Board — Personal User Worker v1.8.8 (Lightweight Edition)
// For individual PokéTrade Board users (NO RO Catalog / NO Admin API).
//
// Features:
//   1. Cloud Board Share (81+ Pokémon / Link QR Mode, immutable boardId + eviction)
//   2. Personal Media Relay (custom costume & background images)
//   3. One-Way QR Host Inbox
//
// Required Cloudflare Bindings & Secrets:
//   - KV Namespace binding: MEDIA_KV
//   - Secret (NOT plain text): UPLOAD_KEY
// ==========================================================================

const WORKER_VERSION = 'v1.8.8';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key, X-Backup-Label, X-PT-Owner',
  'Access-Control-Expose-Headers': 'X-Backup-Updated-At, X-Backup-Label'
};

const MAX_JSON_BYTES = 5_000_000;        // 5MB for personal media bundles
const MAX_INBOX_SUBMIT_BYTES = 16_384;   // 16KB per guest inbox submission
const MAX_INBOX_ITEMS = 30;
const MIN_TTL_SECONDS = 60;
const DEFAULT_TTL_SECONDS = 86400;       // 24 hours
const MAX_TTL_SECONDS = 2592000;         // 30 days

const BOARD_KEY_PREFIX = 'brd_';
const BOARD_ID_RE = /^[a-zA-Z0-9_-]{8,32}$/;
const MAX_BOARD_BYTES = 512_000;         // 512KB for cloud board payload
const DEFAULT_BOARD_TTL_SECONDS = 2592000; // 30 days
const MAX_BOARD_TTL_SECONDS = 7776000;     // 90 days
const BACKUP_KEY_PREFIX = 'bak_';
const BACKUP_SLOT_PREFIX = 'bak_slot_';
const BACKUP_SLOT_COUNT = 5;
const MAX_BACKUP_BYTES = 5_000_000;      // 5MB max for personal JSON backup

// Per-isolate IP rate limiting
const RATE_WINDOW_MS = 60_000;
const MAX_READ_REQ_PER_MIN = 120;
const MAX_READ_MISS_PER_MIN = 15;
const MAX_AUTH_FAIL_PER_MIN = 5;

const ipReadMap = new Map();
const ipAuthFailMap = new Map();

function getClientIp(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function checkReadRateLimit(ip, { recordMiss = false } = {}) {
  const now = Date.now();
  let b = ipReadMap.get(ip);
  if (!b || now - b.winStart >= RATE_WINDOW_MS) {
    b = { winStart: now, reqs: 0, misses: 0 };
    if (ipReadMap.size > 2000) ipReadMap.clear();
    ipReadMap.set(ip, b);
  }
  if (recordMiss) {
    b.misses += 1;
    return b.misses <= MAX_READ_MISS_PER_MIN;
  }
  b.reqs += 1;
  return b.reqs <= MAX_READ_REQ_PER_MIN && b.misses <= MAX_READ_MISS_PER_MIN;
}

function timingSafeEqualStr(a, b) {
  const enc = new TextEncoder();
  const ba = enc.encode(String(a || ''));
  const bb = enc.encode(String(b || ''));
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

function randomId(len = 8) {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  let out = '';
  for (let i = 0; i < len; i++) out += chars[arr[i] % chars.length];
  return out;
}

function jsonResp(obj, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders }
  });
}

function checkHostAuth(request, env) {
  const ip = getClientIp(request);
  const now = Date.now();
  const failBucket = ipAuthFailMap.get(ip);
  if (failBucket && now - failBucket.winStart < RATE_WINDOW_MS && failBucket.fails >= MAX_AUTH_FAIL_PER_MIN) {
    return { ok: false, resp: jsonResp({ error: 'Too many failed attempts' }, 429, { 'Retry-After': '60' }) };
  }
  const requiredKey = String(env.UPLOAD_KEY || '');
  if (!requiredKey) {
    return { ok: false, resp: jsonResp({ error: 'UPLOAD_KEY secret is not configured' }, 500) };
  }
  if (!env.MEDIA_KV) {
    return { ok: false, resp: jsonResp({ error: 'MEDIA_KV binding is not configured' }, 500) };
  }
  const sentKey = request.headers.get('X-API-Key') || '';
  if (!timingSafeEqualStr(sentKey, requiredKey)) {
    const b = (!failBucket || now - failBucket.winStart >= RATE_WINDOW_MS)
      ? { winStart: now, fails: 1 }
      : { winStart: failBucket.winStart, fails: failBucket.fails + 1 };
    if (ipAuthFailMap.size > 2000) ipAuthFailMap.clear();
    ipAuthFailMap.set(ip, b);
    return {
      ok: false,
      resp: b.fails >= MAX_AUTH_FAIL_PER_MIN
        ? jsonResp({ error: 'Too many failed attempts' }, 429, { 'Retry-After': '60' })
        : jsonResp({ error: 'Unauthorized' }, 401)
    };
  }
  return { ok: true };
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
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);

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


    // 1. POST /upload : Host uploads compressed personal image bundle
    if (request.method === 'POST' && parts[0] === 'upload' && !parts[1]) {
      const auth = checkHostAuth(request, env);
      if (!auth.ok) return auth.resp;

      const rawText = await request.text();
      if (new TextEncoder().encode(rawText).length > MAX_JSON_BYTES) {
        return jsonResp({ error: 'Payload too large' }, 413);
      }
      let parsed;
      try { parsed = JSON.parse(rawText); } catch { return jsonResp({ error: 'Invalid JSON' }, 400); }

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
        } catch {}
      }
      return jsonResp({ id, ttlSeconds }, 200);
    }

    // 2. GET /media/:id : Guest fetches host personal image bundle
    if (request.method === 'GET' && parts[0] === 'media' && parts[1] && !parts[2]) {
      if (!isSafeMediaKey(parts[1])) {
        return jsonResp({ error: 'Not found' }, 404);
      }
      if (!env.MEDIA_KV) return jsonResp({ error: 'MEDIA_KV not bound' }, 500);
      const data = await env.MEDIA_KV.get(parts[1]);
      if (!data) return jsonResp({ error: 'Not found or expired' }, 404);
      return new Response(data, {
        status: 200,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' }
      });
    }

    // 3. POST /inbox/create : Host creates 24h temporary inbox
    if (request.method === 'POST' && parts[0] === 'inbox' && parts[1] === 'create' && !parts[2]) {
      const auth = checkHostAuth(request, env);
      if (!auth.ok) return auth.resp;

      let ttlSeconds = DEFAULT_TTL_SECONDS;
      try {
        const body = await request.json();
        const rawTtl = Number(body?.ttlSeconds);
        if (Number.isFinite(rawTtl)) {
          ttlSeconds = Math.max(MIN_TTL_SECONDS, Math.min(MAX_TTL_SECONDS, Math.round(rawTtl)));
        }
      } catch {}

      const inboxId = randomId(8);
      const writeToken = randomId(8);
      const expiresAt = Date.now() + ttlSeconds * 1000;
      await env.MEDIA_KV.put(`ibx_${inboxId}`, JSON.stringify({ writeToken, expiresAt, items: [], ownerId: ownerCtx.ownerId }), { expirationTtl: ttlSeconds });
      return jsonResp({ inboxId, writeToken, ttlSeconds, expiresAt }, 200);
    }

    // 4. POST /inbox/:id/submit : Guest submits return payload
    if (request.method === 'POST' && parts[0] === 'inbox' && parts[1] && parts[2] === 'submit' && !parts[3]) {
      const inboxId = parts[1];
      if (!/^[a-zA-Z0-9_-]{4,32}$/.test(inboxId)) return jsonResp({ error: 'Invalid inbox ID' }, 400);
      const rawText = await request.text();
      if (new TextEncoder().encode(rawText).length > MAX_INBOX_SUBMIT_BYTES) return jsonResp({ error: 'Payload too large' }, 413);
      let body;
      try { body = JSON.parse(rawText); } catch { return jsonResp({ error: 'Invalid JSON' }, 400); }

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
      try { record = JSON.parse(existingStr); } catch { return jsonResp({ error: 'Corrupted inbox' }, 500); }
      if (!timingSafeEqualStr(record.writeToken, writeToken)) {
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

    // 5. GET /inbox/:id : Host fetches received guest requests (also /inbox/__ping__ for connection test)
    if (request.method === 'GET' && parts[0] === 'inbox' && parts[1] && !parts[2]) {
      const auth = checkHostAuth(request, env);
      if (!auth.ok) return auth.resp;

      const inboxId = parts[1];
      if (!/^[a-zA-Z0-9_-]{4,32}$/.test(inboxId)) return jsonResp({ error: 'Invalid inbox ID' }, 400);
      const existingStr = await env.MEDIA_KV.get(`ibx_${inboxId}`);
      if (!existingStr) return jsonResp({ items: [], expired: true }, 200, { 'Cache-Control': 'no-store' });
      let record;
      try { record = JSON.parse(existingStr); } catch { return jsonResp({ items: [] }, 200, { 'Cache-Control': 'no-store' }); }
      if (!isOwnerAllowed(record.ownerId, ownerCtx.ownerId, ownerCtx.registry)) {
        return jsonResp({ error: 'Inbox belongs to another member' }, 403, { 'Cache-Control': 'no-store' });
      }
      return jsonResp(
        { items: Array.isArray(record.items) ? record.items : [], expiresAt: record.expiresAt || 0, ownerId: String(record.ownerId || '') },
        200,
        { 'Cache-Control': 'no-store' }
      );
    }

    // 6. Cloud Board Share (81+ Pokémon / Immutable Link QR Mode)
    if (parts[0] === 'board') {
      // POST /board/publish : Host publishes a fresh immutable boardId (+ optional evictBoardIds)
      if (request.method === 'POST' && parts[1] === 'publish' && !parts[2]) {
        const auth = checkHostAuth(request, env);
        if (!auth.ok) return auth.resp;

        const rawText = await request.text();
        const byteLen = new TextEncoder().encode(rawText).length;
        if (byteLen > MAX_BOARD_BYTES) return jsonResp({ error: 'Board payload too large' }, 413);
        let body;
        try { body = JSON.parse(rawText); } catch { return jsonResp({ error: 'Invalid JSON' }, 400); }

        const payload = typeof body?.payload === 'string' ? body.payload.trim() : '';
        if (!payload) return jsonResp({ error: 'Missing payload' }, 400);

        const boardId = randomId(16);
        const rawTtl = Number(body?.ttlSeconds);
        const ttlSeconds = Number.isFinite(rawTtl)
          ? Math.max(MIN_TTL_SECONDS, Math.min(MAX_BOARD_TTL_SECONDS, Math.round(rawTtl)))
          : DEFAULT_BOARD_TTL_SECONDS;

        const createdAt = Date.now();
        const expiresAt = createdAt + ttlSeconds * 1000;
        await env.MEDIA_KV.put(
          `${BOARD_KEY_PREFIX}${boardId}`,
          JSON.stringify({ v: 1, boardId, createdAt, expiresAt, payload, ownerId: ownerCtx.ownerId }),
          { expirationTtl: ttlSeconds }
        );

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
          } catch {}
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
        if (!checkReadRateLimit(ip)) {
          return jsonResp({ error: 'Too many requests' }, 429, { 'Retry-After': '60' });
        }
        const boardId = parts[1];
        if (!BOARD_ID_RE.test(boardId)) {
          checkReadRateLimit(ip, { recordMiss: true });
          return jsonResp({ error: 'Not found' }, 404);
        }
        if (!env.MEDIA_KV) return jsonResp({ error: 'MEDIA_KV not bound' }, 500);
        const data = await env.MEDIA_KV.get(`${BOARD_KEY_PREFIX}${boardId}`);
        if (!data) {
          checkReadRateLimit(ip, { recordMiss: true });
          return jsonResp({ error: 'Board not found or expired' }, 404);
        }
        return new Response(data, {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=60' }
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

    return new Response(`PokéTrade User Worker ${WORKER_VERSION} OK`, {
      status: 200,
      headers: { ...CORS_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
};
