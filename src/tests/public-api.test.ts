import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { after, before, describe, it, mock } from 'node:test';
import { Timestamp } from 'firebase-admin/firestore';
import { createApp } from '../index';
import { createFakeDb } from './fakeDb';

const data = {
  settings: {
    homePage: {
      heroTitle: 'Selamat Datang',
      heroSubtitle: 'Sub',
      heroImageUrls: ['https://img/1.jpg', 'https://img/2.jpg'],
      visi: 'Visi!',
      misi: 'Misi!',
      gerejaIndukTitle: 'Induk',
      gerejaIndukDescription: 'Desc',
      gerejaIndukImageUrl: 'https://img/induk.jpg',
      adminOnlyNote: 'PRIVATE: must never be exposed',
    },
    bannerSection: { title: 'Banner', description: 'B desc', imageUrls: ['https://img/b.jpg', '', 42] },
    // photoSection intentionally missing -> must come back as null
  },
  schedules: {
    s2: { name: 'Kebaktian 2', time: '10:00', order: 2, imageUrl: 'https://img/s2.jpg' },
    s1: { name: 'Kebaktian 1', time: '07:00', order: 1 },
    bad: { name: 'No order field' }, // orderBy('order') leaves this out, like real Firestore
  },
  news: {
    older: { title: 'Older', imageUrl: 'https://img/o.jpg', date: Timestamp.fromDate(new Date('2026-11-01T05:00:00Z')) },
    newest: {
      title: 'Newest',
      imageUrl: 'https://img/n.jpg',
      body: 'Isi berita',
      pdfUrl: 'https://files/warta.pdf',
      // 18:00 UTC on Dec 3 is 01:00 on Dec 4 in Jakarta: the site must say 4 Desember.
      date: Timestamp.fromDate(new Date('2026-12-03T18:00:00Z')),
    },
    middle: { title: 'Middle', imageUrl: 'https://img/m.jpg', date: Timestamp.fromDate(new Date('2026-11-20T05:00:00Z')) },
    legacy: { title: 'Legacy string date', imageUrl: 'x', date: '1 Januari 2020' },
  },
};

let server: Server;
let base: string;
let failingServer: Server;
let failingBase: string;

const get = async (path: string, origin = base) => {
  const res = await fetch(origin + path);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
};

const listen = (app: ReturnType<typeof createApp>) =>
  new Promise<{ server: Server; base: string }>((resolve) => {
    const s = app.listen(0, () => resolve({ server: s, base: `http://127.0.0.1:${(s.address() as { port: number }).port}` }));
  });

before(async () => {
  ({ server, base } = await listen(createApp({ getDb: () => createFakeDb(data as never) })));
  ({ server: failingServer, base: failingBase } = await listen(
    createApp({
      getDb: () => {
        throw new Error('simulated Firestore outage: secret-detail-123');
      },
    }),
  ));
});
after(() => {
  server.close();
  failingServer.close();
});

describe('GET /settings', () => {
  it('returns all sections in one call, with missing ones as null', async () => {
    const { status, body } = await get('/settings');
    assert.equal(status, 200);
    assert.equal(body.homePage.heroTitle, 'Selamat Datang');
    assert.deepEqual(body.homePage.heroImageUrls, ['https://img/1.jpg', 'https://img/2.jpg']);
    assert.equal(body.photoSection, null);
  });
  it('never leaks fields that were not explicitly exposed', async () => {
    const { body } = await get('/settings');
    assert.equal('adminOnlyNote' in body.homePage, false);
    assert.ok(!JSON.stringify(body).includes('PRIVATE'));
  });
  it('cleans up gallery image lists (drops empty / non-string entries)', async () => {
    const { body } = await get('/settings');
    assert.deepEqual(body.bannerSection, { title: 'Banner', description: 'B desc', imageUrls: ['https://img/b.jpg'] });
  });
  it('supports the legacy single heroImageUrl field', async () => {
    const db = createFakeDb({ settings: { homePage: { heroImageUrl: 'https://img/old.jpg' } } });
    const s = await listen(createApp({ getDb: () => db }));
    try {
      const { body } = await get('/settings/homePage', s.base);
      assert.deepEqual(body.heroImageUrls, ['https://img/old.jpg']);
      assert.equal(body.heroTitle, null);
    } finally {
      s.server.close();
    }
  });
});

