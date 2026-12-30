import type { ClipEndAction, LayersOn } from '../db/replay-set-types.js';
import type { Screen, Side } from './replay-flow.js';
import { sideOfScreen } from './roles.js';
import { localInput, onAirOfProgram, SW } from './switcher.js';
import type { RunnerState } from './playlist-runner.js';
import type { StromEvent } from './strom-events.js';

/**
 * The shared state of one running replay (ADR-0025) and the messages that carry it. Everything here is pure: no sockets, no timers, no clock of its
 * own. `replay-hub.ts` feeds it from Strom and from this API's own state, `live-commands.ts` and `routes/replay-state.ts` carry it to the clients.
 *
 * Two shapes: `Raw` is what is learned from Strom (the switcher's inputs, the strip, the group on air, each group's mode), in Strom's own terms;
 * `ReplayView` is what clients get, in the terms of the screens (PGM and PRV, group-local inputs). `view()` turns the first into the second.
 */

/** What a screen's group is doing, from Strom's replay socket. `state` is null while the group has no media or the socket to Strom is not up. */
export interface Mode {
  state: 'live' | 'playing' | 'paused' | null;
  /** 1 is real time, 0 is paused, 0.5 is half speed. Null when `state` is. */
  speed: number | null;
  /** How far behind the live edge the picture is, in ms; null when Strom does not say. Refreshed once a second at most. */
  behindLiveMs: number | null;
}
export const NO_MODE: Mode = { state: null, speed: null, behindLiveMs: null };

export interface PlaylistView {
  playlistId: string;
  state: RunnerState;
  entryId: string | null;
  index: number | null;
  total: number;
}

/** The clip on a screen's clip player: its id (null when no clip is cued, or not through this API) and the camera it plays from, group-local as `input` is. */
export interface ClipView {
  id: string | null;
  camera: number | null;
}

export interface ScreenView {
  /** The group that holds the screen's role now (ADR-0019). */
  side: Side;
  /** The camera on the screen's bus, group-local (0..N-1, N is the group's clip player); the same number as `mixer.program` of `GET /groups/:id/playback`. Null when Strom does not say or it is not in the group. */
  input: number | null;
  /** The mode of the player on the screen's bus: the group's clip player while the bus holds it, else its cameras. */
  mode: Mode;
  /** Null while the screen is on a camera. */
  clip: ClipView | null;
  /** The speed the dial is set to for the screen's group (`set-speeds.ts`): a factor, 1 by default, negative backwards. `mode.speed` is how fast the player runs. */
  setSpeed: number;
  /** The playlist run on the clip player of the screen's group, or null. It moves with its group on a Take. */
  playlist: PlaylistView | null;
}

/** The In point waiting for its Out: `t` in ns on the replay's axis, `at` the wall-clock time in epoch ms. */
export interface InPoint {
  t: string;
  at: number;
}

/** A graphic layer of program. `loaded`: the running flow has a graphic on it (which one is the set's `dsk1`/`dsk2`). `on`: it is shown. */
export interface LayerView {
  loaded: boolean;
  on: boolean;
}
export interface GraphicsView {
  dsk1: LayerView;
  dsk2: LayerView;
}

/** The state a client holds: the whole of it in a `snapshot`, the leaves that changed in a `change`. */
export interface ReplayView {
  /** False when there is no replay flow, or the link to Strom is down (then everything else is as it was last known, and a new snapshot follows when it is back). */
  running: boolean;
  flowId: string | null;
  /** The group on air (PGM). */
  onAir: Side;
  /** The screen the operators work on: one per replay set, last writer wins, in memory (the default is `prv`). */
  activeScreen: Screen;
  /** The strip's set (0 is group a's cameras, 1 group b's), or null when Strom does not say. */
  stripSet: number | null;
  screens: Record<Screen, ScreenView>;
  /** The graphic layers: one pair per replay, not per screen (they are on program only). */
  graphics: GraphicsView;
  /** The waiting In point: one per replay set (not per screen), a second one replaces it; null when none. In memory. */
  inPoint: InPoint | null;
  /** "At clip end": one per replay set, saved with it; `freeze` until set. A clip cued with no `endAction` uses it. */
  clipEndAction: ClipEndAction;
  /** The playlist run that owns a clip player of this replay, or null. */
  playlist: PlaylistView | null;
}

