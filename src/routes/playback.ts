import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { DocumentScope } from 'nano';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import type { ReplaySetDoc } from '../db/replay-set-types.js';
import { baseGroupOf, BUS_PGM, BUS_PRV, buildReplayFlow, CLIP_PLAYERS, clipBlockOf, clipInputOf, endpointOf, groupIdOfSide, isCameraBlock, isPrvGroup, prvGroupOf, replayGroupOf, SIDES, sideOfCameraBlock, stripBlockOf, stripWhepOf, type ClipPlayer, type Side } from '../lib/replay-flow.js';
import { goLiveWhenReady } from '../lib/replay-live.js';
import { resolveRoles, resolveScreen, type Resolved } from '../lib/roles.js';
import { settleBuses, START_TIMING, waitPlaying, type Timing } from '../lib/take.js';
import type { StromClient } from '../lib/strom.js';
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
  /** Index of the input on air in this flow, from 0: the cameras, then the clip player. */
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
    /** The screen's picture as WHEP video: PGM's is the program bus (the same picture as the SRT output), PRV's the preview bus. They do not change on a Take. */
    programPath: z.string(),
    /** The strip of sources of the group this screen shows now, as one WHEP video: the cameras side by side, 1 or 2 rows. `tiles` are the rectangles of the cameras in it, in pixels of the strip, to turn a click into a camera. Null when the flow has none (it was started before the strip). */
    strip: stripSchema.nullable(),
    /** The strip WHEP of each physical group, so a client can hold both and show the one of the screen's role: they do not change on a Take, `strip` above does. */
    strips: z.object({ a: z.string(), b: z.string() }).nullable(),
    /** The group on air (ADR-0016): PGM is this one, PRV the other. */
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
    /** True for a replay started before it had source and program video, or before a replay was one flow with two groups (ADR-0016): it has to be started again. */
    outdated: z.boolean(),
  }),
]);
type Playback = z.infer<typeof playbackSchema>;

export async function listFlows(strom: StromClient): Promise<StromFlow[]> {
  const r = await strom.request('/api/flows');
  const flows = r.body['flows'] as StromFlow[] | undefined;
  if (!r.ok || !flows) throw new Error(`Strom answered ${r.status}`);
  return flows;
}

/** A player's replay group is `group` in Strom 0.8, `replay_group` in older versions. */
export const flowOf = (flows: StromFlow[], groupId: string) =>
  flows.find((f) => f.blocks?.some((b) => b.properties?.['group'] === replayGroupOf(groupId) || b.properties?.['replay_group'] === replayGroupOf(groupId)));

const stripPath = (flow: StromFlow, side: Side) => `/api/flows/${flow.id}/blocks/${stripBlockOf(side)}`;

/** The camera players of one group of a flow. A flow of an older layout (no letter in its camera ids) has one group: all its cameras count. */
export const camerasOf = (flow: StromFlow, side: Side): StromBlock[] =>
  (flow.blocks ?? []).filter((b) => b.block_definition_id === 'builtin.media_player' && isCameraBlock(b.id) && (sideOfCameraBlock(b.id) ?? side) === side);

/** A replay started before ADR-0016: one flow per screen, or a flow without the two buses. It has to be started again. */
export const hasBuses = (flow: StromFlow) => [BUS_PGM, BUS_PRV].every((bus) => (flow.blocks ?? []).some((b) => b.id === bus)) && SIDES.every((side) => (flow.blocks ?? []).some((b) => b.id === stripBlockOf(side)));

/** The cameras of one group of a flow, then its clip player: the inputs of its strip switcher. */
export const inputCount = (flow: StromFlow, side: Side) => camerasOf(flow, side).length + (flow.blocks ?? []).filter((b) => b.id === clipBlockOf(side)).length;
/** The mixer input the group's clip player is on in this flow, or null when the flow has none (started before clip players existed). */
export const clipInputIn = (flow: StromFlow, side: Side, p: ClipPlayer): number | null =>
  (flow.blocks ?? []).some((b) => b.id === clipBlockOf(side)) ? clipInputOf(camerasOf(flow, side).length, p) : null;

const num = (v: unknown) => (typeof v === 'number' ? v : null);

/** Which input is on air in this flow: what its strip switcher has on program. A switcher that was never cut has input 0. */
export async function programInput(strom: StromClient, flow: StromFlow, side: Side): Promise<number | null> {
  const r = await strom.request(`${stripPath(flow, side)}/properties`);
  if (!r.ok) return null;
  const props = (r.body['properties'] as Record<string, unknown> | undefined) ?? {};
  return num(props['program']) ?? 0;
}

