import { randomUUID } from 'node:crypto';
import type { DocumentScope } from 'nano';
import { isNotFound, type Db } from '../db/index.js';
import type { Services } from '../services.js';
import { isOscHost, TamsClient } from './tams.js';

/**
 * TAMS connections (ADR-0009): the stores Open Replay can read. The one the environment names is the Default connection, kept
 * outside the database and read-only; the others are records. A connection holds no secret: it reads with the backend's own OSC
 * access token, and that token is only ever sent to an OSC gateway host (see `gatewayUrlOf`).
 */
export const DEFAULT_CONNECTION_ID = 'default';
export const DEFAULT_SERVICE_ID = 'eyevinn-tams-gateway';

export interface ConnectionDoc {
  _id: string;
  _rev?: string;
  type: 'tams-connection';
  name: string;
  gatewayUrl: string;
  oscServiceId: string;
  createdAt: string;
  updatedAt: string;
}

/** What the API shows of a connection. */
export interface ConnectionView {
  id: string;
  name: string;
  gatewayUrl: string;
  oscServiceId: string;
  /** The Default connection comes from the environment and cannot be changed or deleted here. */
  readOnly: boolean;
  createdAt: string | null;
}

/** A gateway on this machine or its network, where plain http is allowed (and no OSC token is sent) only when `TAMS_ALLOW_LOCAL=true`. */
function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.local');
}

/**
 * The normalised gateway URL when `raw` is an HTTPS address of an OSC gateway of `serviceId` (`<instance>.<service-id>.<region>.osaas.io`, any
 * region, no user info, query or fragment), else a reason it is refused. The backend sends its OSC token to this host, so any other host is refused.
 */
export function gatewayUrlOf(raw: string, serviceId: string, allowLocal = false): { url: string } | { error: string } {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { error: 'That is not a web address.' };
  }
  const local = allowLocal && u.protocol === 'http:' && isLocalHost(u.hostname);
  if (u.protocol !== 'https:' && !local) return { error: u.protocol === 'http:' && isLocalHost(u.hostname) ? 'A local address is not allowed here (set TAMS_ALLOW_LOCAL=true to allow one).' : 'The address must start with https://.' };
  if (u.username || u.password) return { error: 'The address must not hold a user name or password.' };
  if (u.search || u.hash) return { error: 'The address must not hold a query or a fragment.' };
  if (u.pathname !== '/' && u.pathname !== '') return { error: 'The address must be the gateway itself, without a path.' };
  if (local) return { url: `${u.protocol}//${u.host}` };
  const labels = u.hostname.split('.');
  // <instance>.<service-id>.<at least one region label>.osaas.io
  const at = labels.indexOf(serviceId);
  const ok = labels.length >= 5 && labels.every((l) => l.length > 0) && labels.slice(-2).join('.') === 'osaas.io' && at === 1 && labels.length - 2 - (at + 1) >= 1;
  if (!ok) return { error: `Only an OSC gateway of ${serviceId} is accepted, for example https://tenant-name.${serviceId}.auto.prod.osaas.io.` };
  return { url: `${u.protocol}//${u.host}` };
}

/** Finds the TAMS client of a connection. The Default is the one `services.tams` already is; the others are built from their record and kept. */
export class Connections {
  private readonly docs: DocumentScope<ConnectionDoc>;
  private readonly clients = new Map<string, { url: string; client: TamsClient }>();

  constructor(db: Db, private readonly services: Services) {
    this.docs = db.docs as unknown as DocumentScope<ConnectionDoc>;
  }

  private defaultView(): ConnectionView | null {
    const t = this.services.tams;
    return t ? { id: DEFAULT_CONNECTION_ID, name: 'Default', gatewayUrl: t.url, oscServiceId: t.serviceId, readOnly: true, createdAt: null } : null;
  }

  private view(d: ConnectionDoc): ConnectionView {
    return { id: d._id, name: d.name, gatewayUrl: d.gatewayUrl, oscServiceId: d.oscServiceId, readOnly: false, createdAt: d.createdAt };
  }

