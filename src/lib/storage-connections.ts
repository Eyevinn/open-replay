import { randomUUID } from 'node:crypto';
import type { DocumentScope } from 'nano';
import { isNotFound, type Db } from '../db/index.js';
import { CredentialCrypto, resolveCredentialKey } from './credential-crypto.js';
import { deleteObject, describeS3Failure, listObjects, putObject, type ObjectPage, type S3Target } from './s3.js';
import { checkEndpoint } from './url-guard.js';

/**
 * Storage connections: the S3-compatible buckets Open Replay can write to, set in the Studio. A connection holds a secret key, Open
 * Replay's first stored credential. It is kept as `encv1:` ciphertext (see `credential-crypto.ts`), written once and never returned: a view
 * says only whether one is set (`secretKeySet`). The endpoint passes the address guard (`url-guard.ts`) on create, edit and Test.
 */
export interface StorageDoc {
  _id: string;
  _rev?: string;
  type: 'storage-connection';
  name: string;
  /** `host[:port]`. */
  endpoint: string;
  useSsl: boolean;
  region: string;
  accessKey: string;
  /** `encv1:...`, never plain text. */
  secretKeyEnc: string;
  bucket: string;
  /** Empty, or a folder path ending in `/`. */
  prefix: string;
  createdAt: string;
  updatedAt: string;
}

/** What the API shows of a connection: no secret, only whether one is set. */
export interface StorageView {
  id: string;
  name: string;
  endpoint: string;
  useSsl: boolean;
  region: string;
  accessKey: string;
  secretKeySet: boolean;
  bucket: string;
  prefix: string;
  createdAt: string;
}

export interface StorageInput {
  name: string;
  endpoint: string;
  useSsl: boolean;
  region: string;
  accessKey: string;
  secretKey: string;
  bucket: string;
  prefix: string;
}

export interface TestResult {
  ok: boolean;
  latencyMs?: number;
  error?: string;
}

type Failure = { error: string; status: number };

const NO_KEY = 'Credential storage is not available: the encryption key could not be read. Try again.';
const WRONG_KEY = 'The stored secret key cannot be decrypted, because the encryption key has changed. Enter the secret key again.';

/** A folder path for object keys: no leading slash, one trailing slash, or empty. Null when it holds `..` or a control character. */
export function normalisePrefix(raw: string): string | null {
  const parts = raw.split('/').filter((p) => p !== '');
  if (parts.some((p) => p === '.' || p === '..' || /[\u0000-\u001f\u007f]/.test(p))) return null;
  return parts.length ? `${parts.join('/')}/` : '';
}

/** A connection ready to write to: the target with its secret key decrypted, and the folder for object keys. Held only for the length of a write. */
export interface ResolvedStorage {
  name: string;
  target: S3Target;
  prefix: string;
}

export class StorageConnections {
  private readonly docs: DocumentScope<StorageDoc>;
  private crypto: Promise<CredentialCrypto> | undefined;

  /**
   * `keyFromEnv` is `STORAGE_CONNECTION_KEY`; `trustedHosts` is `TRUSTED_STORAGE_HOSTS`. The key is resolved on first use, and read again
   * after a failure, so a database that is down at start does not leave storage broken until a restart.
   */
  constructor(private readonly db: Db, private readonly keyFromEnv: string | undefined, private readonly trustedHosts: readonly string[]) {
    this.docs = db.docs as unknown as DocumentScope<StorageDoc>;
  }

  private cipher(): Promise<CredentialCrypto> {
    this.crypto ??= resolveCredentialKey(this.db, this.keyFromEnv).then((k) => new CredentialCrypto(k));
    this.crypto.catch(() => { this.crypto = undefined; });
    return this.crypto;
  }

  private view(d: StorageDoc): StorageView {
    return { id: d._id, name: d.name, endpoint: d.endpoint, useSsl: d.useSsl, region: d.region, accessKey: d.accessKey, secretKeySet: d.secretKeyEnc.length > 0, bucket: d.bucket, prefix: d.prefix, createdAt: d.createdAt };
  }

