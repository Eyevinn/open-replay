import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'

let stored: Clip[] = []
let lists: { name: string; items: { clipId: string; speed: number }[] }[] = []
const listeners = new Set<() => void>()
const renameClip = vi.fn()
const deleteClip = vi.fn()
vi.mock('../state/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    actions: { renameClip: (id: string, n: string) => renameClip(id, n), deleteClip: (id: string) => deleteClip(id), updateClip: vi.fn(), saveClip: vi.fn() },
    loadLibrary: vi.fn(),
    useData: () => ({
      clips: useSyncExternalStore(
        (l) => (listeners.add(l), () => void listeners.delete(l)),
        () => stored,
      ),
      marks: [],
      playlists: lists,
      library: { status: 'loading' },
      settings: { markTags: [] },
    }),
  }
})
vi.mock('../lib/libraryApi', () => ({ libraryApi: { listTags: vi.fn(async () => []) } }))
vi.mock('../lib/replayApi', () => ({ setPreview: vi.fn(), take: vi.fn(), playlistRun: vi.fn(async () => ({ running: false })) }))

import { OverlayHost } from './overlays'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { SidePanel } from './ClipsTab'
import { loadTab, playSpeed, playlistNamesOf, sortClips } from './clipsTabLogic'
import { fakeReplayClient } from './testView'
import { useCardClip } from './useCardClip'
import { useClipping } from './useClipping'
import type { ViewMode } from './viewerPrefs'

const T0 = 1_000_000_000_000_000_000n // too long for a double: sorting must use BigInt
const ns = (s: number) => (T0 + BigInt(s) * 1_000_000_000n + 1n).toString()
const mk = (n: number, a: number, b: number, extra: Partial<Clip> = {}): Clip => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId: 'cam-1', inT: ns(a), outT: ns(b), at: 0, durationMs: (b - a) * 1000, tags: [], ...extra })
const setStored = (c: Clip[]) => {
  stored = c
  listeners.forEach((l) => l())
}

function setup(speed = 1, mode: ViewMode = 'both', onPrv: Clip | null = null) {
  const { client, send } = fakeReplayClient()
  const setSpeed = vi.fn()
  const prv = { load: vi.fn(async () => {}), open: onPrv, leave: vi.fn() }
  const Host = () => {
    const clipping = useClipping('g1', client, () => 'cam-1')
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    return (
      <>
        <SidePanel client={client} clipping={clipping} speed={speed} setSpeed={setSpeed} groupId="g1" cameraName={(id) => (id === 'cam-1' ? 'Camera 1' : undefined)} card={card} prv={prv} mode={mode} />
        <OverlayHost />
      </>
    )
  }
  render(<Host />)
  return { send, setSpeed, prv }
}
const openClips = () => fireEvent.click(screen.getByText('Clips'))
const names = () => [...document.querySelectorAll('.crow .n')].map((n) => n.textContent)
const row = (name: string) => screen.getByText(name).closest('.crow') as HTMLElement

beforeEach(() => {
  stored = []
  lists = []
  localStorage.clear()
  resetOverlays()
  renameClip.mockReset().mockResolvedValue(undefined)
  deleteClip.mockReset()
})
afterEach(cleanup)

describe('logic', () => {
  it('sorts newest In first as BigInt', () => {
    const a = mk(1, 10, 20)
    const b = { ...mk(2, 10, 20), inT: (BigInt(a.inT) + 1n).toString() } // differs only past 2^53
    expect(sortClips([a, b, mk(3, 5, 6)]).map((c) => c.id)).toEqual(['clip:2', 'clip:1', 'clip:3'])
  })
  it('builds the badge names and the play speed', () => {
    expect(playlistNamesOf('c', [{ name: 'A', items: [{ clipId: 'c', speed: 1, audioTracks: [true, true, false, false] as [boolean, boolean, boolean, boolean] }] }, { name: 'B', items: [] }, { name: 'C', items: [{ clipId: 'x', speed: 1, audioTracks: [true, true, false, false] as [boolean, boolean, boolean, boolean] }, { clipId: 'c', speed: 1, audioTracks: [true, true, false, false] as [boolean, boolean, boolean, boolean] }] }])).toEqual(['A', 'C'])
    expect(playSpeed(0)).toBe(1)
    expect(playSpeed(0.5)).toBe(0.5)
  })
})

describe('tabs', () => {
  it('opens the Playlist tab on a first visit, with no counts on the tabs', () => {
    setup()
    expect(document.querySelector('#tPl')!.className).toContain('on')
    expect(document.querySelector('#sideBody .plbar')).toBeTruthy()
    expect(document.querySelector('#tClips')!.textContent?.trim()).toBe('Clips')
    expect(document.querySelectorAll('.tabs button')).toHaveLength(2)
  })
  it('keeps the open tab across a reload', () => {
    setup()
    openClips()
    cleanup()
    expect(loadTab()).toBe('clips')
    setup()
    expect(document.querySelector('#tClips')!.className).toContain('on')
    fireEvent.click(screen.getByText('Playlist'))
    cleanup()
    setup()
    expect(document.querySelector('#tPl')!.className).toContain('on')
  })
})

