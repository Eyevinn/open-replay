import type { Side } from './replay-flow.js';
import { limits, onAirOfProgram, readSwitcher, readSwitcherOrThrow, setSwitcher, stripSetOf, switcherInput, type SwitcherState } from './switcher.js';
import { StromTimeoutError, type StromClient } from './strom.js';

/**
 * Starting a replay and the Take, on the one switcher `sw` (see `switcher.ts` for the input order and for how `onAir` is derived). Every call to
 * Strom here has a request timeout, and `serialised` has one for the work as a whole, so a Strom that hangs (a previous version deadlocked
 * on its second Take) gives a 502 and leaves the replay usable.
 */

export interface Timing {
  /** How long to keep trying, in ms. */
  timeoutMs: number;
  /** Pause between looks, in ms. */
  pollMs: number;
}
export const START_TIMING: Timing = { timeoutMs: 60_000, pollMs: 500 };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What a start answers when a Stop cancelled it. */
export const STOPPED_WHILE_STARTING = 'The replay was stopped while it was starting.';

/** Throws when `signal` says the start was cancelled (a Stop). */
export function throwIfStopped(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(STOPPED_WHILE_STARTING);
}

/** A pause that ends early, with the cancel error, when `signal` aborts. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return sleep(ms) as Promise<void>;
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(new Error(STOPPED_WHILE_STARTING)); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The starts of each replay that run or wait now. A Stop aborts them (it does not wait in the replay's queue behind them); a start checks its
 * signal in its wait loops and after it creates the flow, and takes the flow down again when it was cancelled.
 */
const starts = new Map<string, Set<AbortController>>();
export function registerStart(key: string): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const set = starts.get(key) ?? new Set<AbortController>();
  set.add(controller);
  starts.set(key, set);
  return { signal: controller.signal, done: () => { set.delete(controller); if (set.size === 0 && starts.get(key) === set) starts.delete(key); } };
}
/** Cancel every start of the replay `key` that has not finished. */
export function cancelStarts(key: string): void {
  for (const c of starts.get(key) ?? []) c.abort();
}

/** Wait until the flow's pipeline is playing. Throws when it is not within the time. A property set before that does not stick (spike, 2026-12-10). */
export async function waitPlaying(strom: StromClient, flowId: string, timing: Timing = START_TIMING, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + timing.timeoutMs;
  let last = 'not listed';
  for (;;) {
    throwIfStopped(signal);
    const r = await strom.request('/api/flows', { timeoutMs: limits.requestMs }).catch(() => null);
    throwIfStopped(signal);
    const flow = (r?.body['flows'] as { id: string; gst_state?: string }[] | undefined)?.find((f) => f.id === flowId);
    if (flow) {
      last = flow.gst_state ?? 'unknown';
      if (/^playing$/i.test(last)) return;
    }
    if (Date.now() >= deadline) throw new Error(`The replay flow did not reach playing within ${Math.round(timing.timeoutMs / 1000)} s (it is ${last}).`);
    await pause(timing.pollMs, signal);
  }
}

/** What the switcher is put to at the start: the group on air's first camera on program, the other group's on preview, and the strip on the group on air. */
export function startingSwitcher(onAir: Side, cameras: number): { program: number; preview: number; strip_set: number } {
  const other: Side = onAir === 'a' ? 'b' : 'a';
  return { program: switcherInput(onAir, 0, cameras)!, preview: switcherInput(other, 0, cameras)!, strip_set: stripSetOf(onAir) };
}

const shows = (state: SwitcherState | null, want: { program: number; preview: number; strip_set: number }) => state !== null && state.program === want.program && state.preview === want.preview && state.stripSet === want.strip_set;

/**
 * Set the switcher in one call and read it back, again until it shows what was asked: right after a start the first call may not stick. Throws
 * when it never does within the time.
 */
export async function settleSwitcher(strom: StromClient, flowId: string, onAir: Side, cameras: number, timing: Timing = START_TIMING, signal?: AbortSignal): Promise<void> {
  const want = startingSwitcher(onAir, cameras);
  const deadline = Date.now() + timing.timeoutMs;
  let lastError = '';
  for (;;) {
    throwIfStopped(signal);
    await setSwitcher(strom, flowId, want, limits.requestMs).catch((err: unknown) => { lastError = err instanceof Error ? err.message : String(err); });
    const now = await readSwitcher(strom, flowId, limits.requestMs);
    throwIfStopped(signal);
    if (shows(now, want)) return;
    if (Date.now() >= deadline) throw new Error(`Strom would not set the program, preview and strip of the replay${lastError ? ` (last answer: ${lastError})` : ''}.`);
    await pause(timing.pollMs, signal);
  }
}

/** Run `work`, but give up on waiting for it after `ms` (the work itself cannot be cancelled). */
export function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new StromTimeoutError(`${what} did not finish within ${Math.round(ms / 1000)} s.`)), ms); });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/**
 * Work on one replay (a Take, a strip move) runs one at a time: a second waits for the first. Each piece of work is cut off after `timeoutMs`
 * (the time it runs, not the time it waits), so a hung one frees the queue for the next and is answered with an error.
 */
const queues = new Map<string, Promise<unknown>>();
export function serialised<T>(key: string, work: () => Promise<T>, timeoutMs = limits.workMs): Promise<T> {
  const guarded = () => withTimeout(Promise.resolve().then(work), timeoutMs, 'The change');
  const run = (queues.get(key) ?? Promise.resolve()).then(guarded, guarded);
  const tail = run.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

export interface TakeResult {
  /** The group on air after the Take. */
  onAir: Side;
  state: SwitcherState;
}

/**
 * Swap what the two buses show: ONE call on `sw` with `{program: <preview's input>, preview: <program's input>}`, and the group on air is the
 * one that owns the input now on program. Reads the switcher first (to know both inputs) and checks Strom's answer. Every call is bounded by
 * `limits.requestMs`. Throws when Strom refuses, times out or answers something else; nothing is changed then, or a refused swap was not applied.
 */
export async function swapBuses(strom: StromClient, flowId: string, cameras: number, was: Side): Promise<TakeResult> {
  const now = await readSwitcherOrThrow(strom, flowId, limits.requestMs);
  if (now.program === null || now.preview === null) throw new Error('Strom did not say what the switcher has on program and preview.');
  const state = await setSwitcher(strom, flowId, { program: now.preview, preview: now.program }, limits.requestMs);
  if (state.program !== now.preview || state.preview !== now.program) throw new Error(`Strom did not swap program and preview (program ${String(state.program)}, preview ${String(state.preview)}).`);
  return { onAir: onAirOfProgram(state.program, cameras, was), state };
}

/** Move the strip to the cameras of a group (set 0 is group a, set 1 group b), in one bounded call. */
export async function moveStrip(strom: StromClient, flowId: string, side: Side): Promise<number> {
  const state = await setSwitcher(strom, flowId, { strip_set: stripSetOf(side) }, limits.requestMs);
  if (state.stripSet !== stripSetOf(side)) throw new Error(`Strom did not move the strip (strip_set ${String(state.stripSet)}).`);
  return stripSetOf(side);
}
