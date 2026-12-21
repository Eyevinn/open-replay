/**
 * A minimal S3 client: SigV4-signed PutObject and DeleteObject, path-style addressing, no library (`node:crypto` and `fetch`).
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
export function authorizationFor(t: { method: string; host: string; canonicalUri: string; payloadHash: string; amzDate: string; region: string; accessKey: string; secretKey: string }): string {
  const dateStamp = t.amzDate.slice(0, 8);
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalHeaders = `host:${t.host}\nx-amz-content-sha256:${t.payloadHash}\nx-amz-date:${t.amzDate}\n`;
  const canonicalRequest = [t.method, t.canonicalUri, '', canonicalHeaders, signedHeaders, t.payloadHash].join('\n');
  const scope = `${dateStamp}/${t.region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', t.amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${t.secretKey}`, dateStamp), t.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${t.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

async function signedRequest(target: S3Target, method: 'PUT' | 'DELETE', key: string, body: Buffer, contentType?: string): Promise<Response> {
  const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const canonicalUri = `/${encodeKey(target.bucket)}/${encodeKey(key)}`;
  const payloadHash = sha256Hex(body);
  const headers: Record<string, string> = {
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    Authorization: authorizationFor({ method, host: target.endpoint, canonicalUri, payloadHash, amzDate, region: target.region, accessKey: target.accessKey, secretKey: target.secretKey }),
  };
  if (contentType) headers['Content-Type'] = contentType;
  return fetch(`${target.useSsl ? 'https' : 'http'}://${target.endpoint}${canonicalUri}`, {
    method,
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ...(method === 'PUT' ? { body: new Uint8Array(body) } : {}),
  });
}

async function assertOk(res: Response): Promise<void> {
  if (res.ok) return;
  const text = await res.text().catch(() => '');
  throw new S3Error(/<Code>([^<]+)<\/Code>/.exec(text)?.[1] ?? String(res.status), res.status);
}

/** Writes one object. Throws `S3Error` for a refusal; any other error (no answer, a timeout) is the network's. */
export async function putObject(target: S3Target, key: string, body: Buffer, contentType = 'application/octet-stream'): Promise<void> {
  await assertOk(await signedRequest(target, 'PUT', key, body, contentType));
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
