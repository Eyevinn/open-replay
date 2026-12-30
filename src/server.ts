import { timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance, type onRequestAsyncHookHandler } from 'fastify';
import {
  jsonSchemaTransform, serializerCompiler, validatorCompiler,
} from 'fastify-type-provider-zod';
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import { configRoutes } from './routes/config.js';
import { graphicsRoutes } from './routes/graphics.js';
import { healthRoutes } from './routes/health.js';
import { libraryRoutes } from './routes/library.js';
import { meterRoutes } from './routes/meters.js';
import { runnersOf } from './lib/runner-registry.js';
import { LocalUploads } from './lib/local-upload.js';
import { localFileRoutes, mediaImportRoutes } from './routes/media-import.js';
import { playlistExportRoutes } from './routes/playlist-export.js';
import { playlistPlayRoutes } from './routes/playlist-play.js';
import { playbackRoutes, STROM_PROXY_PREFIX } from './routes/playback.js';
import { reauthRoutes } from './routes/reauth.js';
import { replayRoutes } from './routes/replays.js';
import { replaySetRoutes } from './routes/replay-sets.js';
import { replayStateRoutes } from './routes/replay-state.js';
import { settingsRoutes } from './routes/settings.js';
import { ReplayHub, type HubTiming } from './lib/replay-hub.js';
import type { LibraryNotify } from './lib/replay-state.js';
import { metricsRoutes, usageRoutes } from './routes/usage.js';
import { streamRoutes } from './routes/streams.js';
import { storageConnectionRoutes } from './routes/storage-connections.js';
import { StorageConnections } from './lib/storage-connections.js';
import { tamsConnectionRoutes } from './routes/tams-connections.js';
import { Thumbnails, defaultThumbTiming } from './lib/thumbnails.js';
import { Connections } from './lib/tams-connections.js';
import type { Services } from './services.js';
import httpProxy from '@fastify/http-proxy';
import fastifyStatic from '@fastify/static';

/** Log fields that hold a secret, by name at any depth up to three levels, and under `req.body`. */
export const REDACTED_PATHS = ['secretKey', '*.secretKey', '*.*.secretKey', 'req.body.secretKey', 'body.secretKey'];

