import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { authorizationFor, querySignature } from '../lib/s3.js';

/**
 * An S3 stand-in on 127.0.0.1 for the tests: path-style PutObject and DeleteObject and the multipart upload calls (create, part, complete, abort), with the SigV4 signature checked against the keys it knows,
 * so a wrong secret key is refused the way a real store refuses it. It answers in S3's error XML. It also lists objects (ListObjectsV2, with pages) and
 * serves GetObject, for a request signed in a header or in the query string (a presigned URL, with its expiry checked).
 */
export class FakeS3 {
  readonly objects = new Map<string, Buffer>();
  /** Every request as `METHOD /path`. */
  readonly requests: string[] = [];
  /** The size of every part received, in order. */
  readonly partSizes: number[] = [];
  /** Uploads begun and not completed or aborted: upload id to its parts. */
  readonly uploads = new Map<string, { key: string; parts: Map<number, Buffer> }>();
  /** `METHOD /path` of every request that was signed in its query string (a presigned URL) and passed the check. */
  readonly presignedUsed: string[] = [];
  /** Refuse this part number with a 500 (a store that fails in the middle of an upload). */
  failPart: number | undefined;
  private nextUpload = 1;
  private server: Server | undefined;
  port = 0;

  constructor(private readonly keys: Record<string, string>, private readonly buckets: string[]) {}

  get endpoint(): string {
    return `127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        this.requests.push(`${req.method} ${req.url}`);
        const fail = (status: number, code: string) => {
          res.writeHead(status, { 'Content-Type': 'application/xml' });
          res.end(`<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);
        };
        const [rawPath = '', canonicalQuery = ''] = req.url!.split('?');
        const query = new URLSearchParams(canonicalQuery);
        if (query.has('X-Amz-Signature')) {
          // A presigned URL: the signature is over the query without itself.
          const cred = /^([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request$/.exec(query.get('X-Amz-Credential') ?? '');
          const key0 = cred ? this.keys[cred[1]!] : undefined;
          if (!cred || key0 === undefined) return fail(403, 'InvalidAccessKeyId');
          const params = Object.fromEntries([...query].filter(([k]) => k !== 'X-Amz-Signature'));
          const sig = querySignature({ method: req.method!, host: String(req.headers['host']), canonicalUri: rawPath, params, amzDate: query.get('X-Amz-Date') ?? '', region: cred[3]!, secretKey: key0 });
          if (sig !== query.get('X-Amz-Signature')) return fail(403, 'SignatureDoesNotMatch');
          const d = query.get('X-Amz-Date') ?? '';
          const issued = Date.parse(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${d.slice(9, 11)}:${d.slice(11, 13)}:${d.slice(13, 15)}Z`);
          if (Date.now() > issued + Number(query.get('X-Amz-Expires')) * 1000) return fail(403, 'AccessDenied');
          this.presignedUsed.push(`${req.method} ${rawPath}`);
        } else {
          const auth = String(req.headers['authorization'] ?? '');
          const m = /Credential=([^/]+)\/\d{8}\/([^/]+)\/s3\/aws4_request/.exec(auth);
          const secret = m ? this.keys[m[1]!] : undefined;
          if (!m || secret === undefined) return fail(403, 'InvalidAccessKeyId');
          const expected = authorizationFor({
            method: req.method!, host: String(req.headers['host']), canonicalUri: rawPath, canonicalQuery, payloadHash: String(req.headers['x-amz-content-sha256']),
            amzDate: String(req.headers['x-amz-date']), region: m[2]!, accessKey: m[1]!, secretKey: secret,
          });
          if (expected !== auth) return fail(403, 'SignatureDoesNotMatch');
        }
        const [, bucket, ...rest] = decodeURIComponent(rawPath).split('/');
        if (!this.buckets.includes(bucket!)) return fail(404, 'NoSuchBucket');
        const key = rest.join('/');
        const uploadId = query.get('uploadId');
        const xml = (status: number, inner: string, headers: Record<string, string> = {}) => {
          res.writeHead(status, { 'Content-Type': 'application/xml', ...headers });
          res.end(inner);
        };
        if (req.method === 'GET') {
          if (query.get('list-type') === '2') {
            const prefix = query.get('prefix') ?? '';
            const all = [...this.objects].filter(([k]) => k.startsWith(`${bucket}/${prefix}`)).sort(([a], [b]) => (a < b ? -1 : 1));
            const start = Number(query.get('continuation-token') ?? 0);
            const max = Number(query.get('max-keys') ?? 1000);
            const page = all.slice(start, start + max);
            const more = start + max < all.length;
            const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            return xml(200, `<?xml version="1.0"?><ListBucketResult><Name>${bucket}</Name><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + max}</NextContinuationToken>` : ''}${page.map(([k, b]) => `<Contents><Key>${esc(k.slice(bucket!.length + 1))}</Key><LastModified>2026-12-01T10:00:00.000Z</LastModified><Size>${b.length}</Size></Contents>`).join('')}</ListBucketResult>`);
          }
          const body = this.objects.get(`${bucket}/${key}`);
          if (!body) return fail(404, 'NoSuchKey');
          res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': body.length });
          return void res.end(body);
        }
        if (req.method === 'POST' && query.has('uploads')) {
          const id = `up-${this.nextUpload++}`;
          this.uploads.set(id, { key: `${bucket}/${key}`, parts: new Map() });
          return xml(200, `<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
        }
        if (uploadId) {
          const up = this.uploads.get(uploadId);
          if (!up) return fail(404, 'NoSuchUpload');
          if (req.method === 'PUT') {
            if (this.failPart === Number(query.get('partNumber'))) return fail(500, 'InternalError');
            const body = Buffer.concat(chunks);
            this.partSizes.push(body.length);
            up.parts.set(Number(query.get('partNumber')), body);
            return xml(200, '', { ETag: `"etag-${query.get('partNumber')}"` });
          }
          if (req.method === 'DELETE') {
            this.uploads.delete(uploadId);
            return void res.writeHead(204).end();
          }
          if (req.method === 'POST') {
            const listed = [...Buffer.concat(chunks).toString().matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map((m) => Number(m[1]));
            if (listed.some((n) => !up.parts.has(n))) return fail(400, 'InvalidPart');
            this.objects.set(up.key, Buffer.concat(listed.map((n) => up.parts.get(n)!)));
            this.uploads.delete(uploadId);
            return xml(200, '<CompleteMultipartUploadResult><ETag>"done"</ETag></CompleteMultipartUploadResult>');
          }
        }
        if (req.method === 'PUT') this.objects.set(`${bucket}/${key}`, Buffer.concat(chunks));
        else if (req.method === 'DELETE') this.objects.delete(`${bucket}/${key}`);
        res.writeHead(req.method === 'PUT' ? 200 : 204).end();
      });
    });
    await new Promise<void>((ok) => this.server!.listen(0, '127.0.0.1', ok));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((ok) => (this.server ? this.server.close(() => ok()) : ok()));
    this.server?.closeAllConnections();
  }
}
