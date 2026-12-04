import { Router } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { str, strArray } from '../lib/serialize';

type Doc = Record<string, unknown>;

// Only these fields are ever returned. A field added to the Firestore document later
// stays private until it is added here on purpose.
function normalizeHomePage(d: Doc) {
  return {
    heroTitle: str(d.heroTitle),
    heroSubtitle: str(d.heroSubtitle),
    // Older documents stored a single `heroImageUrl`; the admin editor still supports that.
    heroImageUrls: strArray(d.heroImageUrls).length
      ? strArray(d.heroImageUrls)
      : strArray([d.heroImageUrl]),
    visi: str(d.visi),
    misi: str(d.misi),
    gerejaIndukTitle: str(d.gerejaIndukTitle),
    gerejaIndukDescription: str(d.gerejaIndukDescription),
    gerejaIndukImageUrl: str(d.gerejaIndukImageUrl),
  };
}

function normalizeGallery(d: Doc) {
  return {
    title: str(d.title) ?? '',
    description: str(d.description) ?? '',
    imageUrls: strArray(d.imageUrls),
  };
}

const SECTIONS = {
  homePage: normalizeHomePage,
  bannerSection: normalizeGallery,
  photoSection: normalizeGallery,
} as const;

type SectionName = keyof typeof SECTIONS;
const SECTION_NAMES = Object.keys(SECTIONS) as SectionName[];
const isSection = (name: string): name is SectionName => Object.hasOwn(SECTIONS, name);

export function settingsRouter(getDb: () => Firestore) {
  const router = Router();

  // GET /settings  ->  all public sections in ONE round trip (the home page needs all three).
  // A section that doesn't exist yet comes back as null.
  router.get('/', async (_req, res) => {
    const db = getDb();
    const snaps = await db.getAll(...SECTION_NAMES.map((name) => db.collection('settings').doc(name)));
    const body: Record<string, unknown> = {};
    SECTION_NAMES.forEach((name, i) => {
      const snap = snaps[i];
      body[name] = snap.exists ? SECTIONS[name](snap.data() ?? {}) : null;
    });
    res.json(body);
  });

  // GET /settings/:section  ->  a single section (404 if unknown or not created yet)
  router.get('/:section', async (req, res) => {
    const { section } = req.params;
    if (!isSection(section)) {
      res.status(404).json({ error: 'Unknown settings section' });
      return;
    }
    const snap = await getDb().collection('settings').doc(section).get();
    if (!snap.exists) {
      res.status(404).json({ error: 'Settings section not found' });
      return;
    }
    res.json(SECTIONS[section](snap.data() ?? {}));
  });

  return router;
}
