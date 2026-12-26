import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { DocumentScope } from 'nano';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { isNotFound, type Db } from '../db/index.js';
import { playlistFades } from '../lib/audio-transition.js';
import { playlistFades as playlistVideoFades } from '../lib/video-transition.js';
import { EXPORT_EXPIRED, ExportRefused, LOCAL_DESTINATION, PlaylistExports } from '../lib/playlist-export.js';
import { loadClipItems, loadPlaylistItems } from '../lib/playlist-items.js';
import type { EndAction } from '../lib/playlist-runner.js';
import { streamLabel } from '../lib/streams.js';
import type { StorageConnections } from '../lib/storage-connections.js';
import type { Connections } from '../lib/tams-connections.js';
import type { Services } from '../services.js';

type Doc = Record<string, unknown> & { _id: string; type?: string };

const jobSchema = z.object({
  jobId: z.string(),
  /** What the job exports. */
  kind: z.enum(['playlist', 'clip']),
  /** A playlist export's playlist. */
  playlistId: z.string().optional(),
  /** A clip export's clip. */
  clipId: z.string().optional(),
  /** A clip export's camera label, when it could be read. */
  camera: z.string().optional(),
  /** The playlist's or the clip's name. */
  name: z.string(),
  /** How many enabled entries the export plays. */
  clips: z.number().int().min(0),
  state: z.enum(['waiting', 'starting', 'running', 'uploading', 'finished', 'failed']),
  /** `local`: the browser downloads the file. Otherwise the id of the storage connection the file is uploaded to. */
  destination: z.string(),
  /** An S3 export: the connection's name, the bucket and the object key (once the upload has started). */
  connectionName: z.string().optional(),
  bucket: z.string().optional(),
  key: z.string().optional(),
  /** A failed upload whose file is still kept: `POST /exports/:jobId/retry` uploads it again. */
  retryable: z.boolean().optional(),
  /** 0 to 1. Elapsed real time over the playing time while it runs. */
  progress: z.number().min(0).max(1),
  /** Playing time of the enabled entries, each at its own speed, in ms. */
  totalMs: z.number().int().min(0),
  error: z.string().optional(),
  /** Which way the export rendered: one offline player (faster than real time), or the real-time player. Absent while it waits. */
  path: z.enum(['offline', 'realtime']).optional(),
  /** A finished local export whose file is no longer kept: `downloaded` in full, or `expired` without a full download. */
  fileGone: z.enum(['downloaded', 'expired']).optional(),
});

const EXPIRED = EXPORT_EXPIRED;

/** The optional body of an export request: where the file goes. Left out or `local`: local disk, as before. */
const startBody = z.object({ destination: z.string().trim().min(1).max(200).optional() }).nullish();

/** A file name for the download: the playlist's or clip's name, with what a header or a file system cannot take replaced. */
export const exportFileName = (name: string, fallback = 'Playlist'): string => `${name.replace(/[\u0000-\u001f"\\/:*?<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || fallback}.mp4`;

/**
 * Export a playlist as an MP4 (#141): a job that plays the playlist in a Strom flow of its own and writes a file (see `lib/playlist-export.ts`),
 * and a download route that streams the finished file from Strom. One export runs at a time and the others wait in a queue, at most 10 minutes of playing time.
 */
