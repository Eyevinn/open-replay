import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync('src/replayPage/speedMenu.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const decls = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => (m[1] ?? '').trim() === selector).map((m) => m[2] ?? '').join(';')

describe('the speed label (#160)', () => {
  it('at a changed speed is amber text with no fill, and 100% stays muted', () => {
    expect(decls('.rp .spmbtn.changed')).toMatch(/color:var\(--amber\)/)
    expect(decls('.rp .spmbtn.changed')).not.toMatch(/background/)
    expect(decls('.rp .spmbtn')).toMatch(/background:none/)
    expect(decls('.rp .spmbtn.muted')).toMatch(/color:var\(--dim\)/)
  })
  it('does not use the class teal, which quick.css paints as a filled button', () => {
    expect(css).not.toMatch(/\.teal\b/)
    expect(readFileSync('src/replayPage/quick.css', 'utf8')).toMatch(/\.rp button\.teal\{/)
    expect(readFileSync('src/replayPage/SpeedMenu.tsx', 'utf8')).not.toMatch(/'teal'|\bteal /)
  })
})
