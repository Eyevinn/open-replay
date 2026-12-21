import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Importing a file from the operator's own disk (#240, part of #234). The Studio sends the file in parts; Open Replay writes each part at its place
 * in one file on its own disk, so a finished upload is the file itself, byte for byte. Strom then downloads it from a one-time address
 * (`oneTimeUrl`) and the import job (`media-import.ts`) goes on as for an S3 file. Open Replay's copy is deleted when the import ends.
 *
 * - **Resume:** the Studio gives each upload a fingerprint (name, size, last-modified). An unfinished upload with the same fingerprint is
 *   continued from its first missing part. The list of parts that arrived is kept next to the file (`meta.json`), so it survives a restart.
 * - **Stale uploads:** an upload nobody has written to for `staleMs` (a day) is removed, with its file, unless an import is using it.
 * - **Room:** a new upload is refused when the folder's free space is less than the file plus `ROOM_PARTS` parts. The file is written in place,
 *   so no second copy is made; the margin is for the folder's other uploads and the part being written.
 */

/** The size of one part, in bytes. Each request stays well under the ~64 MiB the storage ingress takes (Eyevinn/open-live#548). */
export const PART_BYTES = 32 * 1024 * 1024;
/** The body limit of the parts route. A part is exactly `partBytes`, so this only has to be above it. */
export const PART_BODY_LIMIT = 64 * 1024 * 1024;
/** How long an upload may sit untouched before it is removed. */
export const STALE_MS = 24 * 60 * 60_000;
/** How long the one-time address handed to Strom is good for. Strom reads it once, when the download starts. */
export const TOKEN_MS = 15 * 60_000;
/** Free space kept beyond the file's size, in parts. */
export const ROOM_PARTS = 2;

export interface UploadView {
  uploadId: string;
  fileName: string;
  size: number;
  partBytes: number;
  totalParts: number;
  /** The first part that is missing: parts `0..parts-1` have all arrived. */
  parts: number;
  complete: boolean;
}

/** A refusal the route answers with `status`. */
export class UploadRefused extends Error {
  constructor(readonly status: 404 | 409 | 410 | 413 | 422 | 507, message: string) {
    super(message);
  }
}

export interface LocalUploadOptions {
  /** Where uploads are written. Left out: a folder of the system's temporary folder. */
  dir?: string;
  partBytes?: number;
  staleMs?: number;
  tokenMs?: number;
  /** Free bytes where `dir` is. Tests replace it; the default is `fs.statfs`. */
  freeBytes?: (dir: string) => Promise<number>;
  now?: () => number;
}

interface Meta {
  uploadId: string;
  fileName: string;
  size: number;
  fingerprint: string;
  partBytes: number;
  received: number[];
  touchedAt: number;
}

interface Token {
  uploadId: string;
  expires: number;
  used: boolean;
}

