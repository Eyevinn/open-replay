import { createHash } from 'node:crypto';
import type { Db } from '../db/index.js';

/**
 * In-memory nano stand-in with CouchDB's attachments, for the tests of clip thumbnails. It honours equality selectors, the `_rev` rule and these
 * attachment rules: a save with `_attachments[name].data` (base64) stores the bytes; a stub (`stub: true`) keeps what is there; a name left out of
 * `_attachments` is deleted; `get` answers stubs only; `attachment.get` answers the bytes. `find` answers documents WITHOUT `_attachments`, the
 * worst case, so a test shows that a writer that read through `find` would have dropped them unless it reads the document itself.
 */
export interface FakeDb extends Db {
  /** The bytes of an attachment, or undefined. */
  attachmentOf(id: string, name: string): Buffer | undefined;
  /** The attachment names a document has. */
  attachmentsOf(id: string): string[];
  /** The stored document as it is (with stubs), or undefined. */
  raw(id: string): Record<string, unknown> | undefined;
  /** Saves that went through, by document id. */
  readonly saves: string[];
  /** Puts a document in as it is (a clip saved before thumbnails). */
  seed(doc: Record<string, unknown>): void;
}

export function fakeDb(): FakeDb {
  const store = new Map<string, Record<string, unknown>>();
  const files = new Map<string, Map<string, { type: string; bytes: Buffer }>>();
  const saves: string[] = [];
  let n = 0;
  const err = (statusCode: number) => Object.assign(new Error(String(statusCode)), { statusCode });
  const stubs = (id: string) => {
    const f = files.get(id);
    if (!f || f.size === 0) return undefined;
    return Object.fromEntries([...f].map(([name, a]) => [name, { content_type: a.type, length: a.bytes.length, digest: `md5-${createHash('md5').update(a.bytes).digest('base64')}`, stub: true, revpos: 1 }]));
  };
  const docs = {
    config: { db: 'test' },
    insert: async (doc: Record<string, unknown>) => {
      const id = doc['_id'] as string;
      const cur = store.get(id);
      if (cur && cur['_rev'] !== doc['_rev']) throw err(409);
      if (!cur && doc['_rev']) throw err(409);
      const sent = (doc['_attachments'] ?? {}) as Record<string, { content_type?: string; data?: string; stub?: boolean }>;
      const kept = new Map<string, { type: string; bytes: Buffer }>();
      for (const [name, a] of Object.entries(sent)) {
        if (a.data !== undefined) kept.set(name, { type: a.content_type ?? 'application/octet-stream', bytes: Buffer.from(a.data, 'base64') });
        else if (a.stub) {
          const old = files.get(id)?.get(name);
          if (!old) throw err(412);
          kept.set(name, old);
        }
      }
      files.set(id, kept);
      const { _attachments: _a, ...rest } = doc;
      const rev = `${++n}-x`;
      store.set(id, { ...rest, _rev: rev });
      saves.push(id);
      return { ok: true, id, rev };
    },
    get: async (id: string) => {
      const d = store.get(id);
      if (!d) throw err(404);
      const s = stubs(id);
      return { ...structuredClone(d), ...(s ? { _attachments: s } : {}) };
    },
    destroy: async (id: string, rev: string) => {
      const d = store.get(id);
      if (!d) throw err(404);
      if (d['_rev'] !== rev) throw err(409);
      store.delete(id);
      files.delete(id);
      return { ok: true };
    },
    find: async ({ selector }: { selector: Record<string, unknown> }) => ({
      docs: [...store.values()]
        .filter((d) => Object.entries(selector).every(([k, v]) => (typeof v === 'object' && v !== null ? true : d[k] === v)))
        .map((d) => structuredClone(d)),
    }),
    attachment: {
      get: async (id: string, name: string) => {
        const a = files.get(id)?.get(name);
        if (!a) throw err(404);
        return a.bytes;
      },
    },
  };
  return {
    server: { db: { get: async () => ({}) } },
    docs,
    attachmentOf: (id: string, name: string) => files.get(id)?.get(name)?.bytes,
    attachmentsOf: (id: string) => [...(files.get(id)?.keys() ?? [])],
    raw: (id: string) => store.get(id),
    saves,
    seed: (doc: Record<string, unknown>) => { store.set(doc['_id'] as string, { ...doc, _rev: `${++n}-x` }); },
  } as unknown as FakeDb;
}
