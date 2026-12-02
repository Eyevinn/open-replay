import type { Stream } from '../model'

/** A set of streams that belong together, shown under one head. */
export interface SourceGroup {
  /** `openlive-production=<id>`, `production=<name>`, `label=<prefix>` or `other`. */
  key: string
  name: string
  streams: Stream[]
}

const OTHER_KEY = 'other'
/** Separators between a group's prefix and a source name in a label, in the order they are looked for. */
const SEPARATORS = [' – ', ' - ', ': ', ' / ']
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** The label split at the earliest separator, when both sides are non-empty after trimming. */
function splitLabel(label: string): { prefix: string; rest: string; sep: string } | null {
  let best: { at: number; sep: string } | null = null
  for (const sep of SEPARATORS) {
    const at = label.indexOf(sep)
    if (at >= 0 && (!best || at < best.at)) best = { at, sep }
  }
  if (!best) return null
  const prefix = label.slice(0, best.at).trim()
  const rest = label.slice(best.at + best.sep.length).trim()
  return prefix && rest ? { prefix, rest, sep: best.sep } : null
}

/** The part of an Open Live flow label before its first ` – `. */
const openLivePrefix = (label: string) => {
  const at = label.indexOf(' – ')
  return at > 0 ? label.slice(0, at) : null
}

/** True for the program flow of an Open Live capture (`openlive-role=pgm`). */
export const isProgram = (s: Stream): boolean => s.tags['openlive-role'] === 'pgm'

/** `1080p50` gives `50 fps`; an empty string when the format has no frame rate (`mp2t`, `1080p`). The API rounds the rate, so 59.94 arrives as 60. */
export function frameRate(s: Stream): string {
  const m = /^\d+[pi](\d+(?:\.\d+)?)$/.exec(s.format.trim())
  return m ? `${m[1]} fps` : ''
}

/** The short name of a stream: `source_name`, else the label without its group's prefix, else the label, else the start of the id. Pass the group the stream is in; without it only an Open Live capture label is shortened. */
export function displayName(s: Stream, group?: SourceGroup): string {
  const source = s.tags.source_name?.trim()
  if (source) return source
  const label = s.label.trim()
  if (!label) return s.id.slice(0, 8)
  if (s.tags['openlive-production']) {
    const at = label.indexOf(' – ')
    const rest = at > 0 ? label.slice(at + 3).trim() : ''
    return rest || label
  }
  if (group?.key.startsWith('label=')) {
    const split = splitLabel(label)
    if (split && split.prefix === group.key.slice('label='.length)) return split.rest
  }
  return label
}

/** Where a stream goes before the groups are named: its key, and the part of its label that votes for the name. */
function keyOf(s: Stream, prefixCount: Map<string, number>): string {
  const ol = s.tags['openlive-production']
  if (ol) return `openlive-production=${ol}`
  const prod = s.tags.production
  if (prod) return `production=${prod}`
  const split = splitLabel(s.label)
  if (split && (prefixCount.get(split.prefix) ?? 0) >= 2) return `label=${split.prefix}`
  return OTHER_KEY
}

const inputOf = (s: Stream): number | null => {
  const v = s.tags['openlive-input']?.trim()
  return v && /^\d+$/.test(v) ? Number(v) : null
}

/** Groups streams by production, found by the first rule that applies: `openlive-production`, `production`, a label prefix shared by two or more streams, else Other. Groups A to Z, Other last; streams by `openlive-input`, then name. */
export function groupStreams(streams: Stream[]): SourceGroup[] {
  // A prefix counts only among streams no tag has placed.
  const prefixCount = new Map<string, number>()
  for (const s of streams) {
    if (s.tags['openlive-production'] || s.tags.production) continue
    const split = splitLabel(s.label)
    if (split) prefixCount.set(split.prefix, (prefixCount.get(split.prefix) ?? 0) + 1)
  }
  const byKey = new Map<string, Stream[]>()
  for (const s of streams) {
    const key = keyOf(s, prefixCount)
    byKey.set(key, [...(byKey.get(key) ?? []), s])
  }
  const groups: SourceGroup[] = [...byKey].map(([key, members]) => {
    let name = 'Other'
    if (key.startsWith('openlive-production=')) {
      const votes = new Map<string, number>()
      for (const m of members) {
        const n = openLivePrefix(m.label)
        if (n) votes.set(n, (votes.get(n) ?? 0) + 1)
      }
      // Most common name; a tie goes to the one seen first.
      name = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? key.slice('openlive-production='.length)
    } else if (key !== OTHER_KEY) {
      name = key.slice(key.indexOf('=') + 1)
    }
    return { key, name, streams: members }
  })
  // Two groups with one name: add the start of the tag value.
  const nameCount = new Map<string, number>()
  for (const g of groups) nameCount.set(g.name, (nameCount.get(g.name) ?? 0) + 1)
  for (const g of groups) {
    if (g.key !== OTHER_KEY && (nameCount.get(g.name) ?? 0) > 1) g.name = `${g.name} · ${g.key.slice(g.key.indexOf('=') + 1).slice(0, 8)}`
  }
  for (const g of groups) {
    g.streams.sort((a, b) => {
      const ia = inputOf(a)
      const ib = inputOf(b)
      if (ia !== null && ib !== null && ia !== ib) return ia - ib
      if (ia !== null && ib === null) return -1
      if (ia === null && ib !== null) return 1
      return collator.compare(displayName(a, g), displayName(b, g)) || a.id.localeCompare(b.id)
    })
  }
  return groups.sort((a, b) => {
    if (a.key === OTHER_KEY || b.key === OTHER_KEY) return a.key === OTHER_KEY ? (b.key === OTHER_KEY ? 0 : 1) : -1
    return collator.compare(a.name, b.name) || a.key.localeCompare(b.key)
  })
}
