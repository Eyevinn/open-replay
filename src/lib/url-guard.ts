/**
 * The address guard for a storage connection's endpoint: the backend sends signed requests to whatever address an operator types, so a private,
 * loopback or link-local IP literal, `localhost` and the cloud metadata hostnames are refused unless `TRUSTED_STORAGE_HOSTS` (a list of IPs and
 * CIDRs) names them.
 *
 * The matcher is Open Live's (`src/lib/url-validation.ts`, MIT, Eyevinn Technology AB), so that one rule is audited in both products.
 * DNS names are not resolved: this closes the IP-literal route, not a public name that points at a private address.
 * Differences from Open Live: the host is read with the WHATWG URL parser, so `2130706433` or `0x7f.1` are seen as the 127.0.0.1 they are.
 */

/** True if `hostname` is an IP literal in a private, loopback, link-local or unspecified range (IPv4 and IPv6, including IPv4-mapped IPv6). */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return false;
  const mappedDotted = host.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mappedDotted) return isPrivateIPv4(mappedDotted[1]!);
  // The URL parser writes a bracketed IPv4-mapped literal in this form (::ffff:a9fe:a9fe is 169.254.169.254).
  const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1]!, 16);
    const lo = parseInt(mappedHex[2]!, 16);
    return isPrivateIPv4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.'));
  }
  if (host.includes(':')) return isPrivateIPv6(host);
  return isPrivateIPv4(host);
}

function isPrivateIPv4(host: string): boolean {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const octets = m.slice(1, 5).map(Number);
  if (octets.some((n) => n > 255)) return false;
  const [a, b] = octets as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function isPrivateIPv6(host: string): boolean {
  if (host === '::1' || host === '::') return true;
  const first = host.split(':')[0] ?? '';
  return /^f[cd][0-9a-f]{0,2}$/.test(first) || /^fe[89ab][0-9a-f]$/.test(first);
}

/** Names that lead to this machine or a metadata service but are not IP literals. */
export const BLOCKED_HOSTNAMES = new Set(['localhost', 'metadata.google.internal']);

function canonicalHostForMatch(hostname: string): string {
  const host = hostname.trim().replace(/^\[|\]$/g, '').toLowerCase();
  const mappedDotted = host.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mappedDotted) return mappedDotted[1]!;
  const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1]!, 16);
    const lo = parseInt(mappedHex[2]!, 16);
    return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.');
  }
  return host;
}

function ipv4ToInt(host: string): number | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const o = m.slice(1, 5).map(Number);
  if (o.some((n) => n > 255)) return null;
  return ((o[0]! << 24) | (o[1]! << 16) | (o[2]! << 8) | o[3]!) >>> 0;
}

function ipv6ToBigInt(host: string): bigint | null {
  let text = host;
  const v4 = text.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (v4) {
    const asInt = ipv4ToInt(v4[1]!);
    if (asInt === null) return null;
    text = text.slice(0, v4.index) + ((asInt >>> 16) & 0xffff).toString(16) + ':' + (asInt & 0xffff).toString(16);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (head.length + tail.length);
  if (halves.length === 1 ? head.length !== 8 : missing < 0) return null;
  const groups = halves.length === 2 ? [...head, ...Array(missing).fill('0'), ...tail] : head;
  if (groups.length !== 8) return null;
  let result = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    result = (result << 16n) | BigInt(parseInt(g, 16));
  }
  return result;
}

/**
 * True when `hostname` (an IP literal) matches an entry of `trusted`: a bare IP (exact) or a CIDR (`a.b.c.d/len`, `x::/len`). A DNS name never
 * matches, and a malformed entry never matches (fail-closed).
 */
