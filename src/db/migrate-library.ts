import { randomUUID } from 'node:crypto';
import type { DocumentScope } from 'nano';
import { counterId, markNameMax, savedSpeeds } from './library-types.js';

type Doc = Record<string, unknown> & { _id: string; _rev?: string };

const isSavedSpeed = (v: unknown): boolean => typeof v === 'number' && (savedSpeeds as readonly number[]).includes(v);

/** The nearest of 1, 0.5 and 0.25; a tie goes to the faster one (0.75 is 1, 0.375 is 0.5). Anything that is not a positive number is 1. */
export function snapSpeed(v: unknown): 1 | 0.5 | 0.25 {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return 1;
  if (v >= 0.75) return 1;
  return v >= 0.375 ? 0.5 : 0.25;
}

const validMarkName = (v: unknown): boolean => typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= markNameMax;

function migrateEntry(i: Record<string, unknown>): Record<string, unknown> {
  const { speed, audioTracks, ...rest } = i;
  const fresh = typeof i['entryId'] !== 'string';
  const out: Record<string, unknown> = {
    ...rest,
    entryId: fresh ? randomUUID() : i['entryId'],
    enabled: typeof i['enabled'] === 'boolean' ? i['enabled'] : true,
    // ADR-0018: one audio switch replaces the four tracks; on if any track was on, on when there were none.
    audio: typeof i['audio'] === 'boolean' ? i['audio'] : Array.isArray(audioTracks) ? audioTracks.some((t) => t === true) : true,
  };
  if (fresh) {
    const snapped = snapSpeed(speed);
    if (snapped !== 1) out['speed'] = snapped;
  } else if (speed !== undefined) {
    out['speed'] = speed;
  }
  return out;
}

/**
 * Brings records saved in the first library shape to the current one (ADR-0004 in the dev team repo):
 * a mark loses `tag`, and its `name` only if that is not a valid name (a string of 1 to 80 characters once trimmed); a clip loses `starred` and the single `tag`, gets `speed` 1 (an old clip's stored speed is dropped; a clip with none of 1, 0.5 or 0.25 gets 1), gets `tags` (the old
 * tag, if any) and a per-group `number` (in order of creation), and the group's counter is set past the highest.
 * A playlist gets `groupId` (the group of its first clip that still exists; a playlist with none is dropped, as
 * it is empty or names only deleted clips), `autoPlay` false, and its entries get `audio` (on if any of the old four audio tracks was on, ADR-0018; the tracks are dropped), an `entryId`
 * and `enabled: true` (ADR-0016 in the dev team repo). An entry with no `entryId` yet also has its speed snapped to the nearest
 * of 1, 0.5 and 0.25 and the field dropped when that is 1, so it follows its clip (ADR-0015); an entry that has an `entryId` is
 * never touched for its speed, so a speed set on purpose survives every start.
 * Safe to run on every start: a record already in the new shape is left alone.
 */
export async function migrateLibrary(docs: DocumentScope<any>): Promise<{ marks: number; clips: number; playlists: number }> {
  const find = async (type: string): Promise<Doc[]> =>
    (await docs.find({ selector: { type, createdAt: { $gt: null } }, limit: 1_000_000 })).docs as Doc[];
  const done = { marks: 0, clips: 0, playlists: 0 };

  for (const m of await find('mark')) {
    const badName = 'name' in m && !validMarkName(m['name']);
    if (!badName && !('tag' in m)) continue;
    const { tag: _tag, ...noTag } = m;
    const { name: _name, ...noName } = noTag;
    const rest = badName ? noName : noTag;
    await docs.insert(rest);
    done.marks++;
  }

  const clips = (await find('clip')).sort((a, b) => String(a['createdAt']).localeCompare(String(b['createdAt'])));
  const next = new Map<string, number>();
  const highest = (g: string) => next.get(g) ?? 0;
  for (const c of clips) {
    if (typeof c['number'] === 'number') next.set(String(c['groupId']), Math.max(highest(String(c['groupId'])), c['number'] as number));
  }
  for (const c of clips) {
    const legacy = 'starred' in c || 'tag' in c || typeof c['number'] !== 'number' || !Array.isArray(c['tags']);
    if (!legacy && isSavedSpeed(c['speed'])) continue;
    const g = String(c['groupId']);
    const { starred: _st, tag, ...rest } = c;
    const number = typeof c['number'] === 'number' ? (c['number'] as number) : highest(g) + 1;
    next.set(g, Math.max(highest(g), number));
    const tags = Array.isArray(c['tags']) ? (c['tags'] as string[]) : typeof tag === 'string' && tag ? [tag] : [];
    await docs.insert({ ...rest, number, tags, speed: !legacy && isSavedSpeed(c['speed']) ? c['speed'] : 1 }); // a speed from the first shape meant nothing: every existing clip starts at 1
    done.clips++;
  }

  const groupOfClip = new Map(clips.map((c) => [c._id, String(c['groupId'])]));
  for (const p of await find('playlist')) {
    const items = Array.isArray(p['items']) ? (p['items'] as Record<string, unknown>[]) : [];
    const current = typeof p['groupId'] === 'string' && typeof p['autoPlay'] === 'boolean'
      && items.every((i) => typeof i['audio'] === 'boolean' && !('audioTracks' in i) && typeof i['entryId'] === 'string' && typeof i['enabled'] === 'boolean');
    if (current) continue;
    const groupId = typeof p['groupId'] === 'string' ? p['groupId'] : items.map((i) => groupOfClip.get(String(i['clipId']))).find((g) => g !== undefined);
    if (!groupId) {
      await docs.destroy(p._id, p._rev!);
    } else {
      await docs.insert({
        ...p, groupId, autoPlay: p['autoPlay'] === true,
        items: items.map(migrateEntry),
      });
    }
    done.playlists++;
  }

  for (const [g, n] of next) {
    let cur: Doc | undefined;
    try {
      cur = (await docs.get(counterId(g))) as Doc;
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode !== 404) throw err;
    }
    if (cur && Number(cur['n']) >= n) continue;
    await docs.insert({ ...(cur ?? { _id: counterId(g) }), n, type: 'counter' });
  }
  return done;
}
