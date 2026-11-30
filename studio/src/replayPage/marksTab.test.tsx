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
vi.mock('../state/store', () => ({
  actions: { deleteMark: (id: string) => deleteMark(id), addMark: vi.fn(), renameClip: vi.fn(), deleteClip: vi.fn(), updateClip: vi.fn(), saveClip: vi.fn() },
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
import { resetOverlays } from './overlays/overlayStore'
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
})
afterEach(cleanup)

describe('the Marks tab list', () => {
  it('lists the marks newest first with number, diamond, Mark <n>, UTC clock time and a bin', () => {
    stored = [mk('b', 20), mk('a', 5), mk('c', 65)]
    setup(true)
    fireEvent.click(screen.getByText('Marks'))
    expect(rows().map((r) => r.textContent)).toEqual(['3◆Mark 310:01:05', '2◆Mark 210:00:20', '1◆Mark 110:00:05'])
    expect([...document.querySelectorAll('.mhead span')].map((s) => s.textContent)).toEqual(['#', '', 'Mark', 'Time', ''])
    expect(document.querySelectorAll('.mrow button')).toHaveLength(3)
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
