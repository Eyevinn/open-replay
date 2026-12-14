import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'
import type { ReplayView } from '../lib/replayV3/types'

let stored: Clip[] = []
const listeners = new Set<() => void>()
const saveClipAction = vi.fn()
const renameClip = vi.fn()
const setClipCamera = vi.fn()
const addClipAngle = vi.fn()
vi.mock('../state/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    actions: { saveClip: (c: unknown) => saveClipAction(c), renameClip: (id: string, n: string) => renameClip(id, n), updateClip: vi.fn(), setClipCamera: (id: string, s: string) => setClipCamera(id, s), addClipAngle: (id: string, s: string) => addClipAngle(id, s) },
    useData: () => ({
      clips: useSyncExternalStore(
        (l) => (listeners.add(l), () => void listeners.delete(l)),
        () => stored,
      ),
      marks: [],
      playlists: [],
      settings: { markTags: ['Goal', 'Foul', 'Offside', 'Save'] },
    }),
  }
})
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => []) } }))
vi.mock('../lib/replayApi', () => ({ setPreview: vi.fn(), take: vi.fn(), playlistRun: vi.fn(async () => ({ running: false })) }))

import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { QuickPanel } from './QuickPanel'
import { loadLength, replaySpeed } from './quickLogic'
import { fakeReplayClient, makeView } from './testView'
import { useCardClip } from './useCardClip'
import { useClipping } from './useClipping'

const T0 = 1_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(Math.round(s * 1000)) * 1_000_000n).toString()
const inst = (s: number) => ({ t: ns(s), utc: new Date(Date.parse('2026-01-01T10:00:00.000Z') + s * 1000).toISOString() })
const mk = (n: number, a: number, b: number, streamId = 'cam-1'): Clip => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId, inT: ns(a), outT: ns(b), at: 0, durationMs: (b - a) * 1000, tags: [] })
const setStored = (c: Clip[]) => {
  stored = c
  listeners.forEach((l) => l())
}
const toasts = () => [getOverlayState().toast.text]

function viewWith(motion: Partial<ReplayView['motion']> = {}): ReplayView {
  const v = makeView({ motion: { live: true, speed: 1, ...motion } })
  return { ...v, range: { start: inst(0), liveEdge: inst(3600), liveEdgeEstimate: null, end: null } }
}

function setup(v: ReplayView = viewWith(), speed = 1, d?: { screen: 'prv' | 'pgm'; inert: boolean }) {
  const { client, send } = fakeReplayClient(v)
  const setSpeed = vi.fn()
  let ctl: ReturnType<typeof useClipping>
  const Host = () => {
    const clipping = useClipping('g1', client, () => 'cam-1', { view: v, onSaved: (c) => cardRef.current?.saved(c) })
    ctl = clipping
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    cardRef.current = card
    return <QuickPanel client={client} view={v} speed={speed} setSpeed={setSpeed} groupId="g1" streamId={() => 'cam-1'} cameraName={(id) => (id === 'cam-1' ? 'Camera 1' : id === 'cam-2' ? 'Camera 2' : undefined)} card={card} clipping={clipping} drive={d} />
  }
  const cardRef: { current: ReturnType<typeof useCardClip> | null } = { current: null }
  const r = render(<Host />)
  return { send, setSpeed, r, ctl: () => ctl! }
}

beforeEach(() => {
  stored = []
  localStorage.clear()
  resetOverlays()
  saveClipAction.mockReset()
  renameClip.mockReset()
  setClipCamera.mockReset()
  addClipAngle.mockReset()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Replay', () => {
  it('speed rule: 50 % at 100 %, otherwise the fader (0 included)', () => {
    expect(replaySpeed(1)).toBe(0.5)
    expect(replaySpeed(0.25)).toBe(0.25)
    expect(replaySpeed(0)).toBe(0)
  })
  it('sends one seek from live with 50 % and moves the fader', () => {
    const { send, setSpeed } = setup()
    fireEvent.click(screen.getByRole('button', { name: /Replay 10 s/ }))
    expect(send).toHaveBeenCalledWith({ cmd: 'seek', to: { from_live_ms: 10000 }, speed: 0.5 })
    expect(setSpeed).toHaveBeenCalledWith(0.5)
  })
  it('keeps another fader speed, 0 included', () => {
    const { send, setSpeed } = setup(viewWith(), 0)
    fireEvent.click(screen.getByRole('button', { name: /Replay/ }))
    expect(send).toHaveBeenCalledWith({ cmd: 'seek', to: { from_live_ms: 10000 }, speed: 0 })
    expect(setSpeed).not.toHaveBeenCalled()
  })
})

