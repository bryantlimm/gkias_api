import { Router } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { str } from '../lib/serialize';

export function schedulesRouter(getDb: () => Firestore) {
  const router = Router();

  // GET /schedules  ->  service schedules, in the order set in the admin panel
  router.get('/', async (_req, res) => {
    const snap = await getDb().collection('schedules').orderBy('order', 'asc').get();
    res.json({
      schedules: snap.docs.map((doc) => {
        const d = doc.data();
        return {
          id: doc.id,
          name: str(d.name) ?? '',
          time: str(d.time) ?? '',
          order: typeof d.order === 'number' ? d.order : 0,
          imageUrl: str(d.imageUrl) ?? '',
          description: str(d.description) ?? '',
        };
      }),
    });
  });

  return router;
}
