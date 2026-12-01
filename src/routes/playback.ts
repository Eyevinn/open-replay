import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { DocumentScope } from 'nano';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import type { ReplaySetDoc } from '../db/replay-set-types.js';
import { buildReplayFlow, CLIP_PLAYERS, clipBlockOf, clipGroupOf, PRV_CAMERA_REF, clipInputOf, endpointOf, isCameraBlock, MAX_CAMERAS, MIXER_BLOCK, PREVIEW_BLOCK, replayGroupOf, type ClipPlayer } from '../lib/replay-flow.js';
import { goLiveWhenReady } from '../lib/replay-live.js';
import { cueCameraOnB, PrvCameraError } from '../lib/prv-camera.js';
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
  /** Index of the source on air, from 0, in the order of `sources`. */
  program: z.number().int().nullable(),
  /** Index of the source in preview. */
  preview: z.number().int().nullable(),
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
    /** The preview as WHEP video: one connection that follows whichever source is in preview. */
    previewPath: z.string(),
    /** The program as WHEP video: the same picture as the SRT output. */
    programPath: z.string(),
    /** Each source with its own WHEP video, in mixer input order. */
    sources: z.array(z.object({ index: z.number().int(), label: z.string(), path: z.string() })),
    /** The cameras of the replay in mixer input order: the TAMS flow each plays and its camera key (null when the replay was not started from a set). */
    cameras: z.array(z.object({ index: z.number().int(), label: z.string(), flowId: z.string().nullable(), key: z.string().nullable() })),
    mixer: mixerSchema,
    /** The camera PRV shows at a time of its own, on clip player B (ADR-0007), as its index in `sources`; null when PRV shows something else. */
    previewCamera: z.number().int().nullable(),
    /** The clip players this replay has, and the mixer input each is on, so a program or preview index past the cameras can be named. */
    clipPlayers: z.array(z.object({ player: z.enum(['a', 'b']), index: z.number().int(), label: z.string() })),
    /** How far behind the live edge `live` parks the cursor, in ms. The studio uses the same value for its own live commands. */
    /** Null when none is set: Strom's own margin applies and a caller sends `live` without one. */
    liveMarginMs: z.number().int().nullable(),
    /** The SRT address the program goes to. */
    srtUri: z.string().nullable(),
    /** True for a replay started before it had source, preview and program video: it has to be started again to be driven here. */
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

const mixerPath = (flow: StromFlow) => `/api/flows/${flow.id}/blocks/${MIXER_BLOCK}`;
const previewMixerPath = (flow: StromFlow) => `/api/flows/${flow.id}/blocks/${PREVIEW_BLOCK}`;

/** Make the preview show `source`: a cut on the preview mixer, which has no other job. */
export async function showInPreview(strom: StromClient, flow: StromFlow, source: number | null): Promise<void> {
  if (source === null) return;
  const state = await strom.request(`${previewMixerPath(flow)}/state`);
  const current = typeof state.body['program_input'] === 'number' ? state.body['program_input'] : null;
  if (!state.ok || current === source) return;
  await strom.request(`${previewMixerPath(flow)}/preview`, { method: 'PUT', json: { source: { input: source } } });
  await strom.request(`${previewMixerPath(flow)}/transition`, { method: 'POST', json: { from_input: current ?? 0, to_input: source, transition_type: 'cut' } });
}

/** The cameras of a flow, then its clip players: the inputs of its mixers. */
export const inputCount = (flow: StromFlow) => (flow.blocks ?? []).filter((b) => b.block_definition_id === 'builtin.media_player').length;
/** The mixer input a clip player is on in this flow, or null when the flow has none (started before clip players existed). */
export const clipInputIn = (flow: StromFlow, p: ClipPlayer): number | null =>
  (flow.blocks ?? []).some((b) => b.id === clipBlockOf(p)) ? clipInputOf((flow.blocks ?? []).filter((b) => b.block_definition_id === 'builtin.media_player' && isCameraBlock(b.id)).length, p) : null;

