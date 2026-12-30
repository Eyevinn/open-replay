import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { DocumentScope } from 'nano';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import type { ReplaySetDoc } from '../db/replay-set-types.js';
import { baseGroupOf, buildReplayFlow, CLIP_PLAYERS, clipBlockOf, endpointOf, groupIdOfSide, isCameraBlock, isPrvGroup, prvGroupOf, replayGroupOf, SIDES, sideOfCameraBlock, STRIP_ENC, STRIP_WHEP, type ClipPlayer, type Screen, type Side, trackEncoderOf } from '../lib/replay-flow.js';
import { setSpeedsOf } from '../lib/set-speeds.js';
import { runnersOf } from '../lib/runner-registry.js';
import { goLiveWhenReady } from '../lib/replay-live.js';
import { readOnAir, resolveScreen, screenIdOfSide, writeOnAir, type Resolved } from '../lib/roles.js';
import { fail, type Outcome } from '../lib/outcome.js';
import { requireKeyer, type LayerAddresses } from '../lib/graphics-keyer.js';
import { transportBody, transportCommand } from '../lib/live-command.js';
import { limits, busProperty, localInput, onAirOfProgram, readSwitcher, setSwitcher, SW, switcherInput } from '../lib/switcher.js';
import { cancelStarts, registerStart, serialised, settleSwitcher, START_TIMING, throwIfStopped, waitPlaying, withTimeout, type Timing } from '../lib/take.js';
import { requireSwitcherDefinition, switcherHasAudioTracks, type StromClient } from '../lib/strom.js';
import { readAudioTracksFeature } from '../lib/replay-link.js';
import { highestChannelCount } from '../lib/streams.js';
import type { TamsClient } from '../lib/tams.js';
import type { Services } from '../services.js';

/** Where Strom is reachable through this API, for the operator screen's WebSocket and WHEP video. */
export const STROM_PROXY_PREFIX = '/api/v1/strom';

interface StromBlock {
  id: string;
  block_definition_id?: string;
  name?: string;
  properties?: Record<string, unknown>;
}
export interface StromFlow {
  id: string;
  gst_state?: string;
  blocks?: StromBlock[];
}

const mixerSchema = z.object({
  /** Index of the screen's input in its group, from 0: the cameras, then the clip player. PGM's is the switcher's program, PRV's its preview. Null when it is not in the group the screen shows. */
  program: z.number().int().nullable(),
});

const stripSchema = z.object({
  path: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  tiles: z.array(z.object({ index: z.number().int(), x: z.number().int(), y: z.number().int(), width: z.number().int(), height: z.number().int() })),
});

const playbackSchema = z.discriminatedUnion('running', [
  z.object({ running: z.literal(false) }),
  z.object({
    running: z.literal(true),
    flowId: z.string(),
    state: z.string(),
    /** The replay group of the flow's media players, which the controller WebSocket is addressed by. */
    group: z.string(),
    /** Base path of Strom as this API serves it. */
    stromPath: z.string(),
    /** The screen's picture as WHEP video: PGM's is the switcher's program output (the same picture as the SRT output), PRV's its preview output. They do not change on a Take. */
    programPath: z.string(),
    /** How many audio tracks that video carries apart (#272), track k as its k-th audio track. 0: one stereo mix (no track mode, or a replay started before). */
    audioTracks: z.number().int(),
    /** The ONE strip of the flow, as one WHEP video: the cameras of the group the Studio views side by side, 1 or 2 rows (which group is moved with `PUT /replay-sets/:id/strip`). The same path for both screens. `tiles` are the rectangles of the cameras in it, in pixels of the strip, to turn a click into a camera. Null when the flow has none (it is of an older layout). */
    strip: stripSchema.nullable(),
    /** The group on air (ADR-0019): PGM is this one, PRV the other. */
    onAir: z.enum(['a', 'b']),
    /** The group this screen shows now (`strip`, `mixer`, `group` and the clip player are that group's). */
    side: z.enum(['a', 'b']),
    /** The sources in strip input order: the cameras. */
    sources: z.array(z.object({ index: z.number().int(), label: z.string() })),
    /** The cameras of the replay in mixer input order: the TAMS flow each plays and its camera key (null when the replay was not started from a set). */
    cameras: z.array(z.object({ index: z.number().int(), label: z.string(), flowId: z.string().nullable(), key: z.string().nullable() })),
    mixer: mixerSchema,
    /** The clip player this flow has, and the input it is on, so a program index past the cameras can be named. */
    clipPlayers: z.array(z.object({ player: z.enum(['a']), index: z.number().int(), label: z.string() })),
    /** How far behind the live edge `live` parks the cursor, in ms. The studio uses the same value for its own live commands. */
    /** Null when none is set: Strom's own margin applies and a caller sends `live` without one. */
    liveMarginMs: z.number().int().nullable(),
    /** The SRT address the program goes to. */
    srtUri: z.string().nullable(),
    /** True for a replay started before it had source and program video, or before a replay was one flow with two groups (ADR-0019): it has to be started again. */
    outdated: z.boolean(),
  }),
]);
type Playback = z.infer<typeof playbackSchema>;

