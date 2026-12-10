import { BUS_PGM, BUS_PRV, busInputOf, type Side } from './replay-flow.js';
import { otherSide } from './roles.js';
import type { StromClient } from './strom.js';

/**
 * The bus switches of a replay flow (ADR-0016). `busP` and `busV` are strip switchers with two inputs, input 0 the program of group a and
 * input 1 the program of group b. A cut is a `program` property set on the block. Strom has no call that sets two blocks at once, so a Take sends
 * the two calls together; the spike measured them 0.14 to 1.1 ms apart (3.3 ms at worst), inside one frame at 25 fps.
 */

export interface Timing {
  /** How long to keep trying, in ms. */
  timeoutMs: number;
  /** Pause between looks, in ms. */
  pollMs: number;
}
export const START_TIMING: Timing = { timeoutMs: 60_000, pollMs: 500 };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const propsPath = (flowId: string, bus: string) => `/api/flows/${flowId}/blocks/${bus}/properties`;

/** The input a bus has on program, or null when Strom would not say. */
export async function readBus(strom: StromClient, flowId: string, bus: string): Promise<number | null> {
  const r = await strom.request(propsPath(flowId, bus)).catch(() => null);
  const program = (r?.body['properties'] as Record<string, unknown> | undefined)?.['program'];
  return r?.ok && typeof program === 'number' ? program : null;
}

async function cutBus(strom: StromClient, flowId: string, bus: string, input: number): Promise<void> {
  const r = await strom.request(propsPath(flowId, bus), { method: 'PATCH', json: { properties: { program: input } } });
  if (!r.ok) throw new Error(`Strom would not cut ${bus} (${r.status}): ${JSON.stringify(r.body).slice(0, 160)}`);
}

/** Put the group `onAir` on `busP` and the other group on `busV`: the two calls go out together. Throws when either is refused; the other may have been done. */
export async function setBuses(strom: StromClient, flowId: string, onAir: Side): Promise<void> {
  const results = await Promise.allSettled([
    cutBus(strom, flowId, BUS_PGM, busInputOf(onAir)),
    cutBus(strom, flowId, BUS_PRV, busInputOf(otherSide(onAir))),
  ]);
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason instanceof Error ? failed.reason : new Error(String(failed.reason));
}

/** Which group each bus shows now, or null for a bus Strom would not answer for. */
export async function readBuses(strom: StromClient, flowId: string): Promise<{ pgm: number | null; prv: number | null }> {
  const [pgm, prv] = await Promise.all([readBus(strom, flowId, BUS_PGM), readBus(strom, flowId, BUS_PRV)]);
  return { pgm, prv };
}

export const busesShow = (buses: { pgm: number | null; prv: number | null }, onAir: Side) => buses.pgm === busInputOf(onAir) && buses.prv === busInputOf(otherSide(onAir));

/** Wait until the flow's pipeline is playing. Throws when it is not within the time. A property set before that does not stick (spike, 2026-12-10). */
export async function waitPlaying(strom: StromClient, flowId: string, timing: Timing = START_TIMING): Promise<void> {
  const deadline = Date.now() + timing.timeoutMs;
  let last = 'not listed';
  for (;;) {
    const r = await strom.request('/api/flows').catch(() => null);
    const flow = (r?.body['flows'] as { id: string; gst_state?: string }[] | undefined)?.find((f) => f.id === flowId);
    if (flow) {
      last = flow.gst_state ?? 'unknown';
      if (/^playing$/i.test(last)) return;
    }
    if (Date.now() >= deadline) throw new Error(`The replay flow did not reach playing within ${Math.round(timing.timeoutMs / 1000)} s (it is ${last}).`);
    await sleep(timing.pollMs);
  }
}

/** Set the buses for the group on air and read them back, again until they show it: right after a start the first calls may not stick. Throws when they never do. */
export async function settleBuses(strom: StromClient, flowId: string, onAir: Side, timing: Timing = START_TIMING): Promise<void> {
  const deadline = Date.now() + timing.timeoutMs;
  for (;;) {
    if (busesShow(await readBuses(strom, flowId), onAir)) return;
    await setBuses(strom, flowId, onAir).catch(() => undefined);
    if (busesShow(await readBuses(strom, flowId), onAir)) return;
    if (Date.now() >= deadline) throw new Error('Strom would not set the program and preview buses of the replay.');
    await sleep(timing.pollMs);
  }
}

/** Takes of one replay run one at a time: a second waits for the first (it is a real second Take, not merged into it). */
const queues = new Map<string, Promise<unknown>>();
export function serialised<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(work, work);
  const tail = run.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

/**
 * Swap the buses: `busP` to the group that was in preview, `busV` to the one that was on air (two calls at once). When only one is done the
 * other is retried once; when that fails too the done one is put back, so the buses never both show the same group. Throws then.
 */
export async function swapBuses(strom: StromClient, flowId: string, wasOnAir: Side): Promise<Side> {
  const next = otherSide(wasOnAir);
  try {
    await setBuses(strom, flowId, next);
    return next;
  } catch (first) {
    try {
      await setBuses(strom, flowId, next);
      return next;
    } catch {
      await setBuses(strom, flowId, wasOnAir).catch(() => undefined);
      throw first;
    }
  }
}
