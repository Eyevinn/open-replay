import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mark } from '../model'
import type { ReplayView } from '../lib/replayV3/types'

// A stubbed library: the marks the store holds, and the two actions the page uses.
let stored: Mark[] = []
const listeners = new Set<() => void>()
const addMark = vi.fn((m: Omit<Mark, 'id'>) => {
  const id = `mark:${stored.length + 1}`
  stored = [...stored, { ...m, id }]
  return id
})
const deleteMark = vi.fn((id: string) => {
  stored = stored.filter((m) => m.id !== id)
})
vi.mock('../state/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    actions: {
      addMark: (m: Omit<Mark, 'id'>) => {
        const id = addMark(m)
        listeners.forEach((l) => l())
        return id
      },
      deleteMark: (id: string) => {
        deleteMark(id)
        listeners.forEach((l) => l())
      },
    },
    useData: () => ({
      settings: {},
      marks: useSyncExternalStore(
        (l) => (listeners.add(l), () => void listeners.delete(l)),
        () => stored,
      ),
    }),
  }
})

import { hasMarkNear, numberMarks, stepTarget } from './marksLogic'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { Timeline } from './Timeline'
import { Transport } from './Transport'
import { useMarks } from './useMarks'
import { fakeReplayClient, makeView } from './testView'

const SEC = 1_000_000_000n
const T0 = 1_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(Math.round(s * 1000)) * (SEC / 1000n)).toString()
const utc = (s: number) => new Date(Date.parse('2026-01-01T10:00:00.000Z') + s * 1000).toISOString()
const inst = (s: number) => ({ t: ns(s), utc: utc(s) })
const mk = (id: string, s: number, groupId = 'g1'): Mark => ({ id, groupId, t: ns(s), at: 0 })

/** An hour recorded: the live point is at 3600 s. */
function viewAt(playheadS: number, live = false): ReplayView {
  const v = makeView({ motion: { live, speed: 0, cursor: { at: inst(playheadS), frame: null } } })
  return { ...v, range: { start: inst(0), liveEdge: inst(3601.5), liveEdgeEstimate: null, end: null }, liveMargin: { ms: 1500, source: 'set' } }
}

function setup(v: ReplayView, markResult: number | null = null) {
  const { client, send } = fakeReplayClient(v)
  send.mockImplementation(async (cmd: { cmd: string }) => ({ motion: null, clientRef: null, mark: cmd.cmd === 'mark' && markResult !== null ? { at: inst(markResult), frame: null } : null }))
  const Host = () => {
    const marks = useMarks('g1', client, v)
    return (
      <>
        <Timeline client={client} view={v} marks={marks} />
        <Transport client={client} view={v} resumeSpeed={1} setResumeSpeed={() => {}} marks={marks} />
      </>
    )
  }
  const out = render(<Host />)
  const bar = document.getElementById('bar')!
  bar.getBoundingClientRect = () => ({ left: 0, width: 400, right: 400, top: 0, bottom: 18, height: 18, x: 0, y: 0, toJSON() {} })
  bar.setPointerCapture = vi.fn()
  return { ...out, send }
}
const flush = () => act(async () => void (await Promise.resolve()))
const key = (init: KeyboardEventInit) => fireEvent.keyDown(document.body, init)
const toastText = () => getOverlayState().toast.text
const flags = () => [...document.querySelectorAll<HTMLElement>('#bar .mk')]

beforeEach(() => {
  stored = []
  addMark.mockClear()
  deleteMark.mockClear()
  localStorage.clear()
  localStorage.setItem('open-replay.replay.timelineWindow', '0') // the whole recording
})
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
})

describe('marksLogic', () => {
  it('numbers marks in time order, 1 earliest', () => {
    expect(numberMarks([{ id: 'b', t: ns(20) }, { id: 'a', t: ns(10) }, { id: 'c', t: ns(30) }]).map((m) => [m.id, m.n])).toEqual([['a', 1], ['b', 2], ['c', 3]])
  })
  it('reads times as BigInt, past the safe integer range', () => {
    const big = '1800000000123456789'
    expect(hasMarkNear([{ t: big }], '1800000000123456790')).toBe(true)
    expect(hasMarkNear([{ t: big }], '1800000001000000000')).toBe(false)
  })
  it('steps over marks closer than 0.3 s to the playhead', () => {
    const ms = numberMarks([{ id: 'a', t: ns(10) }, { id: 'b', t: ns(20) }, { id: 'c', t: ns(20.2) }])
    expect(stepTarget(ms, ns(20.25), -1)?.id).toBe('a')
    expect(stepTarget(ms, ns(10.1), 1)?.id).toBe('b')
    expect(stepTarget(ms, ns(20.25), 1)).toBeNull()
  })
})