async function mixerState(strom: StromClient, flow: StromFlow, side: Side): Promise<z.infer<typeof mixerSchema>> {
  return { program: await programInput(strom, flow, side) };
}

/** The mixer input of the camera that plays this TAMS flow, or null when the flow has none of it. */
export function cameraInputOf(flow: StromFlow, side: Side, streamId: string): number | null {
  const at = camerasOf(flow, side).findIndex((b) => flowIdOf(b) === streamId);
  return at >= 0 ? at : null;
}

/** Put an input on program with a plain cut, leaving the cameras' follow state as it is (`cutToInput` also changes that). */
export async function setProgramInput(strom: StromClient, flow: StromFlow, side: Side, input: number): Promise<void> {
  const cut = await strom.request(`${stripPath(flow, side)}/properties`, { method: 'PATCH', json: { properties: { program: input } } });
  if (!cut.ok) throw new Error(`Strom would not cut: ${JSON.stringify(cut.body).slice(0, 160)}`);
}

/** The replay group of one group's cameras, and of its clip player, read from the flow's blocks. */
const camerasGroupOf = (flow: StromFlow, side: Side) => camerasOf(flow, side)[0]?.properties?.['group'];
const clipGroupIn = (flow: StromFlow, side: Side) => (flow.blocks ?? []).find((b) => b.id === clipBlockOf(side))?.properties?.['group'];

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
    const r = await strom.request(`/api/replay/${flow.id}/${encodeURIComponent(cameras)}/command`, { method: 'POST', json });
    if (!r.ok && r.status !== 409) throw new Error(`Strom would not ${String(json['cmd'])} the strip: ${JSON.stringify(r.body).slice(0, 160)}`);
  };
  if (onClip && follow) return command({ cmd: 'follow', group: clip, ...(liveWhileHeld ? { live_while_held: true } : {}) });
  await command({ cmd: 'unfollow' });
  if (onClip) await command({ cmd: 'live' });
}

/**
 * Cut an input straight to program, and let the strip follow the clip player when that is what goes on air (`follow`, on by default).
 * An input already on air is left as it is (and its follow state is still made right).
 */
export async function cutToInput(strom: StromClient, flow: StromFlow, side: Side, input: number, opts: { follow?: boolean; liveWhileHeld?: boolean } = {}): Promise<void> {
  if ((await programInput(strom, flow, side)) !== input) {
    const cut = await strom.request(`${stripPath(flow, side)}/properties`, { method: 'PATCH', json: { properties: { program: input } } });
    if (!cut.ok) throw new Error(`Strom would not cut: ${JSON.stringify(cut.body).slice(0, 160)}`);
  }
  await followProgram(strom, flow, side, input, opts.follow ?? true, opts.liveWhileHeld ?? false);
}

