import type { Stream } from '../model'

/** The two tags that name the production a stream was recorded for: Open Live's capture writes the first, older recordings the second. */
export const PRODUCTION_KEYS = ['openlive-production', 'production'] as const

export interface ProductionOption {
  /** `key=value`, for example `openlive-production=prod-1`. */
  tag: string
  /** Streams carrying it, the program flow of a capture not counted. */
  cameras: number
}

/** The productions the store holds, one per distinct production tag. */
export function productionOptions(streams: Stream[]): ProductionOption[] {
  const found = new Map<string, number>()
  for (const s of streams) {
    for (const key of PRODUCTION_KEYS) {
      const value = s.tags[key]
      if (!value) continue
      const tag = `${key}=${value}`
      found.set(tag, (found.get(tag) ?? 0) + (s.tags['openlive-role'] === 'pgm' ? 0 : 1))
    }
  }
  return [...found].map(([tag, cameras]) => ({ tag, cameras })).sort((a, b) => a.tag.localeCompare(b.tag))
}

/** The tags a replay of a production selects: an Open Live capture needs the role as well, so the program is left out (ADR-0008). */
export const replayTagsFor = (productionTag: string): string[] => (productionTag.startsWith('openlive-production=') ? [productionTag, 'openlive-role=iso'] : [productionTag])

/** Tags handed from the Streams page to New replay, read once. */
let prefill: string[] | null = null
export const setReplayPrefill = (tags: string[]) => {
  prefill = tags
}
export const takeReplayPrefill = (): string[] | null => {
  const t = prefill
  prefill = null
  return t
}
