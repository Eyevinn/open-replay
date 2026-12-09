import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { DocumentScope } from 'nano';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import type { ReplaySetDoc } from '../db/replay-set-types.js';
import { baseGroupOf, buildReplayFlow, CLIP_PLAYERS, clipBlockOf, clipGroupOf, clipInputOf, endpointOf, isCameraBlock, isPrvGroup, STRIP_BLOCK, prvGroupOf, replayGroupOf, type ClipPlayer } from '../lib/replay-flow.js';
import { goLiveWhenReady } from '../lib/replay-live.js';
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
    /** The flow's program as WHEP video: for PGM, the same picture as the SRT output. */
    programPath: z.string(),
    /** The flow's strip of sources as one WHEP video: the cameras side by side, 1 or 2 rows. `tiles` are the rectangles of the cameras in it, in pixels of the strip, to turn a click into a camera. Null when the flow has none (it was started before the strip). */
    strip: stripSchema.nullable(),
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
    /** True for a replay started before it had source and program video, or before PGM and PRV were two flows (ADR-0013): it has to be started again. */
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

const stripPath = (flow: StromFlow) => `/api/flows/${flow.id}/blocks/${STRIP_BLOCK}`;

/** The cameras of a flow, then its clip player: the inputs of its strip switcher. */
export const inputCount = (flow: StromFlow) => (flow.blocks ?? []).filter((b) => b.block_definition_id === 'builtin.media_player').length;
/** The mixer input a clip player is on in this flow, or null when the flow has none (started before clip players existed). */
export const clipInputIn = (flow: StromFlow, p: ClipPlayer): number | null =>
  (flow.blocks ?? []).some((b) => b.id === clipBlockOf(p)) ? clipInputOf((flow.blocks ?? []).filter((b) => b.block_definition_id === 'builtin.media_player' && isCameraBlock(b.id)).length, p) : null;

const num = (v: unknown) => (typeof v === 'number' ? v : null);

/** Which input is on air in this flow: what its strip switcher has on program. A switcher that was never cut has input 0. */
export async function programInput(strom: StromClient, flow: StromFlow): Promise<number | null> {
  const r = await strom.request(`${stripPath(flow)}/properties`);
  if (!r.ok) return null;
  const props = (r.body['properties'] as Record<string, unknown> | undefined) ?? {};
  return num(props['program']) ?? 0;
}

async function mixerState(strom: StromClient, flow: StromFlow): Promise<z.infer<typeof mixerSchema>> {
  return { program: await programInput(strom, flow) };
}

/** The mixer input of the camera that plays this TAMS flow, or null when the flow has none of it. */
export function cameraInputOf(flow: StromFlow, streamId: string): number | null {
  const at = (flow.blocks ?? []).filter((b) => b.block_definition_id === 'builtin.media_player' && isCameraBlock(b.id)).findIndex((b) => flowIdOf(b) === streamId);
  return at >= 0 ? at : null;
}

/** Put an input on program with a plain cut, leaving the cameras' follow state as it is (`cutToInput` also changes that). */
export async function setProgramInput(strom: StromClient, flow: StromFlow, input: number): Promise<void> {
  const cut = await strom.request(`${stripPath(flow)}/properties`, { method: 'PATCH', json: { properties: { program: input } } });
  if (!cut.ok) throw new Error(`Strom would not cut: ${JSON.stringify(cut.body).slice(0, 160)}`);
}