describe('clip rows', () => {
  it('shows the empty text', () => {
    setup()
    openClips()
    expect(screen.getByText('No clips yet.')).toBeTruthy()
  })
  it('lists newest first with camera, tags, length, badge, placeholder and tooltips', () => {
    stored = [mk(1, 0, 5, { tags: ['Goal', 'Save'] }), mk(2, 100, 3700), mk(3, 50, 60)]
    lists = [{ name: 'Best', items: [{ clipId: 'clip:1', speed: 1 }] }]
    setup()
    openClips()
    expect(names()).toEqual(['Clip 2', 'Clip 3', 'Clip 1'])
    expect(row('Clip 1').querySelector('.c')!.textContent).toContain('Camera 1 · Goal, Save')
    expect(row('Clip 1').querySelector('.inpl')!.textContent).toContain('Best')
    expect(row('Clip 2').querySelector('.inpl')).toBeNull()
    expect(row('Clip 1').querySelector('.mono')!.textContent).toBe('00:05')
    expect(row('Clip 2').querySelector('.mono')!.textContent).toBe('1:00:00'.padStart(8, '0'))
    expect(row('Clip 1').querySelector('.thumb')).toBeTruthy()
    expect([...row('Clip 1').querySelectorAll('button')].map((b) => b.title)).toEqual(['Play', 'Add to a playlist, set tags', 'Delete'])
    expect(document.body.textContent).not.toMatch(/%/)
  })
  it('shows Unknown camera, with the stream ID in the title, for a camera not in the group', () => {
    stored = [mk(1, 0, 5, { streamId: 'cam-gone', tags: ['Goal'] }), mk(2, 10, 20)]
    setup()
    openClips()
    const cam = row('Clip 1').querySelector<HTMLElement>('.c .cam')!
    expect(cam.textContent).toBe('Unknown camera')
    expect(cam.title).toBe('cam-gone')
    expect(row('Clip 1').textContent).not.toContain('cam-gone')
    expect(row('Clip 1').querySelector('.c')!.textContent).toContain('Unknown camera · Goal')
    expect(row('Clip 2').querySelector<HTMLElement>('.c .cam')!.title).toBe('Camera 1')
  })
  it('selects the row of the Last clip card clip and follows a click', async () => {
    stored = [mk(1, 0, 5), mk(2, 10, 15)]
    setup()
    openClips()
    expect(row('Clip 2').className).toContain('sel') // the newest, until another is picked
    await act(async () => void fireEvent.click(row('Clip 1')))
    expect(row('Clip 1').className).toContain('sel')
    expect(row('Clip 2').className).not.toContain('sel')
  })
  it('one click only selects: nothing is sent, nothing loads, no toast', async () => {
    stored = [mk(1, 0, 5)]
    const { send, prv } = setup()
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1')))
    expect(send).not.toHaveBeenCalled()
    expect(prv.load).not.toHaveBeenCalled()
    expect(row('Clip 1').className).toContain('sel')
    expect(getOverlayState().toast.text).toBe('')
  })
  it('a double-click on the row loads the clip in PRV and sends nothing to the PGM client', async () => {
    stored = [mk(1, 0, 5), mk(2, 10, 15)]
    const { send, prv } = setup()
    openClips()
    fireEvent.doubleClick(row('Clip 2'))
    expect(prv.load).toHaveBeenCalledTimes(1)
    expect(prv.load).toHaveBeenCalledWith(stored[1])
    expect(send).not.toHaveBeenCalled()
  })
  it('a double-click on the name renames and does not load; one on a button does nothing extra', () => {
    stored = [mk(1, 0, 5)]
    const { prv } = setup()
    openClips()
    fireEvent.doubleClick(screen.getByText('Clip 1'))
    expect(screen.getByLabelText('Clip name')).toBeTruthy()
    fireEvent.keyDown(screen.getByLabelText('Clip name'), { key: 'Escape' })
    fireEvent.doubleClick(row('Clip 1').querySelector('[data-a="add"]')!)
    fireEvent.doubleClick(row('Clip 1').querySelector('[data-a="play"]')!)
    expect(prv.load).not.toHaveBeenCalled()
  })
  it('Play with the view on PRV only says it plays on PGM', async () => {
    stored = [mk(1, 0, 5)]
    setup(1, 'prv')
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1').querySelector('[data-a="play"]')!))
    expect(getOverlayState().toast.text).toBe('Playing Clip 1 on PGM')
  })
  it('Play in the other views shows no toast', async () => {
    stored = [mk(1, 0, 5)]
    setup(1, 'both')
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1').querySelector('[data-a="play"]')!))
    expect(getOverlayState().toast.text).toBe('')
  })
  it('deleting the clip that is on PRV ends it there', () => {
    stored = [mk(1, 0, 5)]
    const { prv } = setup(1, 'both', stored[0])
    openClips()
    fireEvent.click(row('Clip 1').querySelector('[data-a="del"]')!)
    fireEvent.click(document.querySelector('.ok.danger')!)
    expect(prv.leave).toHaveBeenCalled()
  })
  it('Play cues, then plays at the fader speed', async () => {
    stored = [mk(1, 0, 5)]
    const { send, setSpeed } = setup(0.5)
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1').querySelector('[data-a="play"]')!))
    const cmds = send.mock.calls.map((c) => c[0])
    expect(cmds.map((c) => c.cmd)).toEqual(['cue', 'seek', 'play'])
    expect(cmds[2]).toEqual({ cmd: 'play', speed: 0.5 })
    expect(setSpeed).not.toHaveBeenCalled()
  })
  it('Play at fader 0 plays at 100 %', async () => {
    stored = [mk(1, 0, 5)]
    const { send, setSpeed } = setup(0)
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1').querySelector('[data-a="play"]')!))
    expect(send).toHaveBeenLastCalledWith({ cmd: 'play', speed: 1 })
    expect(setSpeed).toHaveBeenCalledWith(1)
  })
})

