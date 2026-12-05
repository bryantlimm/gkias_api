import type { RequestHandler, Response } from 'express';
import type { AppDeps } from '../deps';
import { str } from '../lib/serialize';

export const ROLES = ['admin', 'pelayan', 'volunteer', 'regular'] as const;
export type Role = (typeof ROLES)[number];

export interface AuthUser {
  uid: string;
  email: string | null;
  name: string;
  role: Role;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

// Anything that isn't a known role gets the least privilege.
const toRole = (value: unknown): Role =>
  (ROLES as readonly string[]).includes(value as string) ? (value as Role) : 'regular';

const unauthorized = (res: Response) => {
  res.set('WWW-Authenticate', 'Bearer');
  res.status(401).json({ error: 'Unauthorized' });
};

/**
 * Who is calling? Reads `Authorization: Bearer <Firebase ID token>`, verifies it with Firebase,
 * then loads the person's profile (name + role) from the `users` collection.
 * The role always comes from the database, never from anything the browser sends.
 */
export function requireAuth({ getDb, verifyToken }: Pick<AppDeps, 'getDb' | 'verifyToken'>): RequestHandler {
  return async (req, res, next) => {
    const match = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '');
    if (!match) return unauthorized(res);

    let identity: { uid: string; email?: string };
    try {
      identity = await verifyToken(match[1]);
    } catch {
      return unauthorized(res); // expired, forged or malformed token
    }

    const snap = await getDb().collection('users').doc(identity.uid).get();
    if (!snap.exists) {
      res.status(403).json({ error: 'No profile for this account' });
      return;
    }
    const data = snap.data() ?? {};
    req.user = {
      uid: identity.uid,
      email: str(data.email) ?? identity.email ?? null,
      name: str(data.name) ?? '',
      role: toRole(data.role),
    };
    next();
  };
}

/** Use after requireAuth: only the listed roles may continue. */
export const requireRole =
  (...allowed: Role[]): RequestHandler =>
  (req, res, next) => {
    if (!req.user || !allowed.includes(req.user.role)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    next();
  };
