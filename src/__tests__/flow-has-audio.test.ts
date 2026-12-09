import { describe, expect, it } from 'vitest';
import { flowHasAudio } from '../lib/streams.js';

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
