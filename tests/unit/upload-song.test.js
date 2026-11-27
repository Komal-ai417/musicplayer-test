/* upload-song Edge Function — staging -> GitHub -> library row.
   The real function code runs against the mock (storage download
   serves bytes from f.storageBlobs; GitHub PUT creates files). */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import {
  createFixture, ghFetchFactory, installDeno, importFunction, resetRateLimiters, makeRequest,
} from './helpers/sb-mock.js';

const USER2 = '22222222-2222-4222-8222-222222222222';

const ENV = {
  SUPABASE_URL: 'https://test.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role',
  GITHUB_OWNER: 'o',
  GITHUB_REPO: 'r',
  GITHUB_BRANCH: 'main',
  GITHUB_TOKEN: 'gh-test',
};

let handler;
let f;

/* real-ish audio headers */
const ID3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0, 0, 0, 0, 0, 0]); // "ID3..."
const MZ = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00]); // "MZ..." exe

const upload = (body) => handler(makeRequest('POST', { token: 'tok-user', body }));

beforeAll(async () => {
  installDeno(ENV);
  f = createFixture();
  globalThis.__sbClientFactory = () => f.client();
  globalThis.fetch = ghFetchFactory(f);
  handler = await importFunction('supabase/functions/upload-song/index.ts');
});

beforeEach(() => {
  resetRateLimiters();
  f.authUsers.clear();
  f.tokens.clear();
  f.songs = [];
  f.storageBlobs.clear();
  f.calls.gh.length = 0;
  f.calls.storageRemove.length = 0;
  Object.assign(f.errors, { rpc: null, storageRemove: null, storageList: null, storageDownload: null, authDelete: null, listUsers: null });
  f.gh.files.clear();
  f.gh.failMethod = null;
  f.gh.failStatus = 0;
  f.gh.fetchThrows = false;
  f.appConfig = { id: 1, invite_code: 'X', max_songs_per_user: 200, max_upload_mb: 20 };

  f.authUsers.set(USER2, { id: USER2, email: 'member@example.test' });
  f.tokens.set('tok-user', USER2);
});

const baseBody = (stagingPath) => ({
  staging_path: stagingPath,
  file_name: 'morning-walk.mp3',
  file_size: 100,
  duration_sec: 180,
  title: 'Morning Walk',
  artist: 'The Neighbours',
  album: 'Home Sessions',
  cover_data: null,
});

describe('upload-song: happy path', () => {
  it('moves staged audio to GitHub, inserts the row, cleans staging', async () => {
    const sp = `${USER2}/1234-morning-walk.mp3`;
    f.storageBlobs.set(sp, ID3);
    const res = await upload(baseBody(sp));
    expect(res.status).toBe(200);
    const d = await res.json();
    expect(d.song.title).toBe('Morning Walk');
    expect(f.songs).toHaveLength(1);
    expect(f.songs[0].file_path).toMatch(/^songs\//);
    expect(f.gh.files.size).toBe(1);
    // staging file consumed
    expect(f.calls.storageRemove.length).toBeGreaterThanOrEqual(1);
    expect(f.storageBlobs.size).toBe(0);
  });
});

describe('upload-song: magic bytes', () => {
  it('rejects a renamed executable with 415 and cleans staging', async () => {
    const sp = `${USER2}/1234-malware.mp3`;
    f.storageBlobs.set(sp, MZ);
    const res = await upload(baseBody(sp));
    expect(res.status).toBe(415);
    expect(f.songs).toHaveLength(0);
    // nothing ever reached GitHub
    expect(f.calls.gh.some((c) => c.method === 'PUT')).toBe(false);
    expect(f.gh.files.size).toBe(0);
    expect(f.calls.storageRemove.length).toBe(1);
    expect(f.storageBlobs.size).toBe(0);
  });

  it('accepts each real audio header family', async () => {
    const cases = {
      'mp3-tagged': new Uint8Array([0x49, 0x44, 0x33, 0x00]),
      'mp3-sync': new Uint8Array([0xff, 0xfb, 0x90, 0x00]),
      'ogg': new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02]),
      'flac': new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0x00]),
      'wav': new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]),
      'm4a': new Uint8Array([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70]),
      'webm': new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x00]),
    };
    let i = 0;
    for (const [name, bytes] of Object.entries(cases)) {
      i++;
      const sp = `${USER2}/900${i}-${name}.bin`;
      f.storageBlobs.set(sp, bytes);
      const res = await upload({ ...baseBody(sp), file_name: `${name}.mp3` });
      expect(res.status, name).toBe(200);
    }
    expect(f.songs).toHaveLength(Object.keys(cases).length);
  });
});

describe('upload-song: cover data (server-side strict regex)', () => {
  it('stores a valid base64 JPEG cover', async () => {
    const sp = `${USER2}/1234-cover.mp3`;
    f.storageBlobs.set(sp, ID3);
    const res = await upload({ ...baseBody(sp), cover_data: 'data:image/jpeg;base64,' + 'QUJD'.repeat(10) });
    expect(res.status).toBe(200);
    expect(f.songs[0].cover_data).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('stores NULL for an SVG cover (stored-XSS defense, matches ui.js SAFE_COVER_RE)', async () => {
    const sp = `${USER2}/1234-svg.mp3`;
    f.storageBlobs.set(sp, ID3);
    const res = await upload({
      ...baseBody(sp),
      cover_data: 'data:image/svg+xml,<script>alert(1)</script>',
    });
    expect(res.status).toBe(200);          // the song is fine,
    expect(f.songs[0].cover_data).toBeNull(); // the cover is dropped
  });

  it('stores NULL for a prefixed but malformed data URI', async () => {
    const sp = `${USER2}/1234-bad.mp3`;
    f.storageBlobs.set(sp, ID3);
    const res = await upload({ ...baseBody(sp), cover_data: 'data:image/png;base64,not!!base64' });
    expect(res.status).toBe(200);
    expect(f.songs[0].cover_data).toBeNull();
  });
});

describe('upload-song: failure handling', () => {
  it('network failure to GitHub -> 502, staging cleaned, no row', async () => {
    const sp = `${USER2}/1234-net.mp3`;
    f.storageBlobs.set(sp, ID3);
    f.gh.fetchThrows = true;
    const res = await upload(baseBody(sp));
    expect(res.status).toBe(502);
    expect(f.songs).toHaveLength(0);
    expect(f.gh.files.size).toBe(0);
    expect(f.calls.storageRemove.length).toBe(1);
    expect(f.storageBlobs.size).toBe(0);
  });

  it('extension that is not audio -> 415 before anything happens', async () => {
    const res = await upload({ ...baseBody(`${USER2}/1234-x.exe`), file_name: 'song.exe' });
    expect(res.status).toBe(415);
    expect(f.songs).toHaveLength(0);
  });

  it('staging path outside the caller\'s folder -> 400', async () => {
    const res = await upload({ ...baseBody(`${'11111111-1111-4111-8111-111111111111'}/1234-steal.mp3`) });
    expect(res.status).toBe(400);
  });

  it('song cap is enforced (422 when the user is at the limit)', async () => {
    f.appConfig.max_songs_per_user = 1;
    f.songs.push({ id: 'existing', user_id: USER2, title: 'x', file_path: 'songs/x.mp3', file_size: 1 });
    const sp = `${USER2}/1234-cap.mp3`;
    f.storageBlobs.set(sp, ID3);
    const res = await upload(baseBody(sp));
    expect(res.status).toBe(422);
    expect(f.songs).toHaveLength(1);
    expect(f.storageBlobs.size).toBe(0);
  });
});
