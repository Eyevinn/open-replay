import type { AudioTransition, VideoTransition } from '../db/library-types.js';
import { entryTransition, isPlainCut } from './audio-transition.js';
import type { RunnerItem } from './playlist-runner.js';
import { streamChannels } from './streams.js';
import type { TamsClient } from './tams.js';
import { entryTransition as entryVideoTransition } from './video-transition.js';

type Doc = Record<string, unknown> & { _id: string; type?: string };

/**
 * The playlist's entries as the runner takes them, in order, each at `entry.speed ?? clip.speed`. An entry whose clip is gone is left
 * out and named in `skipped`. `startAt(i)` is where the stored entry `i` lands among the items. `playable` is what a run would cue.
 * Shared by playing a playlist and exporting it (ADR-0005: one meaning of order, In/Out, speed and audio).
 */
export async function loadPlaylistItems(getDoc: (id: string, type: string) => Promise<Doc | null>, playlist: Doc, tams: TamsClient) {
  const stored = (playlist['items'] as { entryId?: string; enabled?: boolean; clipId: string; streamId?: string; speed?: number; audio?: boolean; audioChannels?: number[]; audioTransition?: Partial<AudioTransition>; videoTransition?: Partial<VideoTransition> }[] | undefined) ?? [];
  const skipped: string[] = [];
  const items: RunnerItem[] = [];
  const playable: { name: string; streamId: string; inT: string; outT: string }[] = [];
  const before: number[] = [];
  // The channels each camera has now, read once per camera; null when they cannot be read (ADR-0022: stale indices are dropped only when they can).
  const known = new Map<string, Promise<Set<number> | null>>();
  const channelsOf = (streamId: string) => {
    let k = known.get(streamId);
    if (!k) known.set(streamId, (k = streamChannels(tams, streamId).then((c) => (c && c.length > 0 ? new Set(c.map((x) => x.index)) : null))));
    return k;
  };
  for (const [at, it] of stored.entries()) {
    before.push(items.length);
    const clip = await getDoc(it.clipId, 'clip');
    if (!clip) {
      skipped.push(it.clipId);
      continue;
    }
    const enabled = it.enabled !== false;
    // An imported clip is its own file, not a moment the cameras recorded: an entry's camera never applies to it.
    const streamId = clip['imported'] ? String(clip['streamId']) : (it.streamId ?? String(clip['streamId']));
    if (enabled) playable.push({ name: String(clip['name']), streamId, inT: String(clip['inT']), outT: String(clip['outT']) });
    // ADR-0022: a list wins; an old entry with no list reads `audio: false` as none and anything else as all (no list sent).
    let audioChannels: number[] | undefined = it.audioChannels ?? (it.audio === false ? [] : undefined);
    let allChannels = false; // the list is every channel the camera has now: nothing for a later reset to undo
    if (audioChannels && audioChannels.length > 0) {
      const has = await channelsOf(streamId);
      if (has) {
        audioChannels = audioChannels.filter((c) => has.has(c));
        allChannels = audioChannels.length === has.size;
      }
    }
    const transition = entryTransition(playlist['audioTransition'] as Partial<AudioTransition> | undefined, it.audioTransition);
    const videoTransition = entryVideoTransition(playlist['videoTransition'] as Partial<VideoTransition> | undefined, it.videoTransition);
    items.push({
      ...(videoTransition.type === 'cut' ? {} : { videoTransition }),
      ...(isPlainCut(transition) ? {} : { transition }),
      entryId: it.entryId ?? `entry-${at}`, enabled, clipId: it.clipId, name: String(clip['name']), source: tams.sourceOf(streamId), streamId,
      inT: String(clip['inT']), outT: String(clip['outT']), speed: it.speed ?? (typeof clip['speed'] === 'number' ? clip['speed'] : 1),
      audio: audioChannels ? audioChannels.length > 0 : true,
      ...(audioChannels ? { audioChannels } : {}),
      ...(allChannels ? { allChannels } : {}),
    });
  }
  return { items, skipped, playable, startAt: (i: number) => before[i] ?? items.length };
}

/**
 * One clip as the runner takes it (#183): a one-entry list at the clip's own camera, In, Out and saved speed, with the clip's `audioChannels`
 * (a clip with none reads its `audio` flag: off is silent, else all channels). Goes through `loadPlaylistItems`, so the channels are
 * resolved the same way as an entry's.
 */
export async function loadClipItems(getDoc: (id: string, type: string) => Promise<Doc | null>, clip: Doc, tams: TamsClient) {
  const entry = {
    clipId: clip._id,
    ...(Array.isArray(clip['audioChannels']) ? { audioChannels: clip['audioChannels'] as number[] } : {}),
    ...(clip['audio'] === false ? { audio: false } : {}),
  };
  return loadPlaylistItems((id, type) => (id === clip._id && type === 'clip' ? Promise.resolve(clip) : getDoc(id, type)), { _id: `clip-export:${clip._id}`, items: [entry] }, tams);
}
