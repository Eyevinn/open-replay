import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { DocumentScope } from 'nano';
import { z } from 'zod';
import { fail, type Outcome } from '../lib/outcome.js';
import { setClipCue } from '../lib/clip-cue.js';
import { isNotFound, type Db } from '../db/index.js';
import { isActive, later, PlaylistRunner, RunnerStateError, type EndAction, type Playhead, type RunnerItem, type RunnerStatus } from '../lib/playlist-runner.js';
import { runnersOf } from '../lib/runner-registry.js';
import type { RunningPlaylists, Run } from '../lib/running-playlists.js';
import { loadPlaylistItems } from '../lib/playlist-items.js';
import { readQueueFeatures, StromReplayLink } from '../lib/replay-link.js';
import { baseGroupOf, clipGroupOf, type ClipPlayer, type Side } from '../lib/replay-flow.js';
import { resolveRoles, type Resolved } from '../lib/roles.js';
import { streamChannels, streamExtentNs, streamLabel } from '../lib/streams.js';
import type { StromClient } from '../lib/strom.js';
import type { Connections } from '../lib/tams-connections.js';
import type { TamsClient } from '../lib/tams.js';
import type { Services } from '../services.js';
import { cameraInputOf, clipInputIn, cutToInput, flowOf, hasSwitcher, listFlows, onSideQueued, programInput, setProgramInput, type StromFlow } from './playback.js';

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
  /** The entry playing, by its `entryId`, and its position in the playlist as it is now, from 0. */
  entryId: z.string().nullable().optional(),
  index: z.number().int().nullable().optional(),
  /** Enabled entries only. */
  total: z.number().int().optional(),
  queued: z.number().int().optional(),
  /** The pass the entry playing belongs to, from 0; a looping playlist goes up by one each time it starts again. */
  round: z.number().int().optional(),
  /** Clips the playlist names that no longer exist; they are left out. */
  skipped: z.array(z.string()).optional(),
  error: z.string().optional(),
});
type Status = z.infer<typeof statusSchema>;

/** How long a clip at the live edge waits for its footage, and how far past the stream's end its out point may be to wait at all. */
const LIVE_EDGE_WAIT_MS = 10_000;
/** How often the stream's extent is read again while waiting. */
const LIVE_EDGE_POLL_MS = 500;

/** 0 to 10 s added after an out point. */
const secondsAfter = z.number().min(0).max(10).default(0);

type Found = { flow: StromFlow; flowId: string; group: string; input: number; roles: Resolved } | { status: 409 | 502; error: string };

/**
 * Play a playlist, or cue one clip, on a clip player of a group's replay flow.
 *
 * Each group of the replay flow has one clip player (ADR-0019). A route takes the id of a screen (`<id>` is PGM, `<id>-prv` is PRV); the screen is mapped to the group
 * that holds the role now. A runner belongs to the physical group: after a Take it keeps running there, and the screen it is on is the other one.
 * The runners live in memory: a restart of this API forgets them, and the player keeps playing what it has queued.
 */