const hasPreviewMixer = (flow: StromFlow) => (flow.blocks ?? []).some((b) => b.id === PREVIEW_BLOCK);
const num = (v: unknown) => (typeof v === 'number' ? v : null);

/**
 * Which source is on air and which is in preview. The program is the main mixer's. The preview is what the preview
 * mixer shows: Strom's main mixer cannot hold the source that is on air as its preview, but the preview mixer can show
 * any source, so an operator may look at the source on air too.
 */
async function mixerState(strom: StromClient, flow: StromFlow): Promise<z.infer<typeof mixerSchema>> {
  const main = await strom.request(`${mixerPath(flow)}/state`);
  const program = num(main.body['program_input']);
  if (!hasPreviewMixer(flow)) return { program, preview: num(main.body['preview_input']) };
  const pvw = await strom.request(`${previewMixerPath(flow)}/state`);
  return { program, preview: num(pvw.body['program_input']) };
}

/**
 * Cut a source straight to program. The main mixer cuts to whatever is on its own preview bus, so the source is put there first.
 * The PRV picture is the preview mixer's and is not touched, and nothing is swapped. A source already on air is left as it is.
 */
export async function cutToInput(strom: StromClient, flow: StromFlow, input: number): Promise<void> {
  const now = await mixerState(strom, flow);
  if (now.program === input) return;
  await strom.request(`${mixerPath(flow)}/preview`, { method: 'PUT', json: { source: { input } } });
  const cut = await strom.request(`${mixerPath(flow)}/transition`, { method: 'POST', json: { from_input: now.program ?? 0, to_input: input, transition_type: 'cut' } });
  if (!cut.ok) throw new Error(`Strom would not cut: ${JSON.stringify(cut.body).slice(0, 160)}`);
}

/** The input the program mixer has on air now, or null when it is not known. */
export async function programInput(strom: StromClient, flow: StromFlow): Promise<number | null> {
  const main = await strom.request(`${mixerPath(flow)}/state`);
  return num(main.body['program_input']);
}

/**
 * After a take the old program is in preview. When that is a camera it is one of the cameras' own players, which share a replay group
 * with every other camera input: a cue on the cameras (PGM's Cue) would show in PRV too. So PRV is put on the clip player that is not
 * on program, showing that camera at the cameras' position, as PRV always has its own player (ADR-0007). A clip player in preview is
 * already independent. A failure leaves the camera in preview, as before.
 */
async function keepPrvIndependent(strom: StromClient, flow: StromFlow, groupId: string, preview: number | null, program: number | null): Promise<void> {
  const cameras = (flow.blocks ?? []).filter((b) => b.block_definition_id === 'builtin.media_player' && isCameraBlock(b.id));
  const camera = preview !== null ? cameras[preview]?.properties?.['source'] : undefined;
  if (preview === null || typeof camera !== 'string') return;
  const player = (['b', 'a'] as const).find((p) => clipInputIn(flow, p) !== null && clipInputIn(flow, p) !== program);
  const input = player ? clipInputIn(flow, player) : null;
  if (!player || input === null) return;
  try {
    await cueCameraOnB(strom, { flowId: flow.id, groupId, bGroup: clipGroupOf(groupId, player), camera, index: preview });
    await showInPreview(strom, flow, input);
  } catch {
    // The camera stays in preview.
  }
}

