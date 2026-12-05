import { Router } from 'express';
import { Timestamp } from 'firebase-admin/firestore';
import type { AppDeps } from '../deps';
import { createRateLimiter } from '../middleware/rateLimit';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 254;
const MAX_REASON_LENGTH = 2000;
const DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function deletionRequestsRouter({ getDb, now }: Pick<AppDeps, 'getDb' | 'now'>) {
  const router = Router();

  // At most 5 submissions per hour per visitor
  router.use(createRateLimiter({ windowMs: 60 * 60 * 1000, max: 5, now }));

  // POST /deletion-requests  {email, reason}
  // Public: anyone can ask for their account to be deleted. The answer is always the same
  // ("received") so the form can't be used to discover which emails have accounts.
  router.post('/', async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';

    if (!EMAIL_PATTERN.test(email) || email.length > MAX_EMAIL_LENGTH) {
      res.status(400).json({ error: 'invalid_email' });
      return;
    }
    if (reason.length < 1 || reason.length > MAX_REASON_LENGTH) {
      res.status(400).json({ error: 'invalid_reason' });
      return;
    }

    // Double-clicks and repeat submissions don't create duplicate requests
    const pending = await getDb()
      .collection('deletion_requests')
      .where('email', '==', email)
      .where('status', '==', 'pending')
      .limit(10)
      .get();
    const cutoff = now() - DUPLICATE_WINDOW_MS;
    const isDuplicate = pending.docs.some((doc) => {
      const created = doc.data().createdAt as { toMillis?: () => number } | undefined;
      return typeof created?.toMillis === 'function' && created.toMillis() >= cutoff;
    });

    if (!isDuplicate) {
      await getDb()
        .collection('deletion_requests')
        .add({ email, reason, status: 'pending', createdAt: Timestamp.fromMillis(now()) });
    }
    res.status(202).json({ status: 'received' });
  });

  return router;
}
