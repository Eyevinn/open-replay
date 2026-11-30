import { z } from 'zod';

/**
 * A replay set (ADR-0006): how a replay finds its cameras. The cameras themselves are not stored: they are
 * resolved from the selector in the TAMS store each time a replay starts. The set's id is the replay's group id,
 * so marks, clips and playlists keep using `groupId`.
 *
 * Only what the operator edited is stored with the set: a label and a sync offset per camera, under the camera key.
 */

const name = z.string().min(1).max(200);

/** `key=value`, as the TAMS gateway's `tag.<key>=<value>` filter takes it. No commas: Open Live strips them from tag values. */
const tagPair = z.string().regex(/^[^=\s,]+=[^,\n]+$/, 'key=value, without commas');

export const selectorSchema = z.discriminatedUnion('kind', [
  /** Every flow carrying one tag, for example `replay_group=Final`, or `production=<id>` for what a production recorded. */
  z.object({ kind: z.literal('tag'), tag: tagPair }),
  /** TAMS flows named one by one. */
  z.object({ kind: z.literal('endpoints'), flowIds: z.array(z.string().min(1).max(100)).min(1).max(14) }),
]);
export type Selector = z.infer<typeof selectorSchema>;

/**
 * A set saved before ADR-0006 was amended named an Open Live production. That selected the flows tagged `production=<id>`, which is
 * exactly a tag selector, so it is read as one. Anything else is returned as it is.
 */
export function readSelector(raw: unknown): Selector {
  const s = raw as { kind?: string; productionId?: string } & Record<string, unknown>;
  if (s?.kind === 'production' && typeof s.productionId === 'string') return { kind: 'tag', tag: `production=${s.productionId}` };
  return raw as Selector;
}

export const cameraEdit = z.object({
  label: z.string().min(1).max(100).optional(),
  /** Sync offset in ms, positive later. Stored; not yet sent to Strom. */
  offsetMs: z.number().int().min(-86_400_000).max(86_400_000).optional(),
});
export type CameraEdit = z.infer<typeof cameraEdit>;

export const replaySetInput = z.object({
  name,
  selector: selectorSchema,
  /** Edits by camera key (the `angle` tag, `video_in_N` for what Open Live recorded, else the flow id). */
  cameras: z.record(z.string().min(1).max(100), cameraEdit).default({}),
});
export const replaySetPatch = z.object({
  name: name.optional(),
  cameras: z.record(z.string().min(1).max(100), cameraEdit).optional(),
  rev: z.string().optional(),
});

/** What the last start used, so the status can say which camera key each running camera has. */
export const runningSchema = z.object({
  flowId: z.string(),
  cameras: z.array(z.object({ key: z.string(), label: z.string(), flowId: z.string() })),
});

export const replaySetSchema = z.object({
  id: z.string(),
  rev: z.string(),
  name,
  /** The TAMS gateway host the set reads, fixed when the set is made: one gateway per set. */
  gateway: z.string(),
  selector: selectorSchema,
  cameras: z.record(z.string(), cameraEdit),
  running: runningSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ReplaySet = z.infer<typeof replaySetSchema>;

export interface ReplaySetDoc {
  _id: string;
  _rev?: string;
  type: 'replay-set';
  name: string;
  gateway: string;
  selector: Selector;
  cameras: Record<string, CameraEdit>;
  running?: z.infer<typeof runningSchema>;
  createdAt: string;
  updatedAt: string;
}

/** The checked state of one camera, as `resolve` and a refused start report it. */
export const cameraReport = z.object({
  key: z.string(),
  label: z.string(),
  flowId: z.string(),
  ok: z.boolean(),
  /** Why the camera failed the check. */
  reason: z.enum(['not_found', 'no_video', 'no_footage', 'format_mismatch', 'gateway_unreachable']).optional(),
  message: z.string().optional(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  /** Its newest segment ended long before the others': it may have stopped. Does not stop a start. */
  stale: z.boolean().optional(),
});
export type CameraReport = z.infer<typeof cameraReport>;

export const setReport = z.object({
  ok: z.boolean(),
  cameras: z.array(cameraReport),
  /** Problems with the set itself (no camera found, too many), shown above the cameras. */
  problems: z.array(z.string()),
});
export type SetReport = z.infer<typeof setReport>;