const flowIdOf = (b: StromBlock) => /\/flows\/([^/?#]+)/.exec(String(b.properties?.['source'] ?? ''))?.[1] ?? null;

/**
 * Which camera PRV's clip player shows (ADR-0007), as its index among the cameras; null when PRV is not on a clip player, or it holds a clip.
 * It is read from the source B plays, not from the ref of its cue: a `live` or a seek out of the cue drops the cue and its ref,
 * and B still shows the camera. A clip put on B by the clip route has a `clip-` ref and is not a camera.
 */
async function previewCameraOf(strom: StromClient, flow: StromFlow, groupId: string, mixer: z.infer<typeof mixerSchema>): Promise<number | null> {
  // PRV's player is the clip player whose input the preview mixer shows: B normally, A while B is on program.
  const player = CLIP_PLAYERS.find((p) => clipInputIn(flow, p) === mixer.preview);
  if (!player) return null;
  try {
    const st = await strom.request(`/api/replay/${flow.id}/${encodeURIComponent(clipGroupOf(groupId, player))}/state`);
    const ref = (st.body['queue'] as { clip_ref?: unknown } | undefined)?.clip_ref;
    if (typeof ref === 'string' && !ref.startsWith(PRV_CAMERA_REF)) return null;
    const angles = st.body['angles'] as { source?: unknown }[] | undefined;
    const id = /\/flows\/([^/?#]+)/.exec(String(angles?.[0]?.source ?? ''))?.[1];
    if (!id) return null;
    const cameras = (flow.blocks ?? []).filter((b) => b.block_definition_id === 'builtin.media_player' && isCameraBlock(b.id));
    const index = cameras.findIndex((b) => flowIdOf(b) === id);
    return index < 0 ? null : index;
  } catch {
    return null; // a status never fails because PRV's camera could not be read
  }
}

/** The camera key of each running flow id, from what the set's last start stored; empty when the replay did not start from a set or has been replaced. */
async function runningKeys(db: Db | undefined, groupId: string, flow: StromFlow | undefined): Promise<Map<string, string>> {
  if (!db || !flow) return new Map();
  try {
    const doc = (await (db.docs as unknown as DocumentScope<ReplaySetDoc>).get(groupId));
    return doc.type === 'replay-set' && doc.running?.flowId === flow.id ? new Map(doc.running.cameras.map((c) => [c.flowId, c.key])) : new Map();
  } catch {
    // Camera keys are a convenience: a status never fails because they could not be read.
    return new Map();
  }
}

async function describe(strom: StromClient, flow: StromFlow | undefined, groupId: string, liveMarginMs: number | undefined, keys: Map<string, string> = new Map()): Promise<Playback> {
  if (!flow) return { running: false };
  const mixer = await mixerState(strom, flow);
  const blocks = flow.blocks ?? [];
  const players = blocks.filter((b) => b.block_definition_id === 'builtin.media_player' && isCameraBlock(b.id));
  const clipPlayers = CLIP_PLAYERS.filter((p) => blocks.some((b) => b.id === clipBlockOf(p))).map((p) => ({ player: p, index: clipInputOf(players.length, p), label: `Clip ${p.toUpperCase()}` }));
  const hasVideo = (i: number) => blocks.some((b) => b.id === `whep_cam${i + 1}`);
  const sources = players.flatMap((b, i) => (hasVideo(i) ? [{ index: i, label: b.name ?? `Source ${i + 1}`, path: `${STROM_PROXY_PREFIX}/whep/${endpointOf(groupId, `cam${i + 1}`)}` }] : []));
  const hasPreview = blocks.some((b) => b.id === 'whep_pvw');
  const hasProgram = blocks.some((b) => b.id === 'whep_pgm');
  const srt = blocks.find((b) => b.block_definition_id === 'builtin.mpegtssrt_output')?.properties?.['srt_uri'];
  return {
    running: true,
    flowId: flow.id,
    state: flow.gst_state ?? 'unknown',
    group: replayGroupOf(groupId),
    stromPath: STROM_PROXY_PREFIX,
    previewPath: `${STROM_PROXY_PREFIX}/whep/${endpointOf(groupId, 'pvw')}`,
    programPath: `${STROM_PROXY_PREFIX}/whep/${endpointOf(groupId, 'pgm')}`,
    sources,
    previewCamera: await previewCameraOf(strom, flow, groupId, mixer),
    cameras: players.map((b, i) => ({ index: i, label: b.name ?? `Source ${i + 1}`, flowId: flowIdOf(b), key: keys.get(flowIdOf(b) ?? '') ?? null })),
    mixer,
    clipPlayers,
    liveMarginMs: liveMarginMs ?? null,
    srtUri: typeof srt === 'string' ? srt : null,
    outdated: players.length > 0 && (sources.length === 0 || !hasPreview || !hasProgram),
  };
}

export async function removeFlow(strom: StromClient, id: string) {
  await strom.request(`/api/flows/${id}/stop`, { method: 'POST' });
  await strom.request(`/api/flows/${id}`, { method: 'DELETE' });
}

/** Run the replay of a group on Strom: its sources side by side, a preview and a program, the program going out over SRT. */
export async function playbackRoutes(app: FastifyInstance, opts: { services: Services; db?: Db }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const params = z.object({ groupId: z.string().min(1) });
  const error = z.object({ error: z.string() });
  const { strom, tams, oscAccessToken, encoderPreference, liveMarginMs } = opts.services;
  const notReady = 'Set STROM_URL, TAMS_GATEWAY_URL and OSC_ACCESS_TOKEN to run replays.';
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
      description: 'The groups that have a replay on Strom now, in one call: the group ids of the camera players of every flow. Lets a list of replays show which run without asking each one.',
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
          if (isCameraBlock(b.id) && typeof g === 'string' && g.startsWith(prefix)) groups.add(g.slice(prefix.length));
        }
      }
      return { groups: [...groups] };
    } catch (err) {
      return reply.code(502).send({ error: failed(err) });
    }
  });

  r.delete('/groups/:groupId/playback', {
    schema: { tags: ['playback'], description: 'Stop the replay of a group and remove its flow.', params, response: { 200: playbackSchema, 502: error, 503: error } },
  }, async (req, reply) => {
    if (!strom) return reply.code(503).send({ error: notReady });
    try {
      const flow = flowOf(await listFlows(strom), req.params.groupId);
      if (flow) await removeFlow(strom, flow.id);
      return { running: false as const };
    } catch (err) {
      return reply.code(502).send({ error: failed(err) });
    }
  });

  r.put('/groups/:groupId/playback/preview', {
    schema: {
      tags: ['playback'],
      description: 'Put a source in preview, including the one that is on air. It stays off air until it is taken.',
      params, body: z.object({ source: z.number().int().min(0) }),
      response: { 200: mixerSchema, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    if (!strom) return reply.code(503).send({ error: notReady });
    try {
      const flow = flowOf(await listFlows(strom), req.params.groupId);
      if (!flow) return reply.code(404).send({ error: 'This group has no replay running.' });
      if (!hasPreviewMixer(flow)) return reply.code(409).send({ error: 'This replay was started with an older version. Restart it.' });
      const sources = inputCount(flow);
      if (req.body.source >= sources) return reply.code(409).send({ error: `There is no source ${req.body.source + 1}.` });
      await showInPreview(strom, flow, req.body.source);
      return await mixerState(strom, flow);
    } catch (err) {
      return reply.code(502).send({ error: failed(err) });
    }
  });

  r.put('/groups/:groupId/playback/program', {
    schema: {
      tags: ['playback'],
      description: "Cut a source straight to program and leave the preview as it is. Unlike Take, which swaps the preview and the program, the picture in PRV stays: clicking a camera on PGM can show it on both.",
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

  r.post('/groups/:groupId/playback/take', {
    schema: {
      tags: ['playback'],
      description: 'Send the source in preview out as the program, with a cut.',
      params, response: { 200: mixerSchema, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    if (!strom) return reply.code(503).send({ error: notReady });
    try {
      const flow = flowOf(await listFlows(strom), req.params.groupId);
      if (!flow) return reply.code(404).send({ error: 'This group has no replay running.' });
      const now = await mixerState(strom, flow);
      if (now.preview === null || now.program === null) return reply.code(409).send({ error: 'Nothing is in preview.' });
      if (now.preview === now.program) return reply.code(409).send({ error: 'The source in preview is on air already.' });
      // The main mixer takes whatever is on its own preview bus, so put the previewed source there first.
      await strom.request(`${mixerPath(flow)}/preview`, { method: 'PUT', json: { source: { input: now.preview } } });
      const took = await strom.request(`${mixerPath(flow)}/transition`, {
        method: 'POST',
        json: { from_input: now.program, to_input: now.preview, transition_type: 'cut' },
      });
      if (!took.ok) return reply.code(502).send({ error: `Strom would not take: ${JSON.stringify(took.body).slice(0, 160)}` });
      // The take hands the old program back to the main mixer's preview: the preview shows it, as a mixer would.
      const main = await strom.request(`${mixerPath(flow)}/state`);
      const back = num(main.body['preview_input']);
      await showInPreview(strom, flow, back);
      await keepPrvIndependent(strom, flow, req.params.groupId, back, now.preview);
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
  /** The cameras in mixer order: the TAMS flow, the name shown, and the camera key a clip keeps. */
  members: { streamId: string; label: string; key?: string }[];
}

/**
 * Builds and starts the replay flow of a group, replacing one that is running, and puts it on the live edge once it is
 * ready. Throws when Strom cannot be reached or refuses; answers the flow id and the status.
 */
export async function startReplayFlow(services: Services, req: StartRequest, log: (msg: string) => void = () => undefined): Promise<{ flowId: string; status: Playback }> {
  const { strom, oscAccessToken, encoderPreference, liveMarginMs } = services;
  const tams = req.tams ?? services.tams;
  if (!strom || !tams || !oscAccessToken) throw new Error('Set STROM_URL, TAMS_GATEWAY_URL and OSC_ACCESS_TOKEN to run replays.');
  const old = flowOf(await listFlows(strom), req.groupId);
  if (old) await removeFlow(strom, old.id);
  const flow = buildReplayFlow(req, tams.host, encoderPreference);
  const created = await strom.request('/api/flows', { method: 'POST', json: flow });
  const id = ((created.body['flow'] as { id?: string } | undefined)?.id ?? created.body['id']) as string | undefined;
  if (!id) throw new Error(`Strom would not create the replay: ${JSON.stringify(created.body).slice(0, 200)}`);
  await strom.request(`/api/osc/pat/${id}`, { method: 'PUT', json: { pat: oscAccessToken } });
  const started = await strom.request(`/api/flows/${id}/start`, { method: 'POST' });
  if (!started.ok) throw new Error(`Strom would not start the replay (${started.status}).`);
  // A new group starts paused at the first recorded segment. Put it on the live edge without waiting for a browser.
  void goLiveWhenReady(strom, id, replayGroupOf(req.groupId), { marginMs: liveMarginMs, log }).then((r) => (r === 'timeout' ? undefined : startPrv(strom, req.groupId, log, services.prvRetryMs ?? 2000)));
  const flowNow = flowOf(await listFlows(strom), req.groupId);
  return { flowId: id, status: await describe(strom, flowNow, req.groupId, liveMarginMs, new Map(req.members.flatMap((m) => (m.key ? [[m.streamId, m.key] as const] : [])))) };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

/**
 * Put a camera in PRV as soon as the replay can play: the next camera after the first (or the only one), on clip player B, at the
 * cameras' position. From then on PRV always has a time of its own, so its controls and timeline never mirror PGM's (ADR-0007).
 * Waits for clip player B to have a live edge; gives up quietly after a while, which leaves PRV as it was.
 */
async function startPrv(strom: StromClient, groupId: string, log: (m: string) => void, retryMs: number): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const flow = flowOf(await listFlows(strom), groupId);
      const input = flow ? clipInputIn(flow, 'b') : null;
      if (!flow || input === null) return;
      const cameras = (flow.blocks ?? []).filter((b) => isCameraBlock(b.id));
      const index = cameras.length > 1 ? 1 : 0;
      const camera = cameras[index]?.properties?.['source'];
      if (typeof camera !== 'string') return;
      await cueCameraOnB(strom, { flowId: flow.id, groupId, bGroup: clipGroupOf(groupId, 'b'), camera, index });
      await showInPreview(strom, flow, input);
      log(`replay ${flow.id}: PRV shows camera ${index + 1} on clip player B`);
      return;
    } catch (err) {
      if (!(err instanceof PrvCameraError)) return void log(`replay ${groupId}: PRV was not put on a camera: ${err instanceof Error ? err.message : String(err)}`);
      await sleep(retryMs);
    }
  }
}
