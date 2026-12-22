import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'
import type { ReplayView } from '../lib/replayV3/types'

// A stubbed library: the clips the store holds, and updateClip patching them as the store does.
let stored: Clip[] = []
const listeners = new Set<() => void>()
const updateClip = vi.fn((id: string, patch: { inT?: string; outT?: string }) => {
  stored = stored.map((c) => (c.id === id ? { ...c, ...patch } : c))
  listeners.forEach((l) => l())
})
const saveClip = vi.fn()
vi.mock('../state/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    actions: { saveClip: (c: unknown) => saveClip(c), updateClip: (id: string, p: { inT?: string; outT?: string }) => updateClip(id, p) },
    useData: () => ({
      settings: {},
      clips: useSyncExternalStore(
        (l) => (listeners.add(l), () => void listeners.delete(l)),
        () => stored,
      ),
      marks: [],
    }),
  }
})
// The replay API: the camera switch is a cut straight to program.
const calls: string[] = []
vi.mock('../lib/replayApi', () => ({
  cutToProgram: vi.fn(async (_g: string, i: number) => void calls.push(`cut ${i}`)),
}))
vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))

import { dragHandle, outsideClip, trimRefusal } from './clipsLogic'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { fakeReplayClient, makeView } from './testView'
import { useClipping } from './useClipping'
import { useMarks } from './useMarks'
import { Viewer } from './Viewer'

const SEC = 1_000_000_000n
const T0 = 1_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(Math.round(s * 1000)) * (SEC / 1000n)).toString()
const utc = (s: number) => new Date(Date.parse('2026-01-01T10:00:00.000Z') + s * 1000).toISOString()
const inst = (s: number) => ({ t: ns(s), utc: utc(s) })
const clip = (n: number, a: number, b: number, streamId = 'cam-2'): Clip => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId, inT: ns(a), outT: ns(b), at: 0, durationMs: (b - a) * 1000, tags: [] })

function viewAt(playheadS: number, over: Partial<ReplayView['motion']> = {}): ReplayView {
  const v = makeView({ motion: { live: false, speed: 0, cursor: { at: inst(playheadS), frame: null }, ...over } })
  return { ...v, range: { start: inst(0), liveEdge: inst(3601.5), liveEdgeEstimate: null, end: null }, liveMargin: { ms: 1500, source: 'set' }, grid: { outputFrameNs: 40_000_000, sourceFrameNs: null } }
}

let frames: FrameRequestCallback[]
let handled: ReturnType<typeof useClipping> | null
let onProgram: ReturnType<typeof vi.fn<(index: number) => void>>

function setup(v: ReplayView, marks: number[] = [], program = 0, markFor: (n: number) => number = (n) => n) {
  const queue = [...marks]
  const { client, send } = fakeReplayClient(v)
  send.mockImplementation(async (cmd: { cmd: string }) => {
    calls.push(cmd.cmd)
    return { motion: null, clientRef: null, mark: cmd.cmd === 'mark' && queue.length ? { at: inst(markFor(queue.shift()!)), frame: null } : null }
  })
  const stopPlaylist = vi.fn()
  onProgram = vi.fn<(index: number) => void>()
  const Host = () => {
    const clipping = useClipping('g1', client, () => 'cam-1', {
      view: v,
      stopPlaylist,
      camera: { indexOf: (id) => (id === 'cam-1' ? 0 : id === 'cam-2' ? 1 : null), program, onProgram },
    })
    handled = clipping
    const marks = useMarks('g1', client, v, clipping.gotoMark)
    return <Viewer client={client} view={v} programUrl={null} angle="Camera 1" clipping={clipping} marks={marks} />
  }
  render(<Host />)
  const bar = document.getElementById('bar')!
  bar.getBoundingClientRect = () => ({ left: 100, width: 1600, right: 1700, top: 0, bottom: 18, height: 18, x: 100, y: 0, toJSON() {} })
  bar.setPointerCapture = vi.fn()
  return { send, stopPlaylist, bar }
}

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))
const rafs = () => act(() => frames.splice(0).forEach((f) => f(0)))
const open = async (c: Clip) => {
  await act(async () => void (await handled!.openClip(c)))
}
const key = (init: KeyboardEventInit) => fireEvent.keyDown(document.body, init)
const toastText = () => getOverlayState().toast.text
const cmds = (send: ReturnType<typeof setup>['send']) => send.mock.calls.map((c) => c[0] as { cmd: string; [k: string]: unknown })
const io = (c: 'in' | 'out') => document.querySelector<HTMLElement>(`#bar .io.${c}`)
const pt = (clientX: number) => ({ clientX, button: 0, pointerId: 1 })

