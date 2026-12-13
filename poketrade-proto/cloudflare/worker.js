// ==========================================================================
// PokéTrade Board — Cloudflare Worker + KV Media & Host Inbox Relay (v1.4.0)
// Bindings required:
//   - KV Namespace binding: MEDIA_KV
//   - Secret environment variable: UPLOAD_KEY (Host write passphrase / API key)
// ==========================================================================

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key'
};

const MAX_JSON_BYTES = 1_500_000; // ~1.5MB limit for media bundles
const MAX_INBOX_SUBMIT_BYTES = 16_384; // 16KB limit per guest submission
const MAX_INBOX_ITEMS = 30;
const MIN_TTL_SECONDS = 60;
const DEFAULT_TTL_SECONDS = 86400; // 24 hours
const MAX_TTL_SECONDS = 1209600; // 14 days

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

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);

    // POST /upload : Host uploads compressed image bundle (X-API-Key required)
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

      if (prevId && prevId !== id && /^[a-zA-Z0-9_-]{4,32}$/.test(prevId)) {
        try {
          await env.MEDIA_KV.delete(prevId);
        } catch {
          // Ignore already-expired keys
        }
      }

      return jsonResp({ id, ttlSeconds }, 200);
    }

    // GET /media/:id : Guest fetches image bundle asynchronously
    if (request.method === 'GET' && parts[0] === 'media' && parts[1]) {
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

    return new Response('PokéTrade Media & Inbox Worker OK', {
      status: 200,
      headers: { ...CORS_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
};