describe('Clip', () => {
  it('saves from the live edge back by the length, with the toast, and the card takes it', async () => {
    saveClipAction.mockImplementation(async (c: Clip) => {
      const saved = { ...mk(1, 0, 0), ...c, id: 'clip:new', number: 7, name: 'Clip 7' }
      setStored([saved])
      return saved
    })
    setup()
    fireEvent.click(screen.getByRole('radio', { name: '15 seconds' }))
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Clip 15 s/ })))
    const arg = saveClipAction.mock.calls[0]![0]
    expect(arg).toMatchObject({ groupId: 'g1', streamId: 'cam-1', inT: ns(3585), outT: ns(3600), durationMs: 15000 })
    expect(toasts()).toContain('Saved Clip 7')
    expect(screen.getByText('Clip 7')).toBeTruthy()
    expect(document.getElementById('lastC')!.classList.contains('flash')).toBe(true)
  })
  it('a failed save: the failure toast, no clip, the card unchanged', async () => {
    saveClipAction.mockRejectedValue(new Error('disk full'))
    setup()
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Clip 10 s/ })))
    expect(toasts()).toContain('Could not save the clip: disk full')
    expect(screen.getByText(/Press Clip or Mark Out/)).toBeTruthy()
    expect(document.getElementById('lastC')!.classList.contains('flash')).toBe(false)
  })
})