/** What is learned from Strom about one replay. */
export interface Raw {
  running: boolean;
  flowId: string | null;
  /** N: the cameras of each group (the switcher's input order, `switcher.ts`). */
  cameras: number;
  /** The switcher's `program` and `preview` inputs, and its strip set. */
  program: number | null;
  preview: number | null;
  stripSet: number | null;
  onAir: Side;
  /** Which graphic layers the flow was built with. */
  layers: { dsk1: boolean; dsk2: boolean };
  /** The mode of each group's cameras, by physical side. */
  modes: Record<Side, Mode>;
  /** The mode of each group's clip player, the camera it plays from, and its key in `clips-on-players.ts`. */
  clipModes: Record<Side, Mode>;
  clipCameras: Record<Side, number | null>;
  clipKeys: Record<Side, string | null>;
}

export const emptyRaw = (onAir: Side = 'a'): Raw => ({ running: false, flowId: null, cameras: 0, program: null, preview: null, stripSet: null, onAir, layers: { dsk1: false, dsk2: false }, modes: { a: NO_MODE, b: NO_MODE }, clipModes: { a: NO_MODE, b: NO_MODE }, clipCameras: { a: null, b: null }, clipKeys: { a: null, b: null } });

/** The state clients see: the screens are the roles, so a Take moves each group's side and mode from one screen to the other. */
export function view(raw: Raw, activeScreen: Screen, playlist: PlaylistView | null, setSpeeds: Record<Side, number> = { a: 1, b: 1 }, inPoint: InPoint | null = null, clipEndAction: ClipEndAction = 'freeze', clipIds: Record<Side, string | null> = { a: null, b: null }, runs: Record<Side, PlaylistView | null> = { a: null, b: null }, layersOn: LayersOn | null = null): ReplayView {
  const screen = (s: Screen): ScreenView => {
    const side = sideOfScreen(s, raw.onAir);
    const bus = s === 'pgm' ? raw.program : raw.preview;
    const input = bus === null ? null : localInput(side, bus, raw.cameras);
    // The clip player's input follows the group's cameras, 0..N-1.
    const onClip = input !== null && input === raw.cameras;
    return { side, input, mode: onClip ? raw.clipModes[side] : raw.modes[side], clip: onClip ? { id: clipIds[side], camera: raw.clipCameras[side] } : null, setSpeed: setSpeeds[side], playlist: runs[side] };
  };
  // What was turned on in another flow (before a restart of the replay) does not count.
  const on = layersOn && layersOn.flowId === raw.flowId ? layersOn : null;
  const layer = (k: 'dsk1' | 'dsk2'): LayerView => ({ loaded: raw.running && raw.layers[k], on: raw.running && raw.layers[k] && (on?.[k] ?? false) });
  const graphics = { dsk1: layer('dsk1'), dsk2: layer('dsk2') };
  return { running: raw.running, flowId: raw.flowId, onAir: raw.onAir, activeScreen, stripSet: raw.stripSet, screens: { pgm: screen('pgm'), prv: screen('prv') }, graphics, inPoint, clipEndAction, playlist };
}

/**
 * A `PropertyChanged` of Strom's event stream (`{ flow_id, element_id, property_name, value }`) applied to what is known. The one switcher `sw` is
 * a strip switcher whose `program` is `active_input` of its `selector`, `preview` is `active_input` of its `selector_prv` and `strip_set` is
 * `strip_set` of its `strip_mixer` (Strom: `strip_switcher/definition.rs`, `builder.rs`; the element id is `<block>:<element>`). The group on
 * air is derived from the input on program, as `switcher.ts` does. Returns the same object when the event is not for this replay's switcher.
 */
