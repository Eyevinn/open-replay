import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { DocumentScope } from 'nano';
import { z } from 'zod';
import { isNotFound, type Db } from '../db/index.js';
import { isActive, PlaylistRunner, RunnerStateError, type EndAction, type Playhead, type RunnerItem, type RunnerStatus } from '../lib/playlist-runner.js';
import { readQueueFeatures, StromReplayLink } from '../lib/replay-link.js';
import { cueCameraOnB, PrvCameraError } from '../lib/prv-camera.js';
import { clipGroupOf, type ClipPlayer } from '../lib/replay-flow.js';
import { streamExtentNs, streamLabel } from '../lib/streams.js';
import type { StromClient } from '../lib/strom.js';
import type { Connections } from '../lib/tams-connections.js';
import type { TamsClient } from '../lib/tams.js';
import type { Services } from '../services.js';
import { clipInputIn, cutToInput, flowOf, listFlows, programInput, showInPreview, type StromFlow } from './playback.js';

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
export async function playlistPlayRoutes(app: FastifyInstance, opts: { db: Db; services: Services; connections: Connections }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const docs = opts.db.docs as unknown as DocumentScope<Doc>;
  const { strom } = opts.services;
  /** The store a group's replay reads: its set's connection, else the Default (ADR-0009). */
  const tamsOf = (groupId: string) => opts.connections.clientForGroup(groupId);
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

  /**
   * Before anything is cued: every playable item's stream must exist and hold the clip's own range (`outT` without
   * `secondsAfter`). Returns the reason to refuse, or `null`. A stream that cannot be read (token, network, 5xx)
   * skips the check for its items: the route goes on as it did before the check.
   */
  const refusalFor = async (client: TamsClient, playable: { name: string; streamId: string; inT: string; outT: string }[]): Promise<string | null> => {
    const ids = [...new Set(playable.map((p) => p.streamId))];
    const extents = new Map<string, { start: bigint; end: bigint } | null | 'unknown'>(
      await Promise.all(ids.map(async (id) => [id, await streamExtentNs(client, id).catch(() => 'unknown' as const)] as const)),
    );
    for (const p of playable) {
      const ext = extents.get(p.streamId);
      if (ext === 'unknown' || ext === undefined) continue;
      const label = async () => { const l = await streamLabel(client, p.streamId); return l ? `"${l}" (${p.streamId})` : p.streamId; };
      if (ext === null) return `Clip "${p.name}" cannot play: its stream ${await label()} no longer exists or has no footage.`;
      if (BigInt(p.inT) < ext.start || BigInt(p.outT) > ext.end) {
        const iso = (ns: bigint) => new Date(Number(ns / 1_000_000n)).toISOString();
        return `Clip "${p.name}" cannot play: its range is outside what stream ${await label()} holds (${iso(ext.start)} to ${iso(ext.end)}).`;
      }
    }
    return null;
  };

  const sourceOf = (client: TamsClient, streamId: string) => `tams+https://${client.host}/flows/${streamId}`;
  const busy = (groupId: string, player: string) => runners.get(keyOf(groupId, player))?.runner.status().state as RunnerStatus['state'] | undefined;
  const isBusy = (groupId: string, player: string) => { const st = busy(groupId, player); return st !== undefined && isActive(st); };
  /** A new clip or playlist replaces what the player is playing: a playlist run on it is stopped first, then the new one goes in. */
  const release = async (groupId: string, player: string) => {
    const entry = runners.get(keyOf(groupId, player));
    if (entry && isBusy(groupId, player)) await entry.runner.stop();
  };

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
        /** Put the player on program with a cut when the run has started. The preview is left as it is (a Take would swap it). */
        program: z.boolean().default(false),
        /** Seconds added after the last entry's out point, so the player holds on its last frame a while longer. */
        secondsAfter,
        /** The entry to start with, from 0, in the playlist's stored entries. */
        startIndex: z.number().int().min(0).default(0),
      }),
      response: { 200: statusSchema, 400: error, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    const { groupId } = req.params;
    const tams = await tamsOf(groupId);
    if (!strom || !tams) return reply.code(503).send({ error: notConfigured });
    const { player } = req.query;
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
    const playable: { name: string; streamId: string; inT: string; outT: string }[] = [];
    let first = 0;
    for (const [at, it] of stored.entries()) {
      if (at === startIndex) first = items.length;
      const clip = await getDoc(it.clipId, 'clip');
      if (!clip) {
        skipped.push(it.clipId);
        continue;
      }
      const streamId = it.streamId ?? String(clip['streamId']);
      playable.push({ name: String(clip['name']), streamId, inT: String(clip['inT']), outT: String(clip['outT']) });
      items.push({ clipId: it.clipId, name: String(clip['name']), source: sourceOf(tams, streamId), inT: String(clip['inT']), outT: String(clip['outT']), speed: it.speed ?? 1 });
    }
    if (items.length === 0) return reply.code(409).send({ error: 'The playlist has no clips to play.' });
    if (first >= items.length) return reply.code(409).send({ error: `No clip to play from entry ${startIndex} on: they are all gone.` });
    const refusal = await refusalFor(tams, playable);
    if (refusal) return reply.code(409).send({ error: refusal });
    // Seconds after: the last entry's out is later, so the player holds on the clip's Out and goes on.
    const last = items[items.length - 1]!;
    last.outT = later(last.outT, req.body.secondsAfter);

    await release(groupId, player);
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
    // The player goes in preview so that a Take can put it on air. When it is on air already there is nothing to take, and showing it in
    // preview too would put the playlist's first frame in PRV as well.
    if (req.body.preview && !req.body.program && (await programInput(strom, found.flow).catch(() => null)) !== found.input) await showInPreview(strom, found.flow, found.input).catch(() => undefined);
    // Straight to air, as a cut: what PRV shows is not touched.
    if (req.body.program) await cutToInput(strom, found.flow, found.input).catch(() => undefined);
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

  /**
   * Show a camera in PRV at its own time: clip player B plays that camera from `at` (the cameras' replay cursor by default),
   * and is put in preview. PRV's transport then drives clip player B's group. The cameras' own timeline, which PGM shows,
   * is left alone.
   */
  r.put('/groups/:groupId/playback/preview/camera', {
    schema: {
      tags: ['playback'],
      description: "Show a camera in PRV at a time of its own, on clip player B. It starts where the cameras' replay is (or at `at`), paused unless the replay is live or `play` says so. A playlist running on B is stopped (`stoppedPlaylist`).",
      params,
      body: z.object({
        /** The camera, by its index in the status's `sources`. */
        source: z.number().int().min(0),
        /** Where to start, on the group's axis (nanoseconds, a decimal string). The cameras' replay cursor when left out. */
        at: z.string().regex(/^\d+$/).optional(),
        /** Play from there at 1x. Left out: play when the cameras' replay is live, else wait on the frame. */
        play: z.boolean().optional(),
      }),
      response: { 200: z.object({ player: z.enum(['a', 'b']), source: z.number().int(), at: z.string(), playing: z.boolean(), stoppedPlaylist: z.boolean().optional() }), 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    const { groupId } = req.params;
    const tams = await tamsOf(groupId);
    if (!strom || !tams) return reply.code(503).send({ error: notConfigured });
    // PRV's player is the clip player that is not on program: B, or A once B has been taken (ADR-0007).
    const flow = flowOf(await listFlows(strom), groupId);
    if (!flow) return reply.code(409).send({ error: 'This group has no running replay. Start it first.' });
    const onAir = await programInput(strom, flow);
    const player: ClipPlayer = onAir !== null && onAir === clipInputIn(flow, 'b') ? 'a' : 'b';
    const found = await clipPlayerOf(strom, groupId, player, false);
    if ('error' in found) return reply.code(found.status).send({ error: found.error });
    if (found.input === onAir) return reply.code(409).send({ error: `Clip player ${player.toUpperCase()} is on program, and there is no other clip player for PRV.` });

    // PRV is one screen: picking a camera for it takes its player over, so a playlist running there is stopped rather than refusing the pick.
    const stoppedPlaylist = isBusy(groupId, player);
    await release(groupId, player);

    const block = (found.flow.blocks ?? []).find((b) => b.id === `cam${req.body.source + 1}`);
    const camera = typeof block?.properties?.['source'] === 'string' ? block.properties['source'] : null;
    if (!camera) return reply.code(409).send({ error: `There is no camera ${req.body.source + 1}.` });

    try {
      const { at, playing } = await cueCameraOnB(strom, { flowId: found.flowId, groupId, bGroup: found.group, camera, index: req.body.source, at: req.body.at, play: req.body.play });
      await showInPreview(strom, found.flow, found.input);
      return { player, source: req.body.source, at, playing, ...(stoppedPlaylist ? { stoppedPlaylist: true } : {}) };
    } catch (err) {
      if (err instanceof PrvCameraError) return reply.code(409).send({ error: err.message });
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
        /** Put the clip player on program with a cut once the clip is cued. The preview is left as it is (a Take would swap it). */
        program: z.boolean().default(false),
        /** Seconds added after the clip's out point. */
        secondsAfter,
      }),
      response: { 200: clipReply, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    const { groupId } = req.params;
    const tams = await tamsOf(groupId);
    if (!strom || !tams) return reply.code(503).send({ error: notConfigured });
    const { player } = req.query;
    const clip = await getDoc(req.body.clipId, 'clip');
    if (!clip) return reply.code(404).send({ error: 'No such clip.' });
    const found = await clipPlayerOf(strom, groupId, player, false);
    if ('error' in found) return reply.code(found.status).send({ error: found.error });

    const streamId = req.body.streamId ?? String(clip['streamId']);
    const refusal = await refusalFor(tams, [{ name: String(clip['name']), streamId, inT: String(clip['inT']), outT: String(clip['outT']) }]);
    if (refusal) return reply.code(409).send({ error: refusal });
    const { speed } = req.body;
    await release(groupId, player);
    const link = new StromReplayLink(strom, found.flowId, found.group);
    try {
      await link.cue({ source: sourceOf(tams, streamId), in: String(clip['inT']), out: later(String(clip['outT']), req.body.secondsAfter), speed, end_action: 'freeze', client_ref: `clip-${req.body.clipId}` });
      if (req.body.play) await link.play(speed);
      if (req.body.program) await cutToInput(strom, found.flow, found.input);
      else if (req.body.preview) await showInPreview(strom, found.flow, found.input);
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
    const { groupId } = req.params;
    const tams = await tamsOf(groupId);
    if (!strom || !tams) return reply.code(503).send({ error: notConfigured });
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