const sizeText = (n: number) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GiB` : `${Math.max(1, Math.round(n / 2 ** 20))} MiB`);
const isId = (id: string) => /^[0-9a-f-]{36}$/.test(id);

export class LocalUploads {
  readonly dir: string;
  readonly partBytes: number;
  private readonly staleMs: number;
  private readonly tokenMs: number;
  private readonly freeBytes: (dir: string) => Promise<number>;
  private readonly now: () => number;
  private readonly tokens = new Map<string, Token>();
  /** Uploads an import is using: the stale sweep leaves them alone. */
  private readonly claimed = new Set<string>();
  /** One write at a time per upload keeps `meta.json` whole. */
  private readonly queue = new Map<string, Promise<unknown>>();

  constructor(opts: LocalUploadOptions = {}) {
    this.dir = opts.dir ?? join(tmpdir(), 'open-replay-uploads');
    this.partBytes = opts.partBytes ?? PART_BYTES;
    this.staleMs = opts.staleMs ?? STALE_MS;
    this.tokenMs = opts.tokenMs ?? TOKEN_MS;
    this.now = opts.now ?? Date.now;
    this.freeBytes = opts.freeBytes ?? (async (d) => {
      const s = await statfs(d);
      return Number(s.bavail) * Number(s.bsize);
    });
  }

  private pathOf(id: string, name: 'data' | 'meta.json') {
    return join(this.dir, id, name);
  }

  private serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.queue.get(id) ?? Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => undefined);
    this.queue.set(id, tail);
    void tail.then(() => { if (this.queue.get(id) === tail) this.queue.delete(id); });
    return run;
  }

  private async readMeta(id: string): Promise<Meta | undefined> {
    if (!isId(id)) return undefined;
    try {
      return JSON.parse(await readFile(this.pathOf(id, 'meta.json'), 'utf8')) as Meta;
    } catch {
      return undefined;
    }
  }

  private async writeMeta(m: Meta): Promise<void> {
    await writeFile(this.pathOf(m.uploadId, 'meta.json'), JSON.stringify(m));
  }

  private view(m: Meta): UploadView {
    const have = new Set(m.received);
    let parts = 0;
    while (have.has(parts)) parts++;
    const totalParts = Math.max(1, Math.ceil(m.size / m.partBytes));
    return { uploadId: m.uploadId, fileName: m.fileName, size: m.size, partBytes: m.partBytes, totalParts, parts, complete: parts >= totalParts };
  }

  /**
   * Starts an upload, or continues the unfinished one with the same fingerprint. `limitBytes` is Strom's largest download (undefined: not known).
   * Refused before anything is written: a file above the limit, or one that does not fit on the disk.
   */
  async create(req: { fileName: string; size: number; fingerprint: string }, limitBytes: number | undefined): Promise<UploadView> {
    if (!Number.isSafeInteger(req.size) || req.size <= 0) throw new UploadRefused(422, 'The file is empty.');
    if (limitBytes !== undefined && limitBytes > 0 && req.size > limitBytes) {
      throw new UploadRefused(413, `The file is ${sizeText(req.size)}, above the ${sizeText(limitBytes)} (${limitBytes} bytes) Strom accepts for a download. Use a smaller file.`);
    }
    await mkdir(this.dir, { recursive: true });
    await this.sweep();
    const print = createHash('sha256').update(req.fingerprint).digest('hex');
    for (const id of await this.ids()) {
      const m = await this.readMeta(id);
      if (m && m.fingerprint === print && m.size === req.size && !this.claimed.has(id)) {
        m.touchedAt = this.now();
        await this.serial(id, () => this.writeMeta(m));
        return this.view(m);
      }
    }
    const need = req.size + ROOM_PARTS * this.partBytes;
    const free = await this.freeBytes(this.dir);
    if (free < need) {
      throw new UploadRefused(507, `Open Replay has not enough free disk space for this file: it needs ${sizeText(need)} (the file ${sizeText(req.size)} and room to put it together), ${sizeText(Math.max(0, free))} is free.`);
    }
    const uploadId = randomUUID();
    await mkdir(join(this.dir, uploadId));
    const fh = await open(this.pathOf(uploadId, 'data'), 'w');
    await fh.close();
    const m: Meta = { uploadId, fileName: req.fileName, size: req.size, fingerprint: print, partBytes: this.partBytes, received: [], touchedAt: this.now() };
    await this.writeMeta(m);
    return this.view(m);
  }

  /** Writes part `n`. It must be the next missing part or one already written (a repeat is harmless); it must have exactly the size the part has. */
  async putPart(id: string, n: number, body: Buffer): Promise<UploadView> {
    return this.serial(id, async () => {
      const m = await this.readMeta(id);
      if (!m) throw new UploadRefused(404, 'No such upload. It may have been removed after a day without a part; start again.');
      const v = this.view(m);
      if (!Number.isInteger(n) || n < 0 || n >= v.totalParts) throw new UploadRefused(422, `There is no part ${n}; this file has ${v.totalParts}.`);
      if (n > v.parts) throw new UploadRefused(409, `Part ${n} came before part ${v.parts}. Send the parts in order.`);
      const want = Math.min(m.partBytes, m.size - n * m.partBytes);
      if (body.length !== want) throw new UploadRefused(422, `Part ${n} is ${body.length} bytes; it must be ${want}.`);
      const fh = await open(this.pathOf(id, 'data'), 'r+');
      try {
        await fh.write(body, 0, body.length, n * m.partBytes);
      } finally {
        await fh.close();
      }
      if (!m.received.includes(n)) m.received.push(n);
      m.touchedAt = this.now();
      await this.writeMeta(m);
      return this.view(m);
    });
  }

  /** The upload, when it exists. */
  async get(id: string): Promise<UploadView | undefined> {
    const m = await this.readMeta(id);
    return m ? this.view(m) : undefined;
  }

  /** The import takes the upload: the stale sweep leaves it alone from now on. */
  claim(id: string): void {
    this.claimed.add(id);
  }

  /** Removes the upload with its file and its addresses. Never throws. */
  async remove(id: string): Promise<void> {
    this.claimed.delete(id);
    for (const [t, v] of this.tokens) if (v.uploadId === id) this.tokens.delete(t);
    if (!isId(id)) return;
    await rm(join(this.dir, id), { recursive: true, force: true }).catch(() => undefined);
  }

  private async ids(): Promise<string[]> {
    try {
      return (await readdir(this.dir)).filter(isId);
    } catch {
      return [];
    }
  }

  /** Removes every upload nobody touched for `staleMs` (and a folder with no readable `meta.json` that old). Returns how many went. */
  async sweep(): Promise<number> {
    let gone = 0;
    for (const id of await this.ids()) {
      if (this.claimed.has(id)) continue;
      const m = await this.readMeta(id);
      if (m && this.now() - m.touchedAt < this.staleMs) continue;
      if (!m && (await this.untouched(id))) continue;
      await rm(join(this.dir, id), { recursive: true, force: true }).catch(() => undefined);
      gone++;
    }
    return gone;
  }

  /** A folder without `meta.json` is a half-made upload: it is removed once it is older than `staleMs` by its own time. */
  private async untouched(id: string): Promise<boolean> {
    try {
      return this.now() - (await stat(join(this.dir, id))).mtimeMs < this.staleMs;
    } catch {
      return false;
    }
  }

  /**
   * A one-time address for Strom to fetch the file from: a path under `/api/v1/local-files/`. Good once, for `tokenMs`. The token is the only
   * thing in it that grants access, so it is random (32 bytes) and never logged.
   */
  oneTimeToken(id: string): string {
    const token = randomBytes(32).toString('base64url');
    this.tokens.set(token, { uploadId: id, expires: this.now() + this.tokenMs, used: false });
    return token;
  }

  /** Whether Strom has fetched the file with this token (or started to). */
  wasServed(token: string): boolean {
    return this.tokens.get(token)?.used === true;
  }

  /** Opens the file for the token, once. A used, expired or unknown token is refused. */
  async serve(token: string): Promise<{ stream: ReadStream; size: number; fileName: string }> {
    const t = this.tokens.get(token);
    if (!t) throw new UploadRefused(404, 'No such file.');
    if (t.used) throw new UploadRefused(410, 'This address has been used.');
    if (this.now() > t.expires) throw new UploadRefused(410, 'This address has expired.');
    // Claimed before the first await: two overlapping requests must not both get the file.
    t.used = true;
    let m;
    try {
      m = await this.readMeta(t.uploadId);
    } catch (e) {
      this.tokens.delete(token);
      throw e;
    }
    if (!m) {
      this.tokens.delete(token);
      throw new UploadRefused(404, 'No such file.');
    }
    return { stream: createReadStream(this.pathOf(t.uploadId, 'data')), size: m.size, fileName: m.fileName };
  }
}
