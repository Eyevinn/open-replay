import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseKey } from './lib/credential-crypto.js';
import { parseTrustedHosts } from './lib/url-guard.js';

function optional(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

function required(name: string): string {
  const v = optional(name);
  if (!v) throw new Error(`Missing required environment variable: ${name}`);
  return v;
}

function encoderPreference(v: string | undefined): 'auto' | 'hardware' | 'software' {
  if (v === undefined) return 'auto';
  if (v === 'auto' || v === 'hardware' || v === 'software') return v;
  throw new Error(`ENCODER_PREFERENCE must be auto, hardware or software, got "${v}"`);
}

function flag(name: string, v: string | undefined): boolean {
  if (v === undefined || v === 'false') return false;
  if (v === 'true') return true;
  throw new Error(`${name} must be true or false, got "${v}"`);
}

/** The public address without a trailing slash: it must be an http(s) address, and has no query or fragment. */
function publicUrl(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new Error(`PUBLIC_URL must be a web address such as https://open-replay.example.com, got "${v}"`);
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.search || u.hash) throw new Error(`PUBLIC_URL must be an http(s) address with no query or fragment, got "${v}"`);
  return v.replace(/\/+$/, '');
}

/** The key as written, after a check that it is a key: a bad one stops the start, and its value is not in the message. */
function storageKey(v: string | undefined): string | undefined {
  if (v !== undefined) parseKey(v);
  return v;
}

/** How far behind the live edge a replay plays when `REPLAY_LIVE_MARGIN_MS` is not set. `auto` leaves it to Strom (ADR-0008). */
export const DEFAULT_LIVE_MARGIN_MS = 2000;

function liveMargin(v: string | undefined): number | undefined {
  if (v === undefined) return DEFAULT_LIVE_MARGIN_MS;
  if (v === 'auto') return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 10_000) throw new Error(`REPLAY_LIVE_MARGIN_MS must be a whole number of ms from 0 to 10000, or auto, got "${v}"`);
  return n;
}

/**
 * The CouchDB address with its credentials. They are best kept apart from the address (`COUCHDB_USER`, `COUCHDB_PASSWORD`, as secrets);
 * an address that already has them (`http://user:pw@host:5984`) still works, and is not overridden.
 */
export function couchdbUrl(url: string, user: string | undefined, password: string | undefined): string {
  if (!user && !password) return url;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error('COUCHDB_URL is not a web address.');
  }
  if (u.username || u.password) return url;
  if (!user || !password) throw new Error('COUCHDB_USER and COUCHDB_PASSWORD must be set together.');
  u.username = user;
  u.password = password;
  return u.toString().replace(/\/$/, '');
}

export interface Config {
  port: number;
  logLevel: string;
  corsOrigin: string | undefined;
  apiKey: string | undefined;
  couchdbUrl: string;
  couchdbName: string;
  /** The TAMS gateway recordings are read from. Optional: without it the store routes answer 503. */
  tamsUrl: string | undefined;
  /** OSC access token. Exchanged for the short-lived tokens TAMS and Strom (when it sits behind OSC) want. */
  oscAccessToken: string | undefined;
  /** The Strom that runs replays. Optional: without it the playback routes answer 503. */
  stromUrl: string | undefined;
  /** Key for a Strom that needs one, sent as a Bearer token. Empty for a local Strom without authentication. */
  stromAuthToken: string | undefined;
  /** Let a TAMS connection added in the Studio point at this machine's own network (localhost, 127.0.0.1, *.local). Off by default: such an address would let a caller reach internal ports (SSRF). */
  tamsAllowLocal: boolean;
  /** `STORAGE_CONNECTION_KEY`: the 32-byte key (base64 or hex) that encrypts stored secrets. When unset, a key is generated on first use and kept in CouchDB. */
  storageConnectionKey: string | undefined;
  /** `TRUSTED_STORAGE_HOSTS`: IPs and CIDR ranges a storage connection may point at although they are private, loopback or link-local. */
  trustedStorageHosts: string[];
  /** `PUBLIC_URL`: Open Replay's own public address, which Strom downloads a file imported from local disk from (#240). Without it those routes answer 503. */
  publicUrl: string | undefined;
  /** Which encoders replay flows ask Strom for: `auto` (hardware first, then software), `hardware` or `software`. */
  encoderPreference: 'auto' | 'hardware' | 'software';
  /** How far behind the live edge a replay starts playing, in ms (Strom's `live` command). */
  liveMarginMs?: number;
  /** The GPU pool this service's replays run on (osc-gpu-usage/v1). GPU metering is on only when it is set. */
  gpuPool?: string;
  /** The GPU class reported with the usage; `shared` is the metered class. */
  gpuClass?: string;
  /** The built Studio this service serves at `/` (ADR-0010): the `public` folder next to `dist`, when it exists. Not a setting: the image puts the Studio there. */
  studioDir?: string;
}

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const prev = process.env;
  process.env = env;
  try {
    const port = Number(optional('PORT') ?? '3000');
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`PORT must be an integer from 1 to 65535, got "${env['PORT']}"`);
    }
    // Optional (ADR-0010): behind OSC's proxy the instance is already closed to anyone without a token, and the Studio sends no key. main.ts warns when it is unset.
    const apiKey = optional('API_KEY');
    const gpuPool = optional('GPU_POOL');
    return {
      port,
      logLevel: optional('LOG_LEVEL') ?? 'info',
      corsOrigin: optional('CORS_ORIGIN'),
      apiKey,
      couchdbUrl: couchdbUrl(required('COUCHDB_URL'), optional('COUCHDB_USER'), optional('COUCHDB_PASSWORD')),
      couchdbName: optional('COUCHDB_NAME') ?? 'open-replay',
      tamsUrl: optional('TAMS_GATEWAY_URL')?.replace(/\/+$/, ''),
      oscAccessToken: optional('OSC_ACCESS_TOKEN'),
      stromUrl: optional('STROM_URL')?.replace(/\/+$/, ''),
      stromAuthToken: optional('STROM_AUTH_TOKEN'),
      tamsAllowLocal: flag('TAMS_ALLOW_LOCAL', optional('TAMS_ALLOW_LOCAL')),
      storageConnectionKey: storageKey(optional('STORAGE_CONNECTION_KEY')),
      trustedStorageHosts: parseTrustedHosts(optional('TRUSTED_STORAGE_HOSTS')),
      publicUrl: publicUrl(optional('PUBLIC_URL')),
      encoderPreference: encoderPreference(optional('ENCODER_PREFERENCE')),
      liveMarginMs: liveMargin(optional('REPLAY_LIVE_MARGIN_MS')),
      ...(gpuPool ? { gpuPool } : {}),
      gpuClass: optional('GPU_CLASS') ?? 'shared',
      ...(existsSync(PUBLIC_DIR) ? { studioDir: PUBLIC_DIR } : {}),
    };
  } finally {
    process.env = prev;
  }
}
