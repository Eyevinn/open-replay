import { PRV_CAMERA_REF, replayGroupOf } from './replay-flow.js';
import { StromReplayLink } from './replay-link.js';
import type { StromClient } from './strom.js';

/** The camera cannot be put in PRV yet (a player has no position or live edge); trying again in a moment may work. */
export class PrvCameraError extends Error {}

/** How far past the live edge the cue's Out is put: a cue's Out may lie ahead of a growing recording, and play then follows the edge. */
const OUT_AHEAD_NS = 3_600_000_000_000n;

export interface PrvCamera {
  flowId: string;
  groupId: string;
  /** The replay group of clip player B. */
  bGroup: string;
  /** The camera's source, `tams+https://<gateway>/flows/<flow id>`. */
  camera: string;
  /** The camera's index, which the cue's ref carries. */
  index: number;
  /** Where to start (nanoseconds on the group's axis). The cameras' replay cursor when left out. */
  at?: string;
  /** Play at 1x from there. Left out: play when the cameras' replay is live or playing. */
  play?: boolean;
}

/**
 * Cue clip player B on a camera, for PRV (ADR-0007): over the whole recording, with an Out far past the live edge, parked at
 * the cameras' position. The cue spans the recording so that stepping and scrubbing back on PRV stays inside it: a seek out of
 * the cue drops it, and with it the ref that says PRV is on a camera. Throws `PrvCameraError` when a player is not ready yet.
 */
export async function cueCameraOnB(strom: StromClient, p: PrvCamera): Promise<{ at: string; playing: boolean }> {
  const pgm = await strom.request(`/api/replay/${p.flowId}/${encodeURIComponent(replayGroupOf(p.groupId))}/state`);
  const motion = pgm.body['motion'] as { live?: unknown; speed?: unknown; cursor?: { at?: { t?: unknown } } } | null | undefined;
  const cursor = typeof motion?.cursor?.at?.t === 'string' ? motion.cursor.at.t : null;
  const link = new StromReplayLink(strom, p.flowId, p.bGroup);
  const bState = await strom.request(`/api/replay/${p.flowId}/${encodeURIComponent(p.bGroup)}/state`);
  const range = bState.body['range'] as { start?: { t?: unknown }; live_edge?: { t?: unknown } } | null | undefined;
  const edge = range?.live_edge?.t;
  const start = typeof range?.start?.t === 'string' ? range.start.t : null;
  if (typeof edge !== 'string') throw new PrvCameraError('Clip player B is not ready yet: it has no live edge. Try again in a moment.');
  const at = p.at ?? cursor;
  if (!at) throw new PrvCameraError("The cameras' replay is not ready yet: it has no position. Try again in a moment.");
  // Never start past what is recorded.
  const inT = BigInt(at) > BigInt(edge) ? edge : at;
  // PRV moves when the cameras' replay does: live, or playing a few seconds behind the edge (which Strom no longer calls live).
  const play = p.play ?? (motion?.live === true || (typeof motion?.speed === 'number' && motion.speed > 0));
  await link.cue({ source: p.camera, in: start && BigInt(start) < BigInt(inT) ? start : inT, out: (BigInt(edge) + OUT_AHEAD_NS).toString(), speed: 1, end_action: 'freeze', client_ref: `${PRV_CAMERA_REF}${p.index}` });
  await link.seek(inT);
  if (play) await link.play(1);
  return { at: inT, playing: play };
}
