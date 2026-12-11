import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const full = readFileSync('src/replayPage/replayPage.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const phoneAt = full.indexOf('@media (max-width:700px)')
const css = full.slice(0, phoneAt) // the rules outside the phone block

// the declarations of every rule whose selector list contains `selector` exactly, in source order
const decls = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => (m[1] ?? '').split(',').map((x) => x.trim()).includes(selector))
    .map((m) => m[2] ?? '')

describe('the cameras panel (#59)', () => {
  it('stretches in the desktop grid', () => {
    const base = decls('.rp .a-ang')
    expect(base.length).toBeGreaterThan(0)
    expect(base.join(';')).not.toMatch(/align-self/)
  })
  it('stays as tall as its content in a popped-out window and on a phone', () => {
    expect(decls('.rp.solo .a-ang').join(';')).toMatch(/align-self:\s*start/)
    const phone = full.slice(phoneAt)
    expect(phone).toMatch(/\.rp \.a-ang\{align-self:start\}/)
  })
})

describe('the screen colour (data-screen)', () => {
  it('every rule that uses --rp-screen-text is under .rp[data-screen], where it is defined', () => {
    const users = [...full.matchAll(/([^{}]+)\{([^{}]*var\(--rp-screen-text\)[^{}]*)\}/g)].map((m) => (m[1] ?? '').trim())
    expect(users.length).toBeGreaterThan(0)
    for (const sel of users) for (const one of sel.split(',')) expect(one.trim(), one).toMatch(/^\.rp\[data-screen\]/)
  })
})
