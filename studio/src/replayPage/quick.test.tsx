import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'
import type { ReplayView } from '../lib/replayV3/types'

let stored: Clip[] = []
const listeners = new Set<() => void>()
const saveClipAction = vi.fn()
const renameClip = vi.fn()
const setClipCamera = vi.fn()
const addClipAngle = vi.fn()
let cams: { streamId: string; label: string }[] | undefined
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
    return <QuickPanel client={client} view={v} speed={speed} setSpeed={setSpeed} groupId="g1" streamId={() => 'cam-1'} cameraName={(id) => (id === 'cam-1' ? 'Camera 1' : id === 'cam-2' ? 'Camera 2' : undefined)} cameras={cams} card={card} clipping={clipping} drive={d} />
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
  cams = undefined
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
    fireEvent.change(screen.getByLabelText('Length'), { target: { value: '15' } })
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

describe('Length menu', () => {
  it('updates both labels and survives a reload', () => {
    const { r } = setup()
    fireEvent.change(screen.getByLabelText('Length'), { target: { value: '30' } })
    expect(screen.getByRole('button', { name: /Replay 30 s/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Clip 30 s/ })).toBeTruthy()
    expect(loadLength()).toBe(30)
    r.unmount()
    setup()
    expect((screen.getByLabelText('Length') as HTMLSelectElement).value).toBe('30')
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

describe('the card\'s camera pill is the angle menu (#57)', () => {
  const two = [
    { streamId: 'cam-1', label: 'Camera 1' },
    { streamId: 'cam-2', label: 'Camera 2' },
  ]
  const pill = () => document.querySelector<HTMLElement>('.lcm .angbtn')!
  const items = () => [...screen.getByRole('menu').querySelectorAll<HTMLElement>('[role^="menuitem"]')]

  it('stays plain text when the page gives no cameras', () => {
    setStored([mk(1, 0, 5)])
    setup()
    expect(pill()).toBeNull()
    expect(document.querySelector('.lcm .lcc')!.textContent).toBe('Camera 1')
  })
  it('opens with the cameras and + Add another angle, and picking changes the clip\'s camera', () => {
    cams = two
    setStored([mk(1, 0, 5)])
    setup()
    expect(pill().textContent).toBe('Camera 1▾')
    fireEvent.click(pill())
    expect(items().map((i) => i.textContent)).toEqual(['✓Camera 1', 'Camera 2', '+ Add another angle'])
    fireEvent.click(items()[1]!)
    expect(setClipCamera).toHaveBeenCalledWith('clip:1', 'cam-2')
  })
  it('+ Add another angle makes the new clip the card\'s clip', async () => {
    cams = two
    setStored([mk(1, 0, 5)])
    const made = mk(2, 0, 5, 'cam-2')
    addClipAngle.mockImplementation(() => {
      setStored([...stored, made])
      return { clip: made, saved: Promise.resolve(made) }
    })
    setup()
    fireEvent.click(pill())
    await act(async () => void fireEvent.click(items()[2]!))
    expect(addClipAngle).toHaveBeenCalledWith('clip:1', 'cam-2')
    expect(screen.getByText('Clip 2')).toBeTruthy()
    expect(toasts()[0]).toBe('Saved Clip 2 from Camera 2')
  })
})
