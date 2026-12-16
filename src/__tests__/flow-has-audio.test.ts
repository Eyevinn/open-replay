import { describe, expect, it } from 'vitest';
import { flowAudioChannels, flowHasAudio, listStreams } from '../lib/streams.js';

describe('flowHasAudio', () => {
  it('is true when a collection member maps an audio track, whatever its role is called', () => {
    expect(
      flowHasAudio({
        flow_collection: [
          { id: 'v', role: 'video', container_mapping: {} },
          { id: 'a', role: 'SRC', container_mapping: { audio_track: { channel_range: '0_1' } } },
        ],
      }),
    ).toBe(true);
  });

  it('is false for a video-only multi-flow, a single flow and a flow with no collection', () => {
    expect(flowHasAudio({ flow_collection: [{ id: 'v', role: 'video', container_mapping: {} }] })).toBe(false);
    expect(flowHasAudio({ flow_collection: [] })).toBe(false);
    expect(flowHasAudio({})).toBe(false);
  });

  it('does not trust a role that merely starts with audio', () => {
    expect(flowHasAudio({ flow_collection: [{ id: 'x', role: 'audio-0' }] })).toBe(false);
  });
});

describe('flowAudioChannels', () => {
  const audio = { audio_track: { channel_range: '0_1' } };
  it('numbers the audio members in collection order and labels them with their role', () => {
    expect(
      flowAudioChannels({
        flow_collection: [
          { id: 'v', role: 'video', container_mapping: {} },
          { id: 'a0', role: 'Main', container_mapping: audio },
          { id: 'a1', container_mapping: audio },
          { id: 'a2', role: 'audio-0', container_mapping: audio },
        ],
      }),
    ).toEqual([{ index: 0, label: 'Main' }, { index: 1, label: '' }, { index: 2, label: 'audio-0' }]);
  });

  it('is empty for a flow without audio members', () => {
    expect(flowAudioChannels({ flow_collection: [{ id: 'v', role: 'video' }] })).toEqual([]);
    expect(flowAudioChannels({})).toEqual([]);
  });

  it('is returned by the streams list beside hasAudio, with several channels and with one', async () => {
    const flows = [
      { id: 'four', label: 'Four', flow_collection: [0, 1, 2, 3].map((k) => ({ id: `a${k}`, role: `CH${k + 1}`, container_mapping: audio })) },
      { id: 'one', label: 'One', flow_collection: [{ id: 'a', role: 'SRC', container_mapping: audio }] },
      { id: 'none', label: 'None' },
    ];
    const seg = [{ timerange: '[1764165000:0_1764165001:0)' }];
    const tams = { get: async (p: string) => (p === '/flows' ? flows : seg) } as never;
    const out = await listStreams(tams, 1764165002000);
    const by = Object.fromEntries(out.map((s) => [s.id, s]));
    expect(by['four']).toMatchObject({ hasAudio: true, channels: [0, 1, 2, 3].map((k) => ({ index: k, label: `CH${k + 1}` })) });
    expect(by['one']).toMatchObject({ hasAudio: true, channels: [{ index: 0, label: 'SRC' }] });
    expect(by['none']).toMatchObject({ hasAudio: false, channels: [] });
  });
});
