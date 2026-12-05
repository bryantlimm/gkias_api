// A tiny in-memory stand-in for Firestore, just big enough for the endpoints under test.
// It mimics two real Firestore behaviours that matter here:
//  - orderBy() silently leaves out documents that don't have the field
//  - values of different types sort in a fixed order (numbers < timestamps < strings)
import { Timestamp, type Firestore } from 'firebase-admin/firestore';

type Doc = Record<string, unknown>;
export type FakeData = Record<string, Record<string, Doc>>;

const typeRank = (v: unknown) => (typeof v === 'number' ? 0 : v instanceof Timestamp ? 1 : 2);
function compare(a: unknown, b: unknown): number {
  if (typeRank(a) !== typeRank(b)) return typeRank(a) - typeRank(b);
  if (a instanceof Timestamp && b instanceof Timestamp) return a.toMillis() - b.toMillis();
  return (a as number | string) < (b as number | string) ? -1 : (a as number | string) > (b as number | string) ? 1 : 0;
}

const snapshot = (id: string, data: Doc | undefined) => ({ id, exists: data !== undefined, data: () => data });

class FakeQuery {
  constructor(
    private rows: [string, Doc][],
    private order?: { field: string; dir: 'asc' | 'desc' },
    private max?: number,
    private filters: [string, unknown][] = [],
  ) {}
  where(field: string, op: string, value: unknown) {
    if (op !== '==') throw new Error('the fake database only supports == filters');
    return new FakeQuery(this.rows, this.order, this.max, [...this.filters, [field, value]]);
  }
  orderBy(field: string, dir: 'asc' | 'desc' = 'asc') {
    return new FakeQuery(this.rows, { field, dir }, this.max, this.filters);
  }
  limit(n: number) {
    return new FakeQuery(this.rows, this.order, n, this.filters);
  }
  async get() {
    let rows = this.rows.filter(([, d]) => this.filters.every(([f, v]) => d[f] === v));
    if (this.order) {
      const { field, dir } = this.order;
      rows = rows.filter(([, d]) => d[field] !== undefined);
      rows.sort(([, a], [, b]) => (dir === 'asc' ? 1 : -1) * compare(a[field], b[field]));
    }
    if (this.max !== undefined) rows = rows.slice(0, this.max);
    return { docs: rows.map(([id, d]) => snapshot(id, d)) };
  }
}

// IDs must be unique across every fake instance: the app asks for a fresh one on each request.
let autoId = 0;

// NOTE: `data` is modified in place by writes, so tests can look at it afterwards.
export function createFakeDb(data: FakeData): Firestore {
  const ref = (col: string, id: string) => ({
    col,
    id,
    get: async () => snapshot(id, data[col]?.[id]),
    update: async (patch: Doc) => {
      if (!data[col]?.[id]) throw new Error(`NOT_FOUND: ${col}/${id}`);
      Object.assign(data[col][id], patch);
    },
  });
  const fake = {
    collection: (col: string) => {
      const query = new FakeQuery(Object.entries(data[col] ?? {}));
      return Object.assign(query, {
        doc: (id: string) => ref(col, id),
        add: async (doc: Doc) => {
          const id = `auto${++autoId}`;
          (data[col] ??= {})[id] = { ...doc };
          return { id };
        },
      });
    },
    getAll: async (...refs: { col: string; id: string }[]) =>
      refs.map((r) => snapshot(r.id, data[r.col]?.[r.id])),
  };
  return fake as unknown as Firestore;
}
