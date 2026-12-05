import type { Firestore } from 'firebase-admin/firestore';
import type { StorageBucket } from './lib/storage';

/** Everything the app needs from the outside world. Tests replace these with fakes. */
export interface AppDeps {
  getDb: () => Firestore;
  getBucket: () => StorageBucket;
  verifyToken: (token: string) => Promise<{ uid: string; email?: string }>;
  now: () => number;
}
