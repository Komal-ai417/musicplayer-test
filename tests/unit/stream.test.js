/* stream Edge Function — the signed playback-link verifier.
   The real function code runs with a fully mocked GitHub fetch:
   raw.githubusercontent.com 404s, so the Contents-API fallback is the
   path actually exercised. No Supabase client needed for this one. */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import {
  createFixture, ghFetchFactory, installDeno, importFunction, resetRateLimiters, makeRequest,
} from './helpers/sb-mock.js';

const USER2 = '22222222-2222-4222-8222-222222222222';
const PATH = `songs/${USER2}/170000000000-morning-walk.mp3`;

const ENV = {
  SUPABASE_URL: 'https://test.supabase.co',
  STREAM_SIGNING_SECRET: 'test-signing-secret',
  GITHUB_OWNER: 'o',
  GITHUB_REPO: 'r',
  GITHUB_BRANCH: 'main',
  GITHUB_TOKEN: 'gh-test',
};

let handler;
let f;

/* the SAME hmac the function computes (uid:p:exp) so tests can mint
   valid links and then break them in exactly one place each */
async function sig(u, p, e) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(ENV.STREAM_SIGNING_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(u + ':' + p + ':' + e));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const streamReq = async (params) => {
  const qs = new URLSearchParams(params).toString();
  return handler(makeRequest('GET', { url: 'https://test.supabase.co/functions/v1/stream?' + qs }));
};

beforeAll(async () => {
  installDeno(ENV);
  f = createFixture();
  globalThis.fetch = ghFetchFactory(f);
  handler = await importFunction('supabase/functions/stream/index.ts');
});

beforeEach(() => {
  resetRateLimiters();
  f.gh.files.clear();
  f.gh.failMethod = null;
  f.gh.failStatus = 0;
  f.gh.fetchThrows = false;
  f.gh.files.add(PATH);
  ENV.STREAM_SIGNING_SECRET = 'test-signing-secret'; // restore in case a test unset it
});

describe('stream: signature verification (owner-bound)', () => {
  it('a correctly signed link (uid inside the HMAC) streams the file', async () => {
    const e = Math.floor(Date.now() / 1000) + 60;
    const s = await sig(USER2, PATH, e);
    const res = await streamReq({ p: PATH, e, u: USER2, s });
    expect(res.status).toBe(200);
  });

  it('rejects a link whose signature was minted for a DIFFERENT owner (u swap)', async () => {
    const e = Math.floor(Date.now() / 1000) + 60;
    const s = await sig(USER2, PATH, e);
    const res = await streamReq({ p: PATH, e, u: '33333333-3333-4333-8333-333333333333', s });
    expect(res.status).toBe(403);
  });

  it('rejects a link with no uid at all (old-style unsigned-owner link)', async () => {
    const e = Math.floor(Date.now() / 1000) + 60;
    const s = await sig(USER2, PATH, e);
    const res = await streamReq({ p: PATH, e, s });
    expect(res.status).toBe(400);
  });

  it('rejects a tampered signature', async () => {
    const e = Math.floor(Date.now() / 1000) + 60;
    const s = (await sig(USER2, PATH, e)).slice(0, -2) + 'zz';
    const res = await streamReq({ p: PATH, e, u: USER2, s });
    expect(res.status).toBe(403);
  });

  it('rejects an expired link (403) regardless of signature validity', async () => {
    const e = Math.floor(Date.now() / 1000) - 10;
    const s = await sig(USER2, PATH, e);
    const res = await streamReq({ p: PATH, e, u: USER2, s });
    expect(res.status).toBe(403);
  });

  it('rejects a bad path (../ traversal) with 400', async () => {
    const e = Math.floor(Date.now() / 1000) + 60;
    const s = await sig(USER2, 'songs/../../etc/passwd', e);
    const res = await streamReq({ p: 'songs/../../etc/passwd', e, u: USER2, s });
    expect(res.status).toBe(400);
  });

  it('missing STREAM_SIGNING_SECRET -> friendly 500 (not a crypto crash)', async () => {
    ENV.STREAM_SIGNING_SECRET = '';
    const e = Math.floor(Date.now() / 1000) + 60;
    // the guard fires BEFORE any HMAC is computed, so the signature
    // value never matters here — pass a dummy
    const res = await streamReq({ p: PATH, e, u: USER2, s: 'deadbeef'.repeat(8) });
    expect(res.status).toBe(500);
    const d = await res.json();
    expect(d.error).toMatch(/STREAM_SIGNING_SECRET/);
  });

  it('missing file on GitHub -> 404 with a helpful message', async () => {
    const e = Math.floor(Date.now() / 1000) + 60;
    const s = await sig(USER2, PATH, e);
    f.gh.files.clear();
    const res = await streamReq({ p: PATH, e, u: USER2, s });
    expect(res.status).toBe(404);
  });

  it('network failure upstream -> 502, not an opaque runtime 500', async () => {
    const e = Math.floor(Date.now() / 1000) + 60;
    const s = await sig(USER2, PATH, e);
    f.gh.fetchThrows = true;
    const res = await streamReq({ p: PATH, e, u: USER2, s });
    expect(res.status).toBe(502);
  });
});