export async function listFlows(strom: StromClient): Promise<StromFlow[]> {
  const r = await strom.request('/api/flows', { timeoutMs: limits.requestMs });
  const flows = r.body['flows'] as StromFlow[] | undefined;
  if (!r.ok || !flows) throw new Error(`Strom answered ${r.status}`);
  return flows;
}

/** A player's replay group is `group` in Strom 0.8, `replay_group` in older versions. */
export const flowOf = (flows: StromFlow[], groupId: string) =>
  flows.find((f) => f.blocks?.some((b) => b.properties?.['group'] === replayGroupOf(groupId) || b.properties?.['replay_group'] === replayGroupOf(groupId)));

const swPath = (flow: StromFlow) => `/api/flows/${flow.id}/blocks/${SW}`;

/** The camera players of one group of a flow. A flow of an older layout (no letter in its camera ids) has one group: all its cameras count. */
export const camerasOf = (flow: StromFlow, side: Side): StromBlock[] =>
  (flow.blocks ?? []).filter((b) => b.block_definition_id === 'builtin.media_player' && isCameraBlock(b.id) && (sideOfCameraBlock(b.id) ?? side) === side);

/** How many cameras each group has: N in the switcher's input order (`switcher.ts`). */
export const cameraCount = (flow: StromFlow) => camerasOf(flow, 'a').length;

/** A replay of the current layout: ONE switcher `sw` with two buses, two strip sets and 2N+2 inputs (and a strip encoder and WHEP). One started before (two flows, four switchers, or the first one-flow layout with `ssa`) has to be started again. */
export const hasSwitcher = (flow: StromFlow) => {
  const blocks = flow.blocks ?? [];
  const sw = blocks.find((b) => b.id === SW && b.block_definition_id === 'builtin.strip_switcher');
  // The inputs a replay of this layout needs: N cameras per group, twice, and a clip player each. An earlier one-flow layout had fewer and fails every strip move.
  const inputsNeeded = 2 * cameraCount(flow) + 2;
  return !!sw && String(sw.properties?.['buses']) === '2' && String(sw.properties?.['strip_sets']) === '2' && String(sw.properties?.['num_inputs']) === String(inputsNeeded) && [STRIP_ENC, STRIP_WHEP].every((id) => blocks.some((b) => b.id === id)) && !blocks.some((b) => b.id === 'ssa' || b.id === 'busP');
};

/** The screen's group and which screen it is: what a cut needs. */
export type Target = Pick<Resolved, 'side' | 'screen'>;

/** The group-local inputs of one group: its cameras, then its clip player. */
export const inputCount = (flow: StromFlow, side: Side) => camerasOf(flow, side).length + (flow.blocks ?? []).filter((b) => b.id === clipBlockOf(side)).length;
/** The group-local input the group's clip player is on in this flow, or null when the flow has none (started before clip players existed). */
export const clipInputIn = (flow: StromFlow, side: Side, _p: ClipPlayer): number | null =>
  (flow.blocks ?? []).some((b) => b.id === clipBlockOf(side)) ? camerasOf(flow, side).length : null;

/** Which group-local input a screen has on its bus now: `program` for PGM, `preview` for PRV, mapped back by the group's offset. Null when Strom would not say or it is not in the screen's group. */
export async function programInput(strom: StromClient, flow: StromFlow, target: Target): Promise<number | null> {
  const state = await readSwitcher(strom, flow.id);
  const input = state?.[busProperty(target.screen)] ?? null;
  return input === null ? null : localInput(target.side, input, cameraCount(flow));
}

async function mixerState(strom: StromClient, flow: StromFlow, target: Target): Promise<z.infer<typeof mixerSchema>> {
  return { program: await programInput(strom, flow, target) };
}

/** The group-local input of the camera that plays this TAMS flow, or null when the flow has none of it. */
export function cameraInputOf(flow: StromFlow, side: Side, streamId: string): number | null {
  const at = camerasOf(flow, side).findIndex((b) => flowIdOf(b) === streamId);
  return at >= 0 ? at : null;
}

