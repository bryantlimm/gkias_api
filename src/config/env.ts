const isProd = process.env.NODE_ENV === 'production';

// Frontend origins allowed to call this API from a browser.
// In local development we default to the Next.js dev server.
const configured = (process.env.CORS_ORIGINS ?? '')
  .split(',')
  .map((s) => s.trim().replace(/\/$/, ''))
  .filter(Boolean);

export const env = {
  isProd,
  corsOrigins: configured.length > 0 || isProd ? configured : ['http://localhost:3000'],
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
};
