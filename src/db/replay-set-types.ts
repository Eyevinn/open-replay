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
  /** Every flow carrying all of one to four tags (ADR-0008), for example `openlive-production=<id>` and `openlive-role=iso`. */
  z.object({ kind: z.literal('tags'), tags: z.array(tagPair).min(1).max(4) }),
  /** TAMS flows named one by one. */
  z.object({ kind: z.literal('endpoints'), flowIds: z.array(z.string().min(1).max(100)).min(1).max(14) }),
]);
export type Selector = z.infer<typeof selectorSchema>;

/**
 * Older sets are read as the current shape: one saved as `{ kind: 'tag', tag }` is a list of one tag (ADR-0008), and one that named an
 * Open Live production (before ADR-0006 was amended) selected the flows tagged `production=<id>`. Anything else is returned as it is.
 */
export function readSelector(raw: unknown): Selector {
  const s = raw as { kind?: string; productionId?: string; tag?: string } & Record<string, unknown>;
  if (s?.kind === 'production' && typeof s.productionId === 'string') return { kind: 'tags', tags: [`production=${s.productionId}`] };
  if (s?.kind === 'tag' && typeof s.tag === 'string') return { kind: 'tags', tags: [s.tag] };
  return raw as Selector;
}

/** The address a replay sends its program to, as `srtUri` on playback: an SRT address, at most 500 characters. */
const outputUri = z.string().max(500).regex(/^srt:\/\/\S+$/, 'An SRT address, such as srt://receiver.example.net:5031');

export const cameraEdit = z.object({
  label: z.string().min(1).max(100).optional(),
  /** Sync offset in ms, positive later. Stored; not yet sent to Strom. */
  offsetMs: z.number().int().min(-86_400_000).max(86_400_000).optional(),
});
export type CameraEdit = z.infer<typeof cameraEdit>;

/** "At clip end" (ADR-0025): what a clip does at its end when its cue says nothing. One per replay set. */
export const clipEndAction = z.enum(['freeze', 'loop', 'live']);
export type ClipEndAction = z.infer<typeof clipEndAction>;

/** The graphic (its id) on a layer of program, or null for none. */
const layerGraphic = z.string().min(1).max(100).nullable();

export const replaySetInput = z.object({
  name,
  selector: selectorSchema,
  /** Edits by camera key (the `angle` tag, else `openlive-source`, else the flow id). */
  cameras: z.record(z.string().min(1).max(100), cameraEdit).default({}),
  /** The TAMS connection the set reads (ADR-0009); absent: the Default one. */
  connectionId: z.string().min(1).max(100).optional(),
  /** The output the replay is meant to send to. Kept with the set; starting a replay still takes its own `srtUri`. */
  outputUri: outputUri.optional(),
  /** Kept on the Replays list. False for a replay made only to be run now: it still has its id, marks and clips, but is not listed. */
  saved: z.boolean().default(true),
  /** The graphics on DSK 1 and DSK 2 (DSK 2 lies on top). Used when the replay starts. */
  dsk1: layerGraphic.optional(),
  dsk2: layerGraphic.optional(),
});
export const replaySetPatch = z.object({
  name: name.optional(),
  /** A new selector, used the next time the set is resolved or started. */
  selector: selectorSchema.optional(),
  /** `null` removes the output. */
  outputUri: outputUri.nullable().optional(),
  cameras: z.record(z.string().min(1).max(100), cameraEdit).optional(),
  saved: z.boolean().optional(),
  /** `null` takes the graphic off the layer. Refused while the replay runs. */
  dsk1: layerGraphic.optional(),
  dsk2: layerGraphic.optional(),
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
  /** The connection the set reads; absent: the Default one. */
  connectionId: z.string().optional(),
  /** The output kept with the set; absent when none. */
  outputUri: z.string().optional(),
  saved: z.boolean(),
  dsk1: layerGraphic,
  dsk2: layerGraphic,
  running: runningSchema.optional(),
  /** The group on air (ADR-0019): PGM is this group, PRV the other. `a` for a set that has never had a Take. */
  onAir: z.enum(['a', 'b']),
  /** "At clip end" (ADR-0025). `freeze` until set. */
  clipEndAction,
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
  /** Absent on a set from before this existed: it counts as saved. */
  saved?: boolean;
  /** Absent: the Default connection. */
  connectionId?: string;
  /** Absent: no output kept. */
  outputUri?: string;
  running?: z.infer<typeof runningSchema>;
  /** Absent on a set from before ADR-0019: `a`. */
  onAir?: 'a' | 'b';
  /** Absent until set: `freeze`. */
  clipEndAction?: ClipEndAction;
  /** Absent: no graphic on the layer. */
  dsk1?: string;
  dsk2?: string;
  /** Which layers are on, in the flow they were turned on in; any other flow has both off. */
  layersOn?: LayersOn;
  createdAt: string;
  updatedAt: string;
}

export interface LayersOn {
  flowId: string;
  dsk1: boolean;
  dsk2: boolean;
}

/** The checked state of one camera, as `resolve` and a refused start report it. */
export const cameraReport = z.object({
  key: z.string(),
  label: z.string(),
  flowId: z.string(),
  ok: z.boolean(),
  /** Why the camera failed the check. */
  reason: z.enum(['not_found', 'no_video', 'no_footage', 'gateway_unreachable']).optional(),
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
  /** How long all cameras have footage for together, in ms: 0 when they do not overlap. Absent for a single camera or when it could not be read. */
  overlapMs: z.number().optional(),
});
export type SetReport = z.infer<typeof setReport>;