describe('GET /settings/:section', () => {
  it('returns one section', async () => {
    const { status, body } = await get('/settings/homePage');
    assert.equal(status, 200);
    assert.equal(body.visi, 'Visi!');
  });
  it('404 for a section that does not exist yet', async () => {
    assert.equal((await get('/settings/photoSection')).status, 404);
  });
  it('404 for sections that are not public (cannot read arbitrary documents)', async () => {
    assert.equal((await get('/settings/somethingPrivate')).status, 404);
    assert.equal((await get('/settings/__proto__')).status, 404);
    assert.equal((await get('/settings/constructor')).status, 404);
  });
});

describe('GET /schedules', () => {
  it('returns schedules sorted by order, with safe defaults', async () => {
    const { status, body } = await get('/schedules');
    assert.equal(status, 200);
    assert.deepEqual(body.schedules.map((s: { id: string }) => s.id), ['s1', 's2']);
    assert.deepEqual(body.schedules[0], { id: 's1', name: 'Kebaktian 1', time: '07:00', order: 1, imageUrl: '', description: '' });
  });
});

describe('GET /news', () => {
  it('returns newest first; Timestamp dates become Indonesian text in Jakarta time', async () => {
    const { status, body } = await get('/news');
    assert.equal(status, 200);
    const titles = body.news.map((n: { title: string }) => n.title);
    // Firestore sorts strings after timestamps, so with desc order the string date comes first
    assert.deepEqual(titles, ['Legacy string date', 'Newest', 'Middle', 'Older']);
    const newest = body.news.find((n: { id: string }) => n.id === 'newest');
    assert.equal(newest.date, '4 Desember 2026');
    assert.equal(newest.dateISO, '2026-12-03T18:00:00.000Z');
    assert.equal('body' in newest, false, 'list items stay small: no body');
  });
  it('passes through legacy string dates', async () => {
    const { body } = await get('/news');
    const legacy = body.news.find((n: { id: string }) => n.id === 'legacy');
    assert.equal(legacy.date, '1 Januari 2020');
    assert.equal(legacy.dateISO, null);
  });
  it('honours ?limit and ignores nonsense', async () => {
    assert.equal((await get('/news?limit=2')).body.news.length, 2);
    assert.equal((await get('/news?limit=abc')).body.news.length, 4);
    assert.equal((await get('/news?limit=0')).body.news.length, 4);
    assert.equal((await get('/news?limit=-5')).body.news.length, 4);
    assert.equal((await get('/news?limit=999999')).body.news.length, 4); // clamped to 100, only 4 exist
  });
});

describe('GET /news/:id', () => {
  it('returns the full article', async () => {
    const { status, body } = await get('/news/newest');
    assert.equal(status, 200);
    assert.equal(body.title, 'Newest');
    assert.equal(body.body, 'Isi berita');
    assert.equal(body.pdfUrl, 'https://files/warta.pdf');
    assert.equal(body.date, '4 Desember 2026');
  });
  it('defaults missing body / pdfUrl to empty strings', async () => {
    const { body } = await get('/news/older');
    assert.equal(body.body, '');
    assert.equal(body.pdfUrl, '');
  });
  it('404 for unknown ids and for malformed ids', async () => {
    assert.equal((await get('/news/does-not-exist')).status, 404);
    assert.equal((await get('/news/..%2F..%2Fusers')).status, 404);
    assert.equal((await get('/news/a.b')).status, 404);
  });
});

describe('cross-cutting behaviour', () => {
  it('sends Cache-Control: no-store so admin edits show up immediately', async () => {
    assert.equal((await get('/news')).headers.get('cache-control'), 'no-store');
  });
  it('allows the configured frontend origin and no one else', async () => {
    const ok = await fetch(base + '/news', { headers: { Origin: 'http://localhost:3000' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'http://localhost:3000');
    const bad = await fetch(base + '/news', { headers: { Origin: 'https://evil.example' } });
    assert.equal(bad.headers.get('access-control-allow-origin'), null);
  });
  it('Firestore failures give a clean 500 with no internal details', async () => {
    const quiet = mock.method(console, 'error', () => {}); // the app logs these on purpose
    for (const path of ['/news', '/news/abc', '/settings', '/settings/homePage', '/schedules']) {
      const { status, body } = await get(path, failingBase);
      assert.equal(status, 500, path);
      assert.deepEqual(body, { error: 'Internal server error' });
    }
    assert.ok(quiet.mock.callCount() >= 5, 'errors are still logged server-side');
    quiet.mock.restore();
  });
  it('health and root still work', async () => {
    assert.equal((await get('/health')).body.status, 'ok');
    assert.equal((await get('/')).body.name, 'gkias-api');
  });
});