  private async load(id: string): Promise<StorageDoc | null> {
    try {
      const d = await this.docs.get(id);
      return d.type === 'storage-connection' ? d : null;
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async list(): Promise<StorageView[]> {
    const found = await this.docs.find({ selector: { type: 'storage-connection', createdAt: { $gt: null } }, sort: [{ type: 'asc' }, { createdAt: 'asc' }], limit: 200 });
    return found.docs.map((d) => this.view(d));
  }

  async get(id: string): Promise<StorageView | null> {
    const d = await this.load(id);
    return d ? this.view(d) : null;
  }

  private async nameTaken(name: string, exceptId?: string): Promise<boolean> {
    return (await this.list()).some((c) => c.id !== exceptId && c.name.toLowerCase() === name.toLowerCase());
  }

  async create(input: StorageInput): Promise<{ view: StorageView } | Failure> {
    const checked = checkEndpoint(input.endpoint, input.useSsl, this.trustedHosts);
    if ('error' in checked) return { error: checked.error, status: 400 };
    const prefix = normalisePrefix(input.prefix);
    if (prefix === null) return { error: 'The prefix must not hold ".." or control characters.', status: 400 };
    const name = input.name.trim();
    if (await this.nameTaken(name)) return { error: `A connection named ${name} exists.`, status: 409 };
    let secretKeyEnc: string;
    try {
      secretKeyEnc = (await this.cipher()).encrypt(input.secretKey);
    } catch {
      return { error: NO_KEY, status: 503 };
    }
    const now = new Date().toISOString();
    const doc: StorageDoc = { _id: `storageconn-${randomUUID().slice(0, 8)}`, type: 'storage-connection', name, endpoint: checked.endpoint, useSsl: checked.useSsl, region: input.region, accessKey: input.accessKey, secretKeyEnc, bucket: input.bucket, prefix, createdAt: now, updatedAt: now };
    await this.docs.insert(doc);
    return { view: this.view(doc) };
  }

  /** Edits the fields given. Without `secretKey` the stored secret stays as it is. */
  async update(id: string, patch: Partial<StorageInput>): Promise<{ view: StorageView } | Failure> {
    const d = await this.load(id);
    if (!d) return { error: 'not found', status: 404 };
    const next: StorageDoc = { ...d, updatedAt: new Date().toISOString() };
    if (patch.endpoint !== undefined || patch.useSsl !== undefined) {
      const checked = checkEndpoint(patch.endpoint ?? d.endpoint, patch.useSsl ?? d.useSsl, this.trustedHosts);
      if ('error' in checked) return { error: checked.error, status: 400 };
      next.endpoint = checked.endpoint;
      // An `https://` typed into the endpoint decides; otherwise the SSL switch as it was sent, or as it was.
      next.useSsl = checked.useSsl;
    }
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (await this.nameTaken(name, id)) return { error: `A connection named ${name} exists.`, status: 409 };
      next.name = name;
    }
    if (patch.region !== undefined) next.region = patch.region;
    if (patch.accessKey !== undefined) next.accessKey = patch.accessKey;
    if (patch.bucket !== undefined) next.bucket = patch.bucket;
    if (patch.prefix !== undefined) {
      const prefix = normalisePrefix(patch.prefix);
      if (prefix === null) return { error: 'The prefix must not hold ".." or control characters.', status: 400 };
      next.prefix = prefix;
    }
    if (patch.secretKey) {
      try {
        next.secretKeyEnc = (await this.cipher()).encrypt(patch.secretKey);
      } catch {
        return { error: NO_KEY, status: 503 };
      }
    }
    await this.docs.insert(next);
    return { view: this.view(next) };
  }

  async remove(id: string): Promise<{ ok: true } | Failure> {
    const d = await this.load(id);
    if (!d) return { error: 'not found', status: 404 };
    await this.docs.destroy(d._id, d._rev!);
    return { ok: true };
  }

  /** The connection as a write target (#232), or the reason it cannot be used. The endpoint guard runs again, as for Test. */
  async resolve(id: string): Promise<ResolvedStorage | { error: string }> {
    const d = await this.load(id);
    if (!d) return { error: 'The storage connection no longer exists.' };
    const checked = checkEndpoint(d.endpoint, d.useSsl, this.trustedHosts);
    if ('error' in checked) return { error: checked.error };
    let secretKey: string | null;
    try {
      secretKey = (await this.cipher()).decrypt(d.secretKeyEnc);
    } catch {
      return { error: NO_KEY };
    }
    if (secretKey === null) return { error: WRONG_KEY };
    return { name: d.name, prefix: d.prefix, target: { endpoint: checked.endpoint, useSsl: checked.useSsl, region: d.region, accessKey: d.accessKey, secretKey, bucket: d.bucket } };
  }

  /**
   * One page of the objects under the connection's prefix (and `folder`, a path inside it), for choosing a file to import (#238). Keys are
   * whole object keys. A connection that is gone is 404, a store that refuses or does not answer is a 502 with a readable reason.
   */
  async listObjects(id: string, o: { folder?: string; token?: string; max?: number } = {}): Promise<(ObjectPage & { prefix: string }) | Failure> {
    const dest = await this.resolve(id);
    if ('error' in dest) return { error: dest.error, status: dest.error === 'The storage connection no longer exists.' ? 404 : 409 };
    const folder = normalisePrefix(o.folder ?? '');
    if (folder === null) return { error: 'The folder must not hold ".." or control characters.', status: 400 };
    const prefix = `${dest.prefix}${folder}`;
    try {
      const page = await listObjects(dest.target, prefix, { ...(o.token ? { token: o.token } : {}), ...(o.max ? { max: o.max } : {}) });
      return { ...page, prefix };
    } catch (err) {
      return { error: describeS3Failure(err, dest.target).replace('is not allowed to write to', 'is not allowed to read'), status: 502 };
    }
  }

  /** Writes a small object under the prefix and deletes it, which shows that the endpoint answers and that the key may write. */
  async test(id: string): Promise<TestResult | null> {
    const d = await this.load(id);
    if (!d) return null;
    // The guard runs again: the allowlist may have changed since the connection was saved.
    const checked = checkEndpoint(d.endpoint, d.useSsl, this.trustedHosts);
    if ('error' in checked) return { ok: false, error: checked.error };
    let secretKey: string | null;
    try {
      secretKey = (await this.cipher()).decrypt(d.secretKeyEnc);
    } catch {
      return { ok: false, error: NO_KEY };
    }
    if (secretKey === null) return { ok: false, error: WRONG_KEY };
    const target: S3Target = { endpoint: checked.endpoint, useSsl: checked.useSsl, region: d.region, accessKey: d.accessKey, secretKey, bucket: d.bucket };
    const key = `${d.prefix}open-replay-test-${randomUUID().slice(0, 8)}.txt`;
    const started = Date.now();
    try {
      await putObject(target, key, Buffer.from('Open Replay storage test\n'), 'text/plain');
    } catch (err) {
      return { ok: false, error: describeS3Failure(err, target) };
    }
    try {
      await deleteObject(target, key);
    } catch {
      return { ok: false, error: `The test object ${key} was written but could not be deleted. The key may lack permission to delete.` };
    }
    return { ok: true, latencyMs: Date.now() - started };
  }
}
