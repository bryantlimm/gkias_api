# gkias-api

REST API for the GKI Alam Sutera website. Express 5 + TypeScript + `firebase-admin`, deployed on Vercel.

## Run locally

```bash
npm install
cp .env.example .env     # then fill in the values (see below)
npm run dev              # http://localhost:4000
```

Check it works:

- http://localhost:4000/health — the API is up
- http://localhost:4000/health/firebase — the API can reach Firestore

## Environment variables

| Name | Purpose |
| --- | --- |
| `FIREBASE_SERVICE_ACCOUNT_BASE64` | Service-account JSON, base64-encoded on one line (`base64 -i key.json \| tr -d '\n' \| pbcopy` on macOS) |
| `CORS_ORIGINS` | Frontend origins allowed to call the API, comma-separated (e.g. `https://yoursite.org`) |
| `FIREBASE_STORAGE_BUCKET` | Storage bucket name (used for uploads later) |
| `PORT` | Local dev port only (default 4000) |

**Never commit `.env` or the key file** (both are in `.gitignore`). On Vercel, set these under
Project → Settings → Environment Variables, then redeploy.

## Layout

```
src/index.ts              Vercel entry point: builds and exports the Express app
src/dev.ts                local dev server (Vercel never runs this)
src/config/env.ts         reads settings from environment variables
src/lib/firebase.ts       lazy firebase-admin setup (Firestore, Auth, Storage)
src/routes/health.ts      /health and /health/firebase
src/middleware/errors.ts  404 + error handler
```

Add new route files under `src/routes/` and mount them in `src/index.ts`.
Don't create `src/app.ts` or `src/server.ts` — Vercel looks for those names as entry points.

## Deploy

Push to `main`; Vercel (connected to this repo) deploys automatically. `vercel.json` pins the
function region (`hkg1`); change it to the region closest to your Firestore database.
