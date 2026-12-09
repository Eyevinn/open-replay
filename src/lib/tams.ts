const TOKEN_URL = 'https://token.svc.prod.osaas.io/servicetoken';

export interface TamsOptions {
  url: string;
  serviceId: string;
  /** OSC access token, exchanged for the gateway's short-lived token. Only used for an OSC gateway; a local gateway needs none. */
  accessToken?: string;
  /** Optional static bearer for a non-OSC gateway that wants one. */
  apiToken?: string;
}

/** The store answered, but not with success. `status` is the HTTP status, so a caller can tell a 404 from a 5xx. */
export class TamsHttpError extends Error {
  constructor(readonly status: number, path: string) {
    super(`the store answered ${status} for ${path}`);
    this.name = 'TamsHttpError';
  }
}

export function isOscHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'osaas.io' || h.endsWith('.osaas.io');
}

/** Reads a TAMS gateway. The token exchange is cached and retried: the token service answers badly now and then. */
export class TamsClient {
  private cached: { token: string; until: number } | null = null;

  constructor(private readonly opts: TamsOptions) {}

  get host(): string {
    return new URL(this.opts.url).host;
  }

  /** `http` or `https`, from the gateway URL. */
  get scheme(): 'http' | 'https' {
    return new URL(this.opts.url).protocol === 'http:' ? 'http' : 'https';
  }

  /** True for a gateway hosted on Open Source Cloud (`*.osaas.io`); anything else (for example http://localhost:3500) is not, and needs no token exchange. */
  get isOsc(): boolean {
    return isOscHost(new URL(this.opts.url).hostname);
  }

  /** The `auth_mode` Strom's TAMS source gets: `osc` for an OSC gateway, else `static` (no api_token means no auth). */
  get authMode(): 'osc' | 'static' {
    return this.isOsc ? 'osc' : 'static';
  }

  /** The source string Strom's TAMS player reads a flow from. */
  sourceOf(flowId: string): string {
    return `tams+${this.scheme}://${this.host}/flows/${flowId}`;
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
          headers: { 'content-type': 'application/json', accept: 'application/json', 'x-pat-jwt': `Bearer ${this.opts.accessToken ?? ''}` },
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

  /** The auth headers for a request: the exchanged x-jwt for an OSC gateway, an optional static bearer for another, none otherwise. */
  private async authHeaders(): Promise<Record<string, string>> {
    if (this.isOsc) {
      if (!this.opts.accessToken) throw new Error('An OSC gateway needs OSC_ACCESS_TOKEN.');
      return { 'x-jwt': `Bearer ${await this.token()}` };
    }
    return this.opts.apiToken ? { authorization: `Bearer ${this.opts.apiToken}` } : {};
  }

  async get<T>(path: string): Promise<T> {
    const res = await fetch(`${this.opts.url}${path}`, { headers: await this.authHeaders() });
    if (!res.ok) throw new TamsHttpError(res.status, path);
    return (await res.json()) as T;
  }

  /** DELETE a path. Returns the HTTP status: the gateway answers 202 for a deletion it will run in the background. */
  async delete(path: string): Promise<number> {
    const res = await fetch(`${this.opts.url}${path}`, { method: 'DELETE', headers: await this.authHeaders() });
    return res.status;
  }
}