beforeEach(() => {
  stored = [clip(7, 100, 104)]
  calls.length = 0
  updateClip.mockClear()
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames[id - 1] = () => {}
  })
  localStorage.clear()
  localStorage.setItem('open-replay.replay.timelineWindow', '0')
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.unstubAllGlobals()
})

describe('the rules', () => {
  it('a dragged handle keeps 0.2 s to the other end', () => {
    expect(dragHandle('in', 50_000, 10_000, 11_000)).toBe(10_800)
    expect(dragHandle('in', 5_000, 10_000, 11_000)).toBe(5_000)
    expect(dragHandle('out', 0, 10_000, 11_000)).toBe(10_200)
    expect(dragHandle('out', 20_000, 10_000, 11_000)).toBe(20_000)
  })
  it('trims are refused within 0.1 s of the other end, compared as BigInt', () => {
    const c = { inT: '1800000000000000000', outT: '1800000010000000000' }
    expect(trimRefusal('in', '1800000009900000000', c)).toBe('In must be before Out')
    expect(trimRefusal('in', '1800000009899999999', c)).toBeNull()
    expect(trimRefusal('out', '1800000000100000000', c)).toBe('Out must be after In')
    expect(trimRefusal('out', '1800000000100000001', c)).toBeNull()
  })
  it('a mark more than 2 s outside the clip leaves it', () => {
    const c = { inT: ns(100), outT: ns(110) }
    expect(outsideClip(ns(98.5), c)).toBe(false)
    expect(outsideClip(ns(97.9), c)).toBe(true)
    expect(outsideClip(ns(112), c)).toBe(false)
    expect(outsideClip(ns(112.1), c)).toBe(true)
  })
})

describe('opening a clip', () => {
  it('switches camera, cues In to Out plus 1 s with freeze, then seeks to In paused', async () => {
    const { send, stopPlaylist } = setup(viewAt(3000, { live: true, speed: 1 }))
    await open(stored[0]!)
    expect(calls).toEqual(['cut 1', 'cue', 'seek'])
    expect(onProgram).toHaveBeenCalledWith(1)
    expect(stopPlaylist).toHaveBeenCalled()
    expect(cmds(send)).toEqual([
      { cmd: 'cue', in: { t: ns(100) }, out: { t: ns(105) }, end_action: 'freeze', clipId: 'clip:7' },
      { cmd: 'seek', to: { t: ns(100) }, speed: 0 },
    ])
    expect(handled!.open?.id).toBe('clip:7')
  })
  it('does not switch when the clip camera is already on program', async () => {
    setup(viewAt(3000), [], 1)
    await open(stored[0]!)
    expect(calls).toEqual(['cue', 'seek'])
  })
  it('a click on a clip bar opens it', async () => {
    const { bar } = setup(viewAt(3000), [], 1)
    await flush()
    fireEvent.pointerDown(bar.querySelector('.cb')!, { button: 0, pointerId: 1 })
    await flush()
    expect(calls).toEqual(['cue', 'seek'])
  })
  it('zooms from In - 3 s to Out + 3 s, and the video tag reads Editing', async () => {
    setup(viewAt(100))
    expect(document.querySelectorAll('#bar .cb')).toHaveLength(1)
    await open(stored[0]!)
    expect(document.getElementById('barL')!.textContent).toBe('10:01:37')
    expect(document.getElementById('barR')!.textContent).toBe('10:01:47')
    expect(screen.getByText('Editing · Clip 7 · 4.0 s')).toBeTruthy()
    expect(document.querySelectorAll('#bar .cb')).toHaveLength(0)
    expect(io('in')?.className).toContain('drag')
    expect(io('out')?.title).toContain('drag to trim')
  })
  it('the tag says Cued while Strom holds the cue, paused', async () => {
    const cue = { in: inst(100), out: inst(105), endAction: 'freeze' as const }
    setup(viewAt(100, { cue }))
    await open(stored[0]!)
    expect(document.querySelector('.rp-live')!.textContent).toMatch(/^Cued/)
  })
})