export function applyEvent(raw: Raw, event: StromEvent): Raw {
  if (event.type !== 'PropertyChanged' || !raw.running || raw.flowId === null) return raw;
  const d = event.data;
  if (!d || d['flow_id'] !== raw.flowId) return raw;
  const value = typeof d['value'] === 'number' && Number.isFinite(d['value']) ? d['value'] : null;
  const element = d['element_id'];
  const property = d['property_name'];
  if (element === `${SW}:selector` && property === 'active_input') return { ...raw, program: value, onAir: onAirOfProgram(value, raw.cameras, raw.onAir) };
  if (element === `${SW}:selector_prv` && property === 'active_input') return { ...raw, preview: value };
  if (element === `${SW}:strip_mixer` && property === 'strip_set') return { ...raw, stripSet: value };
  return raw;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * The mode in a `state` message of Strom's replay socket (`/api/replay/<flow>/<group>/ws`, `{ type: 'state', motion: { speed, live }, on_air: {
 * behind_live_ms, behind_live_estimate_ms } }`). `motion` is null until the group has media. The smooth estimate is the time behind live that is shown.
 */
export function modeOf(message: Record<string, unknown>): Mode {
  const motion = obj(message['motion']);
  if (!motion) return NO_MODE;
  const speed = num(motion['speed']);
  const onAir = obj(message['on_air']);
  const behind = num(onAir?.['behind_live_estimate_ms']) ?? num(onAir?.['behind_live_ms']);
  const state = motion['live'] === true ? 'live' : speed === 0 ? 'paused' : speed === null ? null : 'playing';
  return { state, speed, behindLiveMs: behind === null ? null : Math.round(behind) };
}

/** How often the time behind live may change on the wire. */
export const BEHIND_EVERY_MS = 1000;

/**
 * Take a new reading of a group's mode into the one that is pushed: a change of `state` or `speed` goes at once (with the time behind live as it is
 * then), a change of the time behind live alone only when `BEHIND_EVERY_MS` has passed since it last went. `at` is when the last one went.
 */
export function throttleMode(held: Mode, reading: Mode, at: number, now: number, everyMs = BEHIND_EVERY_MS): { mode: Mode; at: number } {
  if (reading.state !== held.state || reading.speed !== held.speed) return { mode: reading, at: now };
  if (reading.behindLiveMs !== held.behindLiveMs && now - at >= everyMs) return { mode: reading, at: now };
  return { mode: held, at };
}

/** One leaf of the state that changed: `path` is the dotted path (`screens.pgm.input`), `value` the new value (null is a value). */
export interface Change {
  path: string;
  value: unknown;
}

/** `playlist`, `inPoint` and each screen's `clip` and `playlist` are leaves as a whole: the next one replaces the one before, and null means none. */
const LEAF_OBJECTS = new Set(['playlist', 'inPoint', 'screens.pgm.clip', 'screens.prv.clip', 'screens.pgm.playlist', 'screens.prv.playlist']);

function leaves(value: unknown, path: string, into: Map<string, unknown>): void {
  const o = obj(value);
  if (o && !LEAF_OBJECTS.has(path)) {
    for (const [k, v] of Object.entries(o)) leaves(v, path ? `${path}.${k}` : k, into);
  } else {
    into.set(path, value);
  }
}

/** The leaves that differ from `before` to `after`, in the order of `after`. Empty when nothing changed. */
export function diff(before: ReplayView, after: ReplayView): Change[] {
  const a = new Map<string, unknown>();
  const b = new Map<string, unknown>();
  leaves(before, '', a);
  leaves(after, '', b);
  const changes: Change[] = [];
  for (const [path, value] of b) if (!a.has(path) || JSON.stringify(a.get(path)) !== JSON.stringify(value)) changes.push({ path, value });
  return changes;
}

/** The state after `changes`: what a client does with a `change` message. Does not modify `state`. */
export function applyChanges(state: ReplayView, changes: Change[]): ReplayView {
  // A JSON copy, not `structuredClone`: that keeps two screens that share one `Mode` object as one object, and a change to the first would change the second.
  const next = JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
  for (const { path, value } of changes) {
    const keys = path.split('.');
    let at = next;
    for (const k of keys.slice(0, -1)) at = at[k] as Record<string, unknown>;
    at[keys[keys.length - 1]!] = value;
  }
  return next as unknown as ReplayView;
}

/** The library's lists, as a change notice names them. */
export type LibraryList = 'marks' | 'clips' | 'playlists' | 'tags';

/** Tells that saved lists of a replay's library changed: (group id, lists). */
export type LibraryNotify = (groupId: string, lists: LibraryList[]) => void;

/**
 * What the server sends. `seq` goes up by one with every `snapshot` and `change` of a replay set, so a client that sees a gap asks for a snapshot (`resync`).
 * A `library` notice is not part of the state: it has no `seq` and carries no lists (the client reads the named ones over REST).
 */
export type ServerMessage =
  | { type: 'snapshot'; seq: number; state: ReplayView }
  | { type: 'change'; seq: number; changes: Change[] }
  | { type: 'library'; groupId: string; lists: LibraryList[] };
