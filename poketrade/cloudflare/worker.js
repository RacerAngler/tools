// ==========================================================================
// PokéTrade Board — Cloudflare Worker + KV Temporary Media Relay
// Bindings required:
//   - KV Namespace binding: MEDIA_KV
//   - Secret environment variable: UPLOAD_KEY (Host write passphrase / API key)
// ==========================================================================

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key'
};

const MAX_JSON_BYTES = 1_500_000; // ~1.5MB limit
const TTL_SECONDS = 86400; // Auto-expire after 24 hours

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

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);

    // POST /upload : Host uploads compressed image bundle (X-API-Key required)
    if (request.method === 'POST' && parts[0] === 'upload') {
      const requiredKey = String(env.UPLOAD_KEY || '');
      if (!requiredKey) {
        return new Response(JSON.stringify({ error: 'UPLOAD_KEY not configured' }), {
          status: 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
        });
      }
      const sentKey = request.headers.get('X-API-Key') || '';
      if (sentKey !== requiredKey) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
        });
      }

      const rawText = await request.text();
      if (new TextEncoder().encode(rawText).length > MAX_JSON_BYTES) {
        return new Response(JSON.stringify({ error: 'Payload too large' }), {
          status: 413,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
        });
      }

      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
        });
      }

      const id = randomId(7);
      await env.MEDIA_KV.put(id, JSON.stringify(parsed), {
        expirationTtl: TTL_SECONDS
      });

      return new Response(JSON.stringify({ id, ttlSeconds: TTL_SECONDS }), {
        status: 200,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
      });
    }

    // GET /media/:id : Guest fetches image bundle asynchronously
    if (request.method === 'GET' && parts[0] === 'media' && parts[1]) {
      const data = await env.MEDIA_KV.get(parts[1]);
      if (!data) {
        return new Response(JSON.stringify({ error: 'Not found or expired' }), {
          status: 404,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
        });
      }
      return new Response(data, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=300'
        }
      });
    }

    return new Response('PokéTrade Media Worker OK', {
      status: 200,
      headers: { ...CORS_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
};