function keyMatches(given: string | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Whether a request carries the shared key: Bearer or `X-API-Key`. */
function hasKey(headers: IncomingHttpHeaders, expected: string): boolean {
  const bearer = headers.authorization?.replace(/^Bearer\s+/i, '');
  const header = headers['x-api-key'];
  return keyMatches(bearer, expected) || keyMatches(typeof header === 'string' ? header : undefined, expected);
}

/** The shared-key check, for every surface that takes the key (`/api/v1` and `/metrics`): Bearer or `X-API-Key`. */
function keyHook(expected: string): onRequestAsyncHookHandler {
  return async (req, reply) => {
    if (!hasKey(req.headers, expected)) return reply.code(401).send({ error: 'unauthorized' });
  };
}

export async function buildServer(config: Pick<Config, 'apiKey' | 'corsOrigin' | 'logLevel'> & Partial<Pick<Config, 'gpuPool' | 'gpuClass' | 'storageConnectionKey' | 'trustedStorageHosts'>> & { studioDir?: string; logStream?: { write(msg: string): void }; liveEdgeWaitMs?: number; liveEdgePollMs?: number; hubTiming?: Partial<HubTiming> }, db: Db, services: Services = {}): Promise<FastifyInstance> {
  // A stored credential is sent to the API in a request body. Nothing logs a body, but if one is ever logged the secret is not in it.
  const app = Fastify({ logger: { level: config.logLevel, redact: REDACTED_PATHS, ...(config.logStream ? { stream: config.logStream } : {}) } });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(helmet);
  await app.register(cors, { origin: config.corsOrigin ?? false });
  await app.register(swagger, {
    openapi: { info: { title: 'Open Replay API', version: '0.1.0' } },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  await app.register(healthRoutes, { db });
  // The meter's timer must not outlive the app.
  if (services.gpuMeter) {
    const meter = services.gpuMeter;
    app.addHook('onClose', async () => meter.stop());
  }

  const gpu = { gpuPool: config.gpuPool, gpuClass: config.gpuClass ?? 'shared' };

  // /metrics is a top-level path, outside the /api/v1 hook, so it takes the same key check here (else it would be served anonymously).
  await app.register(async (m) => {
    if (config.apiKey) m.addHook('onRequest', keyHook(config.apiKey));
    await m.register(metricsRoutes, { db, gpu, meter: services.gpuMeter });
  });

  // Behind a sign-in gate (OSC puts one in front of /api), a script request cannot follow the redirect to the sign-in page. The Studio sends the
  // browser here instead: a whole-page visit passes the gate, and this sends it on to the Studio (at / when it ships, which in turn redirects to /index.html). Outside the key check, and not in the API docs.
  app.get('/api/v1/signin', { schema: { hide: true } }, async (_req, reply) => reply.redirect('/'));

  // Import from local disk (#240): the uploads on this service's disk. Stale ones are swept now and then; the timer does not keep the process alive.
  const uploads = new LocalUploads(services.localUploads);
  const sweeper = setInterval(() => void uploads.sweep().catch(() => undefined), 60 * 60_000);
  sweeper.unref();
  app.addHook('onClose', async () => clearInterval(sweeper));
  void uploads.sweep().catch(() => undefined);
  // Strom fetches a file from here with a platform service token, not the shared key: the path's one-time token is the credential.
  await app.register(localFileRoutes, { uploads, prefix: '/api/v1' });

  await app.register(async (v1) => {
    if (config.apiKey) v1.addHook('onRequest', keyHook(config.apiKey));
    await v1.register(configRoutes, { services });
    await v1.register(settingsRoutes, { db, services });
    // Renews the platform's service token for a Studio tab that stays open. Inside this block, so behind the key check (unlike /signin).
    await v1.register(reauthRoutes, { oscAccessToken: services.oscAccessToken });
    await v1.register(replayRoutes, { db });
    await v1.register(graphicsRoutes, { db, services });
    // One set of playlist runs per API: the library (edits reach a run), the play routes and the playback routes (a stopped replay ends its runs) share it.
    const runs = runnersOf(services);
    const connections = new Connections(db, services);
    // Clip thumbnails (ADR-0024): a queue that asks Strom's still route one at a time and keeps the image on the clip's document.
    // The shared state of each running replay, pushed over one WebSocket per replay set (ADR-0025). Made first: whatever writes the library tells it.
    const hub = new ReplayHub({ services, db, log: (m) => app.log.warn(m) }, config.hubTiming);
    const libraryChanged: LibraryNotify = (groupId, lists) => hub.libraryChanged(groupId, lists);
    const thumbnails = new Thumbnails(db.docs as never, services.strom, { ...defaultThumbTiming, ...services.thumbnailTiming }, (m) => app.log.warn(m), libraryChanged);
    app.addHook('onClose', async () => thumbnails.stop());
    await v1.register(libraryRoutes, { db, runs, connections, thumbnails, libraryChanged, clipCreated: (groupId, inT) => hub.clipSaved(groupId, inT) });
    await v1.register(tamsConnectionRoutes, { connections });
    const storage = new StorageConnections(db, config.storageConnectionKey, config.trustedStorageHosts ?? []);
    await v1.register(storageConnectionRoutes, { storage });
    await v1.register(streamRoutes, { services, connections });
    await v1.register(replaySetRoutes, { db, services, connections, hub });
    await v1.register(replayStateRoutes, { services, db, hub, authorised: (req) => !config.apiKey || hasKey(req.headers, config.apiKey) });
    await v1.register(playbackRoutes, { services, db });
    await v1.register(meterRoutes, { services });
    await v1.register(usageRoutes, { db, gpu, meter: services.gpuMeter });
    await v1.register(playlistPlayRoutes, { db, services, connections, runs, ...(config.liveEdgeWaitMs !== undefined ? { liveEdgeWaitMs: config.liveEdgeWaitMs } : {}), ...(config.liveEdgePollMs !== undefined ? { liveEdgePollMs: config.liveEdgePollMs } : {}) });
    await v1.register(playlistExportRoutes, { db, services, connections, storage });
    await v1.register(mediaImportRoutes, { db, services, connections, storage, uploads, libraryChanged });
    // Strom for the browser: the operator screen's WebSocket and WHEP video go through here, so the key stays on this side.
    if (services.strom) {
      await v1.register(httpProxy, {
        upstream: services.strom.url,
        prefix: STROM_PROXY_PREFIX.replace('/api/v1', ''),
        rewritePrefix: '',
        websocket: true,
        replyOptions: {
          // The caller's own credentials are for this API, not for Strom.
          rewriteRequestHeaders: (_req, { authorization: _own, ...headers }) => ({ ...headers, ...services.strom!.authHeaders }),
        },
        wsClientOptions: { headers: services.strom.authHeaders },
      });
    }
  }, { prefix: '/api/v1' });

  // The Studio, when this service ships with it (ADR-0010): one origin for the page and the API, so the browser needs no address and no CORS.
  // Its routes are hash routes, so the files are all there is to serve. Registered last: the API's own paths win.
  // The static plugin's own directory route for / is off (index: false), so that / can redirect to /index.html: behind the OSC sign-in gate a bare
  // / came back blank, while /index.html is served. Outside the key check, and not in the API docs, like /api/v1/signin.
  if (config.studioDir) {
    app.get('/', { schema: { hide: true } }, async (_req, reply) => reply.redirect('/index.html'));
    await app.register(fastifyStatic, { root: config.studioDir, wildcard: false, index: false });
  }

  return app;
}
