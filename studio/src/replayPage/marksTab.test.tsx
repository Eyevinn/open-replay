import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mark } from '../model'

let stored: Mark[] = []
const listeners = new Set<() => void>()
const deleteMark = vi.fn((id: string) => {
  stored = stored.filter((m) => m.id !== id)
  listeners.forEach((l) => l())
})
const deleteMarks = vi.fn(async (ids: string[]) => {
  stored = stored.filter((m) => !ids.includes(m.id))
  listeners.forEach((l) => l())
  return [] as string[]
})
const renameMark = vi.fn(async (id: string, name: string) => {
  stored = stored.map((m) => {
    if (m.id !== id) return m
    const { name: _o, ...rest } = m
    return name ? { ...rest, name } : rest
  })
  listeners.forEach((l) => l())
})
vi.mock('../state/store', () => ({
  actions: { deleteMarks: (ids: string[]) => deleteMarks(ids), deleteMark: (id: string) => deleteMark(id), renameMark: (id: string, n: string) => renameMark(id, n), addMark: (m: Omit<Mark, 'id'>) => {
      stored = [...stored, { ...m, id: `n${stored.length}` }]
      listeners.forEach((l) => l())
      return `n${stored.length}`
    }, renameClip: vi.fn(), deleteClip: vi.fn(), updateClip: vi.fn(), saveClip: vi.fn() },
  loadLibrary: vi.fn(),
  useData: () => ({
    clips: [],
    marks: useSyncExternalStore(
      (l) => (listeners.add(l), () => void listeners.delete(l)),
      () => stored,
    ),
    playlists: [],
    library: { status: 'loading' },
    settings: { markTags: [] },
  }),
}))
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => []) } }))
vi.mock('../lib/replayApi', () => ({ setPreview: vi.fn(), take: vi.fn(), playlistRun: vi.fn(async () => ({ running: false })) }))

import { SidePanel } from './ClipsTab'
import { clockOf, newestFirst } from './MarksTab'
import { loadMarksOn } from './panelsLogic'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { fakeReplayClient, makeView } from './testView'
import { useCardClip } from './useCardClip'
import { useClipping } from './useClipping'
import { useMarks } from './useMarks'

const T0 = 1_000_000_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(s) * 1_000_000_000n).toString()
const AT0 = Date.parse('2026-01-01T10:00:00Z')
const mk = (id: string, s: number): Mark => ({ id, groupId: 'g1', t: ns(s), at: AT0 + s * 1000 })

function setup(marksTab: boolean) {
  const { client, send } = fakeReplayClient()
  const Host = ({ on }: { on: boolean }) => {
    const clipping = useClipping('g1', client, () => 'cam-1')
    const card = useCardClip(clipping.clips, null)
    const marks = useMarks('g1', client, makeView())
    return <SidePanel client={client} clipping={clipping} speed={1} setSpeed={vi.fn()} groupId="g1" cameraName={() => 'Camera 1'} card={card} marks={marks} marksTab={on} />
  }
  const r = render(<Host on={marksTab} />)
  return { send, setOn: (on: boolean) => r.rerender(<Host on={on} />) }
}
const rows = () => [...document.querySelectorAll('.mrow')]

beforeEach(() => {
  stored = []
  localStorage.clear()
  resetOverlays()
  deleteMark.mockClear()
  deleteMarks.mockClear()
  renameMark.mockClear()
})
afterEach(cleanup)

describe('the Marks tab list', () => {
  it('lists the marks newest first with number, diamond, Mark <n>, UTC clock time and a bin', () => {
    stored = [mk('b', 20), mk('a', 5), mk('c', 65)]
    setup(true)
    fireEvent.click(screen.getByText('Marks'))
    expect(rows().map((r) => r.textContent)).toEqual(['3◆Mark 310:01:05', '2◆Mark 210:00:20', '1◆Mark 110:00:05'])
    expect([...document.querySelectorAll('.mhead span')].map((s) => s.textContent)).toEqual(['#', '', 'Mark', 'Time'])
    expect(document.querySelectorAll('.mrow button')).toHaveLength(3)
    expect([...document.querySelectorAll('.mhead button')].map((b) => b.textContent)).toEqual(['Clear'])
  })
  it('shows the empty text', () => {
    setup(true)
    fireEvent.click(screen.getByText('Marks'))
    expect(screen.getByText('No marks yet. Press M or ◆ to drop one at the playhead.')).toBeTruthy()
  })
  it('a row click seeks paused to the mark; the bin removes it and does not seek', () => {
    stored = [mk('a', 5), mk('b', 20)]
    const { send } = setup(true)
    fireEvent.click(screen.getByText('Marks'))
    fireEvent.click(rows()[0]!)
    expect(send).toHaveBeenCalledWith({ cmd: 'seek', to: { t: ns(20) }, speed: 0 })
    send.mockClear()
    fireEvent.click(screen.getByLabelText('Delete Mark 2'))
    expect(deleteMark).toHaveBeenCalledWith('b')
    expect(send).not.toHaveBeenCalled()
    expect(rows().map((r) => r.querySelector('.num')!.textContent)).toEqual(['1'])
  })
  it('sorts and formats without surprises', () => {
    expect(newestFirst([{ id: 'a', n: 1, t: '1' }, { id: 'b', n: 2, t: '2' }]).map((m) => m.id)).toEqual(['b', 'a'])
    expect(clockOf(undefined)).toBe('--:--:--')
  })
})

