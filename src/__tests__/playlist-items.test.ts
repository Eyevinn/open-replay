import { describe, expect, it } from 'vitest';
import { loadPlaylistItems } from '../lib/playlist-items.js';
import type { TamsClient } from '../lib/tams.js';

const audio = { audio_track: { channel_range: '0_1' } };
const flow = (n: number) => ({ flow_collection: [{ id: 'v', role: 'video', container_mapping: {} }, ...Array.from({ length: n }, (_, k) => ({ id: `a${k}`, role: `CH${k}`, container_mapping: audio }))] });
const clip = { _id: 'clip:a', type: 'clip', name: 'A', streamId: 'cam', inT: '1', outT: '2', speed: 1 };
const getDoc = async (id: string) => (id === 'clip:a' ? clip : null);
const tamsOf = (get: (p: string) => Promise<unknown>) => ({ sourceOf: (id: string) => `src/${id}`, get }) as unknown as TamsClient;
const load = async (items: object[], tams: TamsClient) =>
  (await loadPlaylistItems(getDoc, { _id: 'playlist:p', items }, tams)).items.map((i) => [i.audio, i.audioChannels]);

describe('loadPlaylistItems: audio channels (ADR-0022)', () => {
  it('reads an old entry: audio false is silent, audio true or absent is all (no list)', async () => {
    const tams = tamsOf(async () => { throw new Error('unreachable'); });
    expect(await load([{ clipId: 'clip:a', audio: false }, { clipId: 'clip:a', audio: true }, { clipId: 'clip:a' }], tams)).toEqual([[false, []], [true, undefined], [true, undefined]]);
  });

  it('puts an entry\'s list on the item, and a list wins over an old audio flag', async () => {
    const tams = tamsOf(async () => flow(4));
    expect(await load([{ clipId: 'clip:a', audioChannels: [1, 3] }, { clipId: 'clip:a', audioChannels: [], audio: true }, { clipId: 'clip:a', audioChannels: [0], audio: false }], tams))
      .toEqual([[true, [1, 3]], [false, []], [true, [0]]]);
  });

  it('drops an index the camera no longer has, and plays the rest', async () => {
    const tams = tamsOf(async () => flow(2));
    expect(await load([{ clipId: 'clip:a', audioChannels: [0, 1, 3] }, { clipId: 'clip:a', audioChannels: [5] }], tams)).toEqual([[true, [0, 1]], [false, []]]);
  });

  it('sends the list unchanged when the camera cannot be read', async () => {
    const tams = tamsOf(async () => { throw new Error('unreachable'); });
    expect(await load([{ clipId: 'clip:a', audioChannels: [0, 3] }], tams)).toEqual([[true, [0, 3]]]);
  });
});

describe('loadPlaylistItems: imported clips', () => {
  const tams = tamsOf(async () => { throw new Error('unreachable'); });
  const streams = async (imported: boolean) => {
    const get = async () => ({ ...clip, streamId: 'file', ...(imported ? { imported: true } : {}) });
    const r = await loadPlaylistItems(get, { _id: 'playlist:p', items: [{ clipId: 'clip:a', streamId: 'cam' }, { clipId: 'clip:a' }] }, tams);
    return { items: r.items.map((i) => i.streamId), playable: r.playable.map((i) => i.streamId) };
  };

  it('plays the imported file, whatever camera an entry has saved', async () => {
    expect(await streams(true)).toEqual({ items: ['file', 'file'], playable: ['file', 'file'] });
  });

  it('still plays a camera clip\'s entry from the entry\'s own camera', async () => {
    expect(await streams(false)).toEqual({ items: ['cam', 'file'], playable: ['cam', 'file'] });
  });
});
