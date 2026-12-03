// Vercel entry point: it detects this file and runs the exported Express app.
// (For local development, see src/dev.ts.)
/// <reference types="node" />
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env';
import { errorHandler, notFound } from './middleware/errors';
import healthRouter from './routes/health';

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

app.get('/', (_req, res) => {
  res.json({ name: 'gkias-api', status: 'running' });
});
app.use('/health', healthRouter);

// Future routes go here, e.g.  app.use('/news', newsRouter);

app.use(notFound);
app.use(errorHandler);

export default app;