/** The replay group of a flow's cameras, and of its clip player, read from its blocks. */
const camerasGroupOf = (flow: StromFlow) => (flow.blocks ?? []).find((b) => isCameraBlock(b.id))?.properties?.['group'];
const clipGroupIn = (flow: StromFlow) => (flow.blocks ?? []).find((b) => b.id === clipBlockOf('a'))?.properties?.['group'];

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
async function followProgram(strom: StromClient, flow: StromFlow, input: number, follow: boolean, liveWhileHeld: boolean): Promise<void> {
  const cameras = camerasGroupOf(flow);
  const clip = clipGroupIn(flow);
  if (typeof cameras !== 'string' || typeof clip !== 'string') return;
  const onClip = clipInputIn(flow, 'a') === input;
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
export async function cutToInput(strom: StromClient, flow: StromFlow, input: number, opts: { follow?: boolean; liveWhileHeld?: boolean } = {}): Promise<void> {
  if ((await programInput(strom, flow)) !== input) {
    const cut = await strom.request(`${stripPath(flow)}/properties`, { method: 'PATCH', json: { properties: { program: input } } });
    if (!cut.ok) throw new Error(`Strom would not cut: ${JSON.stringify(cut.body).slice(0, 160)}`);
  }
  await followProgram(strom, flow, input, opts.follow ?? true, opts.liveWhileHeld ?? false);
}

const flowIdOf = (b: StromBlock) => /\/flows\/([^/?#]+)/.exec(String(b.properties?.['source'] ?? ''))?.[1] ?? null;

/** The camera key of each running flow id, from what the set's last start stored; empty when the replay did not start from a set or has been replaced. */
async function runningKeys(db: Db | undefined, groupId: string, flow: StromFlow | undefined): Promise<Map<string, string>> {
  if (!db || !flow) return new Map();
  try {
    // PRV's flow plays the same cameras as PGM's: the set's last start stored them under the PGM id.
    const doc = (await (db.docs as unknown as DocumentScope<ReplaySetDoc>).get(baseGroupOf(groupId)));
    return doc.type === 'replay-set' && doc.running && (isPrvGroup(groupId) || doc.running.flowId === flow.id) ? new Map(doc.running.cameras.map((c) => [c.flowId, c.key])) : new Map();
  } catch {
    // Camera keys are a convenience: a status never fails because they could not be read.
    return new Map();
  }
}

/** The flow's strip: its WHEP video and where each camera's tile is in it, or null when the flow has no strip switcher or Strom would not say. */
async function stripOf(strom: StromClient, flow: StromFlow, groupId: string): Promise<z.infer<typeof stripSchema> | null> {
  if (!(flow.blocks ?? []).some((b) => b.id === 'whep_strip')) return null;
  const r = await strom.request(`${stripPath(flow)}/strip-layout`);
  if (!r.ok) return null;
  const b = r.body as { width?: number; height?: number; tiles?: { input: number; x: number; y: number; width: number; height: number }[] };
  if (typeof b.width !== 'number' || typeof b.height !== 'number' || !Array.isArray(b.tiles)) return null;
  return { path: `${STROM_PROXY_PREFIX}/whep/${endpointOf(groupId, 'strip')}`, width: b.width, height: b.height, tiles: b.tiles.map((t) => ({ index: t.input, x: t.x, y: t.y, width: t.width, height: t.height })) };
}

async function describe(strom: StromClient, flow: StromFlow | undefined, groupId: string, liveMarginMs: number | undefined, keys: Map<string, string> = new Map()): Promise<Playback> {
  if (!flow) return { running: false };
  const mixer = await mixerState(strom, flow);
  const blocks = flow.blocks ?? [];
  const players = blocks.filter((b) => b.block_definition_id === 'builtin.media_player' && isCameraBlock(b.id));
  const clipPlayers = CLIP_PLAYERS.filter((p) => blocks.some((b) => b.id === clipBlockOf(p))).map((p) => ({ player: p, index: clipInputOf(players.length, p), label: 'Clip' }));
  const strip = await stripOf(strom, flow, groupId);
  const sources = players.map((b, i) => ({ index: i, label: b.name ?? `Source ${i + 1}` }));
  // A flow from before the strip switcher (a vision mixer with one WHEP video per camera, or a preview mixer from before PGM and PRV were two flows) has to be started again.
  const hasProgram = blocks.some((b) => b.id === 'whep_pgm');
  const srt = blocks.find((b) => b.block_definition_id === 'builtin.mpegtssrt_output')?.properties?.['srt_uri'];
  return {
    running: true,
    flowId: flow.id,
    state: flow.gst_state ?? 'unknown',
    group: replayGroupOf(groupId),
    stromPath: STROM_PROXY_PREFIX,
    programPath: `${STROM_PROXY_PREFIX}/whep/${endpointOf(groupId, 'pgm')}`,
    strip,
    sources,
    cameras: players.map((b, i) => ({ index: i, label: b.name ?? `Source ${i + 1}`, flowId: flowIdOf(b), key: keys.get(flowIdOf(b) ?? '') ?? null })),
    mixer,
    clipPlayers,
    liveMarginMs: liveMarginMs ?? null,
    srtUri: typeof srt === 'string' ? srt : null,
    outdated: players.length > 0 && (strip === null || !hasProgram || !blocks.some((b) => b.id === STRIP_BLOCK)),
  };
}

export async function removeFlow(strom: StromClient, id: string) {
  await strom.request(`/api/flows/${id}/stop`, { method: 'POST' });
  await strom.request(`/api/flows/${id}`, { method: 'DELETE' });
}

/** Run the replay of a group on Strom: two flows (ADR-0013), PGM and PRV, each with its cameras side by side in one strip and a program; PGM's program goes out over SRT. */
export async function playbackRoutes(app: FastifyInstance, opts: { services: Services; db?: Db }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const params = z.object({ groupId: z.string().min(1) });
  const error = z.object({ error: z.string() });
  const { strom, tams, oscAccessToken, encoderPreference, liveMarginMs } = opts.services;
  const notReady = 'Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to run replays.';
  const failed = (err: unknown) => `Strom could not be reached: ${err instanceof Error ? err.message : String(err)}`;

  r.get('/groups/:groupId/playback', {
    schema: { tags: ['playback'], params, response: { 200: playbackSchema, 502: error, 503: error } },
  }, async (req, reply) => {
    if (!strom) return reply.code(503).send({ error: notReady });
    try {
      const flow = flowOf(await listFlows(strom), req.params.groupId);
      return await describe(strom, flow, req.params.groupId, liveMarginMs, await runningKeys(opts.db, req.params.groupId, flow));
    } catch (err) {
      return reply.code(502).send({ error: failed(err) });
    }
  });

  r.get('/playback/running', {
    schema: {
      tags: ['playback'],
      description: 'The groups that have a replay on Strom now, in one call: the group ids of the camera players of every PGM flow. Lets a list of replays show which run without asking each one.',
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
    schema: { tags: ['playback'], description: 'Stop the replay of a group and remove its flows: PGM, and PRV when it has one.', params, response: { 200: playbackSchema, 502: error, 503: error } },
  }, async (req, reply) => {
    if (!strom) return reply.code(503).send({ error: notReady });
    try {
      const flows = await listFlows(strom);
      for (const id of [req.params.groupId, prvGroupOf(baseGroupOf(req.params.groupId))]) {
        const flow = flowOf(flows, id);
        if (flow) await removeFlow(strom, flow.id);
      }
      return { running: false as const };
    } catch (err) {
      return reply.code(502).send({ error: failed(err) });
    }
  });

  r.put('/groups/:groupId/playback/program', {
    schema: {
      tags: ['playback'],
      description: "Cut a source of this group's flow straight to its program. Address PGM's flow by the group id and PRV's by the id with `-prv` (ADR-0013); the other flow is not touched.",
      params, body: z.object({ source: z.number().int().min(0) }),
      response: { 200: mixerSchema, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    if (!strom) return reply.code(503).send({ error: notReady });
    try {
      const flow = flowOf(await listFlows(strom), req.params.groupId);
      if (!flow) return reply.code(404).send({ error: 'This group has no replay running.' });
      if (req.body.source >= inputCount(flow)) return reply.code(409).send({ error: `There is no source ${req.body.source + 1}.` });
      await cutToInput(strom, flow, req.body.source);
      return await mixerState(strom, flow);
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
  /** The cameras in mixer order: the TAMS flow, the name shown, and the camera key a clip keeps. */
  members: { streamId: string; label: string; key?: string }[];
}

/**
 * Builds and starts the two replay flows of a group, replacing the ones that run (ADR-0013): PGM, which goes to air and has the
 * SRT output, and PRV, a replay of the same cameras to find and prepare a moment on. Both are put on the live edge once ready.
 * Throws when Strom cannot be reached or refuses; answers the PGM flow id and its status.
 */
export async function startReplayFlow(services: Services, req: StartRequest, log: (msg: string) => void = () => undefined): Promise<{ flowId: string; status: Playback }> {
  const { strom, oscAccessToken, encoderPreference } = services;
  const liveMarginMs = req.liveMarginMs ?? services.liveMarginMs;
  const tams = req.tams ?? services.tams;
  if (!strom || !tams || (tams.isOsc && !oscAccessToken)) throw new Error('Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to run replays.');
  const before = await listFlows(strom);
  for (const id of [req.groupId, prvGroupOf(req.groupId)]) {
    const old = flowOf(before, id);
    if (old) await removeFlow(strom, old.id);
  }
  const start = async (groupId: string, screen: 'pgm' | 'prv', srtUri: string | undefined) => {
    const flow = buildReplayFlow({ groupId, name: req.name, members: req.members, screen, ...(srtUri ? { srtUri } : {}) }, tams, encoderPreference);
    const created = await strom.request('/api/flows', { method: 'POST', json: flow });
    const id = ((created.body['flow'] as { id?: string } | undefined)?.id ?? created.body['id']) as string | undefined;
    if (!id) throw new Error(`Strom would not create the ${screen.toUpperCase()} replay: ${JSON.stringify(created.body).slice(0, 200)}`);
    if (tams.isOsc) await strom.request(`/api/osc/pat/${id}`, { method: 'PUT', json: { pat: oscAccessToken } });
    const started = await strom.request(`/api/flows/${id}/start`, { method: 'POST' });
    if (!started.ok) throw new Error(`Strom would not start the ${screen.toUpperCase()} replay (${started.status}).`);
    // A new group starts paused at the first recorded segment. Put it on the live edge without waiting for a browser.
    void goLiveWhenReady(strom, id, replayGroupOf(groupId), { marginMs: liveMarginMs, log });
    return id;
  };
  const id = await start(req.groupId, 'pgm', req.srtUri);
  try {
    await start(prvGroupOf(req.groupId), 'prv', undefined);
  } catch (err) {
    // A replay with only one of its flows cannot be driven: take the PGM one down too rather than leave it half there.
    await removeFlow(strom, id).catch(() => undefined);
    throw err;
  }
  const flowNow = flowOf(await listFlows(strom), req.groupId);
  return { flowId: id, status: await describe(strom, flowNow, req.groupId, liveMarginMs, new Map(req.members.flatMap((m) => (m.key ? [[m.streamId, m.key] as const] : [])))) };
}
