// Rules and helpers for files in Firebase Storage.
// Everything the website uploads lives in one of the folders below; nothing else can be
// created, completed or deleted through the API.

// ---- The small slice of the Storage library we use. Declared here (instead of importing the
// library's own types) so tests can supply a fake; TypeScript still checks that the real
// Bucket/File objects fit this shape.
export interface StorageFileMetadata {
  size?: string | number;
  contentType?: string;
  timeCreated?: string;
  metadata?: Record<string, unknown>;
}
export interface StorageFile {
  getSignedUrl(config: {
    version: 'v4';
    action: 'write';
    expires: number;
    contentType: string;
  }): Promise<[string]>;
  exists(): Promise<[boolean]>;
  getMetadata(): Promise<[StorageFileMetadata, ...unknown[]]>;
  setMetadata(metadata: { metadata: Record<string, string> }): Promise<unknown>;
  delete(options?: { ignoreNotFound?: boolean }): Promise<unknown>;
}
export interface StorageBucket {
  readonly name: string;
  file(path: string): StorageFile;
}

// ---- What each folder accepts
const MB = 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
const PDF_TYPES: Record<string, string> = { 'application/pdf': 'pdf' };

export interface FolderPolicy {
  /** allowed content types -> file extension used in the generated name */
  types: Record<string, string>;
  maxBytes: number;
}

export const UPLOAD_FOLDERS: Record<string, FolderPolicy> = {
  hero_images: { types: IMAGE_TYPES, maxBytes: 10 * MB },
  gallery_images: { types: IMAGE_TYPES, maxBytes: 10 * MB },
  banner_images: { types: IMAGE_TYPES, maxBytes: 10 * MB },
  schedules: { types: IMAGE_TYPES, maxBytes: 10 * MB },
  news_images: { types: IMAGE_TYPES, maxBytes: 10 * MB },
  news_pdfs: { types: PDF_TYPES, maxBytes: 25 * MB },
};

export const isUploadFolder = (name: unknown): name is string =>
  typeof name === 'string' && Object.hasOwn(UPLOAD_FOLDERS, name);

// ---- Names
/** Safe, readable file name: letters, digits, dot, dash, underscore only. */
export function sanitizeBaseName(filename: unknown): string {
  const raw = typeof filename === 'string' ? filename : '';
  const withoutExt = raw.replace(/\.[A-Za-z0-9]{1,5}$/, '');
  const clean = withoutExt
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 60);
  return clean || 'file';
}

export function buildObjectPath(
  folder: string,
  filename: unknown,
  extension: string,
  timestamp: number,
  randomPart: string,
): string {
  return `${folder}/${timestamp}_${randomPart}_${sanitizeBaseName(filename)}.${extension}`;
}

/**
 * Accepts only `<allowed folder>/<one file name>`. This is the gatekeeper for complete and
 * delete: it keeps those operations away from every other file in the bucket
 * and rejects tricks like `news_images/../secret` or nested folders.
 */
export function parseManagedPath(input: unknown): { folder: string; path: string } | null {
  if (typeof input !== 'string') return null;
  const match = /^([a-z_]+)\/([^/\\]{1,300})$/.exec(input);
  if (!match) return null;
  const [, folder, name] = match;
  if (!isUploadFolder(folder)) return null;
  if (name === '.' || name === '..' || /[\u0000-\u001f]/.test(name)) return null;
  return { folder, path: input };
}

// ---- Download URLs (same format Firebase's own SDK returns, so existing pages keep working)
const FIREBASE_HOST = 'firebasestorage.googleapis.com';

export const downloadUrl = (bucketName: string, path: string, token: string) =>
  `https://${FIREBASE_HOST}/v0/b/${bucketName}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;

/** Extracts the object path from one of OUR download URLs; null for anything else. */
export function pathFromDownloadUrl(url: string, bucketName: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.hostname !== FIREBASE_HOST) return null;
    const match = /^\/v0\/b\/([^/]+)\/o\/(.+)$/.exec(u.pathname);
    if (!match || match[1] !== bucketName) return null;
    return decodeURIComponent(match[2]);
  } catch {
    return null;
  }
}
