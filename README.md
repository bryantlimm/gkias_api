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

## Endpoints

All public, read-only, no login needed. Data is always fresh (`Cache-Control: no-store`).

| Endpoint | Returns |
| --- | --- |
| `GET /health` | `{status:"ok"}`: the API is up |
| `GET /health/firebase` | can the API reach Firestore? |
| `GET /settings` | `{homePage, bannerSection, photoSection}` in one call (a missing section is `null`) |
| `GET /settings/:section` | one of `homePage`, `bannerSection`, `photoSection` (404 otherwise) |
| `GET /schedules` | `{schedules:[{id,name,time,order,imageUrl,description}]}` ordered by `order` |
| `GET /news?limit=3` | `{news:[{id,title,imageUrl,date,dateISO}]}` newest first (default and max: 100) |
| `GET /news/:id` | one article: same fields plus `body` and `pdfUrl` (404 if not found) |

Needs a login (`Authorization: Bearer <Firebase ID token>`):

| Endpoint | Does |
| --- | --- |
| `GET /me` | `{uid, email, name, role}` of the caller; the role always comes from the database |
| `PATCH /me` `{name}` | changes the caller's own display name; nothing else can be changed this way |

Admin only (login + `admin` role) — file uploads, see "Uploads" below:

| Endpoint | Does |
| --- | --- |
| `POST /uploads` `{folder, filename, contentType, size}` | checks the request and returns a 15-minute upload link for one new file |
| `POST /uploads/complete` `{path}` | verifies what was uploaded and returns its permanent URL |
| `DELETE /uploads?path=…` or `?url=…` | deletes a file (only inside the folders below) |

Conventions: lists are wrapped in a named key (`{news:[...]}`) so we can add paging later; a single
item is returned as a plain object. `date` is display text in Jakarta time (`"4 Desember 2026"`);
`dateISO` is the machine-readable timestamp. Only fields listed in `src/routes/*.ts` are ever returned.

## Authentication

`src/middleware/auth.ts` has two building blocks for new routes:

```ts
router.use(requireAuth(deps));                  // must send a valid Firebase ID token (else 401)
router.post('/x', requireRole('admin'), ...);   // and have this role in the database (else 403)
```

The token proves *who* someone is; their *role* is always read from `users/{uid}` in Firestore,
never from anything the browser sends. Roles: `admin`, `pelayan`, `volunteer`, `regular`
(anything unknown is treated as `regular`). Because the token goes in a header (not a cookie),
the API is not exposed to cross-site request forgery. A deleted account loses access straight
away because its `users` profile is gone.

`createApp()` takes `{getDb, getBucket, verifyToken, now}` so tests can swap in fakes.

## Uploads

Files never pass through this server (Vercel limits request bodies to 4.5 MB). Instead:
1. the browser calls `POST /uploads` and gets a short-lived link for exactly one file path;
2. the browser sends the file straight to Google Cloud Storage (`PUT`, same `Content-Type`);
3. the browser calls `POST /uploads/complete`; the API checks the real size and type (a brand-new
   file that doesn't match is deleted), attaches a Firebase download token and returns the URL.
   The URL has the same shape as the ones Firebase's own SDK produced, so existing data and
   `next/image` keep working.

Allowed folders (anything else is refused, for upload, complete and delete alike):

| Folder | Types | Max size |
| --- | --- | --- |
| `hero_images`, `gallery_images`, `banner_images`, `schedules`, `news_images` | JPEG, PNG, WebP, GIF | 10 MB |
| `news_pdfs` | PDF | 25 MB |

Adding a folder or type = edit `UPLOAD_FOLDERS` in `src/lib/storage.ts`.

### One-time bucket setup (CORS)

Browsers may only send files to the bucket if the bucket allows the website's origin. In the
Google Cloud Console open **Cloud Shell** (the `>_` icon, top right), sign in as the project owner, and run:

```bash
cat > cors.json <<'EOF2'
[
  {
    "origin": ["https://www.gkialamsutera.com", "https://gkialamsutera.com", "http://localhost:3000"],
    "method": ["PUT"],
    "responseHeader": ["Content-Type"],
    "maxAgeSeconds": 3600
  }
]
EOF2
gcloud storage buckets update gs://YOUR-BUCKET --cors-file=cors.json
```

Check it from any terminal (expect `access-control-allow-origin` in the answer):

```bash
curl -i -X OPTIONS "https://storage.googleapis.com/YOUR-BUCKET/test.jpg" \
  -H "Origin: https://www.gkialamsutera.com" \
  -H "Access-Control-Request-Method: PUT" \
  -H "Access-Control-Request-Headers: content-type"
```

## Tests

`npm test` runs the endpoint tests against a small in-memory fake of Firestore (`src/tests/fakeDb.ts`),
so no credentials are needed. They cover ordering, limits, dates, hidden fields, 404s and error handling.

## Layout

```
src/index.ts              Vercel entry point: builds and exports the Express app
src/dev.ts                local dev server (Vercel never runs this)
src/config/env.ts         reads settings from environment variables
src/lib/firebase.ts       lazy firebase-admin setup (Firestore, Auth, Storage)
src/routes/health.ts      /health and /health/firebase
src/routes/settings.ts    /settings (home page, banner, photo sections)
src/routes/schedules.ts   /schedules
src/routes/news.ts        /news and /news/:id
src/routes/me.ts          /me (logged-in user's profile)
src/routes/uploads.ts     /uploads (admin file uploads)
src/lib/storage.ts        upload rules (folders, types, sizes) and path/URL helpers
src/middleware/auth.ts    requireAuth + requireRole
src/middleware/rateLimit.ts  per-IP rate limiter
src/deps.ts               the swappable dependencies (database, token check, clock)
src/lib/serialize.ts      Firestore -> clean JSON helpers (dates, strings)
src/tests/                endpoint tests + the fake database
src/middleware/errors.ts  404 + error handler
```

Add new route files under `src/routes/` and mount them in `src/index.ts`.
Don't create `src/app.ts` or `src/server.ts` — Vercel looks for those names as entry points.

## Dependency note (important)

`package.json` has an `overrides` entry pinning `jose` to 5.x. `firebase-admin` 14 pulls in
`jwks-rsa` 4, which needs `jose` 6, and `jose` 6 is ESM-only: Vercel's runtime can't `require()` it
and the whole API crashes with `ERR_REQUIRE_ESM`. `jose` 5.x ships a normal CommonJS build and
`jwks-rsa` only uses two functions that exist in both. If you upgrade `firebase-admin` later, re-check
whether the override is still needed.

After changing dependencies, run `npm run check:vercel`: it loads the compiled app with
`require()` of ES modules disabled (how Vercel behaves). Local Node allows it, so local
`npm run dev` can work while Vercel crashes.

## Deploy

Push to `main`; Vercel (connected to this repo) deploys automatically. `vercel.json` pins the
function region (`hkg1`); change it to the region closest to your Firestore database.
