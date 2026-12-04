import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ConfigError } from '../lib/firebase';

export const notFound: RequestHandler = (req, res) => {
  res.status(404).json({ error: 'Not found', path: req.path });
};

// Express 5 forwards errors from async route handlers here automatically.
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  console.error('Unhandled error:', err);
  if (err instanceof ConfigError) {
    res.status(503).json({ error: 'Service is not configured' });
    return;
  }
  res.status(500).json({ error: 'Internal server error' });
};