/** Put a group-local input on the screen's bus with a plain cut (`program` for PGM, `preview` for PRV), leaving the cameras' follow state as it is (`cutToInput` also changes that). */
export async function setProgramInput(strom: StromClient, flow: StromFlow, target: Target, local: number): Promise<void> {
  const input = switcherInput(target.side, local, cameraCount(flow));
  if (input === null) throw new Error(`There is no input ${local + 1} in this group.`);
  await setSwitcher(strom, flow.id, { [busProperty(target.screen)]: input });
}

/** The replay group of one group's cameras, and of its clip player, read from the flow's blocks. */
export const camerasGroupOf = (flow: StromFlow, side: Side) => camerasOf(flow, side)[0]?.properties?.['group'];
export const clipGroupIn = (flow: StromFlow, side: Side) => (flow.blocks ?? []).find((b) => b.id === clipBlockOf(side))?.properties?.['group'];

/**
 * Make the strip show what the program shows. While the clip player is on program the cameras follow its playhead (Strom's `follow`),
 * so the strip's angles are the clip's moment from every camera, in step with it; on a camera they do not follow, and the cameras'
 * own controls drive them. A flow that does not follow, or is not following, answers 409: that is the state we wanted.
 *
 * `liveWhileHeld` (a single clip) shows the live picture while the clip is only cued, and the clip's moment once it plays or is paused
 * mid-clip.
 *
 * `follow: false` is for a playlist run: the operator watches the live game while the clips play, so the cameras let go of any
 * clip and go to live instead of following.
 */
async function followProgram(strom: StromClient, flow: StromFlow, side: Side, input: number, follow: boolean, liveWhileHeld: boolean): Promise<void> {
  const cameras = camerasGroupOf(flow, side);
  const clip = clipGroupIn(flow, side);
  if (typeof cameras !== 'string' || typeof clip !== 'string') return;
  const onClip = clipInputIn(flow, side, 'a') === input;
  const command = async (json: Record<string, unknown>) => {
    const r = await strom.request(`/api/replay/${flow.id}/${encodeURIComponent(cameras)}/command`, { method: 'POST', json, timeoutMs: limits.requestMs });
    if (!r.ok && r.status !== 409) throw new Error(`Strom would not ${String(json['cmd'])} the strip: ${JSON.stringify(r.body).slice(0, 160)}`);
  };
  if (onClip && follow) return command({ cmd: 'follow', group: clip, ...(liveWhileHeld ? { live_while_held: true } : {}) });
  await command({ cmd: 'unfollow' });
  if (onClip) await command({ cmd: 'live' });
}

/**
 * Send a group's cameras back to the live edge when the clip player they follow is about to be cleared from its screen (ADR-0021): they let go of the
 * clip's cursor first, else they stay paused where the clip left them. A screen already on a camera is left alone: the operator may be scrubbing it.
 */
export async function releaseCameras(strom: StromClient, flow: StromFlow, target: Target): Promise<void> {
  const clip = clipInputIn(flow, target.side, 'a');
  const on = await programInput(strom, flow, target);
  if (clip === null || (on !== null && on !== clip)) return;
  await followProgram(strom, flow, target.side, clip, false, false);
}

/**
 * Cut a group-local input straight to the screen's bus, and let the strip follow the clip player when that is what goes on air (`follow`, on by default).
 * An input already there is left as it is (and its follow state is still made right).
 */
export async function cutToInput(strom: StromClient, flow: StromFlow, target: Target, local: number, opts: { follow?: boolean; liveWhileHeld?: boolean } = {}): Promise<void> {
  if ((await programInput(strom, flow, target)) !== local) await setProgramInput(strom, flow, target, local);
  await followProgram(strom, flow, target.side, local, opts.follow ?? true, opts.liveWhileHeld ?? false);
}

/**
 * The group on air, as Strom has it: the group that owns the input now on the switcher's `program` (a clip player counts as its group's). A Take
 * that timed out on our side may still have landed, so the stored value can be behind; where Strom does not say, the stored one stands. When they
 * differ the stored one is written back (`heal`: `now` waits for it, for a caller inside the queue; `later` does it in the queue in the background,
 * after reading again, for a status).
 */