describe('Clear in the Marks tab header (#223)', () => {
  it('sits at the right end of the header; Undo shows after the list is empty and puts the marks back', async () => {
    stored = [mk('a', 5), mk('b', 20)]
    setup(true)
    fireEvent.click(screen.getByText('Marks'))
    const btn = screen.getByRole('button', { name: 'Clear' })
    expect(document.querySelector('.mhead')!.lastElementChild).toBe(btn)
    await act(async () => void fireEvent.click(btn))
    expect(deleteMarks).toHaveBeenCalledWith(['a', 'b'])
    expect(screen.getByText('No marks yet. Press M or ◆ to drop one at the playhead.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
    expect(screen.getByText('2 marks cleared')).toBeTruthy()
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })))
    expect(rows()).toHaveLength(2)
  })
})

describe('renaming a mark', () => {
  const open = () => {
    const r = setup(true)
    fireEvent.click(screen.getByText('Marks'))
    return r
  }
  const edit = (label: string) => fireEvent.doubleClick(screen.getByText(label))

  it('double-click opens the field, Enter saves, the new name shows at once and the bin follows it', async () => {
    stored = [mk('a', 5), mk('b', 20)]
    const { send } = open()
    edit('Mark 2')
    const input = screen.getByLabelText('Mark name') as HTMLInputElement
    expect(input.maxLength).toBe(80)
    expect(document.activeElement).toBe(input)
    expect(send).not.toHaveBeenCalled() // the double-click does not go to the mark
    fireEvent.change(input, { target: { value: ' Goal ' } })
    await act(async () => void fireEvent.keyDown(input, { key: 'Enter' }))
    expect(renameMark).toHaveBeenCalledWith('b', 'Goal')
    expect(getOverlayState().toast.text).toBe('Renamed to Goal')
    expect(screen.queryByLabelText('Mark name')).toBeNull()
    expect(rows().map((r) => r.querySelector('.nm')!.textContent)).toEqual(['Goal', 'Mark 1'])
    expect(screen.getByLabelText('Delete Goal')).toBeTruthy()
  })
  it('a named mark shows its name when it comes back from the store (a reload)', () => {
    stored = [{ ...mk('a', 5), name: 'Kick-off' }]
    open()
    expect(rows()[0]!.querySelector('.nm')!.textContent).toBe('Kick-off')
    expect(screen.getByLabelText('Delete Kick-off')).toBeTruthy()
  })
  it('Esc cancels and an unchanged name saves nothing', () => {
    stored = [mk('a', 5)]
    open()
    edit('Mark 1')
    let input = screen.getByLabelText('Mark name')
    fireEvent.change(input, { target: { value: 'Other' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByLabelText('Mark name')).toBeNull()
    expect(screen.getByText('Mark 1')).toBeTruthy()
    edit('Mark 1')
    input = screen.getByLabelText('Mark name')
    fireEvent.blur(input)
    expect(renameMark).not.toHaveBeenCalled()
  })
  it('clicking away saves', async () => {
    stored = [mk('a', 5)]
    open()
    edit('Mark 1')
    const input = screen.getByLabelText('Mark name')
    fireEvent.change(input, { target: { value: 'Away' } })
    await act(async () => void fireEvent.blur(input))
    expect(renameMark).toHaveBeenCalledWith('a', 'Away')
    expect(screen.getByText('Away')).toBeTruthy()
  })
  it('clearing the field saves no name and the row reads Mark <n> again', async () => {
    stored = [{ ...mk('a', 5), name: 'Goal' }]
    open()
    edit('Goal')
    const input = screen.getByLabelText('Mark name') as HTMLInputElement
    expect(input.value).toBe('Goal')
    fireEvent.change(input, { target: { value: '   ' } })
    await act(async () => void fireEvent.blur(input))
    expect(renameMark).toHaveBeenCalledWith('a', '')
    expect(getOverlayState().toast.text).toBe('Renamed to Mark 1')
    expect(rows()[0]!.querySelector('.nm')!.textContent).toBe('Mark 1')
    expect(screen.getByLabelText('Delete Mark 1')).toBeTruthy()
  })
  it('a refused rename says why', async () => {
    renameMark.mockRejectedValueOnce(new Error('nope'))
    stored = [mk('a', 5)]
    open()
    edit('Mark 1')
    fireEvent.change(screen.getByLabelText('Mark name'), { target: { value: 'X' } })
    await act(async () => void fireEvent.blur(screen.getByLabelText('Mark name')))
    expect(getOverlayState().toast.text).toBe('Could not rename the mark: nope')
  })
  it('a single click on the row goes to the mark and does not open the field', () => {
    stored = [mk('a', 5)]
    const { send } = open()
    fireEvent.click(screen.getByText('Mark 1'))
    expect(send).toHaveBeenCalledWith({ cmd: 'seek', to: { t: ns(5) }, speed: 0 })
    expect(screen.queryByLabelText('Mark name')).toBeNull()
  })
})

describe('the Marks switch in the side panel', () => {
  it('has no Marks tab while the switch is off', () => {
    setup(false)
    expect(screen.queryByText('Marks')).toBeNull()
  })
  it('keeps the kept tab, saves it, and shows Clips when switched off while open', () => {
    stored = [mk('a', 5)]
    const { setOn } = setup(true)
    fireEvent.click(screen.getByText('Marks'))
    expect(localStorage.getItem('open-replay.replay.sideTab')).toBe('marks')
    expect(document.querySelector('#tMarks')!.className).toContain('on')
    act(() => setOn(false))
    expect(document.querySelector('#tMarks')).toBeNull()
    expect(document.querySelector('#tClips')!.className).toContain('on')
    expect(localStorage.getItem('open-replay.replay.sideTab')).toBe('clips')
  })
})

describe('the saved switch', () => {
  it('is off without storage and for an older saved panel choice', () => {
    expect(loadMarksOn()).toBe(false)
    localStorage.setItem('open-replay.replay.hiddenPanels', JSON.stringify(['clip']))
    expect(loadMarksOn()).toBe(false)
  })
})
