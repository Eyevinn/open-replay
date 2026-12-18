import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mark } from '../model'
import type { ReplayView } from '../lib/replayV3/types'

// #206: Clear marks in the transport (with Undo, ADR-0016) and Back to live in the screen's colour.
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
const clearBtn = () => document.getElementById('mkClear') as HTMLButtonElement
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

describe('Clear marks (#206)', () => {
  it('is the first button of the mark group, titled Clear all marks, and disabled with no marks', () => {
    setup('pgm')
    const group = document.querySelector('.mkgrp')!
    expect(group.firstElementChild).toBe(clearBtn())
    expect(clearBtn().title).toBe('Clear all marks')
    expect(clearBtn().nextElementSibling?.id).toBe('mkPrev')
    expect(clearBtn().disabled).toBe(true)
  })
  it('is enabled with marks', () => {
    seed(mk('a', 'g1', 10))
    setup('pgm')
    expect(clearBtn().disabled).toBe(false)
  })
  it('follows the list Clear acts on: PRV with marks while PGM has none enables it in PRV; the reverse disables it', () => {
    seed(mk('c', 'g2', 30))
    setup('prv')
    expect(clearBtn().disabled).toBe(false)
    cleanup()
    setup('pgm')
    expect(clearBtn().disabled).toBe(true)
    cleanup()
    seed(mk('a', 'g1', 10))
    setup('prv')
    expect(clearBtn().disabled).toBe(true)
    cleanup()
    setup('pgm')
    expect(clearBtn().disabled).toBe(false)
  })
  it('in PGM removes PGM\'s marks and leaves PRV\'s', () => {
    seed(mk('a', 'g1', 10), mk('b', 'g1', 20), mk('c', 'g2', 30))
    setup('pgm')
    fireEvent.click(clearBtn())
    expect(left('g1')).toEqual([])
    expect(left('g2')).toEqual([ns(30)])
  })
  it('in PRV removes PRV\'s marks and leaves PGM\'s', () => {
    seed(mk('a', 'g1', 10), mk('c', 'g2', 30), mk('d', 'g2', 40))
    setup('prv')
    fireEvent.click(clearBtn())
    expect(left('g2')).toEqual([])
    expect(left('g1')).toEqual([ns(10)])
  })
  it('shows the Undo bar, and Undo puts back the same times and names', async () => {
    seed(mk('a', 'g1', 10, 'Goal'), mk('b', 'g1', 20))
    setup('pgm')
    fireEvent.click(clearBtn())
    expect(screen.getByText('2 marks cleared')).toBeTruthy()
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })))
    expect(screen.queryByText('2 marks cleared')).toBeNull()
    expect(stored.map((m) => [m.groupId, m.t, m.at, m.name])).toEqual([
      ['g1', ns(10), 10_000, 'Goal'],
      ['g1', ns(20), 20_000, undefined],
    ])
    expect(clearBtn().disabled).toBe(false)
  })
  it('the Undo bar goes after 5 seconds', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    seed(mk('a', 'g1', 10))
    setup('pgm')
    fireEvent.click(clearBtn())
    expect(screen.getByText('1 mark cleared')).toBeTruthy()
    act(() => void vi.advanceTimersByTime(UNDO_MS - 100))
    expect(screen.queryByText('1 mark cleared')).not.toBeNull()
    act(() => void vi.advanceTimersByTime(200))
    expect(screen.queryByText('1 mark cleared')).toBeNull()
  })
  it('the bar does not stay when the other screen is made active', () => {
    seed(mk('a', 'g1', 10))
    const { client } = fakeReplayClient(behind())
    const view = behind()
    const Host = ({ active }: { active: 'pgm' | 'prv' }) => {
      const pgm = useMarks('g1', client, view)
      const prv = useMarks('g2', client, view)
      return <Transport client={client} view={view} resumeSpeed={1} setResumeSpeed={() => {}} marks={marksFor({ screen: active, client, view, inert: false, speed: 1, setSpeed: () => {} } as Driven, pgm, prv)} screen={active} />
    }
    const r = render(<Host active="pgm" />)
    fireEvent.click(clearBtn())
    expect(screen.queryByText('1 mark cleared')).not.toBeNull()
    r.rerender(<Host active="prv" />)
    expect(screen.queryByText('1 mark cleared')).toBeNull()
  })
  it('a delete the API refuses leaves that mark and shows a toast; Undo does not make it twice', async () => {
    seed(mk('a', 'g1', 10), mk('b', 'g1', 20))
    refuse = new Set(['b'])
    setup('pgm')
    await act(async () => void fireEvent.click(clearBtn()))
    expect(left('g1')).toEqual([ns(20)])
    expect(getOverlayState().toast).toMatchObject({ text: 'Could not clear 1 of 2 marks', show: true })
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })))
    expect(left('g1').sort()).toEqual([ns(10), ns(20)])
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
