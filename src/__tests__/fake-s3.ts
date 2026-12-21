import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { authorizationFor } from '../lib/s3.js';

/**
 * An S3 stand-in on 127.0.0.1 for the tests: path-style PutObject and DeleteObject, with the SigV4 signature checked against the keys it knows,
 * so a wrong secret key is refused the way a real store refuses it. It answers in S3's error XML.
 */
export class FakeS3 {
  readonly objects = new Map<string, Buffer>();
  /** Every request as `METHOD /path`. */
  readonly requests: string[] = [];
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
        const expected = authorizationFor({
          method: req.method!, host: String(req.headers['host']), canonicalUri: req.url!, payloadHash: String(req.headers['x-amz-content-sha256']),
          amzDate: String(req.headers['x-amz-date']), region: m[2]!, accessKey: m[1]!, secretKey: secret,
        });
        if (expected !== auth) return fail(403, 'SignatureDoesNotMatch');
        const [, bucket, ...rest] = decodeURIComponent(req.url!).split('/');
        if (!this.buckets.includes(bucket!)) return fail(404, 'NoSuchBucket');
        const key = rest.join('/');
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
