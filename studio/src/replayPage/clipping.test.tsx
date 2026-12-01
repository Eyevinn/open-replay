import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'
import type { ReplayView } from '../lib/replayV3/types'

// A stubbed library: the clips the store holds, and saveClip answering with the server's number.
let stored: Clip[] = []
let nextNumber = 7
let refuse = false
const listeners = new Set<() => void>()
const saveClipAction = vi.fn(async (c: Omit<Clip, 'id' | 'number' | 'name' | 'tags'>) => {
  if (refuse) throw new Error('refused')
  const clip: Clip = { ...c, id: `clip:${nextNumber}`, number: nextNumber, name: `Clip ${nextNumber}`, tags: [] }
  nextNumber++
  stored = [...stored, clip]
  listeners.forEach((l) => l())
  return clip
})
vi.mock('../state/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    actions: { saveClip: (c: Parameters<typeof saveClipAction>[0]) => saveClipAction(c) },
    useData: () => ({
      settings: {},
      clips: useSyncExternalStore(
        (l) => (listeners.add(l), () => void listeners.delete(l)),
        () => stored,
      ),
    }),
  }
})

import { markOutAt, shownOut, withIn, NO_MARKING } from './clipsLogic'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { Timeline } from './Timeline'
import { Transport } from './Transport'
import { useClipping } from './useClipping'
import { fakeReplayClient, makeView } from './testView'

const SEC = 1_000_000_000n
const T0 = 1_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(Math.round(s * 1000)) * (SEC / 1000n)).toString()
const utc = (s: number) => new Date(Date.parse('2026-01-01T10:00:00.000Z') + s * 1000).toISOString()
const inst = (s: number) => ({ t: ns(s), utc: utc(s) })

function viewAt(playheadS: number): ReplayView {
  const v = makeView({ motion: { live: false, speed: 0, cursor: { at: inst(playheadS), frame: null } } })
  return { ...v, range: { start: inst(0), liveEdge: inst(3601.5), liveEdgeEstimate: null, end: null }, liveMargin: { ms: 1500, source: 'set' }, grid: { outputFrameNs: 40_000_000, sourceFrameNs: null } }
}

function setup(v: ReplayView, marks: number[], streamId: string | null = 'cam-2') {
  const queue = [...marks]
  const { client, send } = fakeReplayClient(v)
  send.mockImplementation(async (cmd: { cmd: string }) => ({ motion: null, clientRef: null, mark: cmd.cmd === 'mark' && queue.length ? { at: inst(queue.shift()!), frame: null } : null }))
  const Host = () => {
    const clipping = useClipping('g1', client, () => streamId)
    return (
      <>
        <Timeline client={client} view={v} clipping={clipping} />
        <Transport client={client} view={v} resumeSpeed={1} setResumeSpeed={() => {}} clipping={clipping} />
      </>
    )
  }
  render(<Host />)
  return { send }
}
const flush = () => act(async () => void (await Promise.resolve()))
const key = (init: KeyboardEventInit) => fireEvent.keyDown(document.body, init)
const toastText = () => getOverlayState().toast.text
const markIn = () => screen.getByText('Mark In')
const clipBars = () => [...document.querySelectorAll<HTMLElement>('#bar .cb')]
const io = (c: 'in' | 'out') => document.querySelector<HTMLElement>(`#bar .io.${c}`)
const clip = (n: number, a: number, b: number): Clip => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId: 'cam-1', inT: ns(a), outT: ns(b), at: 0, durationMs: (b - a) * 1000, tags: [] })

beforeEach(() => {
  stored = []
  nextNumber = 7
  refuse = false
  saveClipAction.mockClear()
  localStorage.clear()
  localStorage.setItem('open-replay.replay.timelineWindow', '0')
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
})

describe('clipsLogic', () => {
  it('Mark In drops an Out at or before it', () => {
    const m = withIn({ ...NO_MARKING, outT: ns(10) }, ns(10), 0)
    expect(m.outT).toBeNull()
    expect(withIn({ ...NO_MARKING, outT: ns(11) }, ns(10), 0).outT).toBe(ns(11))
  })
  it('Mark Out saves only with the playhead after In, else remembers the point', () => {
    const base = withIn(NO_MARKING, ns(10), 5)
    expect(markOutAt(base, ns(20))).toEqual({ save: { inT: ns(10), inAt: 5, outT: ns(20) } })
    expect(markOutAt(base, ns(10))).toEqual({ marking: { ...base, outT: ns(10) } })
    expect(markOutAt(NO_MARKING, ns(3))).toEqual({ marking: { ...NO_MARKING, outT: ns(3) } })
  })
  it('an Out shows only once an In is set before it; times compare as BigInt', () => {
    expect(shownOut({ inT: null, inAt: 0, outT: ns(5) })).toBeNull()
    expect(shownOut({ inT: ns(6), inAt: 0, outT: ns(5) })).toBeNull()
    expect(shownOut({ inT: '1800000000123456789', inAt: 0, outT: '1800000000123456790' })).toBe('1800000000123456790')
  })
})

