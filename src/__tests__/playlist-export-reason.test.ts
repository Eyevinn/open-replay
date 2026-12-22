import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PlaylistExports } from '../lib/playlist-export.js';
import type { RunnerItem } from '../lib/playlist-runner.js';
import { utcClock } from '../lib/range-check.js';
import { StromClient } from '../lib/strom.js';
import type { StromEvent } from '../lib/strom-events.js';
import { TamsHttpError } from '../lib/tams.js';
import { MockStrom } from './mock-strom.js';

/** The reason a failed export gives (#248): the cause is read from the store, not from Strom's "general stream error". */

const ns = (s: number) => BigInt(s) * 1_000_000_000n;
/** A store time, as TAI. 2027-01-15 08:00:00 UTC plus the 37 s TAI runs ahead. */
const T0 = 1_800_000_000 + 37;
const range = (a: number, b: number) => `[${a}:0_${b}:0)`;
const STROM_TEXT = 'GStreamer encountered a general stream error.';

let mock: MockStrom;
const listeners = new Set<(e: StromEvent) => void>();
const events = { subscribe: (l: (e: StromEvent) => void) => { listeners.add(l); return () => listeners.delete(l); } };
const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

/** A store that serves the segments of each flow from a list of timeranges (first/last by order, or within the asked timerange). */
function store(flows: Record<string, string[]>, reads: string[] = []) {
  return {
    get: async (path: string) => {
      reads.push(path);
      const m = /^\/flows\/([^/?]+)\/segments(?:\?(.*))?$/.exec(path);
      const segs = m ? flows[m[1]!] : undefined;
      if (!segs) throw new TamsHttpError(404, path);
      const q = new URLSearchParams(m![2] ?? '');
      const list = segs.map((timerange) => ({ timerange }));
      if (q.get('reverse_order') === 'true') return list.slice(-1);
      return q.has('limit') && !q.has('timerange') ? list.slice(0, Number(q.get('limit'))) : list;
    },
  } as never;
}

const item = (over: Partial<RunnerItem> = {}): RunnerItem => ({
  entryId: 'e', enabled: true, clipId: 'c', name: 'Clip 16', source: 'tams+https://gw.test/flows/cam-1', streamId: 'cam-1',
  inT: ns(T0 + 10).toString(), outT: ns(T0 + 20).toString(), speed: 1, audio: true, ...over,
});

const make = async (opts: { graceMs?: number } = {}) => {
  mock = new MockStrom({ mediaPlayerProperties: ['mode', 'source', 'clips'] });
  const url = await mock.listen();
  return new PlaylistExports(new StromClient({ url, key: undefined }), { events, graceMs: 60_000, liveEdgeWaitMs: 50, liveEdgePollMs: 10, ...opts });
};
const failed = async (x: PlaylistExports, id: string) => {
  await until(() => x.get(id)!.state === 'failed');
  return x.get(id)!;
};
const start = (x: PlaylistExports, items: RunnerItem[], s: unknown) =>
  x.start({ playlistId: 'p', name: 'List', items, tams: { authMode: 'static', isOsc: false }, store: s as never });
const renderAndError = async (x: PlaylistExports) => {
  await until(() => mock.requests.includes('POST /api/flows/flow-1/start') && listeners.size > 0);
  for (const l of listeners) l({ type: 'PipelineError', data: { flow_id: 'flow-1', error: STROM_TEXT } } as StromEvent);
};

afterEach(async () => {
  listeners.clear();
  await mock?.close();
});

