import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { createApp } from '../index';
import { requireAuth, requireRole } from '../middleware/auth';
import { createRateLimiter } from '../middleware/rateLimit';
import { createFakeDb, type FakeData } from './fakeDb';

// Fake "Firebase login": the token text decides who you are.
const tokens: Record<string, { uid: string; email?: string }> = {
  'admin-token': { uid: 'admin1', email: 'admin@x.org' },
  'pelayan-token': { uid: 'pel1' },
  'regular-token': { uid: 'reg1' },
  'weird-role-token': { uid: 'weird1' },
  'no-profile-token': { uid: 'ghost' },
};
const verifyToken = async (token: string) => {
  const who = tokens[token];
  if (!who) throw new Error('invalid token');
  return who;
};

const now = () => Date.parse('2026-12-04T10:00:00Z');

const data: FakeData = {
  users: {
    admin1: { name: 'Ada Admin', email: 'admin@x.org', role: 'admin' },
    pel1: { name: 'Pak Pelayan', email: 'pel@x.org', role: 'pelayan' },
    reg1: { name: 'Reg', email: 'reg@x.org', role: 'regular', laporanAccess: false },
    weird1: { name: 'Odd', email: 'odd@x.org', role: 'superuser' },
  },
};

let server: Server;
let base: string;
const listen = (app: ReturnType<typeof express> | ReturnType<typeof createApp>) =>
  new Promise<{ server: Server; base: string }>((resolve) => {
    const s = app.listen(0, () => resolve({ server: s, base: `http://127.0.0.1:${(s.address() as { port: number }).port}` }));
  });

type Opts = { token?: string; method?: string; json?: unknown; headers?: Record<string, string> };
const call = async (path: string, opts: Opts = {}, origin = base) => {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(origin + path, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
};

before(async () => {
  ({ server, base } = await listen(createApp({ getDb: () => createFakeDb(data), verifyToken, now })));
});
after(() => server.close());

describe('authentication (GET /me)', () => {
  it('rejects requests with no token, a wrong scheme, or a bad token (401)', async () => {
    assert.equal((await call('/me')).status, 401);
    assert.equal((await call('/me', { headers: { authorization: 'Basic abc' } })).status, 401);
    assert.equal((await call('/me', { headers: { authorization: 'Bearer' } })).status, 401);
    const bad = await call('/me', { token: 'forged-token' });
    assert.equal(bad.status, 401);
    assert.equal(bad.headers.get('www-authenticate'), 'Bearer');
    assert.deepEqual(bad.body, { error: 'Unauthorized' });
  });
  it('rejects a valid login that has no profile (403)', async () => {
    assert.equal((await call('/me', { token: 'no-profile-token' })).status, 403);
  });
  it('returns the caller\'s own profile, with the role from the database', async () => {
    const { status, body } = await call('/me', { token: 'admin-token' });
    assert.equal(status, 200);
    assert.deepEqual(body, { uid: 'admin1', email: 'admin@x.org', name: 'Ada Admin', role: 'admin' });
    assert.equal((await call('/me', { token: 'pelayan-token' })).body.role, 'pelayan');
  });
  it('treats an unknown role as the least-privileged "regular"', async () => {
    assert.equal((await call('/me', { token: 'weird-role-token' })).body.role, 'regular');
  });
  it('never returns private profile fields', async () => {
    const { body } = await call('/me', { token: 'regular-token' });
    assert.deepEqual(Object.keys(body).sort(), ['email', 'name', 'role', 'uid']);
  });
});

describe('PATCH /me', () => {
  it('requires login', async () => {
    assert.equal((await call('/me', { method: 'PATCH', json: { name: 'X' } })).status, 401);
  });
  it('changes only the name, and trims it', async () => {
    const { status, body } = await call('/me', { method: 'PATCH', token: 'pelayan-token', json: { name: '  Pak Baru  ' } });
    assert.equal(status, 200);
    assert.equal(body.name, 'Pak Baru');
    assert.equal(data.users.pel1.name, 'Pak Baru');
    assert.equal(data.users.pel1.role, 'pelayan');
  });
  it('CANNOT be used to escalate privileges (role / laporanAccess in the body are ignored)', async () => {
    const { status, body } = await call('/me', {
      method: 'PATCH',
      token: 'regular-token',
      json: { name: 'Sneaky', role: 'admin', laporanAccess: true, email: 'evil@x.org' },
    });
    assert.equal(status, 200);
    assert.equal(body.role, 'regular');
    assert.equal(data.users.reg1.role, 'regular');
    assert.equal(data.users.reg1.laporanAccess, false);
    assert.equal(data.users.reg1.email, 'reg@x.org');
    // and the next request still sees a regular user
    assert.equal((await call('/me', { token: 'regular-token' })).body.role, 'regular');
  });
  it('rejects empty, blank, over-long and non-string names (400)', async () => {
    for (const name of ['', '   ', 'x'.repeat(101), 42, null, { a: 1 }, undefined]) {
      const r = await call('/me', { method: 'PATCH', token: 'admin-token', json: { name } });
      assert.equal(r.status, 400, JSON.stringify(name));
    }
    assert.equal(data.users.admin1.name, 'Ada Admin');
  });
});

describe('role guard', () => {
  it('lets only the listed roles through', async () => {
    const app = express();
    const deps = { getDb: () => createFakeDb(data), verifyToken };
    app.get('/admin-only', requireAuth(deps), requireRole('admin'), (_req, res) => void res.json({ ok: true }));
    app.get('/staff', requireAuth(deps), requireRole('admin', 'pelayan'), (_req, res) => void res.json({ ok: true }));
    const s = await listen(app);
    try {
      assert.equal((await call('/admin-only', { token: 'admin-token' }, s.base)).status, 200);
      assert.equal((await call('/admin-only', { token: 'pelayan-token' }, s.base)).status, 403);
      assert.equal((await call('/admin-only', { token: 'regular-token' }, s.base)).status, 403);
      assert.equal((await call('/admin-only', { token: 'weird-role-token' }, s.base)).status, 403);
      assert.equal((await call('/admin-only', {}, s.base)).status, 401);
      assert.equal((await call('/staff', { token: 'pelayan-token' }, s.base)).status, 200);
      assert.equal((await call('/staff', { token: 'regular-token' }, s.base)).status, 403);
    } finally {
      s.server.close();
    }
  });
});

describe('rate limiter', () => {
  it('blocks after the limit, then allows again after the window', async () => {
    let t = 1_000_000;
    const app = express();
    app.use(createRateLimiter({ windowMs: 60_000, max: 3, now: () => t }));
    app.get('/', (_req, res) => void res.json({ ok: true }));
    const s = await listen(app);
    try {
      for (let i = 0; i < 3; i++) assert.equal((await call('/', {}, s.base)).status, 200);
      const blocked = await call('/', {}, s.base);
      assert.equal(blocked.status, 429);
      assert.equal(blocked.headers.get('retry-after'), '60');
      assert.deepEqual(blocked.body, { error: 'too_many_requests' });
      t += 60_001;
      assert.equal((await call('/', {}, s.base)).status, 200);
    } finally {
      s.server.close();
    }
  });
});
