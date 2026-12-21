import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useMemo, useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mark } from '../model'
import type { ReplayView } from '../lib/replayV3/types'

// #223 (was #206): Clear marks on the Marks tab (with Undo, ADR-0016), the transport's marks group, and Back to live in the screen's colour (#206).
let stored: Mark[] = []
let refuse = new Set<string>()
let nextId = 1
const listeners = new Set<() => void>()
const setStored = (m: Mark[]) => ((stored = m), listeners.forEach((l) => l()))
const added: Omit<Mark, 'id'>[] = []
vi.mock('../state/store', () => ({
  actions: {
    addMark: (m: Omit<Mark, 'id'>) => {
      added.push(m)
      const id = `new${nextId++}`
      setStored([...stored, { ...m, id }])
      return id
    },
    deleteMark: (id: string) => setStored(stored.filter((m) => m.id !== id)),
    // as the store does: gone at once, the refused ones named (they come back on a reload, here at once)
    deleteMarks: async (ids: string[]) => {
      const failed = ids.filter((i) => refuse.has(i))
      setStored(stored.filter((m) => !ids.includes(m.id)))
      await Promise.resolve()
      setStored([...stored, ...failed.map((i) => ({ ...MARKS[i]! }))])
      return failed
    },
  },
  useData: () => ({ settings: {}, marks: useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => stored) }),
}))

import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { Transport } from './Transport'
import { MarksTab } from './MarksTab'
import { useMarks } from './useMarks'
import { marksFor, type Driven } from './screens'
import { UNDO_MS } from './useUndo'
import { fakeReplayClient, makeView } from './testView'

const SEC = 1_000_000_000n
const T0 = 1_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(Math.round(s * 1000)) * (SEC / 1000n)).toString()
const mk = (id: string, g: string, s: number, name?: string): Mark => ({ id, groupId: g, t: ns(s), at: s * 1000, ...(name ? { name } : {}) })
const MARKS: Record<string, Mark> = {}
const seed = (...ms: Mark[]) => {
  for (const m of ms) MARKS[m.id] = m
  setStored(ms)
}

const inst = (s: number) => ({ t: ns(s), utc: null })
const behind = (): ReplayView => ({ ...makeView({ motion: { live: false, speed: 0, cursor: { at: inst(1000), frame: null } } }), range: { start: inst(0), liveEdge: inst(3601.5), liveEdgeEstimate: null, end: null } })
const live = (): ReplayView => makeView({ motion: { live: true, speed: 1, cursor: null } })

/** PGM's marks are group g1's, PRV's own are g2's; `active` is the screen the transport works on. */
function setup(active: 'pgm' | 'prv', view: ReplayView = behind()) {
  const { client } = fakeReplayClient(view)
  const Host = () => {
    const pgm = useMarks('g1', client, view)
    const prv = useMarks('g2', client, view)
    const d: Driven = { screen: active, client, view, inert: false, speed: 1, setSpeed: () => {} } as Driven
    return <Transport client={client} view={view} resumeSpeed={1} setResumeSpeed={() => {}} marks={marksFor(d, pgm, prv)} screen={active} />
  }
  return render(<Host />)
}
/** The Marks tab on its own, on the active screen's marks (PGM's are group g1's, PRV's g2's). */
function Tab({ active }: { active: 'pgm' | 'prv' }) {
  const view = behind()
  const { client } = useMemo(() => fakeReplayClient(view), []) // eslint-disable-line react-hooks/exhaustive-deps
  const pgm = useMarks('g1', client, view)
  const prv = useMarks('g2', client, view)
  const d: Driven = { screen: active, client, view, inert: false, speed: 1, setSpeed: () => {} } as Driven
  return <MarksTab marks={marksFor(d, pgm, prv)!} screen={active} />
}
const setupTab = (active: 'pgm' | 'prv') => render(<Tab active={active} />)
const clearBtn = () => screen.getByRole('button', { name: 'Clear' }) as HTMLButtonElement
const live$ = () => document.getElementById('liveBtn') as HTMLButtonElement
const left = (g: string) => stored.filter((m) => m.groupId === g).map((m) => m.t)

beforeEach(() => {
  refuse = new Set()
  added.length = 0
  seed()
})
afterEach(() => {
  cleanup()
  resetOverlays()
  vi.useRealTimers()
})

