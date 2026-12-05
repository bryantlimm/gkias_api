// In-memory stand-in for a Storage bucket (same shape as StorageBucket in src/lib/storage.ts).
import type { StorageBucket, StorageFile, StorageFileMetadata } from '../lib/storage';

export interface FakeObject {
  size: number;
  contentType: string;
  timeCreated: string;
  metadata?: Record<string, string>;
}

export function createFakeBucket(name = 'demo-bucket', objects: Record<string, FakeObject> = {}) {
  const signedRequests: { path: string; config: Parameters<StorageFile['getSignedUrl']>[0] }[] = [];
  const bucket: StorageBucket = {
    name,
    file(path: string): StorageFile {
      return {
        getSignedUrl: async (config) => {
          signedRequests.push({ path, config });
          return [`https://storage.googleapis.com/${name}/${encodeURIComponent(path)}?X-Goog-Signature=fake`];
        },
        exists: async () => [path in objects],
        getMetadata: async () => {
          const o = objects[path];
          if (!o) throw new Error(`No such object: ${path}`);
          const meta: StorageFileMetadata = {
            size: String(o.size), // the real API reports size as a string
            contentType: o.contentType,
            timeCreated: o.timeCreated,
            metadata: o.metadata,
          };
          return [meta];
        },
        setMetadata: async ({ metadata }) => {
          if (!(path in objects)) throw new Error(`No such object: ${path}`);
          objects[path].metadata = { ...objects[path].metadata, ...metadata };
        },
        delete: async ({ ignoreNotFound } = {}) => {
          if (!(path in objects) && !ignoreNotFound) throw new Error(`No such object: ${path}`);
          delete objects[path];
        },
      };
    },
  };
  return { bucket, objects, signedRequests };
}
