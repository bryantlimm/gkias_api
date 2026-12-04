// Helpers that turn raw Firestore documents into clean, predictable JSON.
// Rule of thumb: the API never returns a Firestore-specific type (Timestamp etc.)
// and never returns a field it wasn't explicitly told to expose.

// All public dates are shown in the church's local time zone, no matter where
// the server runs (Vercel runs in UTC, which would show the wrong day after 17:00 UTC).
const DISPLAY_TIME_ZONE = 'Asia/Jakarta';

const dateFormatter = new Intl.DateTimeFormat('id-ID', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  timeZone: DISPLAY_TIME_ZONE,
});

/** A string, or null when the field is missing / the wrong type. */
export const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** An array of non-empty strings; anything else becomes []. */
export const strArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v !== '') : [];

type TimestampLike = { toDate(): Date };
const isTimestamp = (value: unknown): value is TimestampLike =>
  typeof value === 'object' && value !== null && typeof (value as TimestampLike).toDate === 'function';

/**
 * `date`    : ready-to-display text, e.g. "4 Desember 2026" (what the website shows today)
 * `dateISO` : machine-readable timestamp, or null if the stored value wasn't a Timestamp
 */
export function describeDate(value: unknown): { date: string; dateISO: string | null } {
  if (isTimestamp(value)) {
    const d = value.toDate();
    return { date: dateFormatter.format(d), dateISO: d.toISOString() };
  }
  if (typeof value === 'string') return { date: value, dateISO: null };
  return { date: '', dateISO: null };
}
