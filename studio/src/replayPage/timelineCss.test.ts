import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// jsdom cannot lay out, so this reads the stylesheet source (#132).
const css = readFileSync('src/replayPage/timeline.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const decls = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => (m[1] ?? '').split(',').map((x) => x.trim()).includes(selector))
    .map((m) => m[2] ?? '')
    .join(';')

describe('the timeline clock width (#132)', () => {
  it('the first track of the scrub row sizes to the time jump, not a fixed ch value', () => {
    const cols = /grid-template-columns:\s*([^;]+)/.exec(decls('.rp .rp-scrub'))?.[1]?.trim().split(/\s+(?![^(]*\))/)
    expect(cols?.[0]).toBe('auto')
    expect(cols?.[2]).toBe('8.5ch')
  })
  it('the time jump text has a fixed width that includes its padding and border', () => {
    expect(decls('.rp .tj-text')).toMatch(/width:\s*calc\(11ch \+ 18px\)/)
  })
})