describe('Clear marks on the Marks tab (#223)', () => {
  it('is a text button in the header, and there is none in the empty state', () => {
    seed(mk('a', 'g1', 10))
    setupTab('pgm')
    const btn = clearBtn()
    expect(btn.textContent).toBe('Clear')
    expect(btn.parentElement?.className).toBe('mhead')
    expect(btn.parentElement?.lastElementChild).toBe(btn)
    expect(btn.disabled).toBe(false)
    cleanup()
    seed()
    setupTab('pgm')
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
  })
  it('follows the list it acts on: PRV with marks while PGM has none shows it in PRV only; the reverse likewise', () => {
    seed(mk('c', 'g2', 30))
    setupTab('prv')
    expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeNull()
    cleanup()
    setupTab('pgm')
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
    cleanup()
    seed(mk('a', 'g1', 10))
    setupTab('prv')
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
    cleanup()
    setupTab('pgm')
    expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeNull()
  })
  it('in PGM removes PGM\'s marks and leaves PRV\'s', () => {
    seed(mk('a', 'g1', 10), mk('b', 'g1', 20), mk('c', 'g2', 30))
    setupTab('pgm')
    fireEvent.click(clearBtn())
    expect(left('g1')).toEqual([])
    expect(left('g2')).toEqual([ns(30)])
  })
  it('in PRV removes PRV\'s marks and leaves PGM\'s', () => {
    seed(mk('a', 'g1', 10), mk('c', 'g2', 30), mk('d', 'g2', 40))
    setupTab('prv')
    fireEvent.click(clearBtn())
    expect(left('g2')).toEqual([])
    expect(left('g1')).toEqual([ns(10)])
  })
  it('shows the Undo bar, and Undo puts back the same times and names', async () => {
    seed(mk('a', 'g1', 10, 'Goal'), mk('b', 'g1', 20))
    setupTab('pgm')
    fireEvent.click(clearBtn())
    expect(screen.getByText('2 marks cleared')).toBeTruthy()
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })))
    expect(screen.queryByText('2 marks cleared')).toBeNull()
    expect(stored.map((m) => [m.groupId, m.t, m.at, m.name])).toEqual([
      ['g1', ns(10), 10_000, 'Goal'],
      ['g1', ns(20), 20_000, undefined],
    ])
    expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeNull()
  })
  it('the Undo bar goes after 5 seconds', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    seed(mk('a', 'g1', 10))
    setupTab('pgm')
    fireEvent.click(clearBtn())
    expect(screen.getByText('1 mark cleared')).toBeTruthy()
    act(() => void vi.advanceTimersByTime(UNDO_MS - 100))
    expect(screen.queryByText('1 mark cleared')).not.toBeNull()
    act(() => void vi.advanceTimersByTime(200))
    expect(screen.queryByText('1 mark cleared')).toBeNull()
  })
  it('the bar does not stay when the other screen is made active', () => {
    seed(mk('a', 'g1', 10))
    const r = render(<Tab active="pgm" />)
    fireEvent.click(clearBtn())
    expect(screen.queryByText('1 mark cleared')).not.toBeNull()
    r.rerender(<Tab active="prv" />)
    expect(screen.queryByText('1 mark cleared')).toBeNull()
  })
  it('a delete the API refuses leaves that mark and shows a toast; Undo does not make it twice', async () => {
    seed(mk('a', 'g1', 10), mk('b', 'g1', 20))
    refuse = new Set(['b'])
    setupTab('pgm')
    await act(async () => void fireEvent.click(clearBtn()))
    expect(left('g1')).toEqual([ns(20)])
    expect(getOverlayState().toast).toMatchObject({ text: 'Could not clear 1 of 2 marks', show: true })
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })))
    expect(left('g1').sort()).toEqual([ns(10), ns(20)])
  })
})

describe('the transport\'s marks group (#223)', () => {
  it('has three buttons, previous, drop and next, and no bin', () => {
    seed(mk('a', 'g1', 10))
    setup('pgm')
    const group = document.querySelector('.mkgrp')!
    expect([...group.querySelectorAll('button')].map((b) => b.id)).toEqual(['mkPrev', 'mkAdd', 'mkNext'])
    expect(document.getElementById('mkClear')).toBeNull()
  })
})

describe('Back to live in the screen\'s colour (#206)', () => {
  it('has the PGM class in PGM and the PRV class in PRV while behind live', () => {
    setup('pgm')
    expect(live$().className).toBe('behind pgm')
    cleanup()
    setup('prv')
    expect(live$().className).toBe('behind prv')
  })
  it('has no colour class when already live (disabled looks as before)', () => {
    setup('pgm', live())
    expect(live$().disabled).toBe(true)
    expect(live$().className).toBe('')
  })
})
