import type { Config } from './config.js';
import type { GpuMeter } from './lib/gpu-meter.js';
import { StromClient } from './lib/strom.js';
import { StromEvents } from './lib/strom-events.js';
import { DEFAULT_SERVICE_ID } from './lib/tams-connections.js';
import { isOscHost, TamsClient } from './lib/tams.js';

/** What Open Replay talks to besides its own database. Each is optional; its routes answer 503 without it. */
export interface Services {
  tams?: TamsClient;
  strom?: StromClient;
  /** Strom's event stream (one shared connection), for the replay's level meters. */
  stromEvents?: StromEvents;
  /** OSC access token, handed to Strom so its media players can read the store. */
  oscAccessToken?: string;
  /** A TAMS connection may be a local gateway (`TAMS_ALLOW_LOCAL=true`). Off when absent. */
  allowLocalGateways?: boolean;
  /** The GPU meter (#71), present only when `GPU_POOL` is set. The stop and start paths tell it; the usage routes read it. */
  gpuMeter?: GpuMeter;
  /** Encoder preference written into replay flows. */
  encoderPreference?: 'auto' | 'hardware' | 'software';
  /** How far behind the live edge a started replay plays, in ms. */
  liveMarginMs?: number;
  /** Pauses of the clip thumbnail queue (ADR-0024), in ms; the defaults apply to any left out. Tests make them short. */
  thumbnailTiming?: Partial<import('./lib/thumbnails.js').ThumbTiming>;
  /** How long a started replay waits for its flow to play and its buses to be set, in ms; one minute when absent. Tests make it short. */
  startTiming?: { timeoutMs: number; pollMs: number };
  /** Open Replay's own public address (`PUBLIC_URL`, #240): the base of the one-time address Strom downloads a local file from. Read when an import starts. */
  publicUrl?: string;
  /** Local-disk uploads (#240): where they are kept and their limits. Tests replace the folder, the part size, the clock and the free-space reading. */
  localUploads?: import('./lib/local-upload.js').LocalUploadOptions;
  /** The short-lived service token Strom sends with a local-file download. Left out: minted from `oscAccessToken` (`exchangeServiceToken`). Tests replace it. */
  serviceToken?: () => Promise<string | undefined>;
  /** The size of one part of an export's upload to a bucket, in bytes. Left out: 16 MiB. Tests make it small. */
  exportPartSize?: number;
  /** Pauses and limits of the file import (#238), in ms; the defaults apply to any left out. Tests make them short. */
  importTiming?: Partial<import('./lib/media-import.js').ImportTiming>;
}

export function buildServices(config: Pick<Config, 'tamsUrl' | 'oscAccessToken' | 'stromUrl' | 'stromAuthToken' | 'encoderPreference' | 'liveMarginMs'> & { publicUrl?: string | undefined } & { tamsAllowLocal?: boolean }): Services {
  const strom = config.stromUrl ? new StromClient({ url: config.stromUrl, key: config.stromAuthToken }) : undefined;
  return {
    // An OSC gateway needs the OSC token; a local one (http://localhost:3500) does not.
    tams: config.tamsUrl && (config.oscAccessToken || !isOscHost(new URL(config.tamsUrl).hostname))
      ? new TamsClient({ url: config.tamsUrl, serviceId: DEFAULT_SERVICE_ID, ...(config.oscAccessToken ? { accessToken: config.oscAccessToken } : {}) })
      : undefined,
    strom,
    stromEvents: strom ? new StromEvents(strom) : undefined,
    oscAccessToken: config.oscAccessToken,
    allowLocalGateways: config.tamsAllowLocal === true,
    encoderPreference: config.encoderPreference,
    liveMarginMs: config.liveMarginMs,
    ...(config.publicUrl ? { publicUrl: config.publicUrl } : {}),
  };
}
