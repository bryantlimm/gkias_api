import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { cert, deleteApp, initializeApp } from 'firebase-admin/app';
import { getStorage } from 'firebase-admin/storage';
import { createApp } from '../index';
import { buildObjectPath, parseManagedPath, pathFromDownloadUrl, sanitizeBaseName } from '../lib/storage';
import { createFakeBucket, type FakeObject } from './fakeStorage';
import { createFakeDb, type FakeData } from './fakeDb';

const MB = 1024 * 1024;
const NOW = Date.parse('2026-12-05T10:00:00Z');
const BUCKET = 'demo-bucket';

const tokens: Record<string, { uid: string }> = {
  'admin-token': { uid: 'admin1' },
  'pelayan-token': { uid: 'pel1' },
  'regular-token': { uid: 'reg1' },
};
const verifyToken = async (t: string) => {
  if (!tokens[t]) throw new Error('bad token');
  return tokens[t];
};
const users: FakeData = {
  users: {
    admin1: { name: 'Ada', role: 'admin' },
    pel1: { name: 'Pel', role: 'pelayan' },
    reg1: { name: 'Reg', role: 'regular' },
  },
};

const listen = (app: ReturnType<typeof createApp>) =>
  new Promise<{ server: Server; base: string }>((resolve) => {
    const s = app.listen(0, () => resolve({ server: s, base: `http://127.0.0.1:${(s.address() as { port: number }).port}` }));
  });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const call = async (path: string, opts: { method?: string; token?: string; json?: unknown } = {}, origin: string) => {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(origin + path, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
};

// Each test gets its own bucket contents; the app is rebuilt per test (cheap) so state never leaks.
async function withApp(
  initial: Record<string, FakeObject>,
  fn: (t: { base: string; post: (p: string, json?: unknown, token?: string) => ReturnType<typeof call>; del: (q: string, token?: string) => ReturnType<typeof call>; objects: Record<string, FakeObject>; signed: ReturnType<typeof createFakeBucket>['signedRequests'] }) => Promise<void>,
) {
  const { bucket, objects, signedRequests } = createFakeBucket(BUCKET, initial);
  const s = await listen(createApp({ getDb: () => createFakeDb(users), getBucket: () => bucket, verifyToken, now: () => NOW }));
  try {
    await fn({
      base: s.base,
      post: (p, json, token = 'admin-token') => call(p, { method: 'POST', json, token }, s.base),
      del: (q, token = 'admin-token') => call(`/uploads${q}`, { method: 'DELETE', token }, s.base),
      objects,
      signed: signedRequests,
    });
  } finally {
    s.server.close();
  }
}

const jpeg = { folder: 'news_images', filename: 'Foto Natal.JPG', contentType: 'image/jpeg', size: 2 * MB };
const fresh = (over: Partial<FakeObject> = {}): FakeObject => ({ size: 1 * MB, contentType: 'image/jpeg', timeCreated: new Date(NOW - 60_000).toISOString(), ...over });
const old = (over: Partial<FakeObject> = {}): FakeObject => fresh({ timeCreated: '2025-01-01T00:00:00Z', ...over });

describe('who may use /uploads', () => {
  it('rejects everyone who is not a logged-in admin', () =>
    withApp({}, async ({ base }) => {
      for (const [token, expected] of [[undefined, 401], ['forged', 401], ['pelayan-token', 403], ['regular-token', 403]] as const) {
        const t = token as string;
        assert.equal((await call('/uploads', { method: 'POST', json: jpeg, token: t }, base)).status, expected, `POST ${token}`);
        assert.equal((await call('/uploads/complete', { method: 'POST', json: { path: 'news_images/a.jpg' }, token: t }, base)).status, expected, `complete ${token}`);
        assert.equal((await call('/uploads?path=news_images/a.jpg', { method: 'DELETE', token: t }, base)).status, expected, `DELETE ${token}`);
      }
    }));
});

describe('POST /uploads (step 1: ask for an upload link)', () => {
  it('returns a signed link for a safely-named path inside the right folder', () =>
    withApp({}, async ({ post, signed }) => {
      const { status, body } = await post('/uploads', jpeg);
      assert.equal(status, 201);
      assert.match(body.path, /^news_images\/\d+_[0-9a-f]{8}_Foto_Natal\.jpg$/);
      assert.ok(body.path.includes(String(NOW)));
      assert.equal(body.method, 'PUT');
      assert.deepEqual(body.headers, { 'Content-Type': 'image/jpeg' });
      assert.equal(body.maxBytes, 10 * MB);
      assert.equal(body.expiresAt, new Date(NOW + 15 * 60 * 1000).toISOString());
      assert.ok(body.uploadUrl.startsWith(`https://storage.googleapis.com/${BUCKET}/`));
      // the library was asked for exactly: a v4 WRITE link, 15 minutes, locked to this content type
      assert.deepEqual(signed, [{ path: body.path, config: { version: 'v4', action: 'write', expires: NOW + 15 * 60 * 1000, contentType: 'image/jpeg' } }]);
    }));

  it('takes the file extension from the content type, never from the client\'s file name', () =>
    withApp({}, async ({ post }) => {
      const r = await post('/uploads', { ...jpeg, filename: 'evil.html', contentType: 'image/png' });
      assert.match(r.body.path, /\.png$/);
      assert.ok(!r.body.path.includes('html'));
    }));

  it('accepts PDFs only in news_pdfs, images only in image folders', () =>
    withApp({}, async ({ post }) => {
      assert.equal((await post('/uploads', { folder: 'news_pdfs', filename: 'warta.pdf', contentType: 'application/pdf', size: 3 * MB })).status, 201);
      assert.equal((await post('/uploads', { folder: 'news_pdfs', filename: 'x.jpg', contentType: 'image/jpeg', size: 1000 })).body.error, 'invalid_type');
      assert.equal((await post('/uploads', { folder: 'hero_images', filename: 'x.pdf', contentType: 'application/pdf', size: 1000 })).body.error, 'invalid_type');
    }));

  it('works for all six folders', () =>
    withApp({}, async ({ post }) => {
      for (const folder of ['hero_images', 'gallery_images', 'banner_images', 'schedules', 'news_images']) {
        assert.equal((await post('/uploads', { ...jpeg, folder })).status, 201, folder);
      }
    }));

  it('rejects folders that are not on the list (so nothing else in the bucket can be touched)', () =>
    withApp({}, async ({ post }) => {
      for (const folder of ['registrations', 'retreat2026', '../secrets', 'news_images/sub', '', undefined, 42, '__proto__', 'constructor']) {
        const r = await post('/uploads', { ...jpeg, folder });
        assert.equal(r.status, 400, String(folder));
        assert.equal(r.body.error, 'invalid_folder');
      }
    }));

  it('rejects dangerous or unsupported content types', () =>
    withApp({}, async ({ post }) => {
      for (const contentType of ['image/svg+xml', 'text/html', 'application/javascript', 'image/heic', 'application/octet-stream', '', undefined, 5]) {
        assert.equal((await post('/uploads', { ...jpeg, contentType })).body.error, 'invalid_type', String(contentType));
      }
    }));

  it('enforces the size limit per folder, and rejects nonsense sizes', () =>
    withApp({}, async ({ post }) => {
      assert.equal((await post('/uploads', { ...jpeg, size: 10 * MB })).status, 201);
      const big = await post('/uploads', { ...jpeg, size: 10 * MB + 1 });
      assert.equal(big.status, 400);
      assert.deepEqual(big.body, { error: 'too_large', maxBytes: 10 * MB });
      assert.equal((await post('/uploads', { folder: 'news_pdfs', filename: 'a.pdf', contentType: 'application/pdf', size: 25 * MB })).status, 201);
      assert.equal((await post('/uploads', { folder: 'news_pdfs', filename: 'a.pdf', contentType: 'application/pdf', size: 25 * MB + 1 })).body.error, 'too_large');
      for (const size of [0, -5, 1.5, '2000', null, undefined, NaN]) {
        assert.equal((await post('/uploads', { ...jpeg, size })).body?.error, 'invalid_size', String(size));
      }
    }));

  it('survives hostile file names', () =>
    withApp({}, async ({ post }) => {
      for (const filename of ['../../etc/passwd', 'a/b\\c.jpg', '%2e%2e%2f', '<script>.jpg', 'a'.repeat(500) + '.jpg', 'ｆｕｌｌ.jpg', '..', '', undefined, 123, 'foto\u0000x.jpg']) {
        const r = await post('/uploads', { ...jpeg, filename });
        assert.equal(r.status, 201, String(filename).slice(0, 20));
        assert.match(r.body.path, /^news_images\/\d+_[0-9a-f]{8}_[A-Za-z0-9._-]{1,60}\.jpg$/, String(filename).slice(0, 20));
      }
    }));
});

describe('POST /uploads/complete (step 3: check what arrived, hand back the URL)', () => {
  const path = 'news_images/1_abcdef12_foto.jpg';

  it('returns a Firebase-style download URL and records the download token on the file', () =>
    withApp({ [path]: fresh() }, async ({ post, objects }) => {
      const { status, body } = await post('/uploads/complete', { path });
      assert.equal(status, 200);
      assert.equal(body.path, path);
      const token = objects[path].metadata?.firebaseStorageDownloadTokens;
      assert.match(token ?? '', /^[0-9a-f-]{36}$/);
      assert.equal(body.url, `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/news_images%2F1_abcdef12_foto.jpg?alt=media&token=${token}`);
    }));

  it('the URL has exactly the shape the website already stores (so next/image and old code keep working)', () =>
    withApp({ [path]: fresh() }, async ({ post }) => {
      const { body } = await post('/uploads/complete', { path });
      const u = new URL(body.url);
      assert.equal(u.hostname, 'firebasestorage.googleapis.com');
      assert.match(u.pathname, /^\/v0\/b\/[^/]+\/o\/.+/);
      assert.equal(u.searchParams.get('alt'), 'media');
      assert.ok(u.searchParams.get('token'));
      assert.equal(pathFromDownloadUrl(body.url, BUCKET), path); // and our own delete can read it back
    }));

  it('is repeatable: calling it twice returns the same URL', () =>
    withApp({ [path]: fresh() }, async ({ post }) => {
      const a = await post('/uploads/complete', { path });
      const b = await post('/uploads/complete', { path });
      assert.equal(a.body.url, b.body.url);
    }));

  it('keeps an existing token (files uploaded earlier through the Firebase SDK keep their URLs)', () =>
    withApp({ [path]: old({ metadata: { firebaseStorageDownloadTokens: 'tok-one,tok-two' } }) }, async ({ post }) => {
      const { body } = await post('/uploads/complete', { path });
      assert.ok(body.url.endsWith('token=tok-one'));
    }));

  it('404 when nothing was uploaded', () =>
    withApp({}, async ({ post }) => {
      const r = await post('/uploads/complete', { path });
      assert.equal(r.status, 404);
      assert.equal(r.body.error, 'file_missing');
    }));

  it('rejects, AND deletes, a brand-new file that is too big or the wrong type', () =>
    withApp({ [path]: fresh({ size: 11 * MB }), 'news_images/2_x_page.jpg': fresh({ contentType: 'text/html' }) }, async ({ post, objects }) => {
      assert.equal((await post('/uploads/complete', { path })).body.error, 'upload_rejected');
      assert.equal((await post('/uploads/complete', { path: 'news_images/2_x_page.jpg' })).status, 400);
      assert.deepEqual(Object.keys(objects), [], 'both bad files were removed');
    }));

  it('rejects but does NOT delete an old file (the endpoint can never wipe legitimate older files)', () =>
    withApp({ [path]: old({ size: 11 * MB }) }, async ({ post, objects }) => {
      assert.equal((await post('/uploads/complete', { path })).status, 400);
      assert.ok(path in objects);
      assert.equal(objects[path].metadata, undefined, 'and no token was added');
    }));

  it('only works on files inside the allowed folders', () =>
    withApp({ 'registrations/secret.pdf': fresh({ contentType: 'application/pdf' }), 'news_images/sub/a.jpg': fresh() }, async ({ post, objects }) => {
      for (const p of ['registrations/secret.pdf', 'news_images/sub/a.jpg', 'news_images/../registrations/secret.pdf', '../x', 'news_images/', '', undefined, 5, { a: 1 }]) {
        assert.equal((await post('/uploads/complete', { path: p })).body.error, 'invalid_path', String(p));
      }
      assert.equal(objects['registrations/secret.pdf'].metadata, undefined, 'untouched');
    }));
});

describe('DELETE /uploads', () => {
  const path = 'schedules/new-1733-foto.jpg'; // an old-style name written by the previous code

  it('deletes by path (including legacy file names)', () =>
    withApp({ [path]: old() }, async ({ del, objects }) => {
      assert.equal((await del(`?path=${encodeURIComponent(path)}`)).status, 204);
      assert.deepEqual(Object.keys(objects), []);
    }));

  it('deletes by download URL, as stored in the database', () =>
    withApp({ [path]: old() }, async ({ del, objects }) => {
      const url = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(path)}?alt=media&token=abc`;
      assert.equal((await del(`?url=${encodeURIComponent(url)}`)).status, 204);
      assert.deepEqual(Object.keys(objects), []);
    }));

  it('deleting something that is already gone is fine', () =>
    withApp({}, async ({ del }) => {
      assert.equal((await del(`?path=${encodeURIComponent(path)}`)).status, 204);
    }));

  it('refuses URLs from another bucket / host, and files outside the allowed folders', () =>
    withApp({ 'registrations/secret.pdf': old({ contentType: 'application/pdf' }), [path]: old() }, async ({ del, objects }) => {
      const bad = [
        `?url=${encodeURIComponent(`https://firebasestorage.googleapis.com/v0/b/other-bucket/o/${encodeURIComponent(path)}?alt=media`)}`,
        `?url=${encodeURIComponent(`https://evil.example/v0/b/${BUCKET}/o/${encodeURIComponent(path)}`)}`,
        `?url=${encodeURIComponent(`http://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(path)}`)}`,
        `?path=registrations/secret.pdf`,
        `?path=${encodeURIComponent('schedules/../registrations/secret.pdf')}`,
        `?path=${encodeURIComponent('schedules/a/b.jpg')}`,
        `?path=schedules`,
        `?url=${encodeURIComponent(`https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/registrations%2Fsecret.pdf?alt=media`)}`,
        `?url=not-a-url`,
        '',
      ];
      for (const q of bad) assert.equal((await del(q)).status, 400, q.slice(0, 70));
      assert.deepEqual(Object.keys(objects).sort(), ['registrations/secret.pdf', path].sort(), 'nothing was deleted');
    }));
});

describe('storage helpers', () => {
  it('sanitizeBaseName / buildObjectPath', () => {
    assert.equal(sanitizeBaseName('Foto Natal 2026.JPG'), 'Foto_Natal_2026');
    assert.equal(sanitizeBaseName('../../x'), 'x');
    assert.equal(sanitizeBaseName('日本語.png'), 'file');
    assert.equal(sanitizeBaseName(undefined), 'file');
    assert.equal(buildObjectPath('hero_images', 'a b.png', 'png', 5, 'r'), 'hero_images/5_r_a_b.png');
  });
  it('parseManagedPath', () => {
    assert.deepEqual(parseManagedPath('schedules/new-1-a b.jpg'), { folder: 'schedules', path: 'schedules/new-1-a b.jpg' });
    for (const bad of ['schedules/..', 'schedules/.', 'x/y.jpg', 'schedules/a\u0001b', 'schedules//a', '/schedules/a']) assert.equal(parseManagedPath(bad), null, bad);
  });
});

describe('real signing (uses the actual Google Storage library with a generated key; works offline)', () => {
  let server: Server;
  let realBase: string;
  const appName = 'signing-test';
  before(async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const app = initializeApp({ credential: cert({ projectId: 'demo', clientEmail: 'sa@demo.iam.gserviceaccount.com', privateKey }), storageBucket: BUCKET }, appName);
    ({ server, base: realBase } = await listen(createApp({ getDb: () => createFakeDb(users), getBucket: () => getStorage(app).bucket(), verifyToken }))); // real clock: the library checks expiry against it
  });
  after(async () => {
    server.close();
    const { getApp } = await import('firebase-admin/app');
    await deleteApp(getApp(appName));
  });

  it('POST /uploads returns a genuine V4 signed PUT link', async () => {
    const { status, body } = await call('/uploads', { method: 'POST', token: 'admin-token', json: jpeg }, realBase);
    assert.equal(status, 201);
    const u = new URL(body.uploadUrl);
    assert.equal(u.origin, 'https://storage.googleapis.com');
    assert.ok(u.pathname.startsWith(`/${BUCKET}/news_images/`));
    assert.equal(u.searchParams.get('X-Goog-Algorithm'), 'GOOG4-RSA-SHA256');
    assert.match(u.searchParams.get('X-Goog-Credential') ?? '', /^sa%40demo\.iam\.gserviceaccount\.com|^sa@demo\.iam\.gserviceaccount\.com/);
    const expires = Number(u.searchParams.get('X-Goog-Expires'));
    assert.ok(expires >= 895 && expires <= 900, `valid for ~15 minutes (got ${expires}s)`);
    const d = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(u.searchParams.get('X-Goog-Date') ?? '');
    assert.ok(d, 'signing date present');
    const signedAt = Date.UTC(+d![1], +d![2] - 1, +d![3], +d![4], +d![5], +d![6]);
    assert.ok(Math.abs(Date.now() - signedAt) < 10_000, 'signed just now');
    assert.equal(u.searchParams.get('X-Goog-SignedHeaders'), 'content-type;host'); // the file type is locked into the signature
    assert.match(u.searchParams.get('X-Goog-Signature') ?? '', /^[0-9a-f]{512}$/);
  });
});
