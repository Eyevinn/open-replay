import { z } from 'zod';
import type { Db } from '../db/index.js';
import { clipsOnPlayersOf, playerKey } from './clips-on-players.js';
import { camerasGroupOf, clipGroupIn, clipInputIn, flowOf, hasSwitcher, listFlows, programInput, rolesNow, stromFailed } from '../routes/playback.js';
import { fail, type Outcome } from './outcome.js';
import { baseGroupOf } from './replay-flow.js';
import { limits } from './switcher.js';
import { serialised } from './take.js';
import type { Services } from '../services.js';

/** The transport commands the live socket and `POST /groups/:groupId/playback/command` take (ADR-0025). Any other `cmd` is refused. */
export const TRANSPORT_COMMANDS = ['play', 'pause', 'live', 'seek', 'jog', 'cue', 'uncue'] as const;
export type TransportCommand = (typeof TRANSPORT_COMMANDS)[number];

/** A Strom replay command of the seven. Its other fields are Strom's (`to`, `frames`, `speed`, `in`, `out`, ...) and go on as they are: Strom refuses a field it does not know. A cue's `clipId` is this API's: it says which clip the cue is and is not sent on. */
export const transportBody = z.object({ cmd: z.enum(TRANSPORT_COMMANDS), clipId: z.string().min(1).optional() }).passthrough().superRefine((b, ctx) => {
  if (b.cmd === 'cue' && !('in' in b && 'out' in b)) ctx.addIssue({ code: 'custom', message: 'A cue needs `in` and `out` (or, on the socket, a `clipId`).' });
});
export type TransportBody = z.infer<typeof transportBody>;

/** The one reason Strom gave: `{ error, details }`, or `message` on an older build. */
function reasonOf(body: Record<string, unknown>, status: number): string {
  const code = typeof body['error'] === 'string' ? body['error'] : null;
  const reason = typeof body['details'] === 'string' ? body['details'] : typeof body['message'] === 'string' ? body['message'] : null;
  return code && reason && reason !== code ? `${code} (${reason})` : (reason ?? code ?? `status ${status}`);
}

/**
 * Send a transport command to the player on a screen's bus now: the clip player's Strom group when the bus holds the clip input (the cameras then
 * follow it, and `live` to a following group is refused), otherwise the cameras' group. `screenId` is `<id>` (PGM) or `<id>-prv` (PRV).
 *
 * It runs in the replay's queue with the Take and the strip move and reads the roles and the bus there, so a Take in between cannot send it to the
 * wrong group: it can, however, wait behind a Take or a strip move (ADR-0019: 10 s each at most). The answer is Strom's state.
 */
export async function transportCommand(deps: { services: Services; db?: Db }, screenId: string, input: unknown): Promise<Outcome<Record<string, unknown>>> {
  const { strom } = deps.services;
  if (!strom) return fail(503, 'Set STROM_URL and TAMS_GATEWAY_URL (and OSC_ACCESS_TOKEN when the gateway is on OSC) to run replays.');
  const parsed = transportBody.safeParse(input);
  if (!parsed.success) return fail(400, parsed.error.issues.map((i) => `${i.path.join('.') || 'cmd'}: ${i.message}`).join('; '));
  const body = parsed.data;
  try {
    return await serialised<Outcome<Record<string, unknown>>>(baseGroupOf(screenId), async () => {
      const flow = flowOf(await listFlows(strom), screenId);
      if (!flow) return fail(404, 'This group has no replay running.');
      if (!hasSwitcher(flow)) return fail(409, 'This replay was started before the one switcher: start it again.');
      const roles = await rolesNow(deps.db, strom, flow, screenId);
      const clipInput = clipInputIn(flow, roles.side, 'a');
      const onClip = clipInput !== null && clipInput === (await programInput(strom, flow, roles));
      const group = onClip ? clipGroupIn(flow, roles.side) : camerasGroupOf(flow, roles.side);
      if (typeof group !== 'string') return fail(409, 'This replay has no player for that screen. Start it again.');
      const { clipId, ...withoutClip } = body;
      const json = body.cmd === 'cue' ? withoutClip : body;
      const r = await strom.request(`/api/replay/${flow.id}/${encodeURIComponent(group)}/command`, { method: 'POST', json, timeoutMs: limits.requestMs });
      if (!r.ok) return fail(r.status === 409 ? 409 : r.status === 400 ? 400 : 502, `Strom refused ${body.cmd} on ${group}: ${reasonOf(r.body, r.status)}`);
      if (onClip && (body.cmd === 'cue' || body.cmd === 'uncue' || body.cmd === 'live')) {
        const inT = (body as { in?: { t?: unknown } }).in?.t;
        clipsOnPlayersOf(deps.services).put(playerKey(flow.id, group), body.cmd === 'cue' ? (clipId ?? null) : null, typeof inT === 'string' ? inT : null);
      }
      return { ok: true, value: r.body };
    });
  } catch (err) {
    return fail(502, stromFailed(err));
  }
}