export async function playlistPlayRoutes(app: FastifyInstance, opts: { db: Db; services: Services; connections: Connections; runs?: RunningPlaylists; liveEdgeWaitMs?: number; liveEdgePollMs?: number }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const docs = opts.db.docs as unknown as DocumentScope<Doc>;
  const { strom } = opts.services;
  /** The store a group's replay reads: its set's connection, else the Default (ADR-0009). PRV's flow reads the same store as PGM's. */
  /** The group a screen shows now, from the replay's `onAir`. */
  const rolesOf = (screenId: string): Promise<Resolved> => resolveRoles(opts.db, screenId);
  const tamsOf = (groupId: string) => opts.connections.clientForGroup(baseGroupOf(groupId));
  const params = z.object({ groupId: z.string().min(1) });
  const playerQuery = z.object({ player: z.enum(['a']).default('a') });
  const error = z.object({ error: z.string() });
  // The API's one set of runs (server.ts passes it), shared with the library routes and with the routes that stop or start a replay.
  const runs = opts.runs ?? runnersOf(opts.services);
  const liveEdgeWaitMs = opts.liveEdgeWaitMs ?? LIVE_EDGE_WAIT_MS;
  const liveEdgePollMs = opts.liveEdgePollMs ?? LIVE_EDGE_POLL_MS;
  const keyOf = (groupId: string, player: string) => `${groupId}/${player}`;
  const notConfigured = 'Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to play playlists and clips.';

  const statusOf = (e: Run | undefined): Status => {
    if (!e) return { running: false };
    const s: RunnerStatus = e.runner.status();
    return { running: isActive(s.state), state: s.state, autoPlay: s.autoPlay, playlistId: e.playlistId, entryId: s.entryId, index: s.index, total: s.total, queued: s.queued, round: s.round, skipped: e.skipped, ...(s.error ? { error: s.error } : {}) };
  };

  /** The flow of the group's replay and the name of its clip player's group, or why there is none. */
  const clipPlayerOf = async (s: StromClient, roles: Resolved, player: string, needQueue: boolean): Promise<Found> => {
    const { groupId, side } = roles;
    const group = clipGroupOf(groupId, player as ClipPlayer);
    try {
      const flow = flowOf(await listFlows(s), groupId);
      if (!flow) return { status: 409, error: 'This group has no running replay. Start it first.' };
      // Strom says what it can do: switching a player's source in a cue, and queueing the next clip.
      const can = await readQueueFeatures(s);
      if (!can.sourceSwitch || (needQueue && !can.cueNext)) return { status: 409, error: `This Strom cannot ${needQueue ? 'queue clips' : 'switch a clip player\'s source'} yet: it does not report the ${can.sourceSwitch ? 'cue_next' : 'source_switch'} feature.` };
      const input = clipInputIn(flow, side, player as ClipPlayer);
      const there = input === null ? null : await s.request(`/api/replay/${flow.id}/${encodeURIComponent(group)}`);
      if (input === null || !there?.ok) return { status: 409, error: `This replay has no clip player ${player.toUpperCase()}. It was started before clip players existed: start it again.` };
      if (!hasSwitcher(flow)) return { status: 409, error: 'This replay was started before the one switcher: start it again.' };
      return { flow, flowId: flow.id, group, input, roles };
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

  const loadItems = (playlist: Doc, tams: TamsClient) => loadPlaylistItems(getDoc, playlist, tams);

  /**
   * Before anything is cued: every playable item's stream must exist and hold the clip's own range (`outT` without
   * `secondsAfter`). Returns the reason to refuse, or `null`. A stream that cannot be read (token, network, 5xx)
   * skips the check for its items: the route goes on as it did before the check.
   *
   * A clip made at the live edge can end a few seconds after what the store holds yet, because recording lags the
   * camera. When its in point is inside the stream and its out point is at most `liveEdgeWaitMs` past the end, the
   * extent is read again every `liveEdgePollMs` until the footage is there or `liveEdgeWaitMs` has passed. Any other
   * clip outside the range (in point before the start, out point further past the end, no stream) is refused at once.
   */
  const refusalFor = async (client: TamsClient, playable: { name: string; streamId: string; inT: string; outT: string }[]): Promise<string | null> => {
    type Extent = { start: bigint; end: bigint } | null | 'unknown';
    const readExtents = async (ids: string[]) =>
      new Map<string, Extent>(await Promise.all(ids.map(async (id) => [id, await streamExtentNs(client, id).catch(() => 'unknown' as const)] as const)));
    const ids = [...new Set(playable.map((p) => p.streamId))];
    const waitNs = BigInt(liveEdgeWaitMs) * 1_000_000n;
    /** `ok`, `wait` (out point just past the end) or `refuse`, for one item against the extents read. */
    const verdict = (p: (typeof playable)[number], ext: Extent | undefined): 'ok' | 'wait' | 'refuse' => {
      if (ext === 'unknown' || ext === undefined) return 'ok';
      if (ext === null || BigInt(p.inT) < ext.start) return 'refuse';
      const outT = BigInt(p.outT);
      if (outT <= ext.end) return 'ok';
      return outT - ext.end <= waitNs ? 'wait' : 'refuse';
    };
    const message = async (p: (typeof playable)[number], ext: Extent | undefined): Promise<string> => {
      const l = await streamLabel(client, p.streamId);
      const label = l ? `"${l}" (${p.streamId})` : p.streamId;
      if (ext === null) return `Clip "${p.name}" cannot play: its source ${label} no longer exists or has no footage.`;
      const { start, end } = ext as { start: bigint; end: bigint };
      const iso = (ns: bigint) => new Date(Number(ns / 1_000_000n)).toISOString();
      return `Clip "${p.name}" cannot play: its range is outside what source ${label} holds (${iso(start)} to ${iso(end)}).`;
    };
    /** The first item that is not fine against `extents` and, if `atOnly`, is refused outright. */
    const firstBad = (extents: Map<string, Extent>, only?: 'refuse') => {
      for (const p of playable) {
        const v = verdict(p, extents.get(p.streamId));
        if (v === 'refuse' || (v === 'wait' && !only)) return p;
      }
      return null;
    };

    let extents = await readExtents(ids);
    const hard = firstBad(extents, 'refuse');
    if (hard) return message(hard, extents.get(hard.streamId));
    if (!firstBad(extents)) return null;

    // Something is just past the end: wait for the store to catch up.
    const deadline = Date.now() + liveEdgeWaitMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, Math.min(liveEdgePollMs, Math.max(0, deadline - Date.now()))));
      const waiting = ids.filter((id) => playable.some((p) => p.streamId === id && verdict(p, extents.get(id)) === 'wait'));
      const fresh = await readExtents(waiting);
      extents = new Map([...extents, ...fresh]);
      const refused = firstBad(extents, 'refuse');
      if (refused) return message(refused, extents.get(refused.streamId));
      if (!firstBad(extents)) return null;
    }
    // Timed out: read once more so the message shows the range as it is now.
    const waiting = ids.filter((id) => playable.some((p) => p.streamId === id && verdict(p, extents.get(id)) === 'wait'));
    extents = new Map([...extents, ...(await readExtents(waiting))]);
    const bad = firstBad(extents);
    return bad ? message(bad, extents.get(bad.streamId)) : null;
  };

  /** A cut of group `side`'s player, in the replay's queue (with the Take), on the screen that group is on when it runs. */
  const cutQueued = <T,>(groupId: string, side: Side, run: (flow: StromFlow, roles: Resolved) => Promise<T>) => onSideQueued(opts.db, strom!, baseGroupOf(groupId), side, run);
  const sourceOf = (client: TamsClient, streamId: string) => client.sourceOf(streamId);
  const busy = (groupId: string, player: string) => runs.get(keyOf(groupId, player))?.runner.status().state as RunnerStatus['state'] | undefined;
  const isBusy = (groupId: string, player: string) => { const st = busy(groupId, player); return st !== undefined && isActive(st); };
  /** A new clip or playlist replaces what the player is playing: a playlist run on it is stopped first, then the new one goes in. */
  const release = async (groupId: string, player: string) => {
    const entry = runs.get(keyOf(groupId, player));
    if (entry && isBusy(groupId, player)) await entry.runner.stop();
  };

  // ---- a playlist ----

  r.get('/groups/:groupId/playback/playlist', {
    schema: { tags: ['playback'], params, querystring: playerQuery, response: { 200: statusSchema } },
  }, async (req) => {
    const entry = runs.get(keyOf((await rolesOf(req.params.groupId)).groupId, req.query.player));
    if (!entry) return statusOf(entry);
    const playhead: Playhead | null = await entry.runner.playhead();
    return { ...statusOf(entry), playhead };
  });

  r.put('/groups/:groupId/playback/playlist', {
    schema: {
      tags: ['playback'], params, querystring: playerQuery,
      body: z.object({
        playlistId: z.string().min(1),
        /** Put the player on this flow's program with a cut when the run has started. */
        program: z.boolean().default(false),
        /** Seconds added after the last entry's out point, so the player holds on its last frame a while longer. */
        secondsAfter,
        /** The entry to start with, from 0, in the playlist's stored entries. */
        startIndex: z.number().int().min(0).default(0),
      }),
      response: { 200: statusSchema, 400: error, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    const roles = await rolesOf(req.params.groupId);
    const groupId = roles.groupId;
    const tams = await tamsOf(groupId);
    if (!strom || !tams) return reply.code(503).send({ error: notConfigured });
    const { player } = req.query;
    const playlist = await getDoc(req.body.playlistId, 'playlist');
    if (!playlist) return reply.code(404).send({ error: 'No such playlist.' });
    // The start index is checked against the stored entries before anything else is asked of Strom or the library.
    const stored = (playlist['items'] as unknown[] | undefined) ?? [];
    const { startIndex } = req.body;
    if (stored.length > 0 && startIndex >= stored.length) return reply.code(400).send({ error: `startIndex ${startIndex} is outside the playlist, which has ${stored.length} ${stored.length === 1 ? 'entry' : 'entries'} (0 to ${stored.length - 1}).` });
    const found = await clipPlayerOf(strom, roles, player, true);
    if ('error' in found) return reply.code(found.status).send({ error: found.error });

    // The clips in order. One that was deleted since is left out, and the answer says so.
    // `first` is where the run starts among the playable ones: the first at or after `startIndex`.
    const { items, skipped, playable, startAt } = await loadItems(playlist, tams);
    const first = startAt(startIndex);
    if (items.length === 0) return reply.code(409).send({ error: 'The playlist has no clips to play.' });
    if (first >= items.length) return reply.code(409).send({ error: `No clip to play from entry ${startIndex} on: they are all gone.` });
    if (!items.some((it) => it.enabled)) return reply.code(409).send({ error: 'The playlist has no enabled clips to play.' });
    if (!items.some((it, at) => at >= first && it.enabled)) return reply.code(409).send({ error: `No enabled clip to play from entry ${startIndex} on.` });
    const refusal = await refusalFor(tams, playable);
    if (refusal) return reply.code(409).send({ error: refusal });

    await release(groupId, player);
    const runner = new PlaylistRunner(new StromReplayLink(strom, found.flowId, found.group), items, {
      endAction: (playlist['endAction'] as EndAction | undefined) ?? 'freeze',
      autoPlay: playlist['autoPlay'] === true,
      startIndex: first,
      // Seconds after: the last enabled entry's out is later, so the player holds on the clip's Out and goes on.
      secondsAfter: req.body.secondsAfter,
      debug: (m) => req.log.debug(m),
      warn: (m) => req.log.warn(m),
    });
    try {
      await runner.start();
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
    // Straight to this screen's bus of the switcher, as a cut.
    // The cameras stay live: the clips play on the clip player while the strip shows the game.
    if (req.body.program) await cutQueued(groupId, found.roles.side, (flow, roles) => cutToInput(strom, flow, roles, found.input, { follow: false })).catch((err: unknown) => req.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'playlist: could not cut the clip player to its screen'));
    const run: Run = {
      runner, playlistId: req.body.playlistId, skipped, clipIds: new Set(items.map((i) => i.clipId)),
      // A save of the playlist, or of a clip it uses, reaches the run here: read both again and let the runner rebuild its queue.
      refresh: async () => {
        const cur = await getDoc(req.body.playlistId, 'playlist');
        if (!cur) return;
        const l = await loadItems(cur, tams);
        run.skipped = l.skipped;
        run.clipIds = new Set(l.items.map((i) => i.clipId));
        await runner.update(l.items, { endAction: (cur['endAction'] as EndAction | undefined) ?? 'freeze' });
      },
    };
    runs.set(keyOf(groupId, player), run);
    return statusOf(run);
  });

  r.delete('/groups/:groupId/playback/playlist', {
    schema: { tags: ['playback'], params, querystring: playerQuery, response: { 200: statusSchema } },
  }, async (req) => {
    const entry = runs.get(keyOf((await rolesOf(req.params.groupId)).groupId, req.query.player));
    await entry?.runner.stop();
    return statusOf(entry);
  });

  // ---- next, pause, resume ----

  const transport = (path: 'next' | 'pause' | 'resume', act: (runner: PlaylistRunner) => Promise<void>) => {
    r.post(`/groups/:groupId/playback/playlist/${path}`, {
      schema: { tags: ['playback'], params, querystring: playerQuery, response: { 200: statusSchema, 409: error, 502: error } },
    }, async (req, reply) => {
      const entry = runs.get(keyOf((await rolesOf(req.params.groupId)).groupId, req.query.player));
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


  // ---- one clip ----

  const clipReply = z.object({ player: z.enum(['a']), clipId: z.string(), streamId: z.string(), playing: z.boolean(), /** Set when the clip is cued but the cut to the screen failed: the cue stands, the operator can cut by hand. */ warning: z.string().optional() });

  const clipBody = z.object({
        clipId: z.string().min(1),
        /** Another camera of the group at the clip's range ("check another angle"). The clip's own camera when left out. */
        streamId: z.string().min(1).optional(),
        /** The speed to play at, a fraction of real time. Left out: the clip's saved speed (ADR-0015). Sent: it wins (the fader's). */
        speed: z.number().gt(0).lte(1).optional(),
        /** Play at that speed at once. Otherwise it waits on its first frame. */
        play: z.boolean().default(false),
        /** Put the clip player on this flow's program with a cut once the clip is cued. */
        program: z.boolean().default(false),
        /** Seconds added after the clip's out point. */
        secondsAfter,
        /** What the clip does at its end: hold its last frame, go back to live, or play again from its In. */
        endAction: z.enum(['freeze', 'live', 'loop']).default('freeze'),
        /** The player already holds this clip: change the angle where it is, at the same instant and still playing or paused as it was. */
        keepPosition: z.boolean().default(false),
      });
  type ClipBody = z.infer<typeof clipBody>;

  /**
   * Put a clip on a clip player: the body of `PUT /groups/:groupId/playback/clip`, which the live socket's `cue` with a `clipId` (ADR-0025) calls as
   * well, so both give the same result and the same errors. `screenId` is a screen id (`<id>` PGM, `<id>-prv` PRV).
   */
  const cueClip = async (screenId: string, player: 'a', body: ClipBody, log: Pick<FastifyBaseLogger, 'warn'>): Promise<Outcome<z.infer<typeof clipReply>, 404 | 409 | 502 | 503>> => {
    const roles = await rolesOf(screenId);
    const groupId = roles.groupId;
    const tams = await tamsOf(groupId);
    if (!strom || !tams) return fail(503, notConfigured);
    const clip = await getDoc(body.clipId, 'clip');
    if (!clip) return fail(404, 'No such clip.');
    const found = await clipPlayerOf(strom, roles, player, false);
    if ('error' in found) return fail(found.status, found.error);

    const streamId = body.streamId ?? String(clip['streamId']);
    const refusal = await refusalFor(tams, [{ name: String(clip['name']), streamId, inT: String(clip['inT']), outT: String(clip['outT']) }]);
    if (refusal) return fail(409, refusal);
    const clipSpeed = clip['speed'];
    const speed = body.speed ?? (typeof clipSpeed === 'number' && clipSpeed > 0 && clipSpeed <= 1 ? clipSpeed : 1);
    const link = new StromReplayLink(strom, found.flowId, found.group);
    // Read before the playlist run is released: `stop` drops the cue, and the player would then no longer be seen to hold the clip.
    const before = body.keepPosition ? await link.state().catch(() => null) : null;
    // The player holds this clip when its reference says so, or its cue is this clip's range: a command of the page's own (Play after the
    // clip ended) carries a reference of its own, and Strom then reports that one. A playlist entry holds it by its range.
    const holdsClip = before !== null && (before.currentRef === `clip-${body.clipId}` || (before.cueIn !== null && before.cueIn === String(clip['inT'])));
    if (before && holdsClip) {
      // Another angle of what the player holds, while a playlist runs on it (cued, playing or paused): the run ends, and the player stays
      // as it is, so the angle changes in place below. The playlist is released, not stopped: its cue and cursor stay.
      const run = runs.get(keyOf(groupId, player));
      if (run && isBusy(groupId, player)) await run.runner.release();
    } else {
      await release(groupId, player);
    }
    let play = body.play;
    let sameClip = false;
    let warning: string | undefined;
    let clipReady = true;
    try {
      // Another angle of the clip it holds: Strom switches the player's source where it stands, with no new cue, seek or play,
      // so the picture is not flushed and the clip does not move.
      if (before && holdsClip) {
        sameClip = true;
        // While the clip player is on program its source takes a moment to change and holds its last picture meanwhile. The cameras follow
        // the clip's playhead, in step with it, so the new angle's camera is already showing the same frame: cut to it for that moment
        // (a plain cut, the cameras keep following) and back to the clip player once the new source is in.
        const cam = cameraInputOf(found.flow, found.roles.side, streamId);
        // Each step that changes a bus runs in the replay's queue and reads the roles there, so a Take in between cannot misdirect it.
        const bridge = cam !== null && (await cutQueued(groupId, found.roles.side, async (flow, roles) => {
          if ((await programInput(strom, flow, roles).catch(() => null)) !== found.input) return false;
          await setProgramInput(strom, flow, roles, cam);
          return true;
        }).catch(() => false));
        try {
          await link.switchSource(sourceOf(tams, streamId));
          if (bridge) await link.settle();
        } finally {
          if (bridge) await cutQueued(groupId, found.roles.side, (flow, roles) => setProgramInput(strom, flow, roles, found.input)).catch((err: unknown) => log.warn({ err: err instanceof Error ? err.message : String(err) }, 'clip: could not put the clip player back on its screen after the angle change'));
        }
        play = (before.speed ?? 0) > 0;
      } else {
        const cued = { source: sourceOf(tams, streamId), in: String(clip['inT']), out: later(String(clip['outT']), body.secondsAfter), speed, end_action: body.endAction, client_ref: `clip-${body.clipId}` };
        await link.cue(cued);
        // The player shows its old picture until it has the clip's first frame: cut to it and play only then, so the clip starts on that frame.
        clipReady = await link.awaitCue(cued);
        // The clip's own channels (ADR-0022), filtered to what the camera has as an entry's are; a clip with no list sends its on/off alone (ADR-0018).
        // Best effort: a Strom without the command still plays the clip.
        let clipChannels = Array.isArray(clip['audioChannels']) ? (clip['audioChannels'] as number[]) : undefined;
        if (clipChannels && clipChannels.length > 0) {
          const has = await streamChannels(tams, streamId).catch(() => null);
          if (has && has.length > 0) clipChannels = clipChannels.filter((c) => has.some((x) => x.index === c));
        }
        await (clipChannels ? link.setAudio(clipChannels.length > 0, clipChannels) : link.setAudio(clip['audio'] !== false)).catch((err: unknown) => log.warn({ err: err instanceof Error ? err.message : String(err) }, 'clip: could not switch the clip player\'s audio'));
      }
      // The cameras follow the clip's cursor from its first frame on, so they are already at the clip's moment when it rolls.
      // A cued clip is not shown yet: the strip stays live until it plays or is paused (Strom's `live_while_held`).
      // The clip is cued by now: a failed cut must not turn that into a 502 (and the clip would sit cued with the operator told it failed).
      if (body.program && !clipReady) {
        // Its first frame did not come in time (Strom gives up a source switch at 10 s): a cut now would show the old picture. The program input stays.
        warning = 'The clip is cued, but it could not be cut to the screen: the player did not show the clip\'s first frame in time';
        log.warn('clip: the clip player did not show the first frame of the cue in time, not cut to its screen');
      } else if (body.program) {
        await cutQueued(groupId, found.roles.side, (flow, roles) => cutToInput(strom, flow, roles, found.input, { liveWhileHeld: true })).catch((err: unknown) => {
          warning = `The clip is cued, but it could not be cut to the screen: ${err instanceof Error ? err.message : String(err)}`;
          log.warn({ err: err instanceof Error ? err.message : String(err) }, 'clip: could not cut the clip player to its screen after the cue');
        });
      }
      // A switched angle keeps playing by itself; a new cue starts here.
      if (play && !sameClip) await link.play(speed);
    } catch (err) {
      return fail(502, err instanceof Error ? err.message : String(err));
    }
    return { ok: true, value: { player, clipId: body.clipId, streamId, playing: play, ...(warning ? { warning } : {}) } };
  };

  /** Put a clip on a clip player, from its own camera or another one at the same range, held on its first frame or playing. */
  r.put('/groups/:groupId/playback/clip', {
    schema: {
      tags: ['playback'], params, querystring: z.object({ player: z.enum(['a']).default('a') }),
      body: clipBody,
      response: { 200: clipReply, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    const out = await cueClip(req.params.groupId, req.query.player, req.body, req.log);
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    return out.value;
  });

  setClipCue(opts.services, async (screenId, body, log) => {
    const parsed = clipBody.safeParse(body);
    return parsed.success ? cueClip(screenId, 'a', parsed.data, log) : fail(400, parsed.error.issues.map((i) => `${i.path.join('.') || 'cue'}: ${i.message}`).join('; '));
  });

  r.delete('/groups/:groupId/playback/clip', {
    schema: {
      tags: ['playback'], params, querystring: z.object({ player: z.enum(['a']).default('a') }),
      response: { 200: z.object({ cleared: z.boolean() }), 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    const roles = await rolesOf(req.params.groupId);
    const groupId = roles.groupId;
    const tams = await tamsOf(groupId);
    if (!strom || !tams) return reply.code(503).send({ error: notConfigured });
    const { player } = req.query;
    if (isBusy(groupId, player)) return reply.code(409).send({ error: `Clip player ${player.toUpperCase()} is playing a playlist. Stop that instead.` });
    const found = await clipPlayerOf(strom, roles, player, false);
    if ('error' in found) return reply.code(found.status).send({ error: found.error });
    try {
      await new StromReplayLink(strom, found.flowId, found.group).stop();
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
    return { cleared: true };
  });
}
