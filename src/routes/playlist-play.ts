import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { DocumentScope } from 'nano';
import { z } from 'zod';
import { isNotFound, type Db } from '../db/index.js';
import { isActive, PlaylistRunner, RunnerStateError, type EndAction, type Playhead, type RunnerItem, type RunnerStatus } from '../lib/playlist-runner.js';
import { readQueueFeatures, StromReplayLink } from '../lib/replay-link.js';
import { clipGroupOf, replayGroupOf, type ClipPlayer } from '../lib/replay-flow.js';
import type { StromClient } from '../lib/strom.js';
import type { Services } from '../services.js';
import { clipInputIn, flowOf, listFlows, PRV_CAMERA_REF, showInPreview, type StromFlow } from './playback.js';

type Doc = Record<string, unknown> & { _id: string; type?: string };

const statusSchema = z.object({
  running: z.boolean(),
  /**
   * `running`, `paused` (by the operator), `held` (at an entry's Out, auto-play off), `finished`, `stopped` or `failed`.
   * `running` above is true in the first three. Absent when nothing was started.
   */
  state: z.enum(['running', 'paused', 'held', 'finished', 'stopped', 'failed']).optional(),
  /** The playlist's auto-play: on queues the next entry, off holds at each Out until `next`. */
  autoPlay: z.boolean().optional(),
  /** Where the player is, read from Strom's state when asked, in whole ms at the entry's speed. `null` when Strom has no cursor yet. Only on GET. */
  playhead: z.object({ entryElapsedMs: z.number().int().min(0), entryRemainingMs: z.number().int().min(0), playlistRemainingMs: z.number().int().min(0) }).nullable().optional(),
  playlistId: z.string().optional(),
  /** The item playing, from 0. */
  index: z.number().int().nullable().optional(),
  total: z.number().int().optional(),
  queued: z.number().int().optional(),
  round: z.number().int().optional(),
  /** Clips the playlist names that no longer exist; they are left out. */
  skipped: z.array(z.string()).optional(),
  error: z.string().optional(),
});
type Status = z.infer<typeof statusSchema>;

interface Entry {
  runner: PlaylistRunner;
  playlistId: string;
  skipped: string[];
}

/** 0 to 10 s added after an out point. */
const secondsAfter = z.number().min(0).max(10).default(0);
/** `outT` (ns, decimal string) plus `seconds`, in BigInt so no precision is lost. */
const later = (outT: string, seconds: number) => (BigInt(outT) + BigInt(Math.round(seconds * 1e9))).toString();

type Found = { flow: StromFlow; flowId: string; group: string; input: number } | { status: 409 | 502; error: string };

/**
 * Play a playlist, or cue one clip, on a clip player of a group's replay flow.
 *
 * The clip players (A and B, ADR-0002) are not in the flows this API builds yet, so on today's Strom these routes
 * answer 409 "no clip player". They are built and tested against a mock of Strom's planned clip queue.
 * The runners live in memory: a restart of this API forgets them, and the player keeps playing what it has queued.
 */
