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

// #85 asked for PRV green, PGM red and a violet Mark In. ADR-0019's colours (feat/mixed-camera-sizes) supersede the
// overlapping part: green and red through --rp-prv and --rp-pgm, the frame only on the active screen, Mark In yellow,
// Mark Out orange and a grey accent in place of teal.
describe('PRV green, PGM red, Mark In yellow, Mark Out orange (#85 with ADR-0019)', () => {
  it('declares preview green and program red as the screen colours, and a grey accent (no teal)', () => {
    expect(pageVars).toMatch(/--rp-prv:var\(--green\)/)
    expect(pageVars).toMatch(/--rp-pgm:var\(--red\)/)
    expect(page).toMatch(/--red:#ef4b4b/)
    expect(pageVars).toMatch(/--teal:#d4d8de/i)
  })
  it('fills the PRV segment green and the PGM segment red; the Tag switch keeps the accent', () => {
    expect(decls(page, '.rp .rp-vseg button.prv.on')).toMatch(/background:var\(--rp-prv\)/)
    expect(decls(page, '.rp .rp-vseg button.pgm.on')).toMatch(/background:var\(--rp-pgm\)/)
    expect(decls(page, '.rp .rp-vseg button.on')).toMatch(/var\(--teal\)/)
  })
  it('frames the active screen in its colour', () => {
    expect(decls(viewer, '.rp .rp-vid.act.s-prv')).toMatch(/outline-color:var\(--rp-prv\)/)
    expect(decls(viewer, '.rp .rp-vid.act.s-pgm')).toMatch(/outline-color:var\(--rp-pgm\)/)
  })
  it('colours the active badge green on PRV and red on PGM', () => {
    expect(decls(viewer, '.rp .rp-vid.act.s-prv .rp-mon')).toMatch(/background:var\(--rp-prv\)/)
    expect(decls(viewer, '.rp .rp-vid.act.s-pgm .rp-mon')).toMatch(/background:var\(--rp-pgm\)/)
  })
  it('turns Mark In yellow and Mark Out orange, neither red', () => {
    for (const sel of ['.rp .rp-transport #markIn', '.rp .rp-transport #markIn:hover:not(:disabled)', '.rp .rp-transport #markIn.set']) {
      expect(decls(transport, sel)).not.toMatch(/var\(--red\)/)
    }
    expect(decls(transport, '.rp .rp-transport #markIn')).toMatch(/color:var\(--amber\)/)
    expect(decls(transport, '.rp .rp-transport #markOut')).toMatch(/color:#ff8a1f/)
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

// #104: with only PRV on view, Play goes on air on PGM, so the Play controls and what plays are red, not green.
describe('PRV-only mode paints Play and the playing clip or entry PGM red (#104)', () => {
  const clips = read('clipsTab.css')
  const playlist = read('playlistTab.css')
  it('overrides the play colour to PGM red only under data-prv-only, and keeps the screen colours otherwise', () => {
    expect(decls(page, '.rp[data-screen][data-prv-only]')).toMatch(/--rp-play:var\(--rp-pgm\)/)
    expect(decls(page, '.rp[data-screen="prv"]')).toMatch(/--rp-play:var\(--rp-prv\)/)
    expect(decls(page, '.rp[data-screen="pgm"]')).toMatch(/--rp-play:var\(--rp-pgm\)/)
  })
  it('colours the four play things from --rp-play and Cue from --rp-screen', () => {
    expect(decls(page, '.rp[data-screen] .a-pl #playPl')).toMatch(/background:var\(--rp-play\)/)
    // A clip row's Play and Stop and the row and entry frames take the screen they are on (#211), not --rp-play.
    expect(decls(clips, '.rp .a-pl .crow .more.go.pgm')).toMatch(/background:var\(--rp-pgm\)/)
    expect(decls(clips, '.rp .a-pl .crow .more.go.prv')).toMatch(/background:var\(--rp-prv\)/)
    expect(clips).toMatch(/:is\(\.crow,\.prow\)\.on-pgm\{[^}]*border-color:var\(--rp-pgm\)/)
    expect(clips).toMatch(/:is\(\.crow,\.prow\)\.on-prv\{[^}]*border-color:var\(--rp-prv\)/)
    expect(decls(page, '.rp[data-screen] .a-pl .more[data-a="play"]')).toBe('')
    expect(decls(page, '.rp .a-pl #cuePl:not(.on)')).toMatch(/var\(--rp-screen\)/)
  })
})

// #206: Back to live behind live is red on PGM and green on PRV, a faint tint behind the text, by the screen's class; the live badge is unchanged.
describe('Back to live by screen (#206)', () => {
  it('takes its colour from the screen: --rp-pgm on PGM, --rp-prv on PRV, and the border, text and tint follow it', () => {
    expect(decls(transport, '.rp .rp-transport #liveBtn.behind.pgm')).toMatch(/--live:var\(--rp-pgm\)/)
    expect(decls(transport, '.rp .rp-transport #liveBtn.behind.prv')).toMatch(/--live:var\(--rp-prv\)/)
    const base = decls(transport, '.rp .rp-transport #liveBtn.behind')
    expect(base).toMatch(/border-color:var\(--live\)/)
    expect(base).toMatch(/(^|;)color:var\(--live\)/)
    expect(base).toMatch(/background:color-mix\(in srgb,var\(--live\) 8%,transparent\)/)
  })
  it('keeps the live badge on the picture as it was', () => {
    expect(decls(viewer, '.rp .rp-live.behind')).toMatch(/amber/)
  })
})
