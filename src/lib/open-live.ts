export interface OpenLiveOptions {
  url: string;
  /** Open Live's API key, sent as a Bearer token. It stays on this service: the browser never has it. */
  key?: string;
}

export interface Production {
  id: string;
  name: string;
  status: string;
}

/** Reads the productions of an Open Live, for the picker that makes a replay set from one. */
export class OpenLiveClient {
  constructor(private readonly opts: OpenLiveOptions) {}

  async productions(): Promise<Production[]> {
    const res = await fetch(`${this.opts.url}/api/v1/productions`, { headers: this.opts.key ? { authorization: `Bearer ${this.opts.key}` } : {} });
    if (!res.ok) throw new Error(`Open Live answered ${res.status}`);
    const list = (await res.json()) as { _id?: string; id?: string; name?: string; status?: string }[];
    return list.flatMap((p) => {
      const id = p.id ?? p._id;
      return id ? [{ id, name: p.name ?? id, status: p.status ?? 'unknown' }] : [];
    });
  }
}
