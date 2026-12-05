import { type App, type ServiceAccount, cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

/** Thrown for setup problems (missing/invalid env vars). Safe to show its message. */
export class ConfigError extends Error {}

function loadServiceAccount(): ServiceAccount {
  const encoded = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  if (!encoded) {
    throw new ConfigError('FIREBASE_SERVICE_ACCOUNT_BASE64 is not set.');
  }

  let json: { project_id?: string; client_email?: string; private_key?: string };
  try {
    json = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  } catch {
    throw new ConfigError('FIREBASE_SERVICE_ACCOUNT_BASE64 is not valid base64-encoded JSON.');
  }

  if (!json.project_id || !json.client_email || !json.private_key) {
    throw new ConfigError(
      'FIREBASE_SERVICE_ACCOUNT_BASE64 is missing project_id, client_email or private_key.',
    );
  }

  return {
    projectId: json.project_id,
    clientEmail: json.client_email,
    privateKey: json.private_key,
  };
}

// Initialised lazily (on first use) so the server can start and answer /health
// even if Firebase is not configured yet, and so a config mistake produces a
// clear error instead of crashing on boot.
function getFirebaseApp(): App {
  const existing = getApps()[0];
  if (existing) return existing;

  const serviceAccount = loadServiceAccount();
  try {
    return initializeApp({
      credential: cert(serviceAccount),
      projectId: serviceAccount.projectId,
      storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
    });
  } catch (err) {
    console.error('Firebase initialisation failed:', err);
    throw new ConfigError('Firebase service account could not be loaded (is the private key intact?).');
  }
}

export const getDb = () => getFirestore(getFirebaseApp());
export const getFirebaseAuth = () => getAuth(getFirebaseApp());
export const getBucket = () => {
  if (!process.env.FIREBASE_STORAGE_BUCKET) throw new ConfigError('FIREBASE_STORAGE_BUCKET is not set.');
  return getStorage(getFirebaseApp()).bucket();
};
export const getProjectId = () => String(getFirebaseApp().options.projectId);

/** Checks a Firebase ID token (sent by the website/app after login) and says who it belongs to. */
export async function verifyIdToken(token: string): Promise<{ uid: string; email?: string }> {
  const decoded = await getFirebaseAuth().verifyIdToken(token);
  return { uid: decoded.uid, email: decoded.email };
}
