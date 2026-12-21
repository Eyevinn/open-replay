import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { authorizationFor } from '../lib/s3.js';

/**
 * An S3 stand-in on 127.0.0.1 for the tests: path-style PutObject and DeleteObject and the multipart upload calls (create, part, complete, abort), with the SigV4 signature checked against the keys it knows,
 * so a wrong secret key is refused the way a real store refuses it. It answers in S3's error XML.
 */
export class FakeS3 {
  readonly objects = new Map<string, Buffer>();
  /** Every request as `METHOD /path`. */
  readonly requests: string[] = [];
  /** The size of every part received, in order. */
  readonly partSizes: number[] = [];
  /** Uploads begun and not completed or aborted: upload id to its parts. */
  readonly uploads = new Map<string, { key: string; parts: Map<number, Buffer> }>();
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
        const auth = String(req.headers['authorization'] ?? '');
        const m = /Credential=([^/]+)\/\d{8}\/([^/]+)\/s3\/aws4_request/.exec(auth);
        const secret = m ? this.keys[m[1]!] : undefined;
        if (!m || secret === undefined) return fail(403, 'InvalidAccessKeyId');
        const [rawPath = '', canonicalQuery = ''] = req.url!.split('?');
        const query = new URLSearchParams(canonicalQuery);
        const expected = authorizationFor({
          method: req.method!, host: String(req.headers['host']), canonicalUri: rawPath, canonicalQuery, payloadHash: String(req.headers['x-amz-content-sha256']),
          amzDate: String(req.headers['x-amz-date']), region: m[2]!, accessKey: m[1]!, secretKey: secret,
        });
        if (expected !== auth) return fail(403, 'SignatureDoesNotMatch');
        const [, bucket, ...rest] = decodeURIComponent(rawPath).split('/');
        if (!this.buckets.includes(bucket!)) return fail(404, 'NoSuchBucket');
        const key = rest.join('/');
        const uploadId = query.get('uploadId');
        const xml = (status: number, inner: string, headers: Record<string, string> = {}) => {
          res.writeHead(status, { 'Content-Type': 'application/xml', ...headers });
          res.end(inner);
        };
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