describe('delete', () => {
  it('asks with the exact texts and deletes on OK, no toast', () => {
    stored = [mk(1, 0, 5)]
    setup()
    openClips()
    fireEvent.click(row('Clip 1').querySelector('[data-a="del"]')!)
    const dlg = document.body.textContent!
    expect(dlg).toContain('Delete "Clip 1"?')
    expect(dlg).toContain('It also leaves every playlist.')
    expect(screen.getByText('Cancel')).toBeTruthy()
    expect(deleteClip).not.toHaveBeenCalled()
    fireEvent.click(document.querySelector('.ok.danger')!)
    expect(deleteClip).toHaveBeenCalledWith('clip:1')
    expect(getOverlayState().toast.text).toBe('')
  })
  it('Cancel deletes nothing', () => {
    stored = [mk(1, 0, 5)]
    setup()
    openClips()
    fireEvent.click(row('Clip 1').querySelector('[data-a="del"]')!)
    fireEvent.click(screen.getByText('Cancel'))
    expect(deleteClip).not.toHaveBeenCalled()
  })
})

describe('rename', () => {
  const edit = (name: string) => fireEvent.doubleClick(screen.getByText(name))
  it('opens on a double-click after the first click loaded the clip, selected, and Enter saves with the toast', async () => {
    stored = [mk(1, 0, 5), mk(2, 10, 15)]
    setup()
    openClips()
    const n = screen.getByText('Clip 1')
    await act(async () => void fireEvent.click(n))
    edit('Clip 1')
    const input = screen.getByLabelText('Clip name') as HTMLInputElement
    expect(input.className).toBe('nedit')
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: ' Goal replay ' } })
    await act(async () => void fireEvent.keyDown(input, { key: 'Enter' }))
    expect(renameClip).toHaveBeenCalledWith('clip:1', 'Goal replay')
    expect(getOverlayState().toast.text).toBe('Renamed to Goal replay')
    expect(screen.queryByLabelText('Clip name')).toBeNull()
  })
  it('Esc cancels, an unchanged or empty name saves nothing', async () => {
    stored = [mk(1, 0, 5)]
    setup()
    openClips()
    edit('Clip 1')
    let input = screen.getByLabelText('Clip name')
    fireEvent.change(input, { target: { value: 'Other' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByLabelText('Clip name')).toBeNull()
    expect(screen.getByText('Clip 1')).toBeTruthy()
    edit('Clip 1')
    input = screen.getByLabelText('Clip name')
    fireEvent.blur(input)
    edit('Clip 1')
    input = screen.getByLabelText('Clip name')
    fireEvent.change(input, { target: { value: '  ' } })
    fireEvent.blur(input)
    expect(renameClip).not.toHaveBeenCalled()
  })
  it('clicking away saves', async () => {
    stored = [mk(1, 0, 5)]
    setup()
    openClips()
    edit('Clip 1')
    const input = screen.getByLabelText('Clip name')
    fireEvent.change(input, { target: { value: 'Away' } })
    await act(async () => void fireEvent.blur(input))
    expect(renameClip).toHaveBeenCalledWith('clip:1', 'Away')
  })
  it('does not redraw the list while the field is open', () => {
    stored = [mk(1, 0, 5), mk(2, 10, 15)]
    setup()
    openClips()
    edit('Clip 1')
    const input = screen.getByLabelText('Clip name')
    act(() => setStored([mk(3, 20, 25), ...stored]))
    expect(names().filter(Boolean)).toEqual(['Clip 2']) // the other row is as it was; the field row holds an input
    expect(screen.getByLabelText('Clip name')).toBe(input)
    expect(document.activeElement).toBe(input)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(names()).toEqual(['Clip 3', 'Clip 2', 'Clip 1'])
  })
})

describe('Play always goes to PGM (#42)', () => {
  it('Play cues and plays on the PGM client, whichever screen is active, and loads nothing in PRV', async () => {
    stored = [mk(1, 0, 5)]
    const { send, prv } = setup(1, 'both')
    openClips()
    await act(async () => void fireEvent.click(row('Clip 1').querySelector('button[title="Play"]')!))
    expect(send.mock.calls.map((c) => (c[0] as { cmd: string }).cmd)).toEqual(['cue', 'seek', 'play'])
    expect(prv.load).not.toHaveBeenCalled()
  })
})
