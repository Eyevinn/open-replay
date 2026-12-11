import type { Screen, Side } from './replay-flow.js';
import type { StromClient } from './strom.js';

/**
 * The ONE switcher of a replay flow, `sw` (a `builtin.strip_switcher` with two buses). This module is the one place that knows how a
 * group-local input and a switcher input map to each other, and the one that reads and sets the switcher in Strom.
 *
 * INPUT ORDER, with N cameras per group: [group a cameras 0..N-1][group b cameras N..2N-1][clip player of a][clip player of b].
 * A group-local input is what the screens and the routes use: camera i (0..N-1), or the group's clip player (N). The switcher input is
 *   group a: camera i -> i            clip -> 2N
 *   group b: camera i -> N + i        clip -> 2N + 1
 *
 * SCREENS AND BUSES. The PGM screen's program is `sw` property `program`, the PRV screen's is `preview`. A cut on a screen (camera click, a clip
 * put on program, a playlist run, the bridge of ADR-0014) sets that screen's property to the switcher input of the screen's group, which
 * `roles.ts` says (PGM is the group on air, PRV the other).
 *
 * HOW `onAir` IS DERIVED. `onAir` is the group that owns the input now on `program`: camera i of a or the clip player of a -> `a`; camera i of b
 * or the clip player of b -> `b`. So when the program shows a clip player, the on-air group is the clip's group. A program that is not a
 * known input (Strom gave no number, or one outside 0..2N+1) leaves `onAir` as it was. A Take swaps `program` and `preview` in one call and
 * `onAir` is derived again from the new program. Cuts keep the invariant "program is in the group on air, preview in the other", because a
 * screen only ever cuts inside its own group.
 *
 * STRIP. The one strip shows the inputs `strip_set*N .. strip_set*N+N-1`: set 0 is group a's cameras, set 1 group b's. The backend moves
 * `strip_set` to the group that holds the role of the screen the Studio views.
 */

export const SW = 'sw';

/**
 * How long any one call to Strom in the take and strip paths may take, and how long one piece of serialised work (a Take) may run in all. A hung call
 * must never wedge a replay. A test may lower them.
 */
export const limits = { requestMs: 10_000, workMs: 30_000 };

/** The switcher input of a group-local input (camera i, or N for the group's clip player), or null when the local input is outside 0..N. */
export function switcherInput(side: Side, local: number, cameras: number): number | null {
  if (!Number.isInteger(local) || local < 0 || local > cameras) return null;
  if (local === cameras) return 2 * cameras + (side === 'a' ? 0 : 1);
  return (side === 'a' ? 0 : cameras) + local;
}

/** The group a switcher input belongs to, or null when there is no such input. */
export function sideOfInput(input: number, cameras: number): Side | null {
  if (!Number.isInteger(input) || input < 0 || input >= 2 * cameras + 2) return null;
  if (input < cameras) return 'a';
  if (input < 2 * cameras) return 'b';
  return input === 2 * cameras ? 'a' : 'b';
}

/** The group-local input of a switcher input for the given group (camera i, or N for the clip player), or null when the input is another group's. */
export function localInput(side: Side, input: number, cameras: number): number | null {
  if (sideOfInput(input, cameras) !== side) return null;
  if (input >= 2 * cameras) return cameras;
  return input - (side === 'a' ? 0 : cameras);
}

/** The group on air once `program` is on air: the group that owns that input, else the one that was. */
export const onAirOfProgram = (program: number | null, cameras: number, was: Side): Side => (program === null ? was : (sideOfInput(program, cameras) ?? was));

export const stripSetOf = (side: Side) => (side === 'a' ? 0 : 1);

/** The `sw` property a screen cuts: PGM is `program`, PRV is `preview`. */
export const busProperty = (screen: Screen) => (screen === 'pgm' ? 'program' : 'preview');

export interface SwitcherState {
  program: number | null;
  preview: number | null;
  stripSet: number | null;
}

const propsPath = (flowId: string) => `/api/flows/${flowId}/blocks/${SW}/properties`;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const stateOf = (props: Record<string, unknown> | undefined): SwitcherState => ({ program: num(props?.['program']), preview: num(props?.['preview']), stripSet: num(props?.['strip_set']) });

/** What the switcher has now, or null when Strom would not say. */
export async function readSwitcher(strom: StromClient, flowId: string, timeoutMs = limits.requestMs): Promise<SwitcherState | null> {
  const r = await strom.request(propsPath(flowId), { timeoutMs }).catch(() => null);
  return r?.ok ? stateOf(r.body['properties'] as Record<string, unknown> | undefined) : null;
}

/** Like `readSwitcher`, but a refusal or a timeout is an error: for the paths that must say why. */
export async function readSwitcherOrThrow(strom: StromClient, flowId: string, timeoutMs = limits.requestMs): Promise<SwitcherState> {
  const r = await strom.request(propsPath(flowId), { timeoutMs });
  if (!r.ok) throw new Error(`Strom would not give the switcher's state (${r.status}).`);
  return stateOf(r.body['properties'] as Record<string, unknown> | undefined);
}

export interface SwitcherSet {
  program?: number;
  preview?: number;
  strip_set?: number;
}

/**
 * Set properties of the switcher in ONE call (Strom applies them in the order program, preview, strip_set). Answers the resulting values, which
 * Strom returns (`{properties, rejected}`; a non-empty `rejected` is an error); where its answer lacks one, the value sent is taken. Throws when Strom refuses or does not answer within `timeoutMs`.
 */
export async function setSwitcher(strom: StromClient, flowId: string, set: SwitcherSet, timeoutMs = limits.requestMs): Promise<SwitcherState> {
  const r = await strom.request(propsPath(flowId), { method: 'PATCH', json: { properties: set }, timeoutMs });
  if (!r.ok) throw new Error(`Strom would not set the switcher (${r.status}): ${JSON.stringify(r.body).slice(0, 160)}`);
  const rejected = r.body['rejected'];
  if (rejected && typeof rejected === 'object' && Object.keys(rejected).length > 0) throw new Error(`Strom rejected ${Object.keys(rejected).join(', ')} of the switcher: ${JSON.stringify(rejected).slice(0, 160)}`);
  const got = stateOf(r.body['properties'] as Record<string, unknown> | undefined);
  return { program: got.program ?? set.program ?? null, preview: got.preview ?? set.preview ?? null, stripSet: got.stripSet ?? set.strip_set ?? null };
}
