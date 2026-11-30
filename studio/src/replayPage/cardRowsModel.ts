import type { TagDoc } from '../lib/libraryApi'

/**
 * The five most used tags by clip count, ties in the order of Studio's default tag list (`settings.markTags`), then in
 * the server's order. Called once per visit (#8): the chips never move after that.
 */
export function topTags(tags: TagDoc[], markTags: string[], n = 5): string[] {
  const rank = (name: string) => {
    const i = markTags.indexOf(name)
    return i < 0 ? Number.MAX_SAFE_INTEGER : i
  }
  return tags
    .map((t, i) => ({ t, i }))
    .sort((a, b) => b.t.count - a.t.count || rank(a.t.name) - rank(b.t.name) || a.i - b.i)
    .slice(0, n)
    .map((x) => x.t.name)
}

/** The tag in `known` that `text` names, ignoring case, or null. */
export const findNamed = (known: string[], text: string): string | null => known.find((k) => k.toLowerCase() === text.toLowerCase()) ?? null
