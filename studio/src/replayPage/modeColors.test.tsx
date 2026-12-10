import { readFileSync } from 'node:fs'
import { cleanup, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ViewSwitch } from './ViewSwitch'
import { ScreenPick } from './ScreenPick'

afterEach(cleanup)

const read = (f: string) => readFileSync(`src/replayPage/${f}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
// the declarations of every rule whose selector list contains `selector` exactly, in source order
const decls = (css: string, selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => (m[1] ?? '').split(',').map((x) => x.trim()).includes(selector))
    .map((m) => m[2] ?? '')
    .join(';')

const page = read('replayPage.css')
const viewer = read('viewer.css')
const transport = read('transport.css')
const pageVars = page.slice(0, page.indexOf('}'))

describe('PRV green, PGM red, Mark In violet (#85)', () => {
  it('declares preview green as #22A55B and keeps program red', () => {
    expect(pageVars).toMatch(/--prv:\s*#22A55B/i)
    expect(page).toMatch(/--red:#ef4b4b/)
  })
  it('fills the PRV segment green and the PGM segment red with white text; the Tag switch keeps teal', () => {
    expect(decls(page, '.rp .rp-vseg button.prv.on')).toMatch(/background:var\(--prv\);color:#fff/)
    expect(decls(page, '.rp .rp-vseg button.pgm.on')).toMatch(/background:var\(--red\);color:#fff/)
    expect(decls(page, '.rp .rp-vseg button.on')).toMatch(/var\(--teal\)/)
  })
  it('frames each window in 2 px of its colour and drops the teal active outline', () => {
    expect(decls(viewer, '.rp .rp-vid#vid2')).toMatch(/outline:2px solid var\(--prv\)/)
    expect(decls(viewer, '.rp .rp-vid#vid')).toMatch(/outline:2px solid var\(--red\)/)
    expect(decls(viewer, '.rp .rp-vid.act')).toBe('')
  })
  it('colours the badges green on PRV and red on PGM, never teal', () => {
    expect(decls(viewer, '.rp .rp-vid#vid2 .rp-mon')).toMatch(/background:var\(--prv\)/)
    expect(decls(viewer, '.rp .rp-vid#vid .rp-mon')).toMatch(/background:var\(--red\)/)
    expect(decls(viewer, '.rp .rp-vid.act .rp-mon')).toBe('')
  })
  it('turns Mark In violet and leaves Mark Out teal', () => {
    for (const sel of ['.rp .rp-transport #markIn', '.rp .rp-transport #markIn:hover:not(:disabled)', '.rp .rp-transport #markIn.set']) {
      expect(decls(transport, sel)).not.toMatch(/var\(--red\)/)
    }
    expect(decls(transport, '.rp .rp-transport #markIn')).toMatch(/color:var\(--violet\)/)
    expect(pageVars).toMatch(/--violet:#[0-9a-f]{6}/i)
    expect(decls(transport, '.rp .rp-transport #markOut')).toMatch(/var\(--teal\)/)
  })
})

describe('the screen segments carry their screen class', () => {
  it('ViewSwitch: prv and pgm, both on in Both mode', () => {
    const { container } = render(<ViewSwitch mode="both" onChange={() => {}} onActivate={() => {}} />)
    const g = within(container.querySelector<HTMLElement>('#vseg')!)
    expect(g.getByRole('button', { name: /PRV/ }).className).toBe('prv on')
    expect(g.getByRole('button', { name: /PGM/ }).className).toBe('pgm on')
  })
  it('ViewSwitch: only the shown screen is on', () => {
    const { container } = render(<ViewSwitch mode="pgm" onChange={() => {}} onActivate={() => {}} />)
    const g = within(container.querySelector<HTMLElement>('#vseg')!)
    expect(g.getByRole('button', { name: /PRV/ }).className).toBe('prv')
    expect(g.getByRole('button', { name: /PGM/ }).className).toBe('pgm on')
  })
  it('ScreenPick: the picked screen is on', () => {
    const { container } = render(<ScreenPick active="prv" onPick={() => {}} />)
    const g = within(container.querySelector<HTMLElement>('.rp-vseg')!)
    expect(g.getByRole('button', { name: /PRV/ }).className).toBe('prv on')
    expect(g.getByRole('button', { name: /PGM/ }).className).toBe('pgm')
  })
})
