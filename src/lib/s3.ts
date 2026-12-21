/**
 * A minimal S3 client: SigV4-signed PutObject, DeleteObject and the multipart upload calls (#232), path-style addressing, no library (`node:crypto` and `fetch`).
 *
 * The signer and the two requests are adapted from Open Live's `src/lib/recording-uploader.ts` (MIT, Eyevinn Technology AB).
 * Differences: the request is not followed through a redirect (a redirect would carry the signed request to another address, past the
 * address guard) and it gives up after a time limit; a failure is an `S3Error` with the S3 error code and the HTTP status, and the store's
 * answer is never put in the message.
 */
import { createHash, createHmac } from 'node:crypto';

export interface S3Target {
  /** `host[:port]`, no scheme. */
  endpoint: string;
  useSsl: boolean;
  region: string;
  accessKey: string;
  secretKey: string;
  bucket: string;
}

/** A store's refusal. `code` is the S3 `<Code>` when the answer carried one, else the HTTP status as text. */
export class S3Error extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(`S3 ${code} (${status})`);
    this.name = 'S3Error';
  }
}

const REQUEST_TIMEOUT_MS = 10_000;

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** The key as an S3 URI path, segment by segment. */
function encodeKey(key: string): string {
  return key.split('/').map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/');
}

/** The SigV4 `Authorization` header of a request with no query. Exported for the fake S3 of the tests, which signs the same way to check a request. */
export function authorizationFor(t: { method: string; host: string; canonicalUri: string; canonicalQuery?: string; payloadHash: string; amzDate: string; region: string; accessKey: string; secretKey: string }): string {
  const dateStamp = t.amzDate.slice(0, 8);
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalHeaders = `host:${t.host}\nx-amz-content-sha256:${t.payloadHash}\nx-amz-date:${t.amzDate}\n`;
  const canonicalRequest = [t.method, t.canonicalUri, t.canonicalQuery ?? '', canonicalHeaders, signedHeaders, t.payloadHash].join('\n');
  const scope = `${dateStamp}/${t.region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', t.amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${t.secretKey}`, dateStamp), t.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${t.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

const uriEncode = (v: string): string => encodeURIComponent(v).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

interface RequestOptions {
  contentType?: string;
  /** Query parameters; sorted and encoded for the signature. */
  query?: Record<string, string>;
  timeoutMs?: number;
  /** Cancels the request (a cancelled export). */
  signal?: AbortSignal;
}

/** The query string SigV4 signs and sends: names and values encoded, sorted by name. */
function canonicalQueryOf(query: Record<string, string>): string {
  return Object.entries(query).map(([k, v]) => [uriEncode(k), uriEncode(v)] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('&');
}

const amzDateOf = (d: Date): string => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

/** `key: null` is the bucket itself (a listing), else an object. */
async function signedRequest(target: S3Target, method: 'GET' | 'PUT' | 'POST' | 'DELETE', key: string | null, body: Buffer, o: RequestOptions = {}): Promise<Response> {
  const amzDate = amzDateOf(new Date());
  const canonicalUri = key === null ? `/${encodeKey(target.bucket)}` : `/${encodeKey(target.bucket)}/${encodeKey(key)}`;
  const canonicalQuery = canonicalQueryOf(o.query ?? {});
  const payloadHash = sha256Hex(body);
  const headers: Record<string, string> = {
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    Authorization: authorizationFor({ method, host: target.endpoint, canonicalUri, canonicalQuery, payloadHash, amzDate, region: target.region, accessKey: target.accessKey, secretKey: target.secretKey }),
  };
  if (o.contentType) headers['Content-Type'] = o.contentType;
  const timeout = AbortSignal.timeout(o.timeoutMs ?? REQUEST_TIMEOUT_MS);
  return fetch(`${target.useSsl ? 'https' : 'http'}://${target.endpoint}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`, {
    method,
    headers,
    redirect: 'manual',
    signal: o.signal ? AbortSignal.any([timeout, o.signal]) : timeout,
    ...(method !== 'DELETE' && method !== 'GET' ? { body: new Uint8Array(body) } : {}),
  });
}

async function assertOk(res: Response): Promise<void> {
  if (res.ok) return;
  const text = await res.text().catch(() => '');
  throw new S3Error(/<Code>([^<]+)<\/Code>/.exec(text)?.[1] ?? String(res.status), res.status);
}

/** Writes one object. Throws `S3Error` for a refusal; any other error (no answer, a timeout) is the network's. */
export async function putObject(target: S3Target, key: string, body: Buffer, contentType = 'application/octet-stream'): Promise<void> {
  await assertOk(await signedRequest(target, 'PUT', key, body, { contentType }));
}

/** Deletes one object. A missing key counts as done; a missing bucket does not. */
export async function deleteObject(target: S3Target, key: string): Promise<void> {
  const res = await signedRequest(target, 'DELETE', key, Buffer.alloc(0));
  if (res.status === 404) {
    const text = await res.text().catch(() => '');
    if (!text.includes('NoSuchBucket')) return;
    throw new S3Error('NoSuchBucket', 404);
  }
  await assertOk(res);
  await res.text().catch(() => undefined);
}

/** A readable message for a refusal, or for no answer at all (`err` is not an `S3Error`). Never carries the secret key. */
export function describeS3Failure(err: unknown, target: Pick<S3Target, 'bucket'>): string {
  if (!(err instanceof S3Error)) return 'The endpoint did not answer. Check the address, the port and the SSL setting.';
  switch (err.code) {
    case 'SignatureDoesNotMatch':
      return 'The secret key was not accepted (SignatureDoesNotMatch). Check the access key and enter the secret key again.';
    case 'InvalidAccessKeyId':
      return 'The access key is not known to the store (InvalidAccessKeyId).';
    case 'AccessDenied':
      return `The key is not allowed to write to the bucket ${target.bucket} (AccessDenied).`;
    case 'NoSuchBucket':
      return `The bucket ${target.bucket} does not exist (NoSuchBucket).`;
    default:
      return `The store refused the request (${err.code}, status ${err.status}).`;
  }
}


/** The size of one part of a multipart upload: 16 MiB, so a request stays well under a proxy's body limit (about 64 MiB) and a part is held in memory one at a time. */
export const S3_PART_SIZE = 16 * 1024 * 1024;

/** Time allowed for one part, which is far more than a small request. */
const PART_TIMEOUT_MS = 120_000;

/**
 * Streams `body` into the object `key` as a multipart upload, one part at a time (`partSize` bytes, the last one shorter): only one part is in
 * memory. Any failure aborts the upload, so the store keeps no half-written parts, and is thrown again. Returns the bytes written.
 */
export async function putObjectMultipart(target: S3Target, key: string, body: ReadableStream<Uint8Array>, opts: { partSize?: number; contentType?: string; signal?: AbortSignal } = {}): Promise<number> {
  const partSize = opts.partSize ?? S3_PART_SIZE;
  const { signal } = opts;
  const created = await signedRequest(target, 'POST', key, Buffer.alloc(0), { query: { uploads: '' }, contentType: opts.contentType ?? 'application/octet-stream', signal });
  await assertOk(created);
  const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(await created.text())?.[1];
  if (!uploadId) throw new S3Error('NoUploadId', created.status);
  try {
    const etags: string[] = [];
    let total = 0;
    const send = async (part: Buffer) => {
      const n = etags.length + 1;
      const res = await signedRequest(target, 'PUT', key, part, { query: { partNumber: String(n), uploadId }, timeoutMs: PART_TIMEOUT_MS, signal });
      await assertOk(res);
      await res.text().catch(() => undefined);
      const etag = res.headers.get('etag');
      if (!etag) throw new S3Error('NoETag', res.status);
      etags.push(etag);
      total += part.length;
    };
    let pending: Buffer[] = [];
    let pendingLen = 0;
    const reader = body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        pending.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        pendingLen += value.byteLength;
        while (pendingLen >= partSize) {
          const all = Buffer.concat(pending);
          await send(all.subarray(0, partSize));
          const rest = all.subarray(partSize);
          pending = rest.length ? [rest] : [];
          pendingLen = rest.length;
        }
      }
    } finally {
      reader.cancel().catch(() => undefined);
    }
    // The last, shorter part (a store accepts it below its minimum size); an empty file is one empty part.
    if (pendingLen > 0 || etags.length === 0) await send(Buffer.concat(pending));
    const xml = `<CompleteMultipartUpload>${etags.map((e, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${e}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
    const done = await signedRequest(target, 'POST', key, Buffer.from(xml), { query: { uploadId }, contentType: 'application/xml', signal });
    await assertOk(done);
    // A store may answer 200 and put the error in the body.
    const text = await done.text().catch(() => '');
    if (text.includes('<Error>')) throw new S3Error(/<Code>([^<]+)<\/Code>/.exec(text)?.[1] ?? 'CompleteFailed', done.status);
    return total;
  } catch (err) {
    // Best effort and not tied to the caller's cancel: the parts must go either way.
    await signedRequest(target, 'DELETE', key, Buffer.alloc(0), { query: { uploadId } }).then((r) => r.text()).catch(() => undefined);
    throw err;
  }
}


/** One object of a listing. */
export interface ListedObject {
  key: string;
  size: number;
  /** ISO time, as the store gives it. Empty when it gave none. */
  lastModified: string;
}

export interface ObjectPage {
  objects: ListedObject[];
  /** Pass it back as `token` for the next page. Absent on the last page. */
  nextToken?: string;
}

const unescapeXml = (v: string): string => v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** Lists the objects under `prefix`, one page of at most `max` (ListObjectsV2, flat: no delimiter). Throws `S3Error` for a refusal. */
export async function listObjects(target: S3Target, prefix: string, opts: { max?: number; token?: string } = {}): Promise<ObjectPage> {
  const query: Record<string, string> = { 'list-type': '2', 'max-keys': String(opts.max ?? 1000) };
  if (prefix) query['prefix'] = prefix;
  if (opts.token) query['continuation-token'] = opts.token;
  const res = await signedRequest(target, 'GET', null, Buffer.alloc(0), { query });
  await assertOk(res);
  const xml = await res.text();
  const objects = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].flatMap((m): ListedObject[] => {
    const key = /<Key>([\s\S]*?)<\/Key>/.exec(m[1]!)?.[1];
    if (key === undefined) return [];
    return [{ key: unescapeXml(key), size: Number(/<Size>(\d+)<\/Size>/.exec(m[1]!)?.[1] ?? 0), lastModified: /<LastModified>([^<]*)<\/LastModified>/.exec(m[1]!)?.[1] ?? '' }];
  });
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const next = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1];
  return { objects, ...(truncated && next ? { nextToken: unescapeXml(next) } : {}) };
}

/** The longest a signed URL may live: an hour. It only has to be valid when the downloader makes its request. */
export const MAX_PRESIGN_SECONDS = 3600;

/**
 * The SigV4 signature of a request authorised in the query string (a presigned URL), over the query `params` without `X-Amz-Signature`.
 * Exported for the fake S3 of the tests, which recomputes it to check a URL.
 */
export function querySignature(t: { method: string; host: string; canonicalUri: string; params: Record<string, string>; amzDate: string; region: string; secretKey: string }): string {
  const dateStamp = t.amzDate.slice(0, 8);
  const canonicalRequest = [t.method, t.canonicalUri, canonicalQueryOf(t.params), `host:${t.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const scope = `${dateStamp}/${t.region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', t.amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${t.secretKey}`, dateStamp), t.region), 's3'), 'aws4_request');
  return createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
}

/**
 * A short-lived URL that reads one object with no further credentials (SigV4 query authentication, path-style). It carries the access key id and
 * the signature, so it is handed to Strom and never stored, logged or shown. `expiresSec` is capped at an hour.
 */
export function presignGetUrl(target: S3Target, key: string, opts: { expiresSec?: number; now?: Date } = {}): string {
  const expires = Math.max(1, Math.min(MAX_PRESIGN_SECONDS, Math.floor(opts.expiresSec ?? 900)));
  const amzDate = amzDateOf(opts.now ?? new Date());
  const canonicalUri = `/${encodeKey(target.bucket)}/${encodeKey(key)}`;
  const params: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${target.accessKey}/${amzDate.slice(0, 8)}/${target.region}/s3/aws4_request`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host',
  };
  const signature = querySignature({ method: 'GET', host: target.endpoint, canonicalUri, params, amzDate, region: target.region, secretKey: target.secretKey });
  return `${target.useSsl ? 'https' : 'http'}://${target.endpoint}${canonicalUri}?${canonicalQueryOf(params)}&X-Amz-Signature=${signature}`;
}
