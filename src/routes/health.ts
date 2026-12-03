import { Router } from 'express';
import { ConfigError, getDb, getProjectId } from '../lib/firebase';

const router = Router();

// Give up on Firestore after a few seconds instead of hanging until the platform kills us.
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

// GET /health  ->  is the API itself up? (no Firebase involved)
router.get('/', (_req, res) => {
  res.json({ status: 'ok', service: 'gkias-api', time: new Date().toISOString() });
});

// GET /health/firebase  ->  can the API reach Firestore with its credentials?
// The result is cached for 60s so this endpoint can't be used to rack up reads.
type Cached = { at: number; status: number; body: Record<string, unknown> };
let cached: Cached | null = null;

router.get('/firebase', async (_req, res) => {
  if (cached && Date.now() - cached.at < 60_000) {
    res.status(cached.status).json(cached.body);
    return;
  }

  let status = 200;
  let body: Record<string, unknown>;
  try {
    await withTimeout(getDb().doc('settings/homePage').get(), 8000); // one cheap read; the doc itself is not returned
    body = { status: 'ok', firebase: 'connected', projectId: getProjectId() };
  } catch (err) {
    console.error('Firebase health check failed:', err);
    status = 503;
    body = {
      status: 'error',
      firebase: 'unreachable',
      message:
        err instanceof ConfigError ? err.message : 'Firestore check failed. See the server logs.',
    };
  }

  cached = { at: Date.now(), status, body };
  res.status(status).json(body);
});

export default router;
