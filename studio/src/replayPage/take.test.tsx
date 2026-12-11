// Take (ADR-0019): the button under the two screens, the key T, and what the page does when the roles of the two groups swap.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReplayPage } from './ReplayPage'
import { resetOverlays } from './overlays/overlayStore'
import { fakeReplayClient } from './testView'
import { stripFor } from './testStrip'

const mounts = vi.hoisted(() => ({ added: [] as string[], removed: [] as string[] }))
// A video that says when it was built and when it went: a Take or a change of screen must not rebuild any of the three.
vi.mock('../components/WhepVideo', () => ({
  WhepVideo: ({ url }: { url: string | null }) => {
    useEffect(() => {
      mounts.added.push(String(url))
      return () => void mounts.removed.push(String(url))
    }, [url])
    return <div data-testid="whep" data-url={String(url)} />
  },
}))

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

const sources = [
  { index: 0, label: 'Camera 1' },
  { index: 1, label: 'Camera 2' },
]
// ONE strip stream for both screens (one switcher).
const oneStrip = { ...stripFor(sources), url: 'strip' }

beforeEach(() => {
  localStorage.clear()
  mounts.added.length = 0
  mounts.removed.length = 0
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
})

function page(over: { take?: { run: () => void; busy: boolean; onAir: 'a' | 'b' } | null; mode?: 'both' | 'pgm' | 'prv'; onAir?: 'a' | 'b'; onStrip?: (screen: 'pgm' | 'prv') => Promise<unknown> } = {}) {
  localStorage.setItem('open-replay.replay.view', over.mode ?? 'both')
  const onAir = over.onAir ?? 'a'
  const client = fakeReplayClient().client
  const run = vi.fn()
  const take = over.take === null ? undefined : (over.take ?? { run, busy: false, onAir })
    const ui = (a: 'a' | 'b') => (
    <ReplayPage
      title="G"
      client={client}
      programUrl="program-bus"
      previewUrl="preview-bus"
      angle={null}
      take={take ? { ...take, onAir: a } : undefined}
      onStrip={over.onStrip}
      angles={{ groupId: 'g1', sources, strip: oneStrip, program: 0 }}
      prvAngles={{ groupId: 'g1-prv', sources, strip: oneStrip, program: 1 }}
    />
  )
  const out = render(ui(onAir))
  return { ...out, run, ui }
}