describe('the handles', () => {
  it('In follows the pointer, the output pauses and seeks, release saves, cues again and seeks', async () => {
    const { send, bar } = setup(viewAt(100), [], 1)
    await open(stored[0]!)
    send.mockClear()
    const h = io('in')!
    fireEvent.pointerDown(h, pt(580)) // window 97..107 s, 160 px per s: In at 100 s
    expect(cmds(send)).toEqual([{ cmd: 'pause' }])
    fireEvent.pointerMove(bar, pt(1060)) // 103 s, before Out at 104 - 0.2
    await rafs()
    expect(cmds(send).at(-1)).toEqual({ cmd: 'seek', to: { t: ns(103) }, speed: 0 })
    fireEvent.pointerUp(bar)
    await flush()
    expect(updateClip).toHaveBeenCalledWith('clip:7', { inT: ns(103) })
    const tail = cmds(send).slice(-2)
    expect(tail).toEqual([
      { cmd: 'cue', in: { t: ns(103) }, out: { t: ns(105) }, end_action: 'freeze', clipId: 'clip:7' },
      { cmd: 'seek', to: { t: ns(103) }, speed: 0 },
    ])
  })
  it('keeps In at least 0.2 s before Out and Out at least 0.2 s after In', async () => {
    const { send, bar } = setup(viewAt(100), [], 1)
    await open(stored[0]!)
    fireEvent.pointerDown(io('in')!, pt(580))
    fireEvent.pointerMove(bar, pt(1700)) // far past Out
    fireEvent.pointerUp(bar)
    await flush()
    expect(updateClip).toHaveBeenLastCalledWith('clip:7', { inT: ns(103.8) })
    send.mockClear()
    // the window now follows the trim: In 103.8, Out 104 -> [100.8, 107]
    const w0 = 100.8
    const w1 = 107
    const xOf = (s: number) => 100 + ((s - w0) / (w1 - w0)) * 1600
    fireEvent.pointerDown(io('out')!, pt(xOf(104)))
    fireEvent.pointerMove(bar, pt(xOf(100.9))) // far before In
    fireEvent.pointerUp(bar)
    await flush()
    expect(updateClip).toHaveBeenLastCalledWith('clip:7', { outT: ns(104) })
  })
  it('a Mark In set before the clip was opened shows its flag instead of handles, and I still trims the clip', async () => {
    setup(viewAt(100), [90, 101], 1)
    key({ key: 'i' })
    await flush()
    await open(stored[0]!)
    expect(io('in')?.className).not.toContain('drag')
    expect(io('out')).toBeNull()
    key({ key: 'i' })
    await flush()
    expect(updateClip).toHaveBeenCalledWith('clip:7', { inT: ns(101) })
    expect(screen.getByText('Mark In').className).toBe('set')
  })
})

describe('Mark In and Mark Out trim', () => {
  it('Mark In moves In, toasts, saves through updateClip, cues again and then seeks', async () => {
    const { send } = setup(viewAt(101), [101], 1)
    await open(stored[0]!)
    send.mockClear()
    key({ key: 'i' })
    await flush()
    expect(toastText()).toBe('Clip 7: In moved')
    expect(updateClip).toHaveBeenCalledWith('clip:7', { inT: ns(101) })
    expect(saveClip).not.toHaveBeenCalled()
    expect(cmds(send)).toEqual([
      { cmd: 'mark' },
      { cmd: 'cue', in: { t: ns(101) }, out: { t: ns(105) }, end_action: 'freeze', clipId: 'clip:7' },
      { cmd: 'seek', to: { t: ns(101) }, speed: 0 },
    ])
    expect(screen.getByText('Mark In').className).toBe('')
  })
  it('Mark Out moves Out, toasts, and does not save a new clip', async () => {
    const { send } = setup(viewAt(102), [103], 1)
    await open(stored[0]!)
    send.mockClear()
    key({ key: 'o' })
    await flush()
    expect(toastText()).toBe('Clip 7: Out moved')
    expect(updateClip).toHaveBeenCalledWith('clip:7', { outT: ns(103) })
    expect(saveClip).not.toHaveBeenCalled()
    expect(cmds(send)[1]).toEqual({ cmd: 'cue', in: { t: ns(100) }, out: { t: ns(104) }, end_action: 'freeze', clipId: 'clip:7' })
  })
  it('refuses In at or after Out - 0.1 s and Out at or before In + 0.1 s', async () => {
    const { send } = setup(viewAt(101), [103.9, 100.1], 1)
    await open(stored[0]!)
    send.mockClear()
    key({ key: 'i' })
    await flush()
    expect(toastText()).toBe('In must be before Out')
    key({ key: 'o' })
    await flush()
    expect(toastText()).toBe('Out must be after In')
    expect(updateClip).not.toHaveBeenCalled()
    expect(cmds(send).map((c) => c.cmd)).toEqual(['mark', 'mark'])
  })
})

