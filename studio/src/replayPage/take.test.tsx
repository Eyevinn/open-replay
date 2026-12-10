// Take (ADR-0016): the button under the two screens, the key T, and what the page does when the roles of the two groups swap.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReplayPage } from './ReplayPage'
import { resetOverlays } from './overlays/overlayStore'
import { fakeReplayClient } from './testView'
import { stripFor } from './testStrip'

const mounts = vi.hoisted(() => ({ added: [] as string[], removed: [] as string[] }))
// A video that says when it was built and when it went: a Take must not rebuild any of the four.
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
const stripOf = (side: 'a' | 'b') => ({ ...stripFor(sources), url: `strip-${side}` })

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

function page(over: { take?: { run: () => void; busy: boolean; onAir: 'a' | 'b' } | null; mode?: 'both' | 'pgm' | 'prv'; onAir?: 'a' | 'b' } = {}) {
  localStorage.setItem('open-replay.replay.view', over.mode ?? 'both')
  const onAir = over.onAir ?? 'a'
  const client = fakeReplayClient().client
  const run = vi.fn()
  const take = over.take === null ? undefined : (over.take ?? { run, busy: false, onAir })
  // The PGM screen's strip is the strip of the group on air; PRV's is the other group's.
  const ui = (a: 'a' | 'b') => (
    <ReplayPage
      title="G"
      client={client}
      programUrl="program-bus"
      previewUrl="preview-bus"
      angle={null}
      take={take ? { ...take, onAir: a } : undefined}
      angles={{ groupId: 'g1', side: a, sources, strip: stripOf(a), program: 0 }}
      prvAngles={{ groupId: 'g1-prv', side: a === 'a' ? 'b' : 'a', sources, strip: stripOf(a === 'a' ? 'b' : 'a'), program: 1 }}
    />
  )
  const out = render(ui(onAir))
  return { ...out, run, ui }
}

describe('the Take button', () => {
  it('is under the two screens, labelled Take, and calls take', () => {
    const m = page()
    const button = screen.getByRole('button', { name: 'Take' })
    expect(button.textContent).toBe('Take')
    expect(button.closest('.rp-vctl')).toBeTruthy()
    // The screens come first in the page, then the row with the button under them.
    const viewer = document.querySelector('#viewer')!
    expect(viewer.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(button)
    expect(m.run).toHaveBeenCalledTimes(1)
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
  it('takes, in any view mode, once per press', () => {
    for (const mode of ['both', 'pgm', 'prv'] as const) {
      const run = vi.fn()
      page({ mode, take: { run, busy: false, onAir: 'a' } })
      fireEvent.keyDown(window, { key: 't' })
      fireEvent.keyDown(window, { key: 'T' })
      expect(run).toHaveBeenCalledTimes(2)
      cleanup()
    }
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

describe('when the roles swap', () => {
  const order = () => [...document.querySelectorAll('#angles')].map((el) => el.querySelector('[data-testid="whep"]')!.getAttribute('data-url'))

  it('keeps all four videos connected: the program and preview buses, and the two strips', () => {
    const m = page()
    expect(mounts.added.sort()).toEqual(['preview-bus', 'program-bus', 'strip-a', 'strip-b'])
    m.rerender(m.ui('b')) // a Take: group b is on air, so PGM's strip is now strip-b
    expect(mounts.removed).toEqual([])
    expect(mounts.added).toHaveLength(4)
  })
  it('keeps the strips in the order of their groups, whichever screen each serves', () => {
    const m = page()
    expect(order()).toEqual(['strip-a', 'strip-b'])
    m.rerender(m.ui('b'))
    expect(order()).toEqual(['strip-a', 'strip-b'])
  })
  it('shows the strip of the active screen\'s group: PRV is active on opening, and after a Take that is the other strip', () => {
    const m = page()
    const shown = () => [...document.querySelectorAll<HTMLElement>('#angles')].filter((el) => el.style.display !== 'none').map((el) => el.querySelector('[data-testid="whep"]')!.getAttribute('data-url'))
    expect(shown()).toEqual(['strip-b']) // the page opens on PRV, which is group b
    m.rerender(m.ui('b'))
    expect(shown()).toEqual(['strip-a']) // PRV is group a now
  })
  it('keeps the program and preview videos where they are: PGM is always the program bus', () => {
    const m = page()
    m.rerender(m.ui('b'))
    const urls = [...document.querySelectorAll('#viewer [data-testid="whep"]')].map((e) => e.getAttribute('data-url'))
    expect(urls).toEqual(['preview-bus', 'program-bus'])
  })
})
