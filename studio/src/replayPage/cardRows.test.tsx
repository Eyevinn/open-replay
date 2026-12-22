import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip, Playlist } from '../model'
import type { TagDoc } from '../lib/libraryApi'

const h = vi.hoisted(() => ({ clips: [] as unknown[], playlists: [] as unknown[], listeners: new Set<() => void>() }))
const emit = () => h.listeners.forEach((l) => l())
const A = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>)
vi.mock('../state/store', async () => {
  const { useSyncExternalStore } = await import('react')
  const vf = (await import('vitest')).vi.fn
  let version = 0
  const bump = () => {
    version++
    h.listeners.forEach((l) => l())
  }
  const cl = () => h.clips as Clip[]
  const pl = () => h.playlists as Playlist[]
  Object.assign(A, {
    setClipTags: vf(async (id: string, tags: string[]) => {
      h.clips = cl().map((c) => (c.id === id ? { ...c, tags } : c))
      bump()
    }),
    addItem: vf(async (p: string, clipId: string) => {
      h.playlists = pl().map((x) => (x.id === p ? { ...x, items: [...x.items, { clipId, speed: 1 }] } : x))
      bump()
    }),
    removeClipFromPlaylist: vf(async (p: string, clipId: string) => {
      h.playlists = pl().map((x) => (x.id === p ? { ...x, items: x.items.filter((i) => i.clipId !== clipId) } : x))
      bump()
    }),
    createPlaylist: vf((name: string, groupId: string) => {
      h.playlists = [...pl(), { id: `pl-${name}`, name, groupId, items: [] }]
      bump()
      return `pl-${name}`
    }),
    updatePlaylist: vf(),
    deletePlaylist: vf(),
  })
  h.listeners.add(() => {}) // keep the set alive
  return {
    actions: A,
    useData: () => {
      useSyncExternalStore(
        (l) => (h.listeners.add(l), () => void h.listeners.delete(l)),
        () => version,
      )
      return { clips: h.clips as Clip[], playlists: h.playlists as Playlist[], settings: { markTags: ['Goal', 'Foul', 'Offside', 'Save'] } }
    },
  }
})
const setClips = (c: Clip[]) => {
  h.clips = c
  emit()
}
const playlists = () => h.playlists as Playlist[]

import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { useData } from '../state/store'
import { CardRows, BLUR_CLOSE_MS, useChipOrder } from './CardRows'
import { topTags } from './cardRowsModel'
import type { TagStore } from './chipMenus'

const mk = (tags: string[] = []): Clip => ({ id: 'c1', groupId: 'g', number: 1, name: 'Clip 1', streamId: 's', inT: '0', outT: '1', at: 0, durationMs: 1, tags })
const MARK = ['Goal', 'Foul', 'Offside', 'Save']

function fakeTags(initial: TagDoc[]) {
  let tags = initial
  const ls = new Set<() => void>()
  const store = {
    tags: () => tags,
    refresh: vi.fn(async () => {}),
    create: vi.fn(async (n: string) => {
      tags = [...tags, { name: n, count: 0 }]
      ls.forEach((l) => l())
    }),
    subscribe: (l: () => void) => (ls.add(l), () => void ls.delete(l)),
    settled: async () => {},
    clipCount: () => 0,
    rename: vi.fn(),
    remove: vi.fn(),
  } satisfies TagStore
  return { store, set: (t: TagDoc[]) => ((tags = t), ls.forEach((l) => l())) }
}

const onSaved = vi.fn()
type Hooks = Parameters<typeof CardRows>[0]['hooks']
// the card re-reads the clip from the store, as the real panel does
function Host({ store, hooks = {} }: { store: TagStore; hooks?: Hooks }) {
  const fixed = useChipOrder(store, MARK)
  const { clips: cs } = useData()
  return <CardRows clip={cs[0]!} groupId="g" tagStore={store} fixed={fixed} onSaved={onSaved} hooks={hooks} />
}

function show(store: TagStore, hooks?: Hooks) {
  return render(<Host store={store} hooks={hooks} />)
}