export async function playlistExportRoutes(app: FastifyInstance, opts: { db: Db; services: Services; connections: Connections; storage: StorageConnections }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const docs = opts.db.docs as unknown as DocumentScope<Doc>;
  const { strom } = opts.services;
  const error = z.object({ error: z.string() });
  const exports = strom
    ? new PlaylistExports(strom, { storage: opts.storage, ...(opts.services.exportPartSize ? { partSize: opts.services.exportPartSize } : {}), ...(opts.services.stromEvents ? { events: opts.services.stromEvents } : {}), encoderPreference: opts.services.encoderPreference, oscAccessToken: opts.services.oscAccessToken, ...(opts.services.startTiming ? { timing: opts.services.startTiming } : {}), debug: (m) => app.log.debug(m), warn: (m) => app.log.warn(m) })
    : undefined;
  // A restart leaves nothing behind (ADR-0023). Not awaited: a failure must not block the start (the cleanup never throws).
  void exports?.cleanAll();

  const getDoc = async (id: string, type: string): Promise<Doc | null> => {
    try {
      const d = await docs.get(id);
      return d.type === type ? d : null;
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  };
  /** The destination of a request: `undefined` for local disk, a storage connection's id, or a refusal. */
  const destinationOf = async (body: z.infer<typeof startBody>): Promise<{ destination?: string } | { error: string }> => {
    const id = body?.destination;
    if (id === undefined || id === LOCAL_DESTINATION) return {};
    return (await opts.storage.get(id)) ? { destination: id } : { error: 'No such storage connection.' };
  };
  const view = (j: NonNullable<ReturnType<PlaylistExports['get']>>) => ({ jobId: j.jobId, kind: j.kind, ...(j.playlistId ? { playlistId: j.playlistId } : {}), ...(j.clipId ? { clipId: j.clipId } : {}), ...(j.camera ? { camera: j.camera } : {}), name: j.name, clips: j.clips, state: j.state, destination: j.destination, ...(j.connectionName ? { connectionName: j.connectionName } : {}), ...(j.bucket ? { bucket: j.bucket } : {}), ...(j.key ? { key: j.key } : {}), ...(j.retryable !== undefined ? { retryable: j.retryable } : {}), progress: j.progress, totalMs: j.totalMs, ...(j.error ? { error: j.error } : {}), ...(j.path ? { path: j.path } : {}), ...(j.fileGone ? { fileGone: j.fileGone } : {}) });

  r.post('/playlists/:id/export', {
    schema: { tags: ['playlists'], description: 'Starts an export job. `destination` is optional: left out (or `local`) the file stays in Strom for the browser to download; a storage connection id uploads it to that bucket.', params: z.object({ id: z.string().min(1) }), body: startBody, response: { 202: jobSchema, 404: error, 409: error, 422: error, 503: error } },
  }, async (req, reply) => {
    const playlist = await getDoc(req.params.id, 'playlist');
    if (!playlist) return reply.code(404).send({ error: 'No such playlist.' });
    const tams = await opts.connections.clientForGroup(String(playlist['groupId']));
    if (!exports || !tams) return reply.code(503).send({ error: 'Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to export playlists.' });
    const dest = await destinationOf(req.body);
    if ('error' in dest) return reply.code(422).send({ error: dest.error });
    const { items } = await loadPlaylistItems(getDoc, playlist, tams);
    try {
      const job = exports.start({ playlistId: playlist._id, name: String(playlist['name'] ?? 'Playlist'), fileName: exportFileName(String(playlist['name'] ?? 'Playlist')), ...dest, items, endAction: playlist['endAction'] as EndAction | undefined, fades: playlistFades(playlist), videoFades: playlistVideoFades(playlist), tams: { authMode: tams.authMode, isOsc: tams.isOsc }, store: tams });
      return reply.code(202).send(view(job));
    } catch (err) {
      if (err instanceof ExportRefused) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
  });

  r.post('/clips/:id/export', {
    schema: { tags: ['clips'], description: 'Starts an export job for one clip. `destination` is optional, as for a playlist.', params: z.object({ id: z.string().min(1) }), body: startBody, response: { 202: jobSchema, 404: error, 409: error, 422: error, 503: error } },
  }, async (req, reply) => {
    const clip = await getDoc(req.params.id, 'clip');
    if (!clip) return reply.code(404).send({ error: 'No such clip.' });
    const tams = await opts.connections.clientForGroup(String(clip['groupId']));
    if (!exports || !tams) return reply.code(503).send({ error: 'Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to export clips.' });
    const dest = await destinationOf(req.body);
    if ('error' in dest) return reply.code(422).send({ error: dest.error });
    const { items } = await loadClipItems(getDoc, clip, tams);
    try {
      const camera = await streamLabel(tams, String(clip['streamId']));
      const job = exports.start({ clipId: clip._id, name: String(clip['name'] ?? 'Clip'), fileName: exportFileName(String(clip['name'] ?? 'Clip'), 'Clip'), ...dest, ...(camera ? { camera } : {}), items, tams: { authMode: tams.authMode, isOsc: tams.isOsc }, store: tams });
      return reply.code(202).send(view(job));
    } catch (err) {
      if (err instanceof ExportRefused) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
  });

  r.get('/exports', {
    schema: { tags: ['playlists'], response: { 200: z.array(jobSchema) } },
  }, async () => (exports?.list() ?? []).map(view));

  r.delete('/exports/:jobId', {
    schema: { tags: ['playlists'], params: z.object({ jobId: z.string().min(1) }), response: { 204: z.null(), 404: error } },
  }, async (req, reply) => {
    if (!(await exports?.cancel(req.params.jobId))) return reply.code(404).send({ error: 'No such export.' });
    return reply.code(204).send(null);
  });

  r.post('/exports/:jobId/retry', {
    schema: { tags: ['playlists'], description: 'Uploads a failed S3 export again from the file Strom still holds, without rendering again.', params: z.object({ jobId: z.string().min(1) }), response: { 202: jobSchema, 404: error, 409: error } },
  }, async (req, reply) => {
    const job = exports?.get(req.params.jobId);
    if (!job) return reply.code(exports?.expired(req.params.jobId) ? 409 : 404).send({ error: exports?.expired(req.params.jobId) ? EXPIRED : 'No such export.' });
    if (!exports!.retryUpload(job.jobId)) return reply.code(409).send({ error: job.error === EXPIRED || job.fileGone ? EXPIRED : 'Only a failed upload whose file is still kept can be retried. Export again.' });
    return reply.code(202).send(view(exports!.get(job.jobId)!));
  });

  r.get('/exports/:jobId', {
    schema: { tags: ['playlists'], params: z.object({ jobId: z.string().min(1) }), response: { 200: jobSchema, 404: error } },
  }, async (req, reply) => {
    const job = exports?.get(req.params.jobId);
    if (!job) return reply.code(404).send({ error: 'No such export.' });
    return view(job);
  });

  r.get('/exports/:jobId/file', {
    schema: { tags: ['playlists'], params: z.object({ jobId: z.string().min(1) }), response: { 404: error, 409: error, 410: error, 502: error } },
  }, async (req, reply) => {
    const job = exports?.get(req.params.jobId);
    if (!job) return reply.code(exports?.expired(req.params.jobId) ? 410 : 404).send({ error: exports?.expired(req.params.jobId) ? EXPIRED : 'No such export.' });
    if (job.destination !== LOCAL_DESTINATION) return reply.code(409).send({ error: 'This export goes to a bucket, not to the browser.' });
    if (exports!.expired(job.jobId)) return reply.code(410).send({ error: EXPIRED });
    if (job.state !== 'finished') return reply.code(409).send({ error: job.state === 'failed' ? `The export failed: ${job.error ?? 'unknown reason'}` : 'The export is not finished yet.' });
    const file = await exports!.open(job.jobId).catch(() => null);
    if (!file?.ok || !file.body) return reply.code(502).send({ error: 'Strom could not hand over the file.' });
    const name = exportFileName(job.name, job.kind === 'clip' ? 'Clip' : 'Playlist');
    const length = file.headers.get('content-length');
    reply.header('content-type', 'video/mp4');
    if (length) reply.header('content-length', length);
    reply.header('content-disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    const body = Readable.fromWeb(file.body as never);
    // Only a download that ended in full deletes the file; an aborted one closes without 'end' and keeps it until its time is up.
    body.on('end', () => void exports!.downloaded(job.jobId));
    return reply.send(body as never);
  });
}