export async function currentOnAir(db: Db | undefined, strom: StromClient, flow: StromFlow, base: string, heal: 'now' | 'later', log: (msg: string) => void = () => undefined): Promise<Side> {
  const derive = async (stored: Side): Promise<Side> => {
    if (!hasSwitcher(flow)) return stored;
    const state = await readSwitcher(strom, flow.id);
    return onAirOfProgram(state?.program ?? null, cameraCount(flow), stored);
  };
  const stored = await readOnAir(db, base);
  const onAir = await derive(stored);
  if (db && onAir !== stored) {
    const write = (side: Side) => writeOnAir(db, base, side).catch((err: unknown) => log(`could not write onAir back: ${err instanceof Error ? err.message : String(err)}`));
    if (heal === 'now') await write(onAir);
    else void serialised(base, async () => write(await derive(await readOnAir(db, base)))).catch(() => undefined);
  }
  return onAir;
}

/** The screen's group and roles read now, in the queue, from the group on air as Strom has it. */
export async function rolesNow(db: Db | undefined, strom: StromClient, flow: StromFlow, screenId: string): Promise<Resolved> {
  return resolveScreen(screenId, await currentOnAir(db, strom, flow, baseGroupOf(screenId), 'now'));
}

/**
 * Run `work` in the replay's queue (the one a Take and a strip move use), with the replay's flow and the screen the group `side` is on AT THAT
 * MOMENT: the roles are read inside the queue, right before the change, so a Take in between cannot send it to the wrong bus. `work` must not
 * itself call a queued function (the queue is not re-entrant).
 */
export function onSideQueued<T>(db: Db | undefined, strom: StromClient, base: string, side: Side, work: (flow: StromFlow, roles: Resolved) => Promise<T>): Promise<T> {
  return serialised(base, async () => {
    const flow = flowOf(await listFlows(strom), base);
    if (!flow) throw new Error('This group has no replay running.');
    const onAir = await currentOnAir(db, strom, flow, base, 'now');
    return work(flow, resolveScreen(screenIdOfSide(base, side, onAir), onAir));
  });
}