describe('why an export failed', () => {
  let x: PlaylistExports;
  beforeEach(async () => { x = await make(); });

  it('refuses a clip whose media is past retention, names it, and builds no flow', async () => {
    // The store now holds only from T0 + 100 s: the clip at T0 + 10 s is gone.
    const job = start(x, [item({ name: 'Clip 13' })], store({ 'cam-1': [range(T0 + 100, T0 + 110), range(T0 + 110, T0 + 120)] }));
    const out = await failed(x, job.jobId);
    expect(out.error).toBe('Clip "Clip 13": its media is no longer stored.');
    expect(mock.createdFlows).toHaveLength(0);
  });

  it('refuses a clip whose stream is gone from the store', async () => {
    const job = start(x, [item({ name: 'Clip 13' })], store({}));
    expect((await failed(x, job.jobId)).error).toBe('Clip "Clip 13": its media is no longer stored.');
  });

  it('refuses a clip that ends past what the store holds, with the time the footage stops', async () => {
    const job = start(x, [item({ name: 'Clip 5' })], store({ 'cam-1': [range(T0, T0 + 15)] }));
    expect((await failed(x, job.jobId)).error).toBe(`Clip "Clip 5": its media ends at ${utcClock(ns(T0 + 15))}, before the clip's Out point.`);
    expect(utcClock(ns(T0 + 15))).toBe('08:00:15 UTC');
  });

  it('names the clip and the UTC time of a gap when Strom reports a pipeline error', async () => {
    const reads: string[] = [];
    // A hole from T0 + 14 s to T0 + 17 s: the clip runs from T0 + 10 s to T0 + 20 s.
    const job = start(x, [item()], store({ 'cam-1': [range(T0, T0 + 14), range(T0 + 17, T0 + 30)] }, reads));
    await renderAndError(x);
    const out = await failed(x, job.jobId);
    expect(out.error).toBe('Clip "Clip 16": media missing at 08:00:14 UTC, the recording has a gap.');
    expect(reads.some((p) => p.includes('/segments?timerange='))).toBe(true);
    expect(mock.requests).toContain('DELETE /api/flows/flow-1');
  });

  it('ignores a join smaller than one output frame and keeps Strom\'s text when no cause is found', async () => {
    // Segments end 20 ms before the next starts: under one 25 fps frame (40 ms), so no gap.
    const tight = [`[${T0}:0_${T0 + 14}:0)`, `[${T0 + 14}:20000000_${T0 + 30}:0)`];
    const job = start(x, [item()], store({ 'cam-1': tight }));
    await renderAndError(x);
    const out = await failed(x, job.jobId);
    expect(out.error).toBe(`Strom reported an error while rendering the export: ${STROM_TEXT}`);
  });

  /** `store` with a flow for each camera, carrying its frame rate. */
  const rated = (rates: Record<string, { numerator: number; denominator?: number }>, segments: Record<string, string[]>) => {
    const base = store(segments) as unknown as { get: (path: string) => Promise<unknown> };
    return { get: async (path: string) => (path.includes('/segments') ? base.get(path) : { id: path.slice(7), frame_rate: rates[path.slice(7)] }) } as never;
  };
  /** Segments of `cam` with a hole of `ms` at T0 + 14 s. */
  const hole = (ms: number) => [`[${T0}:0_${T0 + 14}:0)`, `[${T0 + 14}:${ms * 1_000_000}_${T0 + 30}:0)`];
  const gapText = 'media missing at 08:00:14 UTC, the recording has a gap.';

  it('reports a hole of more than one frame of the clip\'s own rate', async () => {
    // 30 ms: less than a 25 fps frame, more than a 50 fps one.
    const job = start(x, [item()], rated({ 'cam-1': { numerator: 50 } }, { 'cam-1': hole(30) }));
    await renderAndError(x);
    expect((await failed(x, job.jobId)).error).toBe(`Clip "Clip 16": ${gapText}`);
  });

  it('judges each clip of a 25/50 fps mix by its own frame length: no false gap', async () => {
    // The 25 fps clip has 30 ms between segments (under its frame), the 50 fps one 15 ms.
    const items = [item({ name: 'Slow' }), item({ name: 'Fast', streamId: 'cam-2', source: 'tams+https://gw.test/flows/cam-2' })];
    const job = start(x, items, rated({ 'cam-1': { numerator: 25 }, 'cam-2': { numerator: 50 } }, { 'cam-1': hole(30), 'cam-2': hole(15) }));
    await renderAndError(x);
    expect((await failed(x, job.jobId)).error).toBe(`Strom reported an error while rendering the export: ${STROM_TEXT}`);
  });

  it('keeps Strom\'s text when the segments cannot be read', async () => {
    let n = 0;
    // The range check reads the extent (first, last); the diagnosis then fails.
    const flaky = { get: async (p: string) => { if (p.includes('timerange=')) throw new Error('boom'); n++; return [{ timerange: range(T0, T0 + 30) }]; } };
    const job = start(x, [item()], flaky);
    await renderAndError(x);
    expect((await failed(x, job.jobId)).error).toContain(STROM_TEXT);
    expect(n).toBeGreaterThan(0);
  });

  it('looks for the gap when the export does not finish in time, too', async () => {
    await mock.close();
    x = await make({ graceMs: 20 });
    // A 100 ms clip with a 60 ms hole inside it, and no end of stream: the guard fires after the playing time plus the grace.
    const short = item({ outT: (ns(T0 + 10) + 100_000_000n).toString() });
    const job = start(x, [short], store({ 'cam-1': [`[${T0}:0_${T0 + 10}:20000000)`, `[${T0 + 10}:80000000_${T0 + 30}:0)`] }));
    expect((await failed(x, job.jobId)).error).toBe('Clip "Clip 16": media missing at 08:00:10 UTC, the recording has a gap.');
  });
});