describe('Tag first is gone (#82)', () => {
  it('shows no clip mode switch, even with the old setting stored, and keeps the Last clip card', () => {
    localStorage.setItem('open-replay.replay.clipMode', 'first')
    setup()
    expect(screen.queryByText('Tag first')).toBeNull()
    expect(screen.queryByText('Tag after')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Clip mode' })).toBeNull()
    expect(document.getElementById('lastC')).toBeTruthy()
    localStorage.removeItem('open-replay.replay.clipMode')
  })
})

describe('Length toggle', () => {
  const radio = (n: number) => screen.getByRole('radio', { name: `${n} seconds` })
  const group = () => screen.getByRole('radiogroup', { name: 'Length for Replay and Clip' })
  it('is a labelled group of four radios, 10 checked by default, and no select', () => {
    setup()
    expect(within(group()).getAllByRole('radio').map((r) => r.getAttribute('aria-label'))).toEqual(['5 seconds', '10 seconds', '15 seconds', '30 seconds'])
    expect(radio(10).getAttribute('aria-checked')).toBe('true')
    expect(radio(5).getAttribute('aria-checked')).toBe('false')
    expect(document.querySelector('select')).toBeNull()
    expect(screen.queryByLabelText('Length')).toBeNull()
  })
  it('a click checks the length, updates both labels and survives a remount', () => {
    const { r } = setup()
    fireEvent.click(radio(30))
    expect(radio(30).getAttribute('aria-checked')).toBe('true')
    expect(radio(10).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('button', { name: /Replay 30 s/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Clip 30 s/ })).toBeTruthy()
    expect(loadLength()).toBe(30)
    r.unmount()
    setup()
    expect(radio(30).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('button', { name: /Replay 30 s/ })).toBeTruthy()
  })
  it('the arrow keys move the checked length and the focus, and wrap', () => {
    setup()
    radio(10).focus()
    fireEvent.keyDown(radio(10), { key: 'ArrowRight' })
    expect(radio(15).getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(radio(15))
    fireEvent.keyDown(radio(15), { key: 'ArrowLeft' })
    fireEvent.keyDown(radio(10), { key: 'ArrowLeft' })
    expect(radio(5).getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(radio(5), { key: 'ArrowLeft' })
    expect(radio(30).getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(radio(30), { key: 'ArrowRight' })
    expect(radio(5).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('button', { name: /Replay 5 s/ })).toBeTruthy()
  })
  it('an arrow inside the group sends no transport command and is not seen by the page', () => {
    const { send } = setup()
    const page = vi.fn()
    window.addEventListener('keydown', page)
    document.addEventListener('keydown', page)
    const off = () => (window.removeEventListener('keydown', page), document.removeEventListener('keydown', page))
    try {
      radio(10).focus()
      for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown']) fireEvent.keyDown(document.activeElement!, { key })
      expect(page).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    } finally {
      off()
    }
  })
  it('ignores a bad saved value', () => {
    localStorage.setItem('open-replay.replay.quickLengthS', '7')
    expect(loadLength()).toBe(10)
  })
})

describe('the card', () => {
  it('shows the empty text with no clips', () => {
    setup()
    expect(screen.getByText('Press Clip or Mark Out. The clip shows up here to tag and put in a playlist.')).toBeTruthy()
  })
  it('shows Unknown camera with the ID in the title when the camera left the group', () => {
    setStored([mk(1, 0, 5, 'cam-gone')])
    setup()
    const c = document.querySelector<HTMLElement>('.lcm .lcc')!
    expect(c.textContent).toBe('Unknown camera')
    expect(c.title).toBe('cam-gone')
  })
  it('shows the newest clip as LAST CLIP, with camera and mm:ss', () => {
    setStored([mk(1, 0, 5), mk(2, 10, 85)])
    setup()
    expect(screen.getByText('Last clip')).toBeTruthy()
    expect(screen.getByText('Clip 2')).toBeTruthy()
    expect(screen.getByText('Camera 1')).toBeTruthy()
    expect(screen.getByText('01:15')).toBeTruthy()
  })
  it('an open clip that is not the newest shows as SELECTED; closing it keeps the pick', async () => {
    setStored([mk(1, 0, 5), mk(2, 10, 20)])
    const { ctl } = setup()
    await act(async () => void (await ctl().openClip(stored[0]!)))
    expect(screen.getByText('Selected')).toBeTruthy()
    expect(screen.getByText('Clip 1')).toBeTruthy()
    act(() => setStored([stored[1]!])) // the picked clip was deleted: back to the newest
    expect(screen.getByText('Last clip')).toBeTruthy()
    expect(screen.getByText('Clip 2')).toBeTruthy()
  })
})

describe('rename', () => {
  const edit = () => {
    fireEvent.doubleClick(screen.getByText('Clip 2'))
    return screen.getByLabelText('Clip name') as HTMLInputElement
  }
  it('Enter saves a changed non-empty name through the store, and Saved shows', async () => {
    renameClip.mockResolvedValue(undefined)
    setStored([mk(2, 10, 20)])
    setup()
    const i = edit()
    fireEvent.change(i, { target: { value: ' Goal ' } })
    await act(async () => void fireEvent.keyDown(i, { key: 'Enter' }))
    expect(renameClip).toHaveBeenCalledWith('clip:2', 'Goal')
    expect(screen.getByTestId('saved').classList.contains('show')).toBe(true)
  })
  it('Esc cancels, an empty or unchanged name saves nothing, a failure toasts and shows no Saved', async () => {
    setStored([mk(2, 10, 20)])
    setup()
    let i = edit()
    fireEvent.change(i, { target: { value: 'Other' } })
    fireEvent.keyDown(i, { key: 'Escape' })
    expect(renameClip).not.toHaveBeenCalled()
    expect(screen.getByText('Clip 2')).toBeTruthy()
    i = edit()
    fireEvent.change(i, { target: { value: '  ' } })
    fireEvent.blur(i)
    i = edit()
    fireEvent.blur(i)
    expect(renameClip).not.toHaveBeenCalled()
    renameClip.mockRejectedValue(new Error('nope'))
    i = edit()
    fireEvent.change(i, { target: { value: 'New' } })
    await act(async () => void fireEvent.blur(i))
    expect(toasts()).toContain('Could not save the clip: nope')
    expect(screen.getByTestId('saved').classList.contains('show')).toBe(false)
  })
  it('Saved shows for 1.2 s, then goes (the CSS fades it over 0.4 s)', async () => {
    vi.useFakeTimers()
    renameClip.mockResolvedValue(undefined)
    setStored([mk(2, 10, 20)])
    setup()
    const i = edit()
    fireEvent.change(i, { target: { value: 'X' } })
    await act(async () => void fireEvent.keyDown(i, { key: 'Enter' }))
    const saved = screen.getByTestId('saved')
    expect(saved.classList.contains('show')).toBe(true)
    act(() => void vi.advanceTimersByTime(1199))
    expect(saved.classList.contains('show')).toBe(true)
    act(() => void vi.advanceTimersByTime(2))
    expect(saved.classList.contains('show')).toBe(false)
  })
})

describe('Cue', () => {
  const clip2 = mk(2, 10, 20)
  const cueView = (at: number, speed: number | null = 0, inS = 10) =>
    viewWith({ live: false, speed, cue: { in: inst(inS), out: inst(25), endAction: 'freeze' }, cursor: { at: inst(at), frame: null } })

  it('opens the clip through openClip and toasts', async () => {
    setStored([clip2])
    const { send } = setup(viewWith({ live: false, speed: 0 }))
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Cue/ })))
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ cmd: 'cue', in: { t: clip2.inT } }))
    expect(toasts()).toContain('Cued Clip 2. Space rolls it.')
  })
  it('reads Cued while Strom holds the clip on In, and Cue again once it plays or the playhead leaves In', () => {
    setStored([clip2])
    setup(cueView(10.04))
    expect(screen.getByRole('button', { name: /Cued/ }).classList.contains('on')).toBe(true)
    cleanup()
    setup(cueView(10.06))
    expect(screen.getByRole('button', { name: /^Cue$/ })).toBeTruthy()
    cleanup()
    setup(cueView(10, 1))
    expect(screen.getByRole('button', { name: /^Cue$/ })).toBeTruthy()
    cleanup()
    setup(viewWith({ live: false, speed: 0, cue: null, cursor: { at: inst(10), frame: null } }))
    expect(screen.getByRole('button', { name: /^Cue$/ })).toBeTruthy()
    cleanup()
    setup(cueView(10, 0, 11)) // Strom's cue is another range
    expect(screen.getByRole('button', { name: /^Cue$/ })).toBeTruthy()
  })
})

