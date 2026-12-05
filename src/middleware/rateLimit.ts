import type { RequestHandler } from 'express';

/**
 * Allows `max` requests per `windowMs` from one IP address.
 * Note: the counters live in the server's memory, and Vercel may run several copies of the
 * server, so this is a speed bump against spam, not a hard guarantee.
 */
export function createRateLimiter(options: { windowMs: number; max: number; now?: () => number }): RequestHandler {
  const { windowMs, max, now = Date.now } = options;
  const hits = new Map<string, { count: number; resetAt: number }>();

  return (req, res, next) => {
    const t = now();
    if (hits.size > 1000) {
      for (const [key, entry] of hits) if (entry.resetAt <= t) hits.delete(key);
    }

    const key = req.ip ?? 'unknown';
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= t) {
      hits.set(key, { count: 1, resetAt: t + windowMs });
      return next();
    }
    if (entry.count >= max) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - t) / 1000)));
      res.status(429).json({ error: 'too_many_requests' });
      return;
    }
    entry.count += 1;
    next();
  };
}
