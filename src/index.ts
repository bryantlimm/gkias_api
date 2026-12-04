// Vercel entry point: it detects this file and runs the exported Express app.
// (For local development, see src/dev.ts.)
/// <reference types="node" />
import cors from 'cors';
import express from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import helmet from 'helmet';
import { env } from './config/env';
import { getDb as defaultGetDb } from './lib/firebase';
import { errorHandler, notFound } from './middleware/errors';
import healthRouter from './routes/health';
import { newsRouter } from './routes/news';
import { schedulesRouter } from './routes/schedules';
import { settingsRouter } from './routes/settings';

// `getDb` can be swapped out, which is how the tests run without a real database.
export function createApp(getDb: () => Firestore = defaultGetDb) {
  const app = express();

  app.set('trust proxy', 1); // we run behind Vercel's proxy
  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        // No Origin header = not a browser (curl, server-to-server): allow.
        if (!origin || env.corsOrigins.includes(origin)) return callback(null, true);
        callback(null, false);
      },
      credentials: true, // needed later for the login cookie
    }),
  );
  app.use(express.json({ limit: '100kb' }));

  // Always serve fresh data: when an admin saves a change, the website shows it right away.
  // (Caching can be switched on per route later if traffic ever needs it.)
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/', (_req, res) => {
    res.json({ name: 'gkias-api', status: 'running' });
  });
  app.use('/health', healthRouter);

  // Public, read-only endpoints (no login needed)
  app.use('/settings', settingsRouter(getDb));
  app.use('/schedules', schedulesRouter(getDb));
  app.use('/news', newsRouter(getDb));

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

export default createApp();
