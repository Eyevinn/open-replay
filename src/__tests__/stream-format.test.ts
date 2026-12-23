import { describe, expect, it } from 'vitest';
import { listStreams, videoParameters, type Flow } from '../lib/streams.js';
import type { TamsClient } from '../lib/tams.js';

/** A camera as Open Live records it: a multi flow without picture values, and its video member with them. */
const multi = (id: string): Flow => ({
  id,
  label: id,
  container: 'video/mp2t',
  flow_collection: [{ id: `${id}-a`, role: 'audio' }, { id: `${id}-v`, role: 'video' }],
});
const video = (id: string, essence_parameters?: Flow['essence_parameters']): Flow => ({ id: `${id}-v`, container: 'video/mp2t', essence_parameters });

/** The `format` of each listed flow. Only the given flows have segments, and any other request fails the test. */
async function formats(flows: Flow[], listed: string[]): Promise<Record<string, string>> {
  const tams = {
    get: async (path: string) => {
      if (path === '/flows') return flows;
      const id = /^\/flows\/([^/]+)\/segments\?/.exec(path)?.[1];
      if (id === undefined) throw new Error(`unexpected request ${path}`);
      return listed.includes(id) ? [{ timerange: '[100:0_200:0)' }] : [];
    },
  } as unknown as TamsClient;
  return Object.fromEntries((await listStreams(tams, 1e12)).map((s) => [s.id, s.format]));
}

describe('the format of a listed stream', () => {
  it("reads height and frame rate from the video member's essence_parameters", async () => {
    const flows = [
      multi('skate'), video('skate', { frame_height: 1080, frame_rate: { numerator: 100, denominator: 1 } }),
      multi('skate2'), video('skate2', { frame_height: 1080, frame_rate: { numerator: 50, denominator: 1 } }),
    ];
    expect(await formats(flows, ['skate', 'skate2'])).toEqual({ skate: '1080p100', skate2: '1080p50' });
  });

  it('reads a single video flow from its own essence_parameters', async () => {
    const flows: Flow[] = [{ id: 'cam', essence_parameters: { frame_height: 720, frame_rate: { numerator: 25 } } }];
    expect(await formats(flows, ['cam'])).toEqual({ cam: '720p25' });
  });

  it('prefers the top-level values', async () => {
    const flows = [{ ...multi('cam'), frame_height: 720, frame_rate: { numerator: 25 } }, video('cam', { frame_height: 1080, frame_rate: { numerator: 50 } })];
    expect(await formats(flows, ['cam'])).toEqual({ cam: '720p25' });
  });

  it('shows the container when there are no values or no video member', async () => {
    const flows = [multi('bare'), video('bare'), multi('lost'), { id: 'plain', container: 'video/mp2t' }];
    expect(await formats(flows, ['bare', 'lost', 'plain'])).toEqual({ bare: 'mp2t', lost: 'mp2t', plain: 'mp2t' });
  });
});

describe('videoParameters', () => {
  it('keeps a fractional frame rate exact and can read the member from the store', async () => {
    const rate = { numerator: 30000, denominator: 1001 };
    const found = await videoParameters(multi('cam'), async (id) => (id === 'cam-v' ? video('cam', { frame_rate: rate }) : undefined));
    expect(found.frameRate).toEqual(rate);
  });

  it('does not ask for the member when the flow has all the values', async () => {
    const found = await videoParameters({ ...multi('cam'), frame_width: 1280, frame_height: 720, frame_rate: { numerator: 25 } }, () => { throw new Error('asked'); });
    expect(found).toEqual({ frameWidth: 1280, frameHeight: 720, frameRate: { numerator: 25 } });
  });

  it('reads the width from the video member when the flow has none', async () => {
    const found = await videoParameters({ ...multi('cam'), frame_height: 720, frame_rate: { numerator: 25 } }, () => video('cam', { frame_width: 1280 }));
    expect(found.frameWidth).toBe(1280);
  });
});