export async function playlistPlayRoutes(app: FastifyInstance, opts: { db: Db; services: Services }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const docs = opts.db.docs as unknown as DocumentScope<Doc>;
  const { strom, tams } = opts.services;
  const params = z.object({ groupId: z.string().min(1) });
  const playerQuery = z.object({ player: z.enum(['a', 'b']).default('a') });
  const error = z.object({ error: z.string() });
  const runners = new Map<string, Entry>();
  const keyOf = (groupId: string, player: string) => `${groupId}/${player}`;
  const notConfigured = 'Set STROM_URL, TAMS_GATEWAY_URL and OSC_ACCESS_TOKEN to play playlists and clips.';

  const statusOf = (e: Entry | undefined): Status => {
    if (!e) return { running: false };
    const s: RunnerStatus = e.runner.status();
    return { running: isActive(s.state), state: s.state, autoPlay: s.autoPlay, playlistId: e.playlistId, index: s.index, total: s.total, queued: s.queued, round: s.round, skipped: e.skipped, ...(s.error ? { error: s.error } : {}) };
  };

  /** The flow of the group's replay and the name of its clip player's group, or why there is none. */
  const clipPlayerOf = async (s: StromClient, groupId: string, player: string, needQueue: boolean): Promise<Found> => {
    const group = clipGroupOf(groupId, player as ClipPlayer);
    try {
      const flow = flowOf(await listFlows(s), groupId);
      if (!flow) return { status: 409, error: 'This group has no running replay. Start it first.' };
      // Strom says what it can do: switching a player's source in a cue, and queueing the next clip.
      const can = await readQueueFeatures(s);
      if (!can.sourceSwitch || (needQueue && !can.cueNext)) return { status: 409, error: `This Strom cannot ${needQueue ? 'queue clips' : 'switch a clip player\'s source'} yet: it does not report the ${can.sourceSwitch ? 'cue_next' : 'source_switch'} feature.` };
      const input = clipInputIn(flow, player as ClipPlayer);
      const there = input === null ? null : await s.request(`/api/replay/${flow.id}/${encodeURIComponent(group)}`);
      if (input === null || !there?.ok) return { status: 409, error: `This replay has no clip player ${player.toUpperCase()}. It was started before clip players existed: start it again.` };
      return { flow, flowId: flow.id, group, input };
    } catch (err) {
      return { status: 502, error: `Strom could not be reached: ${err instanceof Error ? err.message : String(err)}` };
    }
  };

  const getDoc = async (id: string, type: string): Promise<Doc | null> => {
    try {
      const d = await docs.get(id);
      return d.type === type ? d : null;
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  };

  const sourceOf = (streamId: string) => `tams+https://${tams!.host}/flows/${streamId}`;
  const busy = (groupId: string, player: string) => runners.get(keyOf(groupId, player))?.runner.status().state as RunnerStatus['state'] | undefined;
  const isBusy = (groupId: string, player: string) => { const st = busy(groupId, player); return st !== undefined && isActive(st); };

  // ---- a playlist ----

  r.get('/groups/:groupId/playback/playlist', {
    schema: { tags: ['playback'], params, querystring: playerQuery, response: { 200: statusSchema } },
  }, async (req) => {
    const entry = runners.get(keyOf(req.params.groupId, req.query.player));
    if (!entry) return statusOf(entry);
    const playhead: Playhead | null = await entry.runner.playhead();
    return { ...statusOf(entry), playhead };
  });

  r.put('/groups/:groupId/playback/playlist', {
    schema: {
      tags: ['playback'], params, querystring: playerQuery,
      body: z.object({
        playlistId: z.string().min(1),
        /** Show the clip player in preview, so Take sends it to air. */
        preview: z.boolean().default(true),
        /** Seconds added after the last entry's out point, so the player holds on its last frame a while longer. */
        secondsAfter,
        /** The entry to start with, from 0, in the playlist's stored entries. */
        startIndex: z.number().int().min(0).default(0),
      }),
      response: { 200: statusSchema, 400: error, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    if (!strom || !tams) return reply.code(503).send({ error: notConfigured });
    const { groupId } = req.params;
    const { player } = req.query;
    if (isBusy(groupId, player)) return reply.code(409).send({ error: `Clip player ${player.toUpperCase()} is already playing a playlist. Stop it first.` });

    const playlist = await getDoc(req.body.playlistId, 'playlist');
    if (!playlist) return reply.code(404).send({ error: 'No such playlist.' });
    // The start index is checked against the stored entries before anything else is asked of Strom or the library.
    const stored = (playlist['items'] as { clipId: string; streamId?: string; speed?: number }[] | undefined) ?? [];
    const { startIndex } = req.body;
    if (stored.length > 0 && startIndex >= stored.length) return reply.code(400).send({ error: `startIndex ${startIndex} is outside the playlist, which has ${stored.length} ${stored.length === 1 ? 'entry' : 'entries'} (0 to ${stored.length - 1}).` });
    const found = await clipPlayerOf(strom, groupId, player, true);
    if ('error' in found) return reply.code(found.status).send({ error: found.error });

    // The clips in order. One that was deleted since is left out, and the answer says so.
    // `first` is where the run starts among the playable ones: the first at or after `startIndex`.
    const skipped: string[] = [];
    const items: RunnerItem[] = [];
    let first = 0;
    for (const [at, it] of stored.entries()) {
      if (at === startIndex) first = items.length;
      const clip = await getDoc(it.clipId, 'clip');
      if (!clip) {
        skipped.push(it.clipId);
        continue;
      }
      items.push({ clipId: it.clipId, name: String(clip['name']), source: sourceOf(it.streamId ?? String(clip['streamId'])), inT: String(clip['inT']), outT: String(clip['outT']), speed: it.speed ?? 1 });
    }
    if (items.length === 0) return reply.code(409).send({ error: 'The playlist has no clips to play.' });
    if (first >= items.length) return reply.code(409).send({ error: `No clip to play from entry ${startIndex} on: they are all gone.` });
    // Seconds after: the last entry's out is later, so the player holds on the clip's Out and goes on.
    const last = items[items.length - 1]!;
    last.outT = later(last.outT, req.body.secondsAfter);

    const runner = new PlaylistRunner(new StromReplayLink(strom, found.flowId, found.group), items, {
      endAction: (playlist['endAction'] as EndAction | undefined) ?? 'freeze',
      autoPlay: playlist['autoPlay'] === true,
      startIndex: first,
    });
    try {
      await runner.start();
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
    if (req.body.preview) await showInPreview(strom, found.flow, found.input).catch(() => undefined);
    const entry = { runner, playlistId: req.body.playlistId, skipped };
    runners.set(keyOf(groupId, player), entry);
    return statusOf(entry);
  });

  r.delete('/groups/:groupId/playback/playlist', {
    schema: { tags: ['playback'], params, querystring: playerQuery, response: { 200: statusSchema } },
  }, async (req) => {
    const entry = runners.get(keyOf(req.params.groupId, req.query.player));
    await entry?.runner.stop();
    return statusOf(entry);
  });

  // ---- next, pause, resume ----

  const transport = (path: 'next' | 'pause' | 'resume', act: (runner: PlaylistRunner) => Promise<void>) => {
    r.post(`/groups/:groupId/playback/playlist/${path}`, {
      schema: { tags: ['playback'], params, querystring: playerQuery, response: { 200: statusSchema, 409: error, 502: error } },
    }, async (req, reply) => {
      const entry = runners.get(keyOf(req.params.groupId, req.query.player));
      if (!entry || !isActive(entry.runner.status().state)) return reply.code(409).send({ error: `Clip player ${req.query.player.toUpperCase()} is not running a playlist.` });
      try {
        await act(entry.runner);
      } catch (err) {
        if (err instanceof RunnerStateError) return reply.code(409).send({ error: err.message });
        return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
      }
      return statusOf(entry);
    });
  };
  /** Play the entry after the one held at its Out (auto-play off), or apply the playlist's end action after the last. */
  transport('next', (runner) => runner.next());
  /** Hold the playing entry where it is. The queue stays. */
  transport('pause', (runner) => runner.pause());
  /** Play on from where it was held, at the entry's speed. */
  transport('resume', (runner) => runner.resume());


  // ---- PRV on a camera, at a time of its own (ADR-0007, option A) ----

  /** How far past the live edge the cue's Out is put: a cue's Out may lie ahead of a growing recording, and play then follows the edge. */
  const OUT_AHEAD_NS = 3_600_000_000_000n;

  /**
   * Show a camera in PRV at its own time: clip player B plays that camera from `at` (the cameras' replay cursor by default),
   * and is put in preview. PRV's transport then drives clip player B's group. The cameras' own timeline, which PGM shows,
   * is left alone.
   */
  r.put('/groups/:groupId/playback/preview/camera', {
    schema: {
      tags: ['playback'],
      description: "Show a camera in PRV at a time of its own, on clip player B. It starts where the cameras' replay is (or at `at`), paused unless the replay is live or `play` says so.",
      params,
      body: z.object({
        /** The camera, by its index in the status's `sources`. */
        source: z.number().int().min(0),
        /** Where to start, on the group's axis (nanoseconds, a decimal string). The cameras' replay cursor when left out. */
        at: z.string().regex(/^\d+$/).optional(),
        /** Play from there at 1x. Left out: play when the cameras' replay is live, else wait on the frame. */
        play: z.boolean().optional(),
      }),
      response: { 200: z.object({ player: z.literal('b'), source: z.number().int(), at: z.string(), playing: z.boolean() }), 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    if (!strom || !tams) return reply.code(503).send({ error: notConfigured });
    const { groupId } = req.params;
    if (busy(groupId, 'b')) return reply.code(409).send({ error: 'Clip player B is playing a playlist. Stop it first.' });
    const found = await clipPlayerOf(strom, groupId, 'b', false);
    if ('error' in found) return reply.code(found.status).send({ error: found.error });

    const block = (found.flow.blocks ?? []).find((b) => b.id === `cam${req.body.source + 1}`);
    const camera = typeof block?.properties?.['source'] === 'string' ? block.properties['source'] : null;
    if (!camera) return reply.code(409).send({ error: `There is no camera ${req.body.source + 1}.` });

    try {
      // Where the cameras are, and how far the recording reaches now.
      const pgm = await strom.request(`/api/replay/${found.flowId}/${encodeURIComponent(replayGroupOf(groupId))}/state`);
      const motion = pgm.body['motion'] as { live?: unknown; cursor?: { at?: { t?: unknown } } } | null | undefined;
      const cursor = typeof motion?.cursor?.at?.t === 'string' ? motion.cursor.at.t : null;
      const link = new StromReplayLink(strom, found.flowId, found.group);
      const bState = await strom.request(`/api/replay/${found.flowId}/${encodeURIComponent(found.group)}/state`);
      const range = bState.body['range'] as { start?: { t?: unknown }; live_edge?: { t?: unknown } } | null | undefined;
      const edge = range?.live_edge?.t;
      const start = typeof range?.start?.t === 'string' ? range.start.t : null;
      if (typeof edge !== 'string') return reply.code(409).send({ error: 'Clip player B is not ready yet: it has no live edge. Try again in a moment.' });
      const at = req.body.at ?? cursor;
      if (!at) return reply.code(409).send({ error: "The cameras' replay is not ready yet: it has no position. Try again in a moment." });
      // Never start past what is recorded.
      const inT = BigInt(at) > BigInt(edge) ? edge : at;
      const play = req.body.play ?? motion?.live === true;
      // The cue spans the whole recording, so that stepping and scrubbing back on PRV stays inside it: a seek out of the cue
      // drops it, and with it the ref that says PRV is on a camera. The cue parks on its start; a seek puts it where it should be.
      await link.cue({ source: camera, in: start && BigInt(start) < BigInt(inT) ? start : inT, out: (BigInt(edge) + OUT_AHEAD_NS).toString(), speed: 1, end_action: 'freeze', client_ref: `${PRV_CAMERA_REF}${req.body.source}` });
      await link.seek(inT);
      if (play) await link.play(1);
      await showInPreview(strom, found.flow, found.input);
      return { player: 'b' as const, source: req.body.source, at: inT, playing: play };
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- one clip ----

  const clipReply = z.object({ player: z.enum(['a', 'b']), clipId: z.string(), streamId: z.string(), playing: z.boolean() });

  /** Put a clip on a clip player, from its own camera or another one at the same range, held on its first frame or playing. */
  r.put('/groups/:groupId/playback/clip', {
    schema: {
      tags: ['playback'], params, querystring: z.object({ player: z.enum(['a', 'b']).default('b') }),
      body: z.object({
        clipId: z.string().min(1),
        /** Another camera of the group at the clip's range ("check another angle"). The clip's own camera when left out. */
        streamId: z.string().min(1).optional(),
        /** The speed to play at, a fraction of real time (the fader's). A clip has none of its own. */
        speed: z.number().gt(0).lte(1).default(1),
        /** Play at that speed at once. Otherwise it waits on its first frame. */
        play: z.boolean().default(false),
        /** Show the clip player in preview, so Take sends it to air. */
        preview: z.boolean().default(true),
        /** Seconds added after the clip's out point. */
        secondsAfter,
      }),
      response: { 200: clipReply, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    if (!strom || !tams) return reply.code(503).send({ error: notConfigured });
    const { groupId } = req.params;
    const { player } = req.query;
    if (isBusy(groupId, player)) return reply.code(409).send({ error: `Clip player ${player.toUpperCase()} is playing a playlist. Stop it or use the other player.` });
    const clip = await getDoc(req.body.clipId, 'clip');
    if (!clip) return reply.code(404).send({ error: 'No such clip.' });
    const found = await clipPlayerOf(strom, groupId, player, false);
    if ('error' in found) return reply.code(found.status).send({ error: found.error });

    const streamId = req.body.streamId ?? String(clip['streamId']);
    const { speed } = req.body;
    const link = new StromReplayLink(strom, found.flowId, found.group);
    try {
      await link.cue({ source: sourceOf(streamId), in: String(clip['inT']), out: later(String(clip['outT']), req.body.secondsAfter), speed, end_action: 'freeze', client_ref: `clip-${req.body.clipId}` });
      if (req.body.play) await link.play(speed);
      if (req.body.preview) await showInPreview(strom, found.flow, found.input);
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
    return { player, clipId: req.body.clipId, streamId, playing: req.body.play };
  });

  r.delete('/groups/:groupId/playback/clip', {
    schema: {
      tags: ['playback'], params, querystring: z.object({ player: z.enum(['a', 'b']).default('b') }),
      response: { 200: z.object({ cleared: z.boolean() }), 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    if (!strom || !tams) return reply.code(503).send({ error: notConfigured });
    const { groupId } = req.params;
    const { player } = req.query;
    if (isBusy(groupId, player)) return reply.code(409).send({ error: `Clip player ${player.toUpperCase()} is playing a playlist. Stop that instead.` });
    const found = await clipPlayerOf(strom, groupId, player, false);
    if ('error' in found) return reply.code(found.status).send({ error: found.error });
    try {
      await new StromReplayLink(strom, found.flowId, found.group).stop();
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
    return { cleared: true };
  });
}