describe('PRV active (#41 part B)', () => {
  it('Replay with a clip on PRV seeks from live on the PRV client and moves the PRV fader', () => {
    const { send, setSpeed } = setup(viewWith(), 1, { screen: 'prv', inert: false })
    fireEvent.click(document.querySelector('#qReplay')!)
    expect(send).toHaveBeenCalledWith({ cmd: 'seek', to: { from_live_ms: 10_000 }, speed: 0.5 })
    expect(setSpeed).toHaveBeenCalledWith(0.5)
  })
  it('Replay on PRV on a camera sends nothing and leaves the fader', () => {
    const { send, setSpeed } = setup(viewWith(), 1, { screen: 'prv', inert: true })
    fireEvent.click(document.querySelector('#qReplay')!)
    expect(send).not.toHaveBeenCalled()
    expect(setSpeed).not.toHaveBeenCalled()
  })
  it('Clip saves the active screen\'s camera (the streamId it is given)', async () => {
    saveClipAction.mockResolvedValue({ id: 'clip:9', number: 9, name: 'Clip 9' })
    setup(viewWith(), 1, { screen: 'prv', inert: true })
    await act(async () => void fireEvent.click(document.querySelector('#qClip')!))
    expect(saveClipAction).toHaveBeenCalledWith(expect.objectContaining({ streamId: 'cam-1' }))
  })
  it('Cue on the Last clip card cues the clip on PGM even with PRV active (#42)', async () => {
    setStored([mk(2, 10, 20)])
    const { send } = setup(viewWith({ live: false, speed: 0 }), 1, { screen: 'prv', inert: false })
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Cue/ })))
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ cmd: 'cue' }))
    expect(toasts()).toEqual(['Cued Clip 2. Space rolls it.'])
  })
  it('control: with PGM active Cue opens the clip on the client', async () => {
    setStored([mk(2, 10, 20)])
    const { send } = setup(viewWith({ live: false, speed: 0 }), 1, { screen: 'pgm', inert: false })
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Cue/ })))
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ cmd: 'cue' }))
  })
})

describe('the card\'s camera is plain text (#55)', () => {
  const pill = () => document.querySelector<HTMLElement>('.lcm')!

  it('reads the camera, then the length, with no menu button', () => {
    setStored([mk(1, 0, 5)])
    setup()
    const cam = pill().querySelector<HTMLElement>('span.cam.lcc')!
    expect(cam.textContent).toBe('Camera 1')
    expect(pill().querySelector('.mono')!.textContent).toBe('00:05')
    expect(pill().querySelector('button')).toBeNull()
    expect(pill().querySelector('[aria-haspopup]')).toBeNull()
    expect(pill().querySelector('.angm, .angbtn')).toBeNull()
  })
  it('clicking the camera opens nothing', () => {
    setStored([mk(1, 0, 5)])
    setup()
    fireEvent.click(pill().querySelector('.lcc')!)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(setClipCamera).not.toHaveBeenCalled()
  })
  it('a clip on cam-2 reads Camera 2, and the tooltip is the full name', () => {
    setStored([mk(1, 0, 5, 'cam-2')])
    setup()
    const cam = pill().querySelector<HTMLElement>('.lcc')!
    expect(cam.textContent).toBe('Camera 2')
    expect(cam.title).toBe('Camera 2')
  })
})
