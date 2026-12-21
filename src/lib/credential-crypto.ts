import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { isConflict, isNotFound, type Db } from '../db/index.js';

/**
 * Encryption of stored credentials at rest (the object-store secret key of a storage connection).
 *
 * Format `encv1:<base64url(iv | tag | ciphertext)>`, AES-256-GCM, 12-byte nonce and 16-byte tag, the same wire format as Open Live's
 * stored credentials (the design follows its ADR-009). Fail-closed: a value that does not decrypt is never used or shown.
 *
 * Key source: `STORAGE_CONNECTION_KEY` (32 bytes, base64 or hex) when set, which always wins. Otherwise a key Open Replay generates on its
 * first use and keeps in its CouchDB under one fixed document id; every later start reads that key back and never makes a new one.
 * Neither the key nor a secret is ever logged or returned by a route.
 */
const PREFIX = 'encv1:';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** The fixed id of the stored key's document: at most one per instance. */
export const CREDENTIAL_KEY_DOC_ID = 'credential-encryption-key';

/** A 32-byte key from base64 or hex text. Throws, without echoing the value, when it is neither. */
export function parseKey(raw: string, name = 'STORAGE_CONNECTION_KEY'): Buffer {
  const v = raw.trim();
  // A 64-character hex string is also valid base64 but would decode to the wrong length, so hex is tried first.
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, 'hex');
  const b = /^[A-Za-z0-9+/_-]+={0,2}$/.test(v) ? Buffer.from(v, 'base64') : Buffer.alloc(0);
  if (b.length !== KEY_BYTES) throw new Error(`${name} must be ${KEY_BYTES} bytes, written as base64 or hex (for example from: openssl rand -base64 32).`);
  return b;
}

export function isEncrypted(value: string): boolean {
  return value.startsWith(PREFIX);
}

export class CredentialCrypto {
  constructor(private readonly key: Buffer) {
    if (key.length !== KEY_BYTES) throw new Error(`The encryption key must be ${KEY_BYTES} bytes.`);
  }

  encrypt(plain: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
  }

  /** The plain text, or null when the value is not an `encv1:` bundle or was made with another key (fail-closed: never a guess). */
  decrypt(value: string): string | null {
    if (!isEncrypted(value)) return null;
    try {
      const bundle = Buffer.from(value.slice(PREFIX.length), 'base64url');
      if (bundle.length < IV_BYTES + TAG_BYTES) return null;
      const decipher = createDecipheriv('aes-256-gcm', this.key, bundle.subarray(0, IV_BYTES));
      decipher.setAuthTag(bundle.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      return Buffer.concat([decipher.update(bundle.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }
}

interface KeyDoc {
  _id: string;
  _rev?: string;
  type: 'credential-encryption-key';
  encryptionSecret: string;
  createdAt: string;
}

/**
 * The key in force: `envKey` when given, else the stored key, created once when there is none. Two processes that start together both end
 * with the same key: the one that loses the create (409) reads the winner's.
 */
export async function resolveCredentialKey(db: Db, envKey: string | undefined): Promise<Buffer> {
  if (envKey) return parseKey(envKey);
  const docs = db.docs as unknown as { get(id: string): Promise<KeyDoc>; insert(doc: KeyDoc): Promise<unknown> };
  const read = async () => parseKey((await docs.get(CREDENTIAL_KEY_DOC_ID)).encryptionSecret, 'The stored encryption key');
  try {
    return await read();
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  const doc: KeyDoc = { _id: CREDENTIAL_KEY_DOC_ID, type: 'credential-encryption-key', encryptionSecret: randomBytes(KEY_BYTES).toString('base64'), createdAt: new Date().toISOString() };
  try {
    await docs.insert(doc);
    return parseKey(doc.encryptionSecret);
  } catch (err) {
    if (!isConflict(err)) throw err;
    return read();
  }
}
