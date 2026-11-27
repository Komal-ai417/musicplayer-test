// ============================================================
// stream — Edge Function (the only door to song bytes)
// GET /functions/v1/stream?p=<file path>&e=<expiry>&u=<owner id>&s=<hmac>
//
// The <audio> element can't send login headers, so the songs
// function mints short-lived signed links for logged-in owners.
// This function verifies the signature — including the OWNER's uid,
// which is bound into the HMAC so links are attributable and
// revocable — then proxies bytes from GitHub (with the server-side
// token) — forwarding Range requests so seeking works. Without a
// valid signature nothing is returned.
// Includes a generous per-IP rate limit (seeking and chunked
// playback make many small requests — the budget is high so
// normal listening is never throttled).
// ============================================================

/* CORS: '*' by default (family app, GitHub Pages), but set the
   ALLOWED_ORIGINS secret (comma-separated origins) to lock every
   response to exactly your own origins. 'Vary: Origin' so caches
   never mix responses between origins. */
function corsHeaders(req: Request): Record<string, string> {
  const base: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, range',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Vary': 'Origin',
  };
  const allow = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (!allow.length) return { ...base, 'Access-Control-Allow-Origin': '*' };
  const origin = req.headers.get('origin') ?? '';
  if (origin && allow.includes(origin)) {
    return { ...base, 'Access-Control-Allow-Origin': origin };
  }
  return base; // unknown origin: no ACAO header, the browser blocks it
}

const json = (req: Request, data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
  });

async function hmacHex(text: string) {
  const secret = Deno.env.get('STREAM_SIGNING_SECRET') ?? '';
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* ---------- per-isolate rate limiting (best effort) ---------- */
const rlStore: Map<string, number[]> = (globalThis as any).__om_rl ?? new Map();
(globalThis as any).__om_rl = rlStore;
function rateLimit(key: string, limit: number, windowMs: number): number {
  const k = 'stream:' + key;
  const now = Date.now();
  const arr = rlStore.get(k) ?? [];
  while (arr.length && arr[0] <= now - windowMs) arr.shift();
  if (arr.length >= limit) return Math.ceil((arr[0] + windowMs - now) / 1000);
  arr.push(now);
  rlStore.set(k, arr);
  return 0; // 0 = allowed, >0 = retry-after seconds
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (req.method !== 'GET') return json(req, { error: 'Method not allowed.' }, 405);

  const url = new URL(req.url);
  const p = url.searchParams.get('p') ?? '';
  const e = parseInt(url.searchParams.get('e') ?? '0', 10);
  const u = url.searchParams.get('u') ?? '';
  const s = url.searchParams.get('s') ?? '';

  // path must look like one of our song files — blocks proxying arbitrary repo files
  if (!/^songs\/[A-Za-z0-9._\-\/]+$/.test(p) || p.includes('..') || p.includes('//')) {
    return json(req, { error: 'Bad path.' }, 400);
  }
  if (!Number.isFinite(e) || e <= 0) return json(req, { error: 'Bad expiry.' }, 400);
  // the owner uid is part of the signed payload: missing or malformed -> reject
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(u)) {
    return json(req, { error: 'Bad owner.' }, 400);
  }

  // check the secret BEFORE computing an HMAC over it (mirror the songs
  // function's friendly error instead of a crypto runtime error)
  if (!Deno.env.get('STREAM_SIGNING_SECRET')) {
    return json(req, { error: 'STREAM_SIGNING_SECRET is not set (setup guide, Step 5).' }, 500);
  }

  const now = Math.floor(Date.now() / 1000);
  if (now > e) return json(req, { error: 'This playback link expired. Refresh the page.' }, 403);

  const sig = await hmacHex(u + ':' + p + ':' + e);
  if (!sig || !safeEqual(sig, s)) return json(req, { error: 'Invalid signature.' }, 403);

  // 600 requests / 5 min / IP: a seek-heavy hour of listening stays
  // far below this; a script hammering the proxy does not.
  // The CLIENT-supplied entries of X-Forwarded-For are not trusted:
  // prefer cf-connecting-ip, else the LAST xff entry (the one the
  // platform itself appended), never the first (spoofable).
  const ip = req.headers.get('cf-connecting-ip') ??
    (() => {
      const xff = req.headers.get('x-forwarded-for') ?? '';
      const last = xff.split(',').pop() ?? '';
      return last.trim();
    })();
  const wait = rateLimit(ip || 'unknown', 600, 300_000);
  if (wait) return json(req, { error: 'Too many requests — slow down.' }, 429, { 'Retry-After': String(wait) });

  const owner = Deno.env.get('GITHUB_OWNER') ?? '';
  const repo = Deno.env.get('GITHUB_REPO') ?? '';
  const branch = Deno.env.get('GITHUB_BRANCH') ?? 'main';
  const token = Deno.env.get('GITHUB_TOKEN') ?? '';
  if (!owner || !repo || !token) {
    return json(req, { error: 'GITHUB_OWNER / GITHUB_REPO / GITHUB_TOKEN secrets are not set (setup guide, Step 5).' }, 500);
  }

  // Primary: raw.githubusercontent.com (fast, honours Range for
  // seeking). Fallback: the Contents API — a few tokens (some
  // fine-grained PATs) are refused by the raw host even though
  // the API accepts them, and the API works for every token that
  // can upload, so this makes playback bulletproof.
  const ghHeaders: Record<string, string> = {
    Authorization: 'Bearer ' + token,
    'User-Agent': 'our-music',
  };
  const range = req.headers.get('range');
  if (range) ghHeaders.Range = range; // keeps seeking / partial content working

  const encodedPath = p.split('/').map(encodeURIComponent).join('/');

  let up: Response;
  try {
    up = await fetch(
      'https://raw.githubusercontent.com/' + owner + '/' + repo + '/' +
        encodeURIComponent(branch) + '/' + encodedPath,
      { headers: ghHeaders },
    );

    if (up.status === 401 || up.status === 403 || up.status === 404) {
      const api = await fetch(
        'https://api.github.com/repos/' + owner + '/' + repo + '/contents/' +
          encodedPath + '?ref=' + encodeURIComponent(branch),
        { headers: { ...ghHeaders, Accept: 'application/vnd.github.raw' } },
      );
      if (api.ok || api.status === 206) up = api; // else keep the raw error below
    }
  } catch {
    return json(req, { error: 'Could not reach GitHub. Check the connection and retry.' }, 502);
  }

  if (up.status === 404) {
    return json(req, { error: 'File missing on GitHub (deleted?). Also check the GITHUB_BRANCH / GITHUB_REPO secrets.' }, 404);
  }
  if (!up.ok && up.status !== 206) return json(req, { error: 'Upstream error ' + up.status + '.' }, 502);

  const h = new Headers(corsHeaders(req));
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const v = up.headers.get(name);
    if (v) h.set(name, v);
  }
  return new Response(up.body, { status: up.status, headers: h });
});