const flowIdOf = (b: StromBlock) => /\/flows\/([^/?#]+)/.exec(String(b.properties?.['source'] ?? ''))?.[1] ?? null;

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

/** The strip of one group of the flow: its WHEP video and where each camera's tile is in it, or null when the flow has no strip switcher or Strom would not say. */
async function stripOf(strom: StromClient, flow: StromFlow, base: string, side: Side): Promise<z.infer<typeof stripSchema> | null> {
  if (!(flow.blocks ?? []).some((b) => b.id === stripWhepOf(side))) return null;
  const r = await strom.request(`${stripPath(flow, side)}/strip-layout`);
  if (!r.ok) return null;
  const b = r.body as { width?: number; height?: number; tiles?: { input: number; x: number; y: number; width: number; height: number }[] };
  if (typeof b.width !== 'number' || typeof b.height !== 'number' || !Array.isArray(b.tiles)) return null;
  return { path: `${STROM_PROXY_PREFIX}/whep/${endpointOf(base, side === 'a' ? 'strip-a' : 'strip-b')}`, width: b.width, height: b.height, tiles: b.tiles.map((t) => ({ index: t.input, x: t.x, y: t.y, width: t.width, height: t.height })) };
}

/**
 * The status of one screen of a replay (ADR-0016). The flow is one, with two groups; `roles` says which group the screen shows now, and the
 * group, strip, mixer and clip player in the answer are that group's. The program and preview videos are the buses', so they are the same
 * whichever group is on air.
 */
async function describe(strom: StromClient, flow: StromFlow | undefined, roles: Resolved, liveMarginMs: number | undefined, keys: Map<string, string> = new Map()): Promise<Playback> {
  if (!flow) return { running: false };
  const { base, side, screen } = roles;
  const blocks = flow.blocks ?? [];
  const buses = hasBuses(flow);
  const players = camerasOf(flow, side);
  // A flow of an older layout has no ssa and no ssb: its single strip switcher is not read, the status says it is outdated.
  const mixer = buses ? await mixerState(strom, flow, side) : { program: null };
  const clipPlayers = CLIP_PLAYERS.filter(() => blocks.some((b) => b.id === clipBlockOf(side))).map((p) => ({ player: p, index: clipInputOf(players.length, p), label: 'Clip' }));
  const strip = buses ? await stripOf(strom, flow, base, side) : null;
  const sources = players.map((b, i) => ({ index: i, label: b.name ?? `Source ${i + 1}` }));
  const hasProgram = blocks.some((b) => b.id === 'whep_pgm');
  const srt = blocks.find((b) => b.block_definition_id === 'builtin.mpegtssrt_output')?.properties?.['srt_uri'];
  return {
    running: true,
    flowId: flow.id,
    state: flow.gst_state ?? 'unknown',
    group: replayGroupOf(roles.groupId),
    stromPath: STROM_PROXY_PREFIX,
    programPath: `${STROM_PROXY_PREFIX}/whep/${endpointOf(base, screen)}`,
    strip,
    strips: buses ? { a: `${STROM_PROXY_PREFIX}/whep/${endpointOf(base, 'strip-a')}`, b: `${STROM_PROXY_PREFIX}/whep/${endpointOf(base, 'strip-b')}` } : null,
    onAir: roles.onAir,
    side,
    sources,
    cameras: players.map((b, i) => ({ index: i, label: b.name ?? `Source ${i + 1}`, flowId: flowIdOf(b), key: keys.get(flowIdOf(b) ?? '') ?? null })),
    mixer,
    clipPlayers,
    liveMarginMs: liveMarginMs ?? null,
    srtUri: typeof srt === 'string' ? srt : null,
    // A flow from before the strip switcher, or from before a replay was one flow with two groups (ADR-0016), has to be started again.
    outdated: players.length > 0 && (!buses || strip === null || !hasProgram),
  };
}

export async function removeFlow(strom: StromClient, id: string) {
  await strom.request(`/api/flows/${id}/stop`, { method: 'POST' });
  await strom.request(`/api/flows/${id}`, { method: 'DELETE' });
}

/** Run the replay of a group on Strom: one flow with two groups (ADR-0016), each with its cameras side by side in one strip, and two buses, program and preview; the program bus goes out over SRT. */
export async function playbackRoutes(app: FastifyInstance, opts: { services: Services; db?: Db }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const params = z.object({ groupId: z.string().min(1) });
  const error = z.object({ error: z.string() });
  const { strom, liveMarginMs } = opts.services;
  const notReady = 'Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to run replays.';
  const failed = (err: unknown) => `Strom could not be reached: ${err instanceof Error ? err.message : String(err)}`;

  r.get('/groups/:groupId/playback', {
    schema: { tags: ['playback'], params, response: { 200: playbackSchema, 502: error, 503: error } },
  }, async (req, reply) => {
    if (!strom) return reply.code(503).send({ error: notReady });
    try {
      const flow = flowOf(await listFlows(strom), req.params.groupId);
      const roles = await resolveRoles(opts.db, req.params.groupId);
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
    schema: { tags: ['playback'], description: 'Stop the replay of a group and remove its flow (and the second flow of a replay started before ADR-0016, when it has one).', params, response: { 200: playbackSchema, 502: error, 503: error } },
  }, async (req, reply) => {
    if (!strom) return reply.code(503).send({ error: notReady });
    try {
      const flows = await listFlows(strom);
      const base = baseGroupOf(req.params.groupId);
      const ids = new Set([base, prvGroupOf(base)].flatMap((id) => { const f = flowOf(flows, id); return f ? [f.id] : []; }));
      for (const id of ids) await removeFlow(strom, id);
      return { running: false as const };
    } catch (err) {
      return reply.code(502).send({ error: failed(err) });
    }
  });

  r.put('/groups/:groupId/playback/program', {
    schema: {
      tags: ['playback'],
      description: "Cut a source of a screen's group straight to that group's program. `<id>` addresses the PGM screen and `<id>-prv` the PRV screen (ADR-0013); each is mapped to the group that holds the role now (ADR-0016). The other group is not touched.",
      params, body: z.object({ source: z.number().int().min(0) }),
      response: { 200: mixerSchema, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    if (!strom) return reply.code(503).send({ error: notReady });
    try {
      const flow = flowOf(await listFlows(strom), req.params.groupId);
      if (!flow) return reply.code(404).send({ error: 'This group has no replay running.' });
      const { side } = await resolveRoles(opts.db, req.params.groupId);
      if (req.body.source >= inputCount(flow, side)) return reply.code(409).send({ error: `There is no source ${req.body.source + 1}.` });
      await cutToInput(strom, flow, side, req.body.source);
      return await mixerState(strom, flow, side);
    } catch (err) {
      return reply.code(502).send({ error: failed(err) });
    }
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
  /** The group on air to start with (ADR-0016); `a` when absent. */
  onAir?: Side;
  /** How long to wait for the flow to play and the buses to take their programs; the defaults when absent. */
  timing?: Timing;
  /** The cameras in mixer order: the TAMS flow, the name shown, and the camera key a clip keeps. */
  members: { streamId: string; label: string; key?: string }[];
}

/**
 * Builds and starts the replay flow of a group, replacing the one that runs (or the two of a replay from before ADR-0016): one flow with two
 * groups, both put on the live edge once ready. Waits until the flow plays, then sets the buses (`busP` on the group on air, `busV` on the other)
 * and reads them back. When any step fails the flow is removed: there is no half-started replay.
 * Throws when Strom cannot be reached or refuses; answers the flow id and the status of the PGM screen.
 */
export async function startReplayFlow(services: Services, req: StartRequest, log: (msg: string) => void = () => undefined): Promise<{ flowId: string; status: Playback }> {
  const { strom, oscAccessToken, encoderPreference } = services;
  const liveMarginMs = req.liveMarginMs ?? services.liveMarginMs;
  const tams = req.tams ?? services.tams;
  if (!strom || !tams || (tams.isOsc && !oscAccessToken)) throw new Error('Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to run replays.');
  const onAir = req.onAir ?? 'a';
  const before = await listFlows(strom);
  const old = new Set([req.groupId, prvGroupOf(req.groupId)].flatMap((id) => { const f = flowOf(before, id); return f ? [f.id] : []; }));
  for (const id of old) await removeFlow(strom, id);
  const flow = buildReplayFlow({ groupId: req.groupId, name: req.name, members: req.members, onAir, ...(req.srtUri ? { srtUri: req.srtUri } : {}) }, tams, encoderPreference);
  const created = await strom.request('/api/flows', { method: 'POST', json: flow });
  const id = ((created.body['flow'] as { id?: string } | undefined)?.id ?? created.body['id']) as string | undefined;
  if (!id) throw new Error(`Strom would not create the replay: ${JSON.stringify(created.body).slice(0, 200)}`);
  try {
    if (tams.isOsc) await strom.request(`/api/osc/pat/${id}`, { method: 'PUT', json: { pat: oscAccessToken } });
    const started = await strom.request(`/api/flows/${id}/start`, { method: 'POST' });
    if (!started.ok) throw new Error(`Strom would not start the replay (${started.status}).`);
    // A property set on a block right after the start does not stick: wait for the pipeline to play, then set the buses and read them back.
    const timing = req.timing ?? services.startTiming ?? START_TIMING;
    await waitPlaying(strom, id, timing);
    await settleBuses(strom, id, onAir, timing);
  } catch (err) {
    // One flow to start and stop: a failed start takes it down rather than leave it half there.
    await removeFlow(strom, id).catch(() => undefined);
    throw err;
  }
  // A new group starts paused at the first recorded segment. Put each on the live edge without waiting for a browser.
  for (const side of SIDES) void goLiveWhenReady(strom, id, replayGroupOf(groupIdOfSide(req.groupId, side)), { marginMs: liveMarginMs, log });
  const flowNow = flowOf(await listFlows(strom), req.groupId);
  return { flowId: id, status: await describe(strom, flowNow, resolveScreen(req.groupId, onAir), liveMarginMs, new Map(req.members.flatMap((m) => (m.key ? [[m.streamId, m.key] as const] : [])))) };
}
