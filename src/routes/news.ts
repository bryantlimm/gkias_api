import { Router } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { describeDate, str } from '../lib/serialize';

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 100; // protects Firestore from `?limit=1000000`
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/; // Firestore auto-generated ids look like this

function parseLimit(raw: unknown): number {
  const n = typeof raw === 'string' ? Number.parseInt(raw, 10) : NaN;
  if (!Number.isInteger(n) || n < 1) return DEFAULT_LIMIT;
  return Math.min(n, MAX_LIMIT);
}

function toListItem(id: string, d: Record<string, unknown>) {
  return {
    id,
    title: str(d.title) ?? '',
    imageUrl: str(d.imageUrl) ?? '',
    ...describeDate(d.date),
  };
}

export function newsRouter(getDb: () => Firestore) {
  const router = Router();

  // GET /news?limit=3  ->  newest first (default and maximum: 100)
  router.get('/', async (req, res) => {
    const snap = await getDb()
      .collection('news')
      .orderBy('date', 'desc')
      .limit(parseLimit(req.query.limit))
      .get();
    res.json({ news: snap.docs.map((doc) => toListItem(doc.id, doc.data())) });
  });

  // GET /news/:id  ->  one article, including body and PDF link
  router.get('/:id', async (req, res) => {
    const { id } = req.params;
    if (!ID_PATTERN.test(id)) {
      res.status(404).json({ error: 'News not found' });
      return;
    }
    const snap = await getDb().collection('news').doc(id).get();
    if (!snap.exists) {
      res.status(404).json({ error: 'News not found' });
      return;
    }
    const d = snap.data() ?? {};
    res.json({ ...toListItem(snap.id, d), body: str(d.body) ?? '', pdfUrl: str(d.pdfUrl) ?? '' });
  });

  return router;
}
