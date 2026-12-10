import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))

import { Viewer, type ViewerProps } from './Viewer'
import { fakeReplayClient, makeView } from './testView'

afterEach(cleanup)

const prv = { view: makeView(), angle: 'Camera 3', resumeSpeed: 1, onClip: false, clip: null, onClose: () => {} }
const meters = { frame: { pgm: { peak: [-12, -14], rms: [-20, -21] }, prv: { peak: [-30, -31], rms: [-40, -41] } }, muted: { pgm: false, prv: true } }

function viewer(props: Partial<ViewerProps> = {}) {
  const { client } = fakeReplayClient()
  return render(<Viewer client={client} view={makeView()} programUrl={null} angle={null} prv={prv} mode="both" active="prv" meters={meters} {...props} />)
}

/** The ids and meter names of #viewer's children, in DOM order. */
const row = (c: HTMLElement) => [...c.querySelector('#viewer')!.children].map((e) => (e as HTMLElement).id || (e as HTMLElement).dataset.meter || e.className)

describe('the viewer row', () => {
  it('reads PRV meter, PRV picture, PGM picture, PGM meter in Both', () => {
    expect(row(viewer().container)).toEqual(['prv', 'vid2', 'vid', 'pgm'])
  })
  it('shows only PRV and its meter in PRV mode, only PGM and its meter in PGM mode', () => {
    const a = viewer({ mode: 'prv' })
    expect(row(a.container).filter((x) => x !== 'vid')).toEqual(['prv', 'vid2'])
    expect(a.container.querySelectorAll('.mtr')).toHaveLength(1)
    expect(screen.getByLabelText('PRV level')).toBeTruthy()
    expect(screen.queryByLabelText('PGM level')).toBeNull()
    a.unmount()
    const b = viewer({ mode: 'pgm' })
    expect(row(b.container).filter((x) => x !== 'vid2')).toEqual(['vid', 'pgm'])
    expect(b.container.querySelectorAll('.mtr')).toHaveLength(1)
    expect(screen.getByLabelText('PGM level')).toBeTruthy()
    expect(screen.queryByLabelText('PRV level')).toBeNull()
  })
  it('shows one meter per screen in Both, each with its label and dB scale', () => {
    const { container } = viewer()
    expect(container.querySelectorAll('.mtr')).toHaveLength(2)
    for (const id of ['prv', 'pgm']) {
      const box = container.querySelector(`[data-meter="${id}"]`)!
      expect(box.querySelector('.mtr-name')!.textContent).toBe(id.toUpperCase())
      expect([...box.querySelectorAll('.scale span')].map((e) => e.textContent)).toEqual(['0', '-12', '-24', '-36', '-48', '-60'])
    }
  })
  it('puts each meter on its own side of the screens, its scale facing the picture', () => {
    const { container } = viewer()
    const prvBox = container.querySelector('[data-meter="prv"]')!
    const pgmBox = container.querySelector('[data-meter="pgm"]')!
    expect(prvBox.firstElementChild!.className).toBe('mtr')
    expect(prvBox.lastElementChild!.className).toBe('scale')
    expect(pgmBox.firstElementChild!.className).toBe('scale')
    expect(pgmBox.lastElementChild!.className).toBe('mtr')
  })
  it('flags the muted meter on its own side only', () => {
    const { container } = viewer()
    expect(container.querySelector('[data-meter="prv"] .mtr-muted')!.textContent).toBe('muted')
    expect(container.querySelector('[data-meter="pgm"] .mtr-muted')!.textContent).toBe('')
  })
  it('keeps the ids and data attributes other code uses', () => {
    const { container } = viewer()
    expect(container.querySelector('#viewer')!.getAttribute('data-view')).toBe('both')
    expect(container.querySelector('#vid')).toBeTruthy()
    expect(container.querySelector('#vid2')).toBeTruthy()
    expect(container.querySelector('.mtr[data-screen="pgm"]')).toBeTruthy()
    expect(container.querySelector('.mtr[data-screen="prv"]')).toBeTruthy()
  })
})

describe('the controls row', () => {
  it('has the sound switch and the headphone volume before the screens in DOM order, outside the screen row', () => {
    const { container } = viewer()
    const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    const sw = screen.getByLabelText('Sound')
    const vol = screen.getByLabelText('Headphone volume')
    for (const id of ['#vid2', '#vid', '[data-meter="pgm"]']) {
      expect(follows(sw, container.querySelector(id)!)).toBe(true)
      expect(follows(vol, container.querySelector(id)!)).toBe(true)
    }
    expect(container.querySelector('#viewer')!.contains(sw)).toBe(false)
    expect(container.querySelector('.rp-vctl')!.contains(sw)).toBe(true)
    expect(container.querySelector('.rp-vctl')!.contains(vol)).toBe(true)
    expect(container.querySelector('.rp-vleft')).toBeNull()
  })
  it('still toggles the sound and sets the volume', () => {
    localStorage.clear()
    viewer()
    const sw = screen.getByLabelText('Sound')
    const before = sw.getAttribute('aria-checked')
    fireEvent.click(sw)
    expect(sw.getAttribute('aria-checked')).not.toBe(before)
    fireEvent.change(screen.getByLabelText('Headphone volume'), { target: { value: '-20' } })
    expect((screen.getByLabelText('Headphone volume') as HTMLInputElement).value).toBe('-20')
  })
  it('is hidden with the screens', () => {
    const { container } = viewer({ hideScreens: true })
    expect(container.querySelector('#viewer')).toBeNull()
    expect(container.querySelector('.rp-vctl')).toBeNull()
  })
})

describe('no Send to PGM', () => {
  it('has no button and Enter does nothing', () => {
    const { client } = fakeReplayClient()
    const { container } = render(<Viewer client={client} view={makeView()} programUrl={null} angle={null} prv={prv} mode="both" active="prv" />)
    expect(container.querySelector('.rp-send')).toBeNull()
    expect(screen.queryByText('Send to PGM')).toBeNull()
    const notCancelled = fireEvent.keyDown(window, { key: 'Enter', code: 'Enter' })
    expect(notCancelled).toBe(true) // the page did not take the key
  })
})
