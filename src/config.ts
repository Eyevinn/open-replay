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

function retention(v: string | undefined): number | undefined {
  if (v === undefined || v === '' || v === '0') return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 5) throw new Error(`TAMS_RETENTION_MINUTES must be a whole number of minutes, 5 or more, got "${v}"`);
  return n;
}

function liveMargin(v: string | undefined): number {
  if (v === undefined) return 1500;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 10_000) throw new Error(`REPLAY_LIVE_MARGIN_MS must be a whole number of ms from 0 to 10000, got "${v}"`);
  return n;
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
  /** The OSC service the gateway is registered as, for the token exchange. */
  tamsServiceId: string;
  /** OSC access token. Exchanged for the short-lived tokens TAMS and Strom (when it sits behind OSC) want. */
  oscAccessToken: string | undefined;
  /** The Strom that runs replays. Optional: without it the playback routes answer 503. */
  stromUrl: string | undefined;
  /** Key for a Strom that needs one, sent as a Bearer token. Empty for a local Strom without authentication. */
  stromAuthToken: string | undefined;
  /** The Open Live whose productions can make a replay set. Optional: without it the production list answers 503. */
  openLiveUrl: string | undefined;
  /** Open Live's API key, sent as a Bearer token. Stays on this service. */
  openLiveApiKey: string | undefined;
  /** Delete every segment in the TAMS store older than this many minutes. Off when unset. For a development store: it removes footage that clips and marks point at. */
  tamsRetentionMinutes: number | undefined;
  /** Which encoders replay flows ask Strom for: `auto` (hardware first, then software), `hardware` or `software`. */
  encoderPreference: 'auto' | 'hardware' | 'software';
  /** How far behind the live edge a replay starts playing, in ms (Strom's `live` command). */
  liveMarginMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const prev = process.env;
  process.env = env;
  try {
    const port = Number(optional('PORT') ?? '3000');
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`PORT must be an integer from 1 to 65535, got "${env['PORT']}"`);
    }
    const apiKey = optional('API_KEY');
    if (!apiKey && env['NODE_ENV'] === 'production') {
      throw new Error('API_KEY must be set in production: without it all /api/v1 routes are unauthenticated.');
    }
    return {
      port,
      logLevel: optional('LOG_LEVEL') ?? 'info',
      corsOrigin: optional('CORS_ORIGIN'),
      apiKey,
      couchdbUrl: required('COUCHDB_URL'),
      couchdbName: optional('COUCHDB_NAME') ?? 'open-replay',
      tamsUrl: optional('TAMS_GATEWAY_URL')?.replace(/\/+$/, ''),
      tamsServiceId: optional('TAMS_SERVICE_ID') ?? 'eyevinn-tams-gateway',
      oscAccessToken: optional('OSC_ACCESS_TOKEN'),
      stromUrl: optional('STROM_URL')?.replace(/\/+$/, ''),
      stromAuthToken: optional('STROM_AUTH_TOKEN'),
      openLiveUrl: optional('OPEN_LIVE_URL')?.replace(/\/+$/, ''),
      openLiveApiKey: optional('OPEN_LIVE_API_KEY'),
      tamsRetentionMinutes: retention(optional('TAMS_RETENTION_MINUTES')),
      encoderPreference: encoderPreference(optional('ENCODER_PREFERENCE')),
      liveMarginMs: liveMargin(optional('REPLAY_LIVE_MARGIN_MS')),
    };
  } finally {
    process.env = prev;
  }
}