describe('dropping a mark', () => {
  it('M sends mark, saves the mark with the time Strom gave, and toasts its number', async () => {
    const { send } = setup(viewAt(1000), 1000.04)
    key({ key: 'm', code: 'KeyM' })
    await flush()
    expect(send).toHaveBeenCalledWith({ cmd: 'mark' })
    expect(addMark).toHaveBeenCalledWith({ groupId: 'g1', t: ns(1000.04), at: Date.parse(utc(1000.04)) })
    expect(toastText()).toBe('Mark 1')
    expect(flags().map((f) => f.textContent)).toEqual(['1'])
  })
  it('the ◆ button does the same', async () => {
    const { send } = setup(viewAt(1000), 1000)
    fireEvent.click(screen.getByLabelText('Drop a mark'))
    await flush()
    expect(send).toHaveBeenCalledWith({ cmd: 'mark' })
    expect(toastText()).toBe('Mark 1')
  })
  it('a second M within 0.5 s adds nothing', async () => {
    stored = [mk('m1', 1000.3)]
    setup(viewAt(1000), 1000)
    key({ key: 'm' })
    await flush()
    expect(addMark).not.toHaveBeenCalled()
    expect(toastText()).toBe('There is already a mark here')
  })
  it('a mark dropped before others renumbers them', async () => {
    stored = [mk('m1', 100), mk('m2', 200)]
    setup(viewAt(150), 150)
    key({ key: 'm' })
    await flush()
    expect(toastText()).toBe('Mark 2')
    expect(flags().map((f) => f.textContent)).toEqual(['1', '2', '3'])
  })
  it('ignores marks of another group', async () => {
    stored = [mk('x', 1000, 'other')]
    setup(viewAt(1000), 1000)
    expect(flags()).toHaveLength(0)
    key({ key: 'm' })
    await flush()
    expect(toastText()).toBe('Mark 1')
  })
  it('does nothing while typing in a text field or with Ctrl held', async () => {
    const { send } = setup(viewAt(1000), 1000)
    const input = document.body.appendChild(document.createElement('input'))
    fireEvent.keyDown(input, { key: 'm' })
    fireEvent.keyDown(document.body, { key: 'm', ctrlKey: true })
    await flush()
    expect(send).not.toHaveBeenCalled()
    input.remove()
  })
  it('says so when Strom gives no time back', async () => {
    setup(viewAt(1000), null)
    key({ key: 'm' })
    await flush()
    expect(addMark).not.toHaveBeenCalled()
    expect(toastText()).toMatch(/^Could not mark/)
  })
})

describe('marks on the bar', () => {
  it('draws a numbered flag at its place, with a tooltip of number and time', () => {
    stored = [mk('m1', 1800)] // the window is the whole hour, 0 to the live point at 3600 s
    setup(viewAt(1000))
    const f = flags()[0]!
    expect(f.style.left).toBe('50%')
    expect(f.title).toBe('Mark 1 · 10:30:00')
  })
  it('does not draw a mark outside the window, and keeps it', () => {
    localStorage.setItem('open-replay.replay.timelineWindow', '120')
    stored = [mk('m1', 100), mk('m2', 3590)]
    setup(viewAt(3590))
    expect(flags().map((f) => f.dataset.mk)).toEqual(['m2'])
    expect(stored).toHaveLength(2)
  })
  it('a left press goes there paused, and does not scrub', () => {
    stored = [mk('m1', 1800)]
    const { send } = setup(viewAt(1000))
    fireEvent.pointerDown(flags()[0]!, { button: 0, clientX: 10, pointerId: 1 })
    expect(send.mock.calls).toEqual([[{ cmd: 'seek', to: { t: ns(1800) }, speed: 0 }]])
  })
  it('a right-click deletes the mark with no menu and no toast', () => {
    stored = [mk('m1', 1800)]
    setup(viewAt(1000))
    const proceed = fireEvent.contextMenu(flags()[0]!)
    expect(proceed).toBe(false) // preventDefault: no browser menu
    expect(deleteMark).toHaveBeenCalledWith('m1')
    expect(flags()).toHaveLength(0)
    expect(toastText()).toBe('')
  })
  it('a right-click elsewhere on the bar keeps the browser menu', () => {
    stored = [mk('m1', 1800)]
    setup(viewAt(1000))
    expect(fireEvent.contextMenu(document.getElementById('bar')!)).toBe(true)
    expect(deleteMark).not.toHaveBeenCalled()
  })
})

describe('previous and next mark', () => {
  const three = () => (stored = [mk('a', 100), mk('b', 200), mk('c', 300)])
  it('[ goes to the latest mark before the playhead, by the physical key', () => {
    three()
    const { send } = setup(viewAt(250))
    // On a Swedish keyboard the key prints å: the code decides.
    key({ key: 'å', code: 'BracketLeft' })
    expect(send.mock.calls).toEqual([[{ cmd: 'seek', to: { t: ns(200) }, speed: 0 }]])
  })
  it('] goes to the first mark after it', () => {
    three()
    const { send } = setup(viewAt(250))
    key({ key: '¨', code: 'BracketRight' })
    expect(send.mock.calls).toEqual([[{ cmd: 'seek', to: { t: ns(300) }, speed: 0 }]])
  })
  it('the characters [ and ] without that code do nothing', () => {
    three()
    const { send } = setup(viewAt(250))
    key({ key: '[', code: 'Digit8' })
    expect(send).not.toHaveBeenCalled()
  })
  it('the arrow buttons step the same way', () => {
    three()
    const { send } = setup(viewAt(250))
    fireEvent.click(screen.getByLabelText('Previous mark'))
    fireEvent.click(screen.getByLabelText('Next mark'))
    expect(send.mock.calls.map((c) => (c[0] as { to: { t: string } }).to.t)).toEqual([ns(200), ns(300)])
  })
  it('while live it steps from the live point', () => {
    three()
    const { send } = setup(viewAt(3600, true))
    key({ key: '[', code: 'BracketLeft' })
    expect(send).toHaveBeenCalledWith({ cmd: 'seek', to: { t: ns(300) }, speed: 0 })
  })
  it('says No more marks at the ends, and No marks yet (M) with none', () => {
    three()
    cleanup()
    const b = setup(viewAt(50))
    key({ key: '[', code: 'BracketLeft' })
    expect(toastText()).toBe('No more marks')
    expect(b.send).not.toHaveBeenCalled()
    cleanup()
    act(() => resetOverlays())
    stored = []
    setup(viewAt(50))
    key({ key: ']', code: 'BracketRight' })
    expect(toastText()).toBe('No marks yet (M)')
  })
})