describe('closing', () => {
  it('Esc sends pause then uncue, toasts Left the clip and the clip is closed', async () => {
    const { send } = setup(viewAt(101), [], 1)
    await open(stored[0]!)
    send.mockClear()
    key({ key: 'Escape' })
    await flush()
    expect(cmds(send)).toEqual([{ cmd: 'pause' }, { cmd: 'uncue' }])
    expect(toastText()).toBe('Left the clip')
    expect(handled!.open).toBeNull()
    expect(screen.queryByText(/Editing/)).toBeNull()
    expect(document.querySelectorAll('#bar .cb')).toHaveLength(1)
  })
  it('the × on the video tag does the same without a toast', async () => {
    const { send } = setup(viewAt(101), [], 1)
    await open(stored[0]!)
    send.mockClear()
    fireEvent.click(screen.getByLabelText('Close the clip'))
    await flush()
    expect(cmds(send)).toEqual([{ cmd: 'pause' }, { cmd: 'uncue' }])
    expect(toastText()).toBe('')
    expect(handled!.open).toBeNull()
  })
  it('Esc with no clip open does nothing', async () => {
    const { send } = setup(viewAt(101), [], 1)
    key({ key: 'Escape' })
    await flush()
    expect(send).not.toHaveBeenCalled()
  })
  it('Back to live closes the clip and sends uncue before live', async () => {
    const { send } = setup(viewAt(101), [], 1)
    await open(stored[0]!)
    send.mockClear()
    fireEvent.click(screen.getByText('Back to live'))
    await flush()
    expect(cmds(send).map((c) => c.cmd)).toEqual(['uncue', 'unfollow', 'live'])
    expect(handled!.open).toBeNull()
  })
  it('a mark more than 2 s outside leaves the clip, one inside keeps it', async () => {
    setup(viewAt(101), [], 1)
    await open(stored[0]!)
    act(() => handled!.gotoMark(ns(98.5)))
    expect(handled!.open).not.toBeNull()
    act(() => handled!.gotoMark(ns(90)))
    expect(handled!.open).toBeNull()
  })
  it('opening another clip replaces the open one', async () => {
    stored = [clip(7, 100, 104), clip(8, 200, 206, 'cam-1')]
    setup(viewAt(101), [], 1)
    await open(stored[0]!)
    await open(stored[1]!)
    expect(handled!.open?.id).toBe('clip:8')
  })
})

describe('Play in edit mode', () => {
  it('cues again, seeks back to the playhead, then plays when Strom holds no cue', async () => {
    const { send } = setup(viewAt(102.5), [], 1)
    await open(stored[0]!)
    send.mockClear()
    fireEvent.click(screen.getByLabelText('Play'))
    await flush()
    expect(cmds(send).map((c) => c.cmd)).toEqual(['cue', 'seek', 'play'])
    expect(cmds(send)[1]).toEqual({ cmd: 'seek', to: { t: ns(102.5) }, speed: 0 })
  })
  it('just plays while the cue is held', async () => {
    const cue = { in: inst(100), out: inst(105), endAction: 'freeze' as const }
    const { send } = setup(viewAt(100, { cue }), [], 1)
    await open(stored[0]!)
    send.mockClear()
    fireEvent.click(screen.getByLabelText('Play'))
    await flush()
    expect(cmds(send).map((c) => c.cmd)).toEqual(['play'])
  })
  it('Play at Out seeks to In, then plays; with no cue it cues again first', async () => {
    const cue = { in: inst(100), out: inst(105), endAction: 'freeze' as const }
    const { send } = setup(viewAt(104, { cue }), [], 1)
    await open(stored[0]!)
    send.mockClear()
    fireEvent.click(screen.getByLabelText('Play'))
    await flush()
    expect(cmds(send)).toEqual([{ cmd: 'seek', to: { t: ns(100) }, speed: 0 }, { cmd: 'play', speed: 1 }])
  })
  it('Play in the freeze after Out starts from In and cues again when the cue is gone', async () => {
    const { send } = setup(viewAt(104.5), [], 1)
    await open(stored[0]!)
    send.mockClear()
    fireEvent.click(screen.getByLabelText('Play'))
    await flush()
    expect(cmds(send).map((c) => c.cmd)).toEqual(['cue', 'seek', 'play'])
    expect(cmds(send)[1]).toEqual({ cmd: 'seek', to: { t: ns(100) }, speed: 0 })
  })
  it('Play just inside Out is unchanged', async () => {
    const cue = { in: inst(100), out: inst(105), endAction: 'freeze' as const }
    const { send } = setup(viewAt(103.9, { cue }), [], 1)
    await open(stored[0]!)
    send.mockClear()
    fireEvent.click(screen.getByLabelText('Play'))
    await flush()
    expect(cmds(send).map((c) => c.cmd)).toEqual(['play'])
  })
})
