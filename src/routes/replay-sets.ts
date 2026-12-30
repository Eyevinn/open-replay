import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { DocumentScope } from 'nano';
import { z } from 'zod';
import { isConflict, isNotFound, type Db } from '../db/index.js';
import { clipEndAction, readSelector, replaySetInput, replaySetPatch, replaySetSchema, selectorSchema, setReport, type ClipEndAction, type ReplaySetDoc } from '../db/replay-set-types.js';
import { checkSet } from '../lib/replay-set.js';
import type { Connections } from '../lib/tams-connections.js';
import type { Services } from '../services.js';
import { moveStrip, serialised, swapBuses } from '../lib/take.js';
import { sideOfScreen } from '../lib/roles.js';
import type { Screen, Side } from '../lib/replay-flow.js';
import { fail, type Outcome } from '../lib/outcome.js';
import { hasLayer, setKeyerLayer, type Layer } from '../lib/graphics-keyer.js';
import { layerAddresses, loadGraphic } from '../lib/graphics-store.js';
import { limits } from '../lib/switcher.js';
import type { ReplayHub } from '../lib/replay-hub.js';
import type { InPoint } from '../lib/replay-state.js';
import { taiNs } from '../db/types.js';
import { StromTooOldError, type StromClient } from '../lib/strom.js';
import { cameraCount, flowOf, hasSwitcher, listFlows, startReplayFlow, stopReplay, stromFailed, type StromFlow } from './playback.js';

const error = z.object({ error: z.string() });
const idParams = z.object({ id: z.string().min(1) });
/** The waiting In point, as the route and the socket take it. */
export const inPointShape = z.object({ t: taiNs, at: z.number().finite().nonnegative() });
const notReady = 'Set TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to read a TAMS store.';

function toApi(doc: ReplaySetDoc) {
  const { _id, _rev, type: _type, ...rest } = doc;
  return { ...rest, selector: readSelector(rest.selector), saved: rest.saved !== false, dsk1: rest.dsk1 ?? null, dsk2: rest.dsk2 ?? null, onAir: rest.onAir === 'b' ? ('b' as const) : ('a' as const), clipEndAction: rest.clipEndAction ?? ('freeze' as const), id: _id, rev: _rev ?? '' };
}

/**
 * Replay sets (ADR-0006): how a replay finds its cameras. A set stores a selector (a tag, or named TAMS flows); its cameras are found in the store each time and checked before a replay starts. The set's id is the
 * replay's group id, so marks, clips and playlists keep using `groupId`.
 */
