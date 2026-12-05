import { Router } from 'express';
import type { AppDeps } from '../deps';
import { requireAuth } from '../middleware/auth';

const MAX_NAME_LENGTH = 100;

export function meRouter(deps: AppDeps) {
  const router = Router();
  router.use(requireAuth(deps));

  // GET /me  ->  who am I, and what may I do?
  router.get('/', (req, res) => {
    const { uid, email, name, role } = req.user!;
    res.json({ uid, email, name, role });
  });

  // PATCH /me  {name}  ->  change my own display name. Nothing else about my account can be
  // changed here (in particular not my role), whatever else is sent in the request.
  router.patch('/', async (req, res) => {
    const raw: unknown = req.body?.name;
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (name.length < 1 || name.length > MAX_NAME_LENGTH) {
      res.status(400).json({ error: 'invalid_name' });
      return;
    }
    const { uid, email, role } = req.user!;
    await deps.getDb().collection('users').doc(uid).update({ name });
    res.json({ uid, email, name, role });
  });

  return router;
}
