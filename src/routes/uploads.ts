import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { AppDeps } from '../deps';
import {
  UPLOAD_FOLDERS,
  buildObjectPath,
  downloadUrl,
  isUploadFolder,
  parseManagedPath,
  pathFromDownloadUrl,
} from '../lib/storage';
import { requireAuth, requireRole } from '../middleware/auth';

const UPLOAD_LINK_LIFETIME_MS = 15 * 60 * 1000;
const RECENT_MS = 60 * 60 * 1000; // a rejected upload is only auto-deleted if it is this new
const TOKEN_KEY = 'firebaseStorageDownloadTokens'; // the same metadata key Firebase's SDK uses

/**
 * Uploads happen in three steps so big files never pass through this server
 * (Vercel limits request bodies to 4.5 MB):
 *   1. POST   /uploads           ask for a short-lived upload link for one specific file
 *   2. (browser PUTs the file straight to Google Storage)
 *   3. POST   /uploads/complete  we check what really arrived and return the final URL
 * Plus DELETE /uploads to remove a file. Admins only.
 */
export function uploadsRouter(deps: AppDeps) {
  const router = Router();
  router.use(requireAuth(deps), requireRole('admin'));

  // ---- Step 1
  router.post('/', async (req, res) => {
    const { folder, filename, contentType, size } = req.body ?? {};

    if (!isUploadFolder(folder)) {
      res.status(400).json({ error: 'invalid_folder' });
      return;
    }
    const policy = UPLOAD_FOLDERS[folder];
    const extension = typeof contentType === 'string' ? policy.types[contentType] : undefined;
    if (!extension || typeof contentType !== 'string') {
      res.status(400).json({ error: 'invalid_type', allowed: Object.keys(policy.types) });
      return;
    }
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 1) {
      res.status(400).json({ error: 'invalid_size' });
      return;
    }
    if (size > policy.maxBytes) {
      res.status(400).json({ error: 'too_large', maxBytes: policy.maxBytes });
      return;
    }

    const now = deps.now();
    const path = buildObjectPath(folder, filename, extension, now, randomUUID().slice(0, 8));
    const expires = now + UPLOAD_LINK_LIFETIME_MS;
    const [uploadUrl] = await deps
      .getBucket()
      .file(path)
      .getSignedUrl({ version: 'v4', action: 'write', expires, contentType });

    res.status(201).json({
      path,
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': contentType }, // the browser must send exactly this
      maxBytes: policy.maxBytes,
      expiresAt: new Date(expires).toISOString(),
    });
  });

  // ---- Step 3
  router.post('/complete', async (req, res) => {
    const parsed = parseManagedPath(req.body?.path);
    if (!parsed) {
      res.status(400).json({ error: 'invalid_path' });
      return;
    }
    const bucket = deps.getBucket();
    const file = bucket.file(parsed.path);

    const [exists] = await file.exists();
    if (!exists) {
      res.status(404).json({ error: 'file_missing' });
      return;
    }

    const [meta] = await file.getMetadata();
    const policy = UPLOAD_FOLDERS[parsed.folder];
    const size = Number(meta.size);
    const typeOk = typeof meta.contentType === 'string' && Object.hasOwn(policy.types, meta.contentType);
    const sizeOk = Number.isFinite(size) && size >= 1 && size <= policy.maxBytes;

    if (!typeOk || !sizeOk) {
      // What arrived isn't what was announced (wrong type or too big). Remove it, but only if it is
      // brand new, so this endpoint can never be used to wipe an older, legitimate file.
      const created = Date.parse(meta.timeCreated ?? '');
      if (Number.isFinite(created) && deps.now() - created < RECENT_MS) {
        await file.delete({ ignoreNotFound: true });
      }
      res.status(400).json({ error: 'upload_rejected' });
      return;
    }

    // Reuse an existing download token if the file already has one; otherwise create it.
    const existing = meta.metadata?.[TOKEN_KEY];
    let token = typeof existing === 'string' ? existing.split(',')[0].trim() : '';
    if (!token) {
      token = randomUUID();
      await file.setMetadata({ metadata: { [TOKEN_KEY]: token } });
    }
    res.json({ path: parsed.path, url: downloadUrl(bucket.name, parsed.path, token) });
  });

  // ---- Removing a file:  DELETE /uploads?path=news_images/123_ab_x.jpg   or   ?url=<its download URL>
  router.delete('/', async (req, res) => {
    const { path: rawPath, url } = req.query;
    const bucket = deps.getBucket();
    const candidate =
      typeof rawPath === 'string' && rawPath
        ? rawPath
        : typeof url === 'string' && url
          ? pathFromDownloadUrl(url, bucket.name)
          : null;

    const parsed = parseManagedPath(candidate);
    if (!parsed) {
      res.status(400).json({ error: 'invalid_path' });
      return;
    }
    await bucket.file(parsed.path).delete({ ignoreNotFound: true });
    res.status(204).end();
  });

  return router;
}