export async function replaySetRoutes(app: FastifyInstance, opts: { db: Db; services: Services; connections: Connections; hub: ReplayHub }) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const docs = opts.db.docs as unknown as DocumentScope<ReplaySetDoc>;
  const { strom, oscAccessToken } = opts.services;
  const { connections } = opts;
  /** The store a set reads: the connection it was made on, else the Default. */
  const storeOf = (set: Pick<ReplaySetDoc, 'connectionId'>) => connections.clientFor(set.connectionId);
  const storeFailed = (err: unknown) => `The store could not be read: ${err instanceof Error ? err.message : String(err)}`;

  /** Why a layer's graphic cannot be used, or null. */
  const unknownGraphic = async (...ids: (string | null | undefined)[]) => {
    for (const id of ids) if (id && !(await loadGraphic(opts.db, id))) return `There is no graphic ${id}.`;
    return null;
  };

  const load = (id: string): Promise<ReplaySetDoc | null> => loadSet(opts.db, id);

  r.get('/replay-sets', {
    schema: { tags: ['replay-sets'], response: { 200: z.array(replaySetSchema) } },
  }, async () => {
    const found = await docs.find({ selector: { type: 'replay-set', createdAt: { $gt: null } }, sort: [{ type: 'desc' }, { createdAt: 'desc' }], limit: 200 });
    return found.docs.map(toApi);
  });

  r.post('/replay-sets', {
    schema: { tags: ['replay-sets'], body: replaySetInput, response: { 201: replaySetSchema, 400: error, 503: error } },
  }, async (req, reply) => {
    const unknown = await unknownGraphic(req.body.dsk1, req.body.dsk2);
    if (unknown) return reply.code(400).send({ error: unknown });
    const tams = await connections.clientFor(req.body.connectionId);
    if (!tams) return reply.code(req.body.connectionId ? 400 : 503).send({ error: req.body.connectionId ? 'That TAMS connection does not exist, or it is an OSC gateway and no OSC access token is set.' : notReady });
    const now = new Date().toISOString();
    const doc: ReplaySetDoc = { _id: `rs-${randomUUID().slice(0, 8)}`, type: 'replay-set', name: req.body.name, gateway: tams.host, selector: req.body.selector, cameras: req.body.cameras, ...(req.body.connectionId && req.body.connectionId !== 'default' ? { connectionId: req.body.connectionId } : {}), ...(req.body.outputUri ? { outputUri: req.body.outputUri } : {}), ...(req.body.saved ? {} : { saved: false }), ...(req.body.dsk1 ? { dsk1: req.body.dsk1 } : {}), ...(req.body.dsk2 ? { dsk2: req.body.dsk2 } : {}), createdAt: now, updatedAt: now };
    const saved = await docs.insert(doc);
    return reply.code(201).send(toApi({ ...doc, _rev: saved.rev }));
  });

  r.get('/replay-sets/:id', {
    schema: { tags: ['replay-sets'], params: idParams, response: { 200: replaySetSchema, 404: error } },
  }, async (req, reply) => {
    const doc = await load(req.params.id);
    return doc ? toApi(doc) : reply.code(404).send({ error: 'not found' });
  });

  r.patch('/replay-sets/:id', {
    schema: { tags: ['replay-sets'], description: 'Rename a set, edit its cameras (a label and an offset each), change its selector, set or remove its output (`outputUri`, `null` removes it), keep it (`saved`) or put graphics on its layers (`dsk1`, `dsk2`; `null` takes one off; refused with 409 while the replay runs). A new selector is used the next time the set is resolved or started; a replay that is running keeps the cameras it started with. The cameras are kept by key.', params: idParams, body: replaySetPatch, response: { 200: replaySetSchema, 400: error, 404: error, 409: error, 502: error } },
  }, async (req, reply) => {
    const { rev, ...patch } = req.body;
    const unknown = await unknownGraphic(patch.dsk1, patch.dsk2);
    if (unknown) return reply.code(400).send({ error: unknown });
    const apply = async (): Promise<Outcome<ReturnType<typeof toApi>, 404 | 409 | 502>> => {
      const cur = await load(req.params.id);
      if (!cur) return fail(404, 'not found');
      if (rev !== undefined && rev !== cur._rev) return fail(409, 'changed since it was read, reload and retry');
      const dsk1 = patch.dsk1 === undefined ? cur.dsk1 : (patch.dsk1 ?? undefined);
      const dsk2 = patch.dsk2 === undefined ? cur.dsk2 : (patch.dsk2 ?? undefined);
      if (strom && (dsk1 !== cur.dsk1 || dsk2 !== cur.dsk2)) {
        try {
          if (flowOf(await listFlows(strom), cur._id)) return fail(409, 'The graphics of a replay cannot be changed while it runs. Stop the replay first.');
        } catch (err) {
          return fail(502, stromFailed(err));
        }
      }
      const { outputUri: _old, dsk1: _one, dsk2: _two, ...rest } = cur;
      const outputUri = patch.outputUri === undefined ? cur.outputUri : (patch.outputUri ?? undefined);
      const next: ReplaySetDoc = { ...rest, ...(outputUri !== undefined ? { outputUri } : {}), ...(dsk1 ? { dsk1 } : {}), ...(dsk2 ? { dsk2 } : {}), ...(patch.selector !== undefined ? { selector: patch.selector } : {}), ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.cameras !== undefined ? { cameras: patch.cameras } : {}), ...(patch.saved !== undefined ? { saved: patch.saved } : {}), updatedAt: new Date().toISOString() };
      try {
        const saved = await docs.insert(next);
        return { ok: true, value: toApi({ ...next, _rev: saved.rev }) };
      } catch (err) {
        if (isConflict(err)) return fail(409, 'conflict, retry');
        throw err;
      }
    };
    // A change of graphics takes its turn in the replay's queue, so it cannot fall between a start's read of the set and its flow.
    const out = patch.dsk1 === undefined && patch.dsk2 === undefined ? await apply() : await serialised(req.params.id, apply);
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    return out.value;
  });

  r.delete('/replay-sets/:id', {
    schema: { tags: ['replay-sets'], description: 'Delete a set. A replay running from it is stopped first (as Stop replay does); if the stop fails, or Strom cannot be reached, nothing is deleted and the answer is 502. Without a Strom configured nothing can be running and the set is just deleted.', params: idParams, response: { 204: z.null(), 404: error, 502: error } },
  }, async (req, reply) => {
    const cur = await load(req.params.id);
    if (!cur) return reply.code(404).send({ error: 'not found' });
    // Stop first; the document goes only when the stop succeeded.
    if (strom) {
      try {
        await stopReplay(opts.services, strom, cur._id);
      } catch (err) {
        return reply.code(502).send({ error: stromFailed(err) });
      }
    }
    await docs.destroy(cur._id, cur._rev!);
    return reply.code(204).send(null);
  });

  // A selector can be tried before it is saved: the New replay screen shows what it finds.
  r.post('/replay-sets/resolve', {
    schema: { tags: ['replay-sets'], description: 'Find the cameras of a selector and check them, without saving anything.', body: z.object({ selector: selectorSchema, connectionId: z.string().min(1).optional() }), response: { 200: setReport, 502: error, 503: error } },
  }, async (req, reply) => {
    const tams = await connections.clientFor(req.body.connectionId);
    if (!tams) return reply.code(503).send({ error: notReady });
    try {
      return (await checkSet(tams, { selector: req.body.selector, cameras: {} })).report;
    } catch (err) {
      return reply.code(502).send({ error: storeFailed(err) });
    }
  });

  r.post('/replay-sets/:id/resolve', {
    schema: { tags: ['replay-sets'], description: 'Find the cameras of a set and check them, without starting anything.', params: idParams, response: { 200: setReport, 404: error, 502: error, 503: error } },
  }, async (req, reply) => {
    const set = await load(req.params.id);
    if (!set) return reply.code(404).send({ error: 'not found' });
    const tams = await storeOf(set);
    if (!tams) return reply.code(503).send({ error: notReady });
    try {
      return (await checkSet(tams, set)).report;
    } catch (err) {
      return reply.code(502).send({ error: storeFailed(err) });
    }
  });

  r.put('/replay-sets/:id/playback', {
    schema: {
      tags: ['replay-sets'],
      description: 'Start the replay of a set, replacing one that is running. Without `srtUri` the flow has no SRT output: the program is only on the replay page. The cameras are found and checked first; when any camera fails, nothing is started and the answer is 409 with the report. When Strom lacks the two-bus strip switcher (`buses`, `strip_sets`, `audio`), nothing is started either and the answer is 409 with a message and no report; when the block definition of Strom cannot be read the answer is 502. Takes about 10 seconds to come up.',
      params: idParams,
      body: z.object({
        srtUri: z.string().regex(/^srt:\/\/\S+$/, 'An SRT address, such as srt://127.0.0.1:5031?mode=caller').optional(),
        liveMarginMs: z.number().int().min(0).max(10_000).optional().describe('How far behind the live edge the replay plays, in ms. Without it the backend default (REPLAY_LIVE_MARGIN_MS) is used.'),
      }),
      response: { 200: z.object({ flowId: z.string(), cameras: z.array(z.object({ key: z.string(), label: z.string(), flowId: z.string() })), warning: z.string().optional() }), 404: error, 409: z.object({ error: z.string(), report: setReport.optional() }), 502: error, 503: error },
    },
  }, async (req, reply) => {
    if (!strom) return reply.code(503).send({ error: 'Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to run replays.' });
    const set = await load(req.params.id);
    if (!set) return reply.code(404).send({ error: 'not found' });
    const tams = await storeOf(set);
    if (!tams) return reply.code(503).send({ error: 'Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to run replays.' });
    if (tams.isOsc && !oscAccessToken) return reply.code(503).send({ error: 'Set OSC_ACCESS_TOKEN to run replays on an OSC gateway.' });
    let checked;
    try {
      checked = await checkSet(tams, set);
    } catch (err) {
      return reply.code(502).send({ error: storeFailed(err) });
    }
    if (!checked.report.ok) return reply.code(409).send({ error: 'The replay was not started: a camera failed the check.', report: checked.report });

    const cameras = checked.resolved.cameras.map((c) => ({ key: c.key, label: c.label, flowId: c.flowId }));
    try {
      const { flowId } = await startReplayFlow(opts.services, { groupId: set._id, name: set.name, onAir: set.onAir === 'b' ? 'b' : 'a', tams, srtUri: req.body.srtUri, liveMarginMs: req.body.liveMarginMs, graphics: () => layerAddresses(opts.db, set._id), members: cameras.map((c) => ({ streamId: c.flowId, label: c.label, key: c.key })) }, (m) => req.log.info(m));
      // Remember which camera key each running camera has, so the status can say it. A set edited meanwhile is read again.
      let saved = false;
      for (let attempt = 0; attempt < 2 && !saved; attempt++) {
        const cur = (await load(set._id)) ?? set;
        try {
          await docs.insert({ ...cur, running: { flowId, cameras } });
          saved = true;
        } catch (err) {
          if (!isConflict(err)) throw err;
        }
      }
      if (!saved) {
        // The replay runs; only the camera keys are not stored (a set edited at the same moment twice).
        req.log.warn({ flowId, set: set._id }, 'replay start: the set changed twice while it was being saved; the running cameras were not stored');
        return { flowId, cameras, warning: 'The replay is running, but its camera keys could not be saved because the set was changed at the same time. The status will not name them until it is started again.' };
      }
      return { flowId, cameras };
    } catch (err) {
      // A Strom that lacks the switcher's properties: nothing was created, and there is no camera report to send.
      if (err instanceof StromTooOldError) return reply.code(409).send({ error: err.message });
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  const takeReply = z.object({
    /** The group on air now (PGM), and the one in preview. */
    onAir: z.enum(['a', 'b']),
    /** Which group holds each screen's role now. */
    roles: z.object({ pgm: z.enum(['a', 'b']), prv: z.enum(['a', 'b']) }),
  });
  const stripReply = z.object({ screen: z.enum(['pgm', 'prv']), side: z.enum(['a', 'b']), stripSet: z.number().int() });

  r.post('/replay-sets/:id/take', {
    schema: {
      tags: ['replay-sets'],
      description: 'Take (ADR-0019): swap what is on program and in preview. ONE call to the replay flow\'s switcher sets `program` to what preview showed and `preview` to what program showed, and `onAir` is flipped to the group that owns the input now on program (see `switcher.ts`) and kept. A cut only; nothing is re-cued, and the group that left air keeps doing what it was doing. Every call to Strom has a 10 s timeout: when Strom does not answer the answer is 502 and the next Take can run. Takes of one replay run one at a time. 409 when the replay is not running, is of an older layout, or its flow is not playing. The strip is not moved: ask for it with PUT strip.',
      params: idParams,
      response: { 200: takeReply, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    const out = await takeReplay(opts, req.params.id, (m) => req.log.warn(m));
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    return out.value;
  });

  r.put('/replay-sets/:id/strip', {
    schema: {
      tags: ['replay-sets'],
      description: 'Move the replay\'s one strip (the cameras shown as tiles under a screen) to the group that holds a screen\'s role now: `strip_set` 0 for group a, 1 for group b. The Studio calls it when the screen it views changes, and after a Take (the roles moved). The strip video is the same stream; only its cameras change. Same timeouts and queue as the Take. 409 as for the Take.',
      params: idParams,
      body: z.object({ screen: z.enum(['pgm', 'prv']) }),
      response: { 200: stripReply, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    const out = await moveStripTo(opts, req.params.id, req.body.screen);
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    return out.value;
  });

  r.put('/replay-sets/:id/active-screen', {
    schema: {
      tags: ['replay-sets'],
      description: 'Set the active screen of the replay set (ADR-0025): the screen the operators work on. It is shared: every client on the replay\'s state socket (`/replay-sets/:id/ws`) hears it as a `change` of `activeScreen`, last writer wins, and it is kept in memory only (`prv` after a restart). It moves the strip to the group that holds the screen\'s role, as `PUT strip` does (same queue, timeouts and 409), and is not set when the strip could not be moved.',
      params: idParams,
      body: z.object({ screen: z.enum(['pgm', 'prv']) }),
      response: { 200: stripReply, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    const out = await setActiveScreen(opts, req.params.id, req.body.screen);
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    return out.value;
  });

  r.put('/replay-sets/:id/set-speed', {
    schema: {
      tags: ['replay-sets'],
      description: 'Set the speed the dial of a screen is set to (ADR-0025): a factor, 1 is real time, negative is backwards. It is only stored and shared (`screens.*.setSpeed` on the state socket); nothing is sent to the player. It belongs to the group on the screen, so a Take moves it. Last writer wins; in memory only. 1 again when the group\'s player reaches live and after a stop and start.',
      params: idParams,
      body: z.object({ screen: z.enum(['pgm', 'prv']), speed: z.number().finite() }),
      response: { 200: z.object({ screen: z.enum(['pgm', 'prv']), side: z.enum(['a', 'b']), speed: z.number() }), 404: error },
    },
  }, async (req, reply) => {
    const out = await setScreenSpeed(opts, req.params.id, req.body.screen, req.body.speed);
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    return out.value;
  });

  r.put('/replay-sets/:id/clip-end-action', {
    schema: {
      tags: ['replay-sets'],
      description: 'Set "At clip end" of the replay set (ADR-0025): `freeze` (the default), `loop` or `live`. One per replay set, last writer wins, saved with the set, so it survives a restart. It is shared (`clipEndAction` on the state socket). A clip cued with no `endAction` uses it; a clip already cued is not changed.',
      params: idParams,
      body: z.object({ endAction: clipEndAction }),
      response: { 200: z.object({ endAction: clipEndAction }), 404: error },
    },
  }, async (req, reply) => {
    const out = await setClipEndAction(opts, req.params.id, req.body.endAction);
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    return out.value;
  });

  r.put('/replay-sets/:id/dsk', {
    schema: {
      tags: ['replay-sets'],
      description: 'Turn a graphic layer (1 or 2) of a running replay on or off. Both are off when a replay starts. Shared: every client on the state socket hears it as a `change` of `graphics`. 409 when the replay is not running, is not playing, or was started without a graphic on the layer.',
      params: idParams,
      body: z.object({ layer: dskLayer, enabled: z.boolean() }),
      response: { 200: dskReply, 404: error, 409: error, 502: error, 503: error },
    },
  }, async (req, reply) => {
    const out = await setDskLayer(opts, req.params.id, req.body.layer, req.body.enabled);
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    return out.value;
  });

  const inPointReply = z.object({ inPoint: inPointShape.nullable() });

  r.put('/replay-sets/:id/in-point', {
    schema: {
      tags: ['replay-sets'],
      description: 'Set the waiting In point of the replay set (ADR-0025): one per replay set, not per screen; a second one replaces it. It is shared (`inPoint` on the state socket) and kept in memory only. It is cleared by `DELETE`, or when a clip of this replay set is created (`POST /clips`) with this `inT`.',
      params: idParams,
      body: inPointShape,
      response: { 200: inPointReply, 404: error },
    },
  }, async (req, reply) => {
    const out = await setInPoint(opts, req.params.id, req.body);
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    return out.value;
  });

  r.delete('/replay-sets/:id/in-point', {
    schema: {
      tags: ['replay-sets'],
      description: 'Clear the waiting In point of the replay set. Not an error when there is none.',
      params: idParams,
      response: { 200: inPointReply, 404: error },
    },
  }, async (req, reply) => {
    const out = await clearInPoint(opts, req.params.id);
    if (!out.ok) return reply.code(out.status).send({ error: out.error });
    return out.value;
  });
}

/** A graphic layer as the route and the socket take it. */
export const dskLayer = z.union([z.literal(1), z.literal(2)]);
const dskReply = z.object({ layer: dskLayer, enabled: z.boolean() });

type SetDeps = { db: Db; services: Services };
type SetStatus = 404 | 409 | 502 | 503;
const rolesOf = (onAir: Side) => ({ pgm: onAir, prv: onAir === 'a' ? ('b' as const) : ('a' as const) });
const failure = (err: unknown) => fail(502, err instanceof Error ? err.message : String(err));
const noStrom = () => fail(503, 'Set STROM_URL to run replays.');

async function loadSet(db: Db, id: string): Promise<ReplaySetDoc | null> {
  try {
    const doc = await (db.docs as unknown as DocumentScope<ReplaySetDoc>).get(id);
    return doc.type === 'replay-set' ? { ...doc, selector: readSelector(doc.selector) } : null;
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

/** A running replay of the current layout, or why not (a 409). */
async function runningFlow(strom: StromClient, id: string): Promise<Outcome<StromFlow, 409>> {
  const flow = flowOf(await listFlows(strom), id);
  if (!flow) return fail(409, 'This replay is not running.');
  if (!hasSwitcher(flow)) return fail(409, 'This replay was started before the one switcher (ADR-0019): start it again.');
  if (!/^playing$/i.test(flow.gst_state ?? '')) return fail(409, `The replay flow is not playing (${flow.gst_state ?? 'unknown'}).`);
  return { ok: true, value: flow };
}

/** Whether a replay set exists (a live socket is only opened for one). */
export async function setExists(db: Db, id: string): Promise<boolean> {
  return (await loadSet(db, id)) !== null;
}

/** The body of `POST /replay-sets/:id/take`, which the live socket (ADR-0025) calls as well. */
export async function takeReplay(deps: SetDeps, id: string, warn: (m: string | object, msg?: string) => void = () => undefined): Promise<Outcome<z.infer<typeof takeReplyShape>, SetStatus>> {
  const { strom } = deps.services;
  if (!strom) return noStrom();
  const docs = deps.db.docs as unknown as DocumentScope<ReplaySetDoc>;
  const outcome = await serialised<Outcome<Side, SetStatus>>(id, async () => {
    const set = await loadSet(deps.db, id);
    if (!set) return fail(404, 'not found');
    try {
      const running = await runningFlow(strom, id);
      if (!running.ok) return running;
      const flow = running.value;
      // `onAir` in the document is the truth the screens are mapped by; it is derived again from what the program shows after the swap.
      const was: Side = set.onAir === 'b' ? 'b' : 'a';
      const cameras = cameraCount(flow);
      const swapped = await swapBuses(strom, flow.id, cameras, was);
      try {
        for (let attempt = 0; attempt < 3; attempt++) {
          const cur = (await loadSet(deps.db, id)) ?? set;
          try {
            await docs.insert({ ...cur, onAir: swapped.onAir });
            break;
          } catch (err) {
            if (!isConflict(err) || attempt === 2) throw err;
          }
        }
      } catch (err) {
        // The roles could not be kept: swap back, so what Strom shows and what the screens are mapped by still agree.
        await swapBuses(strom, flow.id, cameras, swapped.onAir).catch((e: unknown) => warn({ err: e instanceof Error ? e.message : String(e) }, 'take: could not swap back after the roles could not be kept; the status will follow Strom\'s program'));
        throw err;
      }
      return { ok: true, value: swapped.onAir };
    } catch (err) {
      return failure(err);
    }
  }).catch(failure); // the work as a whole ran out of time: a 502, and the queue is free
  if (!outcome.ok) return outcome;
  return { ok: true, value: { onAir: outcome.value, roles: rolesOf(outcome.value) } };
}
const takeReplyShape = z.object({ onAir: z.enum(['a', 'b']), roles: z.object({ pgm: z.enum(['a', 'b']), prv: z.enum(['a', 'b']) }) });

/** The body of `PUT /replay-sets/:id/strip`: move the strip to the group that holds a screen's role now. */
export async function moveStripTo(deps: SetDeps, id: string, screen: Screen): Promise<Outcome<{ screen: Screen; side: Side; stripSet: number }, SetStatus>> {
  const { strom } = deps.services;
  if (!strom) return noStrom();
  const outcome = await serialised<Outcome<{ side: Side; stripSet: number }, SetStatus>>(id, async () => {
    const set = await loadSet(deps.db, id);
    if (!set) return fail(404, 'not found');
    try {
      const running = await runningFlow(strom, id);
      if (!running.ok) return running;
      const side = sideOfScreen(screen, set.onAir === 'b' ? 'b' : 'a');
      const stripSet = await moveStrip(strom, running.value.id, side);
      return { ok: true, value: { side, stripSet } };
    } catch (err) {
      return failure(err);
    }
  }).catch(failure);
  if (!outcome.ok) return outcome;
  return { ok: true, value: { screen, ...outcome.value } };
}

/**
 * The body of `PUT /replay-sets/:id/active-screen` (ADR-0025), which the live socket calls as well: move the strip as `moveStripTo` does and, when that
 * worked, keep the screen as the replay set's active one, which the hub pushes to every client. Last writer wins.
 */
export async function setActiveScreen(deps: SetDeps & { hub: ReplayHub }, id: string, screen: Screen): Promise<Outcome<{ screen: Screen; side: Side; stripSet: number }, SetStatus>> {
  const out = await moveStripTo(deps, id, screen);
  if (out.ok) deps.hub.setActiveScreen(id, screen);
  return out;
}

/**
 * The body of `PUT /replay-sets/:id/set-speed` (ADR-0025), which the live socket calls as well: keep the set speed of the group that holds the
 * screen's role, which the hub pushes to every client. Only stored: nothing goes to Strom, so the replay need not be running.
 */
export async function setScreenSpeed(deps: SetDeps & { hub: ReplayHub }, id: string, screen: Screen, speed: number): Promise<Outcome<{ screen: Screen; side: Side; speed: number }, 404>> {
  const set = await loadSet(deps.db, id);
  if (!set) return fail(404, 'not found');
  const side = sideOfScreen(screen, set.onAir === 'b' ? 'b' : 'a');
  deps.hub.setSetSpeed(id, side, speed);
  return { ok: true, value: { screen, side, speed } };
}

/** The body of `PUT /replay-sets/:id/clip-end-action`, which the live socket calls as well: save it with the set, then tell its clients. */
export async function setClipEndAction(deps: SetDeps & { hub: ReplayHub }, id: string, endAction: ClipEndAction): Promise<Outcome<{ endAction: ClipEndAction }, 404>> {
  const docs = deps.db.docs as unknown as DocumentScope<ReplaySetDoc>;
  for (let attempt = 0; ; attempt++) {
    const set = await loadSet(deps.db, id);
    if (!set) return fail(404, 'not found');
    try {
      await docs.insert({ ...set, clipEndAction: endAction });
      break;
    } catch (err) {
      if (!isConflict(err) || attempt >= 2) throw err;
    }
  }
  deps.hub.setClipEndAction(id, endAction);
  return { ok: true, value: { endAction } };
}

/** The body of `PUT /replay-sets/:id/in-point`, which the live socket calls as well. Only stored: the replay need not be running. */
export async function setInPoint(deps: SetDeps & { hub: ReplayHub }, id: string, point: InPoint): Promise<Outcome<{ inPoint: InPoint | null }, 404>> {
  if (!(await loadSet(deps.db, id))) return fail(404, 'not found');
  const inPoint = { t: point.t, at: point.at };
  deps.hub.setInPoint(id, inPoint);
  return { ok: true, value: { inPoint } };
}

/** The body of `DELETE /replay-sets/:id/in-point`, which the live socket calls as well. */
export async function clearInPoint(deps: SetDeps & { hub: ReplayHub }, id: string): Promise<Outcome<{ inPoint: InPoint | null }, 404>> {
  if (!(await loadSet(deps.db, id))) return fail(404, 'not found');
  deps.hub.setInPoint(id, null);
  return { ok: true, value: { inPoint: null } };
}

/** The body of `PUT /replay-sets/:id/dsk`, which the live socket calls as well: show or hide a layer, keep it with the set and tell its clients. */
export async function setDskLayer(deps: SetDeps & { hub: ReplayHub }, id: string, layer: Layer, enabled: boolean): Promise<Outcome<{ layer: Layer; enabled: boolean }, SetStatus>> {
  const { strom } = deps.services;
  if (!strom) return noStrom();
  const docs = deps.db.docs as unknown as DocumentScope<ReplaySetDoc>;
  return serialised<Outcome<{ layer: Layer; enabled: boolean }, SetStatus>>(id, async () => {
    if (!(await loadSet(deps.db, id))) return fail(404, 'not found');
    const running = await runningFlow(strom, id);
    if (!running.ok) return running;
    const flow = running.value;
    if (!hasLayer(flow.blocks, layer)) return fail(409, `This replay was started without a graphic on DSK ${layer}.`);
    await setKeyerLayer(strom, flow.id, layer, enabled, limits.requestMs);
    for (let attempt = 0; ; attempt++) {
      const set = await loadSet(deps.db, id);
      if (!set) return fail(404, 'not found');
      const before = set.layersOn?.flowId === flow.id ? set.layersOn : { dsk1: false, dsk2: false };
      const layersOn = { dsk1: before.dsk1, dsk2: before.dsk2, [`dsk${layer}`]: enabled, flowId: flow.id };
      try {
        await docs.insert({ ...set, layersOn });
        deps.hub.setLayersOn(id, layersOn);
        return { ok: true, value: { layer, enabled } };
      } catch (err) {
        if (!isConflict(err) || attempt >= 2) throw err;
      }
    }
  }).catch(failure);
}