  async load(id: string): Promise<ConnectionDoc | null> {
    try {
      const d = await this.docs.get(id);
      return d.type === 'tams-connection' ? d : null;
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async list(): Promise<ConnectionView[]> {
    const found = await this.docs.find({ selector: { type: 'tams-connection', createdAt: { $gt: null } }, sort: [{ type: 'asc' }, { createdAt: 'asc' }], limit: 200 });
    const own = found.docs.map((d) => this.view(d));
    const def = this.defaultView();
    return def ? [def, ...own] : own;
  }

  async get(id: string): Promise<ConnectionView | null> {
    if (id === DEFAULT_CONNECTION_ID) return this.defaultView();
    const d = await this.load(id);
    return d ? this.view(d) : null;
  }

  /** The client for a connection id; none (or `default`) is the Default. Undefined when the connection does not exist or cannot be used. */
  async clientFor(id: string | undefined): Promise<TamsClient | undefined> {
    if (!id || id === DEFAULT_CONNECTION_ID) return this.services.tams;
    const token = this.services.oscAccessToken;
    const d = await this.load(id);
    if (!d) return undefined;
    // An OSC gateway needs the OSC token; a local one does not.
    if (!token && isOscHost(new URL(d.gatewayUrl).hostname)) return undefined;
    const cached = this.clients.get(id);
    if (cached && cached.url === d.gatewayUrl) return cached.client;
    const client = new TamsClient({ url: d.gatewayUrl, serviceId: d.oscServiceId, ...(token ? { accessToken: token } : {}) });
    this.clients.set(id, { url: d.gatewayUrl, client });
    return client;
  }

  /** The client of the connection a replay set (a group id) was made on; the Default for a set with none, or a group that is not a set. */
  async clientForGroup(groupId: string): Promise<TamsClient | undefined> {
    let connectionId: string | undefined;
    try {
      const doc = (await (this.docs as unknown as DocumentScope<{ type?: string; connectionId?: string }>).get(groupId));
      connectionId = doc.type === 'replay-set' ? doc.connectionId : undefined;
    } catch {
      // A group that is not a set, or a set that cannot be read now, reads the Default store: a request never fails only because of this lookup.
    }
    return this.clientFor(connectionId);
  }

  async create(input: { name: string; gatewayUrl: string; oscServiceId?: string }): Promise<{ view: ConnectionView } | { error: string; status: number }> {
    const serviceId = input.oscServiceId ?? DEFAULT_SERVICE_ID;
    const checked = gatewayUrlOf(input.gatewayUrl, serviceId, this.services.allowLocalGateways === true);
    if ('error' in checked) return { error: checked.error, status: 400 };
    const name = input.name.trim();
    const all = await this.list();
    if (all.some((c) => c.name.toLowerCase() === name.toLowerCase())) return { error: `A connection named ${name} exists.`, status: 409 };
    const now = new Date().toISOString();
    const doc: ConnectionDoc = { _id: `tamsconn-${randomUUID().slice(0, 8)}`, type: 'tams-connection', name, gatewayUrl: checked.url, oscServiceId: serviceId, createdAt: now, updatedAt: now };
    await this.docs.insert(doc);
    return { view: this.view(doc) };
  }

  async rename(id: string, name: string): Promise<{ view: ConnectionView } | { error: string; status: number }> {
    const d = await this.load(id);
    if (!d) return { error: id === DEFAULT_CONNECTION_ID ? 'The Default connection cannot be renamed.' : 'not found', status: id === DEFAULT_CONNECTION_ID ? 400 : 404 };
    const next = name.trim();
    if ((await this.list()).some((c) => c.id !== id && c.name.toLowerCase() === next.toLowerCase())) return { error: `A connection named ${next} exists.`, status: 409 };
    const doc = { ...d, name: next, updatedAt: new Date().toISOString() };
    await this.docs.insert(doc);
    return { view: this.view(doc) };
  }

  /** How many replay sets are made on a connection. */
  async setsUsing(id: string): Promise<number> {
    const found = await (this.docs as unknown as DocumentScope<{ type?: string; connectionId?: string; createdAt?: string }>).find({ selector: { type: 'replay-set', createdAt: { $gt: null } }, limit: 1000 });
    return found.docs.filter((s) => s.connectionId === id).length;
  }

  async remove(id: string): Promise<{ ok: true } | { error: string; status: number }> {
    if (id === DEFAULT_CONNECTION_ID) return { error: 'The Default connection cannot be deleted.', status: 400 };
    const d = await this.load(id);
    if (!d) return { error: 'not found', status: 404 };
    const used = await this.setsUsing(id);
    if (used > 0) return { error: `${used} replay${used === 1 ? ' is' : 's are'} made on this connection. Delete them first.`, status: 409 };
    await this.docs.destroy(d._id, d._rev!);
    this.clients.delete(id);
    return { ok: true };
  }
}