beforeEach(() => {
  h.clips = [mk()]
  h.playlists = [
    { id: 'p1', name: 'Highlights', groupId: 'g', items: [] },
    { id: 'other', name: 'Other group list', groupId: 'g2', items: [] },
    { id: 'p2', name: 'Replays', groupId: 'g', items: [{ clipId: 'c1', speed: 1 }] },
  ]
  Object.values(A).forEach((f) => f.mockClear())
  onSaved.mockReset()
  resetOverlays()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const chipNames = () => [...document.querySelectorAll('.pv')[0]!.querySelectorAll('.pchip:not(.add)')].map((e) => e.textContent)

describe('topTags', () => {
  it('ranks by clip count, ties in markTags order, then server order', () => {
    const t = [
      { name: 'Alpha', count: 2 },
      { name: 'Save', count: 2 },
      { name: 'Goal', count: 2 },
      { name: 'Foul', count: 9 },
      { name: 'Zed', count: 0 },
      { name: 'Offside', count: 0 },
      { name: 'Beta', count: 0 },
    ]
    expect(topTags(t, MARK)).toEqual(['Foul', 'Goal', 'Save', 'Alpha', 'Offside'])
  })
})

describe('chips', () => {
  it('a new group shows Goal, Foul, Offside and Save from the server list, in markTags order', async () => {
    const { store } = fakeTags([{ name: 'Foul', count: 0 }, { name: 'Goal', count: 0 }, { name: 'Offside', count: 0 }, { name: 'Save', count: 0 }])
    show(store)
    await screen.findByText('Goal')
    expect(chipNames()).toEqual(['Goal', 'Foul', 'Offside', 'Save'])
  })

  it('shows only the five most used, and the order stays fixed while the page is open', async () => {
    const f = fakeTags(['a', 'b', 'c', 'd', 'e', 'f'].map((n, i) => ({ name: n, count: 10 - i })))
    show(f.store)
    await screen.findByText('a')
    expect(chipNames()).toEqual(['a', 'b', 'c', 'd', 'e'])
    // counts change (f overtakes a): nothing moves and f is not added
    act(() => f.set(['a', 'b', 'c', 'd', 'e', 'f'].map((n) => ({ name: n, count: n === 'f' ? 99 : 1 }))))
    expect(chipNames()).toEqual(['a', 'b', 'c', 'd', 'e'])
    // a tag made during the visit joins at the end
    act(() => f.set([...f.store.tags(), { name: 'new', count: 0 }]))
    expect(chipNames()).toEqual(['a', 'b', 'c', 'd', 'e', 'new'])
  })

  it("the clip's other tags come after the fixed list", async () => {
    h.clips = [mk(['f'])]
    const f = fakeTags(['a', 'b', 'c', 'd', 'e', 'f'].map((n, i) => ({ name: n, count: 10 - i })))
    // f is known from the start, so it is below the top five: shown as one of this clip's tags
    show(f.store)
    await screen.findByText('a')
    expect(chipNames()).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(screen.getByText('f').getAttribute('aria-pressed')).toBe('true')
  })

  it('tapping a chip patches the clip tags through the store; a second tap takes it off', async () => {
    const f = fakeTags([{ name: 'Goal', count: 0 }])
    show(f.store)
    fireEvent.click(await screen.findByText('Goal'))
    expect(A.setClipTags).toHaveBeenCalledWith('c1', ['Goal'])
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    setClips([mk(['Goal'])])
    fireEvent.click(screen.getByText('Goal'))
    expect(A.setClipTags).toHaveBeenLastCalledWith('c1', [])
  })

  it('a refused save shows the error and no Saved flash', async () => {
    A.setClipTags!.mockRejectedValueOnce(new Error('rev conflict'))
    const f = fakeTags([{ name: 'Goal', count: 0 }])
    show(f.store)
    fireEvent.click(await screen.findByText('Goal'))
    await vi.waitFor(() => expect(getOverlayState().toast.text).toBe('Could not save the clip: rev conflict'))
    expect(onSaved).not.toHaveBeenCalled()
  })
})

describe('+ Tag', () => {
  const open = async (f: ReturnType<typeof fakeTags>) => {
    show(f.store)
    await screen.findByText('Goal')
    fireEvent.click(screen.getByText('+ Tag'))
    return screen.getByPlaceholderText('New or existing tag') as HTMLInputElement
  }
  it('a new tag is created in the group list, put on the clip, and added at the end of the chips', async () => {
    const f = fakeTags([{ name: 'Goal', count: 0 }])
    const input = await open(f)
    fireEvent.change(input, { target: { value: ' Penalty ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await vi.waitFor(() => expect(A.setClipTags).toHaveBeenCalledWith('c1', ['Penalty']))
    expect(f.store.create).toHaveBeenCalledWith('Penalty')
    expect(screen.queryByPlaceholderText('New or existing tag')).toBeNull()
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(chipNames()).toEqual(['Goal', 'Penalty'])
  })
  it('an existing tag (any case) is not created again', async () => {
    const f = fakeTags([{ name: 'Goal', count: 0 }, { name: 'Foul', count: 0 }])
    const input = await open(f)
    fireEvent.change(input, { target: { value: 'foul' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await vi.waitFor(() => expect(A.setClipTags).toHaveBeenCalledWith('c1', ['Foul']))
    expect(f.store.create).not.toHaveBeenCalled()
  })
  it('the datalist lists the known tags that are not chips', async () => {
    const f = fakeTags(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n, i) => ({ name: n, count: 10 - i })))
    show(f.store)
    await screen.findByText('a')
    fireEvent.click(screen.getByText('+ Tag'))
    const input = screen.getByPlaceholderText('New or existing tag')
    const list = document.getElementById(input.getAttribute('list')!)!
    expect([...list.querySelectorAll('option')].map((o) => o.getAttribute('value'))).toEqual(['f', 'g'])
  })
  it('Enter with nothing and Esc close the field and add nothing', async () => {
    const f = fakeTags([{ name: 'Goal', count: 0 }])
    let input = await open(f)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.queryByPlaceholderText('New or existing tag')).toBeNull()
    fireEvent.click(screen.getByText('+ Tag'))
    input = screen.getByPlaceholderText('New or existing tag') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'x' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByPlaceholderText('New or existing tag')).toBeNull()
    expect(A.setClipTags).not.toHaveBeenCalled()
  })
  it('clicking away closes after 150 ms and adds nothing', async () => {
    const f = fakeTags([{ name: 'Goal', count: 0 }])
    const input = await open(f)
    vi.useFakeTimers()
    fireEvent.change(input, { target: { value: 'x' } })
    fireEvent.blur(input)
    expect(screen.queryByPlaceholderText('New or existing tag')).not.toBeNull()
    act(() => void vi.advanceTimersByTime(BLUR_CLOSE_MS))
    expect(screen.queryByPlaceholderText('New or existing tag')).toBeNull()
    expect(A.setClipTags).not.toHaveBeenCalled()
  })
  it('keys typed in the field do not reach the page', async () => {
    const f = fakeTags([{ name: 'Goal', count: 0 }])
    const input = await open(f)
    const page = vi.fn()
    document.addEventListener('keydown', page)
    fireEvent.keyDown(input, { key: ' ' })
    document.removeEventListener('keydown', page)
    expect(page).not.toHaveBeenCalled()
  })
})

describe('Playlist row', () => {
  const open = async () => {
    const f = fakeTags([{ name: 'Goal', count: 0 }])
    show(f.store)
    await screen.findByText('Goal')
    fireEvent.click(screen.getByText('+ Playlist'))
    return screen.getByPlaceholderText('New playlist name') as HTMLInputElement
  }
  it('lists only the playlists of the current group', async () => {
    await open()
    expect(screen.queryByText('Other group list')).toBeNull()
    expect(screen.getByText('Highlights')).toBeTruthy()
  })
  it('one chip per playlist in order; on shows a tick', async () => {
    await open()
    const row = document.querySelectorAll('.pv')[1]!
    expect([...row.querySelectorAll('.pchip.pl')].map((e) => e.textContent)).toEqual(['Highlights', '✓ Replays'])
  })
  it('a chip adds the clip at speed 1, or takes every entry out and tells #10', async () => {
    const stop = vi.fn()
    const f = fakeTags([])
    show(f.store, { onPlaylistLeave: stop })
    fireEvent.click(screen.getByText('Highlights'))
    expect(A.addItem).toHaveBeenCalledWith('p1', 'c1')
    expect(playlists()[0]!.items).toEqual([{ clipId: 'c1', speed: 1 }])
    fireEvent.click(screen.getByText('✓ Replays'))
    expect(A.removeClipFromPlaylist).toHaveBeenCalledWith('p2', 'c1')
    await vi.waitFor(() => expect(stop).toHaveBeenCalledWith(expect.objectContaining({ id: 'p2' })))
  })
  it('turning a playlist off takes out every row of the clip, also when it is there twice (#300)', async () => {
    show(fakeTags([]).store)
    act(() => {
      h.playlists = playlists().map((p) => (p.id === 'p2' ? { ...p, items: [{ clipId: 'c1' }, { clipId: 'c2' }, { clipId: 'c1' }] } : p))
      emit()
    })
    fireEvent.click(screen.getByText('✓ Replays'))
    expect(playlists().find((p) => p.id === 'p2')!.items).toEqual([{ clipId: 'c2' }])
  })
  it('a refused playlist change shows the error and no Saved flash, for add and for remove', async () => {
    const f = fakeTags([])
    show(f.store)
    A.addItem!.mockRejectedValueOnce(new Error('down'))
    fireEvent.click(screen.getByText('Highlights'))
    await vi.waitFor(() => expect(getOverlayState().toast.text).toBe('Could not save the clip: down'))
    resetOverlays()
    A.removeClipFromPlaylist!.mockRejectedValueOnce(new Error('nope'))
    fireEvent.click(screen.getByText('✓ Replays'))
    await vi.waitFor(() => expect(getOverlayState().toast.text).toBe('Could not save the clip: nope'))
    expect(onSaved).not.toHaveBeenCalled()
  })
  it('a refused "+ Playlist" shows the error, no arrow toast and no flash', async () => {
    A.addItem!.mockRejectedValueOnce(new Error('down'))
    const input = await open()
    fireEvent.change(input, { target: { value: 'Highlights' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await vi.waitFor(() => expect(getOverlayState().toast.text).toBe('Could not save the clip: down'))
    expect(onSaved).not.toHaveBeenCalled()
  })
  it('"+ Playlist" matches an existing name without regard to case', async () => {
    const input = await open()
    fireEvent.change(input, { target: { value: 'hIGHLIGHTS' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(A.createPlaylist).not.toHaveBeenCalled()
    expect(A.addItem).toHaveBeenCalledWith('p1', 'c1')
    expect(playlists()[0]!.items[0]!.speed).toBe(1)
    await vi.waitFor(() => expect(getOverlayState().toast.text).toBe('Clip 1 → Highlights'))
    expect(onSaved).toHaveBeenCalled()
  })
  it('"+ Playlist" with a new name makes the playlist and puts the clip in it', async () => {
    const input = await open()
    fireEvent.change(input, { target: { value: 'Best of' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(A.createPlaylist).toHaveBeenCalledWith('Best of', 'g', { autoPlay: true })
    expect(A.addItem).toHaveBeenCalledWith('pl-Best of', 'c1')
    await vi.waitFor(() => expect(getOverlayState().toast.text).toBe('Clip 1 → Best of'))
  })
  it('Enter with nothing, Esc and clicking away add nothing', async () => {
    let input = await open()
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.click(screen.getByText('+ Playlist'))
    input = screen.getByPlaceholderText('New playlist name') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'x' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent.click(screen.getByText('+ Playlist'))
    vi.useFakeTimers()
    fireEvent.blur(screen.getByPlaceholderText('New playlist name'))
    act(() => void vi.advanceTimersByTime(BLUR_CLOSE_MS))
    expect(screen.queryByPlaceholderText('New playlist name')).toBeNull()
    expect(A.createPlaylist).not.toHaveBeenCalled()
    expect(A.addItem).not.toHaveBeenCalled()
  })
})
