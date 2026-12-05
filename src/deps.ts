import type { Firestore } from 'firebase-admin/firestore';

/** Everything the app needs from the outside world. Tests replace these with fakes. */
export interface AppDeps {
  getDb: () => Firestore;
  verifyToken: (token: string) => Promise<{ uid: string; email?: string }>;
  now: () => number;
}