/** The TAMS flow id in a source address, or null. */
export const flowIdInSource = (source: unknown) => /\/flows\/([^/?#]+)/.exec(String(source ?? ''))?.[1] ?? null;
const flowIdOf = (b: StromBlock) => flowIdInSource(b.properties?.['source']);

/** The camera key of each running flow id, from what the set's last start stored; empty when the replay did not start from a set or has been replaced. */
async function runningKeys(db: Db | undefined, groupId: string, flow: StromFlow | undefined): Promise<Map<string, string>> {
  if (!db || !flow) return new Map();
  try {
    // Both groups play the same cameras: the set's last start stored them under the replay's id.
    const doc = (await (db.docs as unknown as DocumentScope<ReplaySetDoc>).get(baseGroupOf(groupId)));
    return doc.type === 'replay-set' && doc.running && doc.running.flowId === flow.id ? new Map(doc.running.cameras.map((c) => [c.flowId, c.key])) : new Map();
  } catch {
    // Camera keys are a convenience: a status never fails because they could not be read.
    return new Map();
  }
}

/** The flow's one strip: its WHEP video and where each camera's tile is in it, or null when the flow has none or Strom would not say. */
async function stripOf(strom: StromClient, flow: StromFlow, base: string): Promise<z.infer<typeof stripSchema> | null> {
  if (!(flow.blocks ?? []).some((b) => b.id === STRIP_WHEP)) return null;
  const r = await strom.request(`${swPath(flow)}/strip-layout`, { timeoutMs: limits.requestMs }).catch(() => null);
  if (!r?.ok) return null;
  const b = r.body as { width?: number; height?: number; tiles?: { input: number; x: number; y: number; width: number; height: number }[] };
  if (typeof b.width !== 'number' || typeof b.height !== 'number' || !Array.isArray(b.tiles)) return null;
  return { path: `${STROM_PROXY_PREFIX}/whep/${endpointOf(base, 'strip')}`, width: b.width, height: b.height, tiles: b.tiles.map((t) => ({ index: t.input, x: t.x, y: t.y, width: t.width, height: t.height })) };
}

/**
 * The status of one screen of a replay (ADR-0019). The flow is one, with two groups; `roles` says which group the screen shows now, and the
 * group, strip, mixer and clip player in the answer are that group's. The program and preview videos are the buses', so they are the same
 * whichever group is on air.
 */
/** The live margin a flow was built with, from its clip players' `live_margin_ms`. */
const marginOfFlow = (blocks: NonNullable<StromFlow['blocks']>): number | undefined => {
  const v = blocks.find((b) => b.id === clipBlockOf('a'))?.properties?.['live_margin_ms'];
  return typeof v === 'number' ? v : undefined;
};

async function describe(strom: StromClient, flow: StromFlow | undefined, roles: Resolved, liveMarginMs: number | undefined, keys: Map<string, string> = new Map()): Promise<Playback> {
  if (!flow) return { running: false };
  const { base, side, screen } = roles;
  const blocks = flow.blocks ?? [];
  const current = hasSwitcher(flow);
  const players = camerasOf(flow, side);
  // A flow of an older layout has no `sw`: nothing is read from its switchers, the status says it is outdated.
  const mixer = current ? await mixerState(strom, flow, roles) : { program: null };
  const clipPlayers = CLIP_PLAYERS.filter(() => blocks.some((b) => b.id === clipBlockOf(side))).map((p) => ({ player: p, index: players.length, label: 'Clip' }));
  const strip = current ? await stripOf(strom, flow, base) : null;
  const sources = players.map((b, i) => ({ index: i, label: b.name ?? `Source ${i + 1}` }));
  const hasProgram = blocks.some((b) => b.id === 'whep_pgm');
  let audioTracks = 0;
  while (blocks.some((b) => b.id === trackEncoderOf(screen, audioTracks))) audioTracks++;
  const srt = blocks.find((b) => b.block_definition_id === 'builtin.mpegtssrt_output')?.properties?.['srt_uri'];
  return {
    running: true,
    flowId: flow.id,
    state: flow.gst_state ?? 'unknown',
    group: replayGroupOf(roles.groupId),
    stromPath: STROM_PROXY_PREFIX,
    programPath: `${STROM_PROXY_PREFIX}/whep/${endpointOf(base, screen)}`,
    audioTracks,
    strip,
    onAir: roles.onAir,
    side,
    sources,
    cameras: players.map((b, i) => ({ index: i, label: b.name ?? `Source ${i + 1}`, flowId: flowIdOf(b), key: keys.get(flowIdOf(b) ?? '') ?? null })),
    mixer,
    clipPlayers,
    // The margin this replay runs with: the clip players carry it as a block property (the backend default is only the fallback for a flow without it).
    liveMarginMs: marginOfFlow(blocks) ?? liveMarginMs ?? null,
    srtUri: typeof srt === 'string' ? srt : null,
    // A flow from before the strip switcher, or from before a replay was one flow with two groups (ADR-0019), has to be started again.
    outdated: players.length > 0 && (!current || strip === null || !hasProgram),
  };
}

export const stromFailed = (err: unknown) => `Strom could not be reached: ${err instanceof Error ? err.message : String(err)}`;

export async function removeFlow(strom: StromClient, id: string) {
  await strom.request(`/api/flows/${id}/stop`, { method: 'POST', timeoutMs: limits.requestMs });
  await strom.request(`/api/flows/${id}`, { method: 'DELETE', timeoutMs: limits.requestMs });
}

/**
 * Stop the replay of a group: cancel a start that is pending, remove its flow (and the second flow of a replay started before ADR-0019, when it has one),
 * settle the GPU meter and end the playlist runners. Does nothing harmful when nothing runs. Throws when Strom cannot be reached or refuses; the callers
 * answer it (`DELETE /groups/:groupId/playback` and `DELETE /replay-sets/:id`).
 */
export async function stopReplay(services: Services, strom: StromClient, groupId: string): Promise<void> {
  const base = baseGroupOf(groupId);
  // Not in the replay's queue: a start may hold it for minutes. A start that is running is cancelled (it takes down a flow it creates after
  // this) and the flows that are there now are removed here, stop first and then delete. The playlist runs on the replay's players end with it.
  cancelStarts(base);
  const meter = services.gpuMeter;
  const stoppedAt = meter?.now();
  await withTimeout((async () => {
    const flows = await listFlows(strom);
    const ids = new Set([base, prvGroupOf(base)].flatMap((id) => { const f = flowOf(flows, id); return f ? [f.id] : []; }));
    for (const id of ids) await removeFlow(strom, id);
    setSpeedsOf(services).reset(base);
    // The final partial hour is settled at the moment of the stop. Not awaited: the meter's queue keeps the order and never throws, and a slow store must not slow or fail a stop.
    void meter?.stopped(base, stoppedAt);
    await runnersOf(services).clearReplay(base);
  })(), limits.workMs, 'Stopping the replay');
}

/**
 * Cut a source of a screen's group to that screen's bus: the body of `PUT /groups/:groupId/playback/program`, which the live socket (ADR-0025) calls
 * as well. Runs in the replay's queue with the Take and the strip move, and reads the roles there, right before the cut.
 */
export async function cutProgram(deps: { services: Services; db?: Db }, groupId: string, source: number): Promise<Outcome<z.infer<typeof mixerSchema>, 404 | 409 | 502 | 503>> {
  const { strom } = deps.services;
  if (!strom) return fail(503, 'Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to run replays.');
  try {
    return await serialised<Outcome<z.infer<typeof mixerSchema>, 404 | 409 | 502 | 503>>(baseGroupOf(groupId), async () => {
      const flow = flowOf(await listFlows(strom), groupId);
      if (!flow) return fail(404, 'This group has no replay running.');
      if (!hasSwitcher(flow)) return fail(409, 'This replay was started before the one switcher: start it again.');
      const roles = await rolesNow(deps.db, strom, flow, groupId);
      if (source >= inputCount(flow, roles.side)) return fail(409, `There is no source ${source + 1}.`);
      await cutToInput(strom, flow, roles, source);
      return { ok: true, value: await mixerState(strom, flow, roles) };
    });
  } catch (err) {
    return fail(502, stromFailed(err));
  }
}

/** Run the replay of a group on Strom: one flow with two groups and ONE switcher with a program and a preview bus and one strip; the program goes out over SRT. */
export async function playbackRoutes(app: FastifyInstance, opts: { services: Services; db?: Db }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const params = z.object({ groupId: z.string().min(1) });
  const error = z.object({ error: z.string() });
  const { strom, liveMarginMs } = opts.services;
  const notReady = 'Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to run replays.';
  const failed = stromFailed;

  r.get('/groups/:groupId/playback', {
    schema: { tags: ['playback'], params, response: { 200: playbackSchema, 502: error, 503: error } },
  }, async (req, reply) => {
    if (!strom) return reply.code(503).send({ error: notReady });
    try {
      const flow = flowOf(await listFlows(strom), req.params.groupId);
      // The group on air is what Strom's switcher says; the stored value is written back when it was behind (a Take that timed out but landed).
      const roles = flow ? resolveScreen(req.params.groupId, await currentOnAir(opts.db, strom, flow, baseGroupOf(req.params.groupId), 'later', (m) => req.log.warn(m))) : resolveScreen(req.params.groupId, 'a');
      return await describe(strom, flow, roles, liveMarginMs, await runningKeys(opts.db, req.params.groupId, flow));
    } catch (err) {
      return reply.code(502).send({ error: failed(err) });
    }
  });

  r.get('/playback/running', {
    schema: {
      tags: ['playback'],
      description: 'The groups that have a replay on Strom now, in one call: the replay ids of every replay flow. Lets a list of replays show which run without asking each one.',
      response: { 200: z.object({ groups: z.array(z.string()) }), 502: error, 503: error },
    },
  }, async (_req, reply) => {
    if (!strom) return reply.code(503).send({ error: notReady });
    try {
      const prefix = replayGroupOf('');
      const groups = new Set<string>();
      for (const f of await listFlows(strom)) {
        for (const b of f.blocks ?? []) {
          const g = b.properties?.['group'] ?? b.properties?.['replay_group'];
          if (isCameraBlock(b.id) && typeof g === 'string' && g.startsWith(prefix) && !isPrvGroup(g)) groups.add(g.slice(prefix.length));
        }
      }
      return { groups: [...groups] };
    } catch (err) {
      return reply.code(502).send({ error: failed(err) });
    }
  });

  r.delete('/groups/:groupId/playback', {
    schema: { tags: ['playback'], description: 'Stop the replay of a group and remove its flow (and the second flow of a replay started before ADR-0019, when it has one).', params, response: { 200: playbackSchema, 502: error, 503: error } },
  }, async (req, reply) => {
    if (!strom) return reply.code(503).send({ error: notReady });
    try {
      await stopReplay(opts.services, strom, req.params.groupId);
      return { running: false as const };
    } catch (err) {
      return reply.code(502).send({ error: failed(err) });
    }
  });

  r.put('/groups/:groupId/playback/program', {
    schema: {
      tags: ['playback'],
      description: "Cut a source of a screen's group straight to that screen's bus of the one switcher: PGM's `program`, PRV's `preview`. `<id>` addresses the PGM screen and `<id>-prv` the PRV screen; each is mapped to the group that holds the role now (ADR-0019), and the group-local source to the switcher's input by the group's offset (`switcher.ts`).",
      params, body: z.object({ source: z.number().int().min(0) }),
      response: { 200: mixerSchema, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    const out = await cutProgram(opts, req.params.groupId, req.body.source);
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    return out.value;
  });

  r.post('/groups/:groupId/playback/command', {
    schema: {
      tags: ['playback'],
      description: "Send a transport command (`play`, `pause`, `live`, `seek`, `jog`, `cue` with `in` and `out` and optionally the `clipId` of the clip it is, which this API keeps and does not send to Strom, `uncue`) to the player on a screen's bus now: the clip player's Strom group when the bus holds the clip input, otherwise the cameras' group. `<id>` addresses PGM and `<id>-prv` PRV (ADR-0019). The body is Strom's replay command as it is. It runs in the replay's queue with a Take and a strip move, so it can wait behind one (10 s at most). The answer is Strom's state. To cue a clip by id use `PUT .../playback/clip`.",
      params, body: transportBody,
      response: { 200: z.record(z.string(), z.unknown()), 400: error, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    const out = await transportCommand(opts, req.params.groupId, req.body);
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    return out.value;
  });

}

export interface StartRequest {
  groupId: string;
  name: string;
  /** The store the cameras are read from; the Default one when absent (ADR-0009). */
  tams?: TamsClient;
  /** Where the program goes out; none: the flow has no SRT output. */
  srtUri?: string;
  /** How far behind the live edge the replay plays, in ms; the backend's default when absent. */
  liveMarginMs?: number;
  /** The group on air to start with (ADR-0019); `a` when absent. */
  onAir?: Side;
  /** How long to wait for the flow to play and the switcher to take its values; the defaults when absent. */
  timing?: Timing;
  /** The graphics on the layers, read when the start has its turn in the replay's queue, so that a change or delete cannot slip between. */
  graphics?: () => Promise<LayerAddresses>;
  /** The cameras in mixer order: the TAMS flow, the name shown, and the camera key a clip keeps. */
  members: { streamId: string; label: string; key?: string }[];
}

/** How much of what Strom said about a refused start is passed on. A safety net only: Strom's reasons are a few hundred characters. */
const MAX_REASON = 1000;

/** Strom's text with the value of every `passphrase` and `streamid` of an SRT address replaced by `***`. */
const redactSrtSecrets = (text: string) => text.replace(/([?&](?:passphrase|streamid)=)[^&\s"]+/gi, '$1***');

/** Text from Strom as it may be shown: without SRT secrets, then cut to `MAX_REASON` characters with `…` when cut. In that order, so a cut never leaves part of a secret. */
function shownReason(text: string): string {
  const safe = redactSrtSecrets(text);
  return safe.length > MAX_REASON ? `${safe.slice(0, MAX_REASON)}…` : safe;
}

/** Strom's `ErrorResponse { error, details }` as ": error: details" (see `shownReason`), or '.' when the body has neither (or is not JSON). */
function stromReason(body: Record<string, unknown>): string {
  const part = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const text = [part(body['error']), part(body['details'])].filter(Boolean).join(': ');
  return text ? `: ${shownReason(text)}` : '.';
}

/**
 * How many audio tracks the program output of a replay gets (#268): the highest channel count among its cameras, at most 8. 0, which is one
 * stereo mix, when Strom cannot carry tracks apart or no camera has a channel.
 */
async function programAudioTracks(strom: StromClient, tams: TamsClient, members: StartRequest['members'], log: (msg: string) => void): Promise<number> {
  if (!(await readAudioTracksFeature(strom, limits.requestMs)) || !(await switcherHasAudioTracks(strom, limits.requestMs))) return 0;
  const { count, unread } = await highestChannelCount(tams, members.map((m) => m.streamId), limits.requestMs);
  if (unread.length > 0) log(`could not read the audio channels of ${unread.join(', ')}: the program output's audio is built from the other cameras alone (${count} tracks; 0 is one stereo mix)`);
  return count;
}

/**
 * Builds and starts the replay flow of a group, replacing the one that runs (or the two of a replay from before ADR-0019): one flow with two
 * groups, both put on the live edge once ready. Waits until the flow plays, then sets the switcher (program on the group on air's first camera, preview on the other group's, the strip on the group on air)
 * in one call and reads it back. When any step fails the flow is removed: there is no half-started replay.
 * Throws a `StromTooOldError` (before anything is created) when Strom lacks the switcher's properties, and an error when Strom cannot be reached or refuses; answers the flow id and the status of the PGM screen.
 */
export async function startReplayFlow(services: Services, req: StartRequest, log: (msg: string) => void = () => undefined): Promise<{ flowId: string; status: Playback }> {
  const { strom, oscAccessToken, encoderPreference } = services;
  const liveMarginMs = req.liveMarginMs ?? services.liveMarginMs;
  const tams = req.tams ?? services.tams;
  if (!strom || !tams || (tams.isOsc && !oscAccessToken)) throw new Error('Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to run replays.');
  const onAir = req.onAir ?? 'a';
  const timing = req.timing ?? services.startTiming ?? START_TIMING;
  const base = baseGroupOf(req.groupId);
  const meter = services.gpuMeter;
  // One at a time with a Take and a strip move of the same replay, and every call to Strom bounded. The work may run as long as the start may wait.
  // Registered before it waits in the queue, so a Stop reaches a start that has not begun either.
  const stop = registerStart(base);
  const { signal } = stop;
  const id = await serialised(base, async () => {
    // Registered until the work itself ends, also when `serialised` has stopped waiting for it (it cannot be cancelled otherwise).
    try {
      throwIfStopped(signal);
      // Before anything is removed or created: a Strom without the two-bus switcher cannot serve PGM and PRV (a `StromTooOldError`).
      await requireSwitcherDefinition(strom, limits.requestMs);
      throwIfStopped(signal);
      const graphics = (await req.graphics?.()) ?? {};
      // Only a set with a graphic asks for Chromium: a replay without one starts on any Strom as before.
      if (Object.keys(graphics).length > 0) await requireKeyer(strom, limits.requestMs);
      // The new flow is built first, so a mistake in the request costs nothing; the old one is removed only right before the new one is created.
      const audioTracks = await programAudioTracks(strom, tams, req.members, log);
      const flow = buildReplayFlow({ groupId: req.groupId, name: req.name, members: req.members, onAir, audioTracks, graphics, ...(liveMarginMs !== undefined ? { liveMarginMs } : {}), ...(req.srtUri ? { srtUri: req.srtUri } : {}) }, tams, encoderPreference);
      throwIfStopped(signal);
      const before = await listFlows(strom);
      const old = new Set([req.groupId, prvGroupOf(req.groupId)].flatMap((gid) => { const f = flowOf(before, gid); return f ? [f.id] : []; }));
      let removing = false;
      let newId: string | undefined;
      try {
        removing = true;
        const replacedAt = meter?.now();
        for (const oldId of old) { await removeFlow(strom, oldId); throwIfStopped(signal); }
        if (old.size > 0) void meter?.stopped(base, replacedAt);
        setSpeedsOf(services).reset(base);
        // A runner of the old flow is dead: it must not go on saying `running`.
        await runnersOf(services).clearReplay(base);
        const created = await strom.request('/api/flows', { method: 'POST', json: flow, timeoutMs: limits.requestMs });
        newId = ((created.body['flow'] as { id?: string } | undefined)?.id ?? created.body['id']) as string | undefined;
        if (!newId) throw new Error(`Strom would not create the replay: ${shownReason(JSON.stringify(created.body))}`);
        // A Stop that came while the flow was being created could not see it: take it down here (the catch below does).
        throwIfStopped(signal);
        if (tams.isOsc) await strom.request(`/api/osc/pat/${newId}`, { method: 'PUT', json: { pat: oscAccessToken }, timeoutMs: limits.requestMs });
        throwIfStopped(signal);
        const started = await strom.request(`/api/flows/${newId}/start`, { method: 'POST', timeoutMs: limits.requestMs });
        if (!started.ok) throw new Error(`Strom would not start the replay (${started.status})${stromReason(started.body)}`);
        // A property set on a block right after the start does not stick: wait for the pipeline to play, then set the switcher and read it back.
        await waitPlaying(strom, newId, timing, signal);
        // The start path has seen the flow playing: counting starts here.
        void meter?.started(base, newId);
        await settleSwitcher(strom, newId, onAir, req.members.length, timing, signal);
        throwIfStopped(signal);
        return newId;
      } catch (err) {
        // One flow to start and stop: a failed start takes it down rather than leave it half there.
        if (newId) {
          const failedAt = meter?.now();
          await removeFlow(strom, newId).catch(() => undefined);
          void meter?.stopped(base, failedAt);
        }
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(removing && old.size > 0 ? `${msg} The previous replay had already been removed, so none is running now.` : msg);
      }
    } finally {
      stop.done();
    }
  }, timing.timeoutMs + 9 * limits.requestMs);
  // A new group starts paused at the first recorded segment. Put each on the live edge without waiting for a browser.
  for (const side of SIDES) void goLiveWhenReady(strom, id, replayGroupOf(groupIdOfSide(req.groupId, side)), { marginMs: liveMarginMs, log });
  const flowNow = flowOf(await listFlows(strom), req.groupId);
  return { flowId: id, status: await describe(strom, flowNow, resolveScreen(req.groupId, onAir), liveMarginMs, new Map(req.members.flatMap((m) => (m.key ? [[m.streamId, m.key] as const] : [])))) };
}
