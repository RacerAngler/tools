// ==========================================================================
// PokéTrade Board — Personal User Worker v1.8.0 (Lightweight Edition)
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

const WORKER_VERSION = 'v1.8.0';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key, X-Backup-Label',
  'Access-Control-Expose-Headers': 'X-Backup-Updated-At, X-Backup-Label'
};

const MAX_JSON_BYTES = 5_000_000;        // 5MB for personal media bundles
const MAX_INBOX_SUBMIT_BYTES = 16_384;   // 16KB per guest inbox submission
const MAX_INBOX_ITEMS = 30;
const MIN_TTL_SECONDS = 60;
const DEFAULT_TTL_SECONDS = 86400;       // 24 hours
const MAX_TTL_SECONDS = 1209600;         // 14 days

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

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);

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
      await env.MEDIA_KV.put(id, JSON.stringify(parsed), { expirationTtl: ttlSeconds });

      if (prevId && prevId !== id && /^[a-zA-Z0-9_-]{4,32}$/.test(prevId) && !prevId.startsWith('ibx_') && !prevId.startsWith(BOARD_KEY_PREFIX) && !prevId.startsWith(BACKUP_KEY_PREFIX)) {
        try { await env.MEDIA_KV.delete(prevId); } catch {}
      }
      return jsonResp({ id, ttlSeconds }, 200);
    }

    // 2. GET /media/:id : Guest fetches host personal image bundle
    if (request.method === 'GET' && parts[0] === 'media' && parts[1] && !parts[2]) {
      if (parts[1].startsWith('ibx_') || parts[1].startsWith(BOARD_KEY_PREFIX) || parts[1].startsWith(BACKUP_KEY_PREFIX)) {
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
      await env.MEDIA_KV.put(`ibx_${inboxId}`, JSON.stringify({ writeToken, expiresAt, items: [] }), { expirationTtl: ttlSeconds });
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
      if (!env.MEDIA_KV) return jsonResp({ error: 'MEDIA_KV not bound' }, 500);

      const key = `ibx_${inboxId}`;
      const existingStr = await env.MEDIA_KV.get(key);
      if (!existingStr) return jsonResp({ error: 'Inbox not found or expired' }, 404);
      let record;
      try { record = JSON.parse(existingStr); } catch { return jsonResp({ error: 'Corrupted inbox' }, 500); }
      if (!timingSafeEqualStr(record.writeToken, writeToken)) return jsonResp({ error: 'Invalid writeToken' }, 403);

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
      return jsonResp(
        { items: Array.isArray(record.items) ? record.items : [], expiresAt: record.expiresAt || 0 },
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
          JSON.stringify({ v: 1, boardId, createdAt, expiresAt, payload }),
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
        for (const oldId of evictIds) {
          try {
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


    // 7. Personal Cloud Backup — Fixed 5 Slots (/backup/slots, /backup/slots/:n)
    //    X-API-Key required for all methods. No index key needed (parallel metadata reads).
    if (parts[0] === 'backup') {
      const auth = checkHostAuth(request, env);
      if (!auth.ok) return auth.resp;

      // GET /backup/slots : Read metadata of all 5 slots in parallel (0 writes, 5 reads)
      if (request.method === 'GET' && parts[1] === 'slots' && !parts[2]) {
        const slots = await Promise.all(
          [1, 2, 3, 4, 5].map(async (slot) => {
            const { value, metadata } = await env.MEDIA_KV.getWithMetadata(`${BACKUP_SLOT_PREFIX}${slot}`);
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
        const key = `${BACKUP_SLOT_PREFIX}${slot}`;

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
