import type { RunnerItem } from './playlist-runner.js';
import type { TamsClient } from './tams.js';

type Doc = Record<string, unknown> & { _id: string; type?: string };

/**
 * The playlist's entries as the runner takes them, in order, each at `entry.speed ?? clip.speed`. An entry whose clip is gone is left
 * out and named in `skipped`. `startAt(i)` is where the stored entry `i` lands among the items. `playable` is what a run would cue.
 * Shared by playing a playlist and exporting it (ADR-0005: one meaning of order, In/Out, speed and audio).
 */
export async function loadPlaylistItems(getDoc: (id: string, type: string) => Promise<Doc | null>, playlist: Doc, tams: TamsClient) {
  const stored = (playlist['items'] as { entryId?: string; enabled?: boolean; clipId: string; streamId?: string; speed?: number; audio?: boolean }[] | undefined) ?? [];
  const skipped: string[] = [];
  const items: RunnerItem[] = [];
  const playable: { name: string; streamId: string; inT: string; outT: string }[] = [];
  const before: number[] = [];
  for (const [at, it] of stored.entries()) {
    before.push(items.length);
    const clip = await getDoc(it.clipId, 'clip');
    if (!clip) {
      skipped.push(it.clipId);
      continue;
    }
    const enabled = it.enabled !== false;
    const streamId = it.streamId ?? String(clip['streamId']);
    if (enabled) playable.push({ name: String(clip['name']), streamId, inT: String(clip['inT']), outT: String(clip['outT']) });
    items.push({
      entryId: it.entryId ?? `entry-${at}`, enabled, clipId: it.clipId, name: String(clip['name']), source: tams.sourceOf(streamId),
      inT: String(clip['inT']), outT: String(clip['outT']), speed: it.speed ?? (typeof clip['speed'] === 'number' ? clip['speed'] : 1),
      audio: it.audio !== false,
    });
  }
  return { items, skipped, playable, startAt: (i: number) => before[i] ?? items.length };
}
