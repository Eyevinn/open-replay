const TOKEN_URL = 'https://token.svc.prod.osaas.io/servicetoken';

export interface TamsOptions {
  url: string;
  serviceId: string;
  /** OSC access token, exchanged for the gateway's short-lived token. */
  accessToken: string;
}

/** The store answered, but not with success. `status` is the HTTP status, so a caller can tell a 404 from a 5xx. */
export class TamsHttpError extends Error {
  constructor(readonly status: number, path: string) {
    super(`the store answered ${status} for ${path}`);
    this.name = 'TamsHttpError';
  }
}

/** Reads a TAMS gateway. The token exchange is cached and retried: the token service answers badly now and then. */
export class TamsClient {
  private cached: { token: string; until: number } | null = null;

  constructor(private readonly opts: TamsOptions) {}

  get host(): string {
    return new URL(this.opts.url).host;
  }

  get url(): string {
    return this.opts.url;
  }

  get serviceId(): string {
    return this.opts.serviceId;
  }

  private async token(): Promise<string> {
    if (this.cached && this.cached.until > Date.now()) return this.cached.token;
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(TOKEN_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json', 'x-pat-jwt': `Bearer ${this.opts.accessToken}` },
          body: JSON.stringify({ serviceId: this.opts.serviceId }),
        });
        if (!res.ok) throw new Error(`token service answered ${res.status}`);
        const body = (await res.json()) as { token: string; expiry: number };
        this.cached = { token: body.token, until: Math.min(body.expiry * 1000, Date.now() + 10 * 60_000) - 30_000 };
        return this.cached.token;
      } catch (err) {
        if (attempt >= 4) throw err;
        await new Promise((r) => setTimeout(r, 800));
      }
    }
  }

  async get<T>(path: string): Promise<T> {
    const res = await fetch(`${this.opts.url}${path}`, { headers: { 'x-jwt': `Bearer ${await this.token()}` } });
    if (!res.ok) throw new TamsHttpError(res.status, path);
    return (await res.json()) as T;
  }

  /** DELETE a path. Returns the HTTP status: the gateway answers 202 for a deletion it will run in the background. */
  async delete(path: string): Promise<number> {
    const res = await fetch(`${this.opts.url}${path}`, { method: 'DELETE', headers: { 'x-jwt': `Bearer ${await this.token()}` } });
    return res.status;
  }
}