export function isTrustedHost(hostname: string, trusted: readonly string[]): boolean {
  const host = canonicalHostForMatch(hostname);
  const hostV4 = ipv4ToInt(host);
  const hostV6 = hostV4 === null ? ipv6ToBigInt(host) : null;
  if (hostV4 === null && hostV6 === null) return false;
  for (const rawEntry of trusted) {
    const entry = rawEntry.trim().toLowerCase();
    if (!entry) continue;
    const slash = entry.indexOf('/');
    if (slash === -1) {
      if (canonicalHostForMatch(entry) === host) return true;
      continue;
    }
    const base = entry.slice(0, slash).replace(/^\[|\]$/g, '');
    const len = Number(entry.slice(slash + 1));
    if (!Number.isInteger(len) || len < 0) continue;
    if (base.includes(':')) {
      if (hostV6 === null || len > 128) continue;
      const baseInt = ipv6ToBigInt(base);
      if (baseInt === null) continue;
      const shift = BigInt(128 - len);
      if (hostV6 >> shift === baseInt >> shift) return true;
    } else {
      if (hostV4 === null || len > 32) continue;
      const baseInt = ipv4ToInt(base);
      if (baseInt === null) continue;
      const mask = len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0;
      if (((hostV4 & mask) >>> 0) === ((baseInt & mask) >>> 0)) return true;
    }
  }
  return false;
}

/** Splits the `TRUSTED_STORAGE_HOSTS` list. Throws on an entry that is not an IP or a CIDR, so a typo is seen at start and not as a silent refusal. */
export function parseTrustedHosts(raw: string | undefined): string[] {
  const entries = (raw ?? '').split(',').map((e) => e.trim()).filter((e) => e !== '');
  for (const e of entries) {
    const [base, len, ...rest] = e.split('/');
    const b = (base ?? '').replace(/^\[|\]$/g, '');
    const ip = ipv4ToInt(b) !== null || (b.includes(':') && ipv6ToBigInt(b.toLowerCase()) !== null);
    const max = b.includes(':') ? 128 : 32;
    const lenOk = len === undefined || (/^\d{1,3}$/.test(len) && Number(len) <= max);
    if (!ip || !lenOk || rest.length > 0) throw new Error(`TRUSTED_STORAGE_HOSTS must be a comma-separated list of IP addresses or CIDR ranges, got "${e}".`);
  }
  return entries;
}

export const REFUSED_ADDRESS =
  'The endpoint is a private, loopback or link-local address, which is refused by default. Add its IP address or CIDR range to TRUSTED_STORAGE_HOSTS where the backend runs to allow it.';

/**
 * The endpoint of a storage connection, normalised to `host[:port]` with the SSL choice (an `http://` or `https://` in the text overrides
 * `useSsl`), or the reason it is refused. Only a bare host and port are accepted: no user info, path, query or fragment.
 */
export function checkEndpoint(raw: string, useSsl: boolean, trusted: readonly string[]): { endpoint: string; useSsl: boolean } | { error: string } {
  let text = raw.trim();
  const scheme = /^(https?):\/\/(.+)$/i.exec(text);
  if (scheme) {
    useSsl = scheme[1]!.toLowerCase() === 'https';
    text = scheme[2]!;
  }
  text = text.replace(/\/+$/, '');
  if (!text) return { error: 'The endpoint must not be empty.' };
  if (/[\s/?#@\\]/.test(text)) return { error: 'The endpoint must be a host and an optional port, for example minio.example.com:9000.' };
  let u: URL;
  try {
    u = new URL(`http://${text}`);
  } catch {
    return { error: 'The endpoint is not a valid host and port.' };
  }
  const host = u.hostname.replace(/\.$/, '').toLowerCase();
  if (!host) return { error: 'The endpoint is not a valid host and port.' };
  const named = BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost');
  if ((isPrivateHost(host) || named) && !isTrustedHost(host, trusted)) return { error: REFUSED_ADDRESS };
  // `u.host` would drop a port that is the default of http (80), which is not the default of an https endpoint.
  const port = /:(\d{1,5})$/.exec(text)?.[1];
  return { endpoint: port ? `${u.hostname}:${Number(port)}` : u.hostname, useSsl };
}