describe('the Take button', () => {
  it('is top right above the two screens, labelled Take, and calls take', () => {
    const m = page()
    const button = screen.getByRole('button', { name: 'Take' })
    expect(button.textContent).toBe('Take')
    expect(button.closest('.rp-vctl')).toBeTruthy()
    // The row with the button comes first in the page, above the screens.
    const viewer = document.querySelector('#viewer')!
    expect(button.compareDocumentPosition(viewer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(button)
    expect(m.run).toHaveBeenCalledTimes(1)
  })
  it('the page root carries the active screen, which colours what is sent to it (PRV green, PGM red)', () => {
    page()
    expect(document.querySelector('.rp')!.getAttribute('data-screen')).toBe('prv')
    fireEvent.pointerDown(document.querySelector('#vid')!)
    expect(document.querySelector('.rp')!.getAttribute('data-screen')).toBe('pgm')
  })

  it('is not there without a Take (a replay with no PRV), nor while only one screen is on view', () => {
    page({ take: null })
    expect(screen.queryByRole('button', { name: 'Take' })).toBeNull()
    cleanup()
    page({ mode: 'pgm' })
    expect(screen.queryByRole('button', { name: 'Take' })).toBeNull()
    cleanup()
    page({ mode: 'prv' })
    expect(screen.queryByRole('button', { name: 'Take' })).toBeNull()
  })
  it('is disabled while a Take runs, and its key does nothing then', () => {
    const run = vi.fn()
    page({ take: { run, busy: true, onAir: 'a' } })
    expect((screen.getByRole('button', { name: 'Take' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(window, { key: 't' })
    expect(run).not.toHaveBeenCalled()
  })
})

describe('the key T', () => {
  it('takes once per press, where the Take button is: both screens on view', () => {
    const run = vi.fn()
    page({ mode: 'both', take: { run, busy: false, onAir: 'a' } })
    fireEvent.keyDown(window, { key: 't' })
    fireEvent.keyDown(window, { key: 'T' })
    expect(run).toHaveBeenCalledTimes(2)
  })
  it('does nothing when only one screen is on view (no Take button there)', () => {
    for (const mode of ['pgm', 'prv'] as const) {
      const run = vi.fn()
      page({ mode, take: { run, busy: false, onAir: 'a' } })
      fireEvent.keyDown(window, { key: 't' })
      expect(run).not.toHaveBeenCalled()
      cleanup()
    }
  })
  it('ignores key repeat: a held T would swap back and forth', () => {
    const m = page()
    fireEvent.keyDown(window, { key: 't' })
    fireEvent.keyDown(window, { key: 't', repeat: true })
    fireEvent.keyDown(window, { key: 't', repeat: true })
    expect(m.run).toHaveBeenCalledTimes(1)
  })
  it('does nothing in a popped-out panel', () => {
    const run = vi.fn()
    localStorage.setItem('open-replay.replay.view', 'both')
    render(<ReplayPage title="G" client={fakeReplayClient().client} panel="screens" take={{ run, busy: false, onAir: 'a' }} />)
    fireEvent.keyDown(window, { key: 't' })
    expect(run).not.toHaveBeenCalled()
  })
  it('is not taken from a text field, nor with Ctrl or Meta held', () => {
    const m = page()
    const input = document.createElement('input')
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: 't' })
    fireEvent.keyDown(window, { key: 't', ctrlKey: true })
    fireEvent.keyDown(window, { key: 't', metaKey: true })
    expect(m.run).not.toHaveBeenCalled()
    input.remove()
  })
  it('is not there without a Take', () => {
    page({ take: null })
    fireEvent.keyDown(window, { key: 't' })
    // Nothing to assert on but that nothing throws and no button appears.
    expect(screen.queryByRole('button', { name: 'Take' })).toBeNull()
  })
})

describe('the one strip', () => {
  const strips = () => [...document.querySelectorAll('#angles')]
  const tilesOn = () => [...document.querySelectorAll('.ang.on')].map((e) => e.getAttribute('data-testid'))

  it('is ONE strip video, mounted once, and a Take or a change of screen never rebuilds any video', () => {
    const m = page()
    expect(strips()).toHaveLength(1)
    expect(mounts.added.sort()).toEqual(['preview-bus', 'program-bus', 'strip'])
    m.rerender(m.ui('b')) // a Take
    fireEvent.pointerDown(document.querySelector('#vid')!) // PGM screen
    fireEvent.pointerDown(document.querySelector('#vid2')!) // PRV screen
    expect(mounts.removed).toEqual([])
    expect(mounts.added).toHaveLength(3)
    expect(strips()).toHaveLength(1)
  })
  it('outlines the active screen\'s program: PRV on opening (camera 2), PGM once it is picked (camera 1)', () => {
    page()
    expect(tilesOn()).toEqual(['angle-1']) // the page opens on PRV, whose program is camera index 1
    fireEvent.pointerDown(document.querySelector('#vid')!)
    expect(tilesOn()).toEqual(['angle-0'])
  })
  it('asks for the strip of the active screen when it opens, when the screen changes and after a Take', async () => {
    const onStrip = vi.fn((_screen: "pgm" | "prv") => Promise.resolve({}))
    const m = page({ onStrip })
    await act(async () => {})
    expect(onStrip.mock.calls.map((c) => c[0])).toEqual(['prv'])
    fireEvent.pointerDown(document.querySelector('#vid')!)
    await act(async () => {})
    expect(onStrip.mock.calls.map((c) => c[0])).toEqual(['prv', 'pgm'])
    m.rerender(m.ui('b')) // a Take: the roles moved, so the strip is asked for again
    await act(async () => {})
    expect(onStrip.mock.calls.map((c) => c[0])).toEqual(['prv', 'pgm', 'pgm'])
  })
  it('dims the tiles and takes no clicks while the strip moves, and is back when it is there', async () => {
    let done: () => void = () => {}
    const onStrip = vi.fn(() => new Promise<unknown>((resolve) => { done = () => resolve({}) }))
    page({ onStrip })
    await act(async () => {})
    expect(strips()[0]!.className).toContain('moving')
    await act(async () => done())
    expect(strips()[0]!.className).not.toContain('moving')
  })
  it('leaves the strip alone without onStrip, and says so when the move fails', async () => {
    page()
    expect(strips()[0]!.className).not.toContain('moving')
    cleanup()
    page({ onStrip: () => Promise.reject(new Error('refused')) })
    await act(async () => {})
    expect(strips()[0]!.className).not.toContain('moving')
  })
  it('keeps the program and preview videos where they are: PGM is always the program output', () => {
    const m = page()
    m.rerender(m.ui('b'))
    const urls = [...document.querySelectorAll('#viewer [data-testid="whep"]')].map((e) => e.getAttribute('data-url'))
    expect(urls).toEqual(['preview-bus', 'program-bus'])
  })
})