describe('Mark In', () => {
  it('I sends mark, turns the button solid and shows the IN flag and a range to the playhead', async () => {
    const { send } = setup(viewAt(1000), [900])
    expect(markIn().className).toBe('')
    expect(io('in')).toBeNull()
    key({ key: 'i' })
    await flush()
    expect(send).toHaveBeenCalledWith({ cmd: 'mark' })
    expect(markIn().className).toBe('set')
    expect(io('in')?.textContent).toBe('IN')
    expect(io('in')?.title).toBe('In 10:15:00:00')
    expect(document.querySelector('#bar .rng')).not.toBeNull()
    expect(io('out')).toBeNull()
    expect(toastText()).toBe('')
  })
  it('the button does the same, and pressing again moves In', async () => {
    setup(viewAt(1000), [900, 950])
    fireEvent.click(markIn())
    await flush()
    const first = io('in')!.style.left
    fireEvent.click(markIn())
    await flush()
    expect(io('in')!.style.left).not.toBe(first)
  })
  it('does nothing while typing in a text field', async () => {
    const { send } = setup(viewAt(1000), [900])
    const input = document.body.appendChild(document.createElement('input'))
    fireEvent.keyDown(input, { key: 'i' })
    await flush()
    expect(send).not.toHaveBeenCalled()
    input.remove()
  })
})

describe('Mark Out', () => {
  it('without an In says so, and the point shows as OUT only once an In is before it', async () => {
    setup(viewAt(1000), [500, 400])
    key({ key: 'o' })
    await flush()
    expect(toastText()).toBe('Set Mark In first')
    expect(saveClipAction).not.toHaveBeenCalled()
    expect(io('out')).toBeNull()
    key({ key: 'i' }) // In at 400, before the remembered Out at 500
    await flush()
    expect(io('out')?.textContent).toBe('OUT')
    expect(io('out')?.title).toBe('Out 10:08:20:00')
  })
  it('with the playhead at or before In says Set Mark In first', async () => {
    setup(viewAt(1000), [900, 900])
    key({ key: 'i' })
    await flush()
    fireEvent.click(screen.getByText('Mark Out'))
    await flush()
    expect(toastText()).toBe('Set Mark In first')
    expect(saveClipAction).not.toHaveBeenCalled()
    expect(markIn().className).toBe('set')
  })
  it('saves a clip from In to the playhead on the selected camera, toasts the server number and clears the marking', async () => {
    setup(viewAt(1000), [900, 910])
    key({ key: 'i' })
    await flush()
    key({ key: 'o' })
    await flush()
    expect(saveClipAction).toHaveBeenCalledWith({ groupId: 'g1', streamId: 'cam-2', inT: ns(900), outT: ns(910), at: Date.parse(utc(900)), durationMs: 10_000 })
    expect(toastText()).toBe('Saved Clip 7')
    expect(markIn().className).toBe('')
    expect(io('in')).toBeNull()
    expect(document.querySelector('#bar .rng')).toBeNull()
    expect(clipBars()).toHaveLength(1)
  })
  it('numbers the next clip from the server', async () => {
    nextNumber = 12
    setup(viewAt(1000), [900, 910])
    key({ key: 'i' })
    await flush()
    key({ key: 'o' })
    await flush()
    expect(toastText()).toBe('Saved Clip 12')
  })
  it('says so when the server refuses, and keeps In', async () => {
    refuse = true
    setup(viewAt(1000), [900, 910])
    key({ key: 'i' })
    await flush()
    key({ key: 'o' })
    await flush()
    expect(toastText()).toBe('Could not save the clip: refused')
    expect(clipBars()).toHaveLength(0)
  })
  it('does not save without a selected camera', async () => {
    setup(viewAt(1000), [900, 910], null)
    key({ key: 'i' })
    await flush()
    key({ key: 'o' })
    await flush()
    expect(saveClipAction).not.toHaveBeenCalled()
    expect(toastText()).toMatch(/no camera/)
  })
})

describe('clip bars', () => {
  it('draws one bar per clip of the group, with its tooltip, and ignores other groups', () => {
    stored = [clip(7, 3500, 3510), { ...clip(8, 100, 200), groupId: 'other' }]
    setup(viewAt(1000), [])
    const bars = clipBars()
    expect(bars).toHaveLength(1)
    expect(bars[0]!.title).toBe('Clip 7 · 10:58:20 · 00:10')
    expect(parseFloat(bars[0]!.style.left)).toBeGreaterThan(90) // 3500 s of 3600 s
    expect(bars[0]!.style.width).toContain('%')
  })
  it('shows a length of an hour or more as hh:mm:ss', () => {
    stored = [clip(1, 10, 3700)]
    setup(viewAt(1000), [])
    expect(clipBars()[0]!.title).toBe('Clip 1 · 10:00:10 · 01:01:30')
  })
  it('draws a clip that overlaps the window clamped to it, and none outside', () => {
    localStorage.setItem('open-replay.replay.timelineWindow', '120')
    stored = [clip(1, 3400, 3490), clip(2, 100, 200)]
    setup(viewAt(3500), [])
    const bars = clipBars()
    expect(bars.map((b) => b.dataset.cid)).toEqual(['clip:1'])
    expect(bars[0]!.style.left).toBe('0%')
  })
  it('a press on a bar does not scrub', () => {
    stored = [clip(7, 3500, 3510)]
    const { send } = setup(viewAt(1000), [])
    fireEvent.pointerDown(clipBars()[0]!, { button: 0, clientX: 10 })
    // it opens the clip (cue) and does not scrub (no seek to the pointer)
    expect(send.mock.calls.map((c) => c[0].cmd)).toEqual(['cue'])
  })
})
