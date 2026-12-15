import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../lib/api'
import type { Playlist } from '../../model'
import { OverlayHost } from '../overlays'
import { resetOverlays } from '../overlays/overlayStore'
import {
  createTagStore,
  deletePlaylist,
  deleteTag,
  openPlaylistMenu,
  openTagMenu,
  type PlaylistActions,
  playlistMenuItems,
  renamePlaylist,
  saveCopy,
  renameTag,
  type TagActions,
  tagMenuItems,
} from './index'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(window, 'alert').mockImplementation(() => {})
  vi.spyOn(window, 'confirm').mockImplementation(() => true)
  vi.spyOn(window, 'prompt').mockImplementation(() => 'x')
})
afterEach(() => {
  act(() => resetOverlays())
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const pl = (id: string, name: string, n = 2): Playlist => ({ id, name, groupId: 'g', items: Array.from({ length: n }, (_, i) => ({ clipId: `c${i}`, speed: 1, audio: true })) })
const fakeTags = (count = 4): TagActions => ({ clipCount: vi.fn(() => count), rename: vi.fn(), remove: vi.fn() })
const fakePl = (list: Playlist[], playing = false): PlaylistActions => ({
  playlists: () => list,
  isPlaying: vi.fn(() => playing),
  updatePlaylist: vi.fn(),
  deletePlaylist: vi.fn(),
  copyPlaylist: vi.fn(async () => 'new'),
  open: vi.fn(() => true),
  afterDelete: vi.fn(),
})
const open = (f: () => void) => {
  render(<OverlayHost />)
  act(f)
}
const click = (name: string) => act(() => void fireEvent.click(screen.getByRole('button', { name })))
const toastText = () => document.querySelector('.toast')?.textContent
const dialogOpen = () => screen.queryByRole('button', { name: 'Cancel' }) !== null

describe('menu labels', () => {
  it('tag menu: Rename tag "X", divider, red Delete tag', () => {
    const items = tagMenuItems('Make', fakeTags())
    expect(items.map((i) => (i === '-' ? '-' : i.label))).toEqual(['Rename tag "Make"', '-', 'Delete tag'])
    expect(items[2]).toMatchObject({ danger: true })
  })
  it('playlist menu: Rename "X", Save a copy…, divider, red Delete playlist', () => {
    const items = playlistMenuItems(pl('a', 'Best tricks'), fakePl([]))
    expect(items.map((i) => (i === '-' ? '-' : i.label))).toEqual(['Rename "Best tricks"', 'Save a copy…', '-', 'Delete playlist'])
    expect(items[3]).toMatchObject({ danger: true })
  })
  it('a right-click on a chip opens the menu and stops the browser menu', () => {
    const a = fakeTags()
    render(
      <>
        <OverlayHost />
        <span className="rp-tag" onContextMenu={(e) => openTagMenu(e, 'Make', a)}>Make</span>
        <span className="pchip pl" onContextMenu={(e) => openPlaylistMenu(e, pl('a', 'Slams'), fakePl([]))}>Slams</span>
      </>,
    )
    const notCancelled = fireEvent.contextMenu(screen.getByText('Make'))
    expect(notCancelled).toBe(false)
    expect(screen.getByRole('menuitem', { name: 'Rename tag "Make"' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Delete tag' })).toBeTruthy()
    fireEvent.contextMenu(screen.getByText('Slams'))
    expect(screen.getByRole('menuitem', { name: 'Rename "Slams"' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Delete playlist' })).toBeTruthy()
  })
  it('clicking Rename in the menu opens the dialog', () => {
    const a = fakeTags()
    render(
      <>
        <OverlayHost />
        <span onContextMenu={(e) => openTagMenu(e, 'Make', a)}>Make</span>
      </>,
    )
    fireEvent.contextMenu(screen.getByText('Make'))
    act(() => void fireEvent.click(screen.getByRole('menuitem', { name: 'Rename tag "Make"' })))
    expect(screen.getByText('Rename the tag')).toBeTruthy()
  })
})

describe('rename a tag', () => {
  it('shows the dialog with the old name and Save, renames, toasts', () => {
    const a = fakeTags()
    open(() => renameTag('Make', a))
    expect(screen.getByText('Rename the tag')).toBeTruthy()
    const input = screen.getByRole('textbox') as HTMLInputElement
    expect(input.value).toBe('Make')
    fireEvent.change(input, { target: { value: '  Kickflip ' } })
    click('Save')
    expect(a.rename).toHaveBeenCalledWith('Make', 'Kickflip')
    expect(toastText()).toBe('Tag renamed to Kickflip')
  })
  it('the same name does nothing: no action, no toast', () => {
    const a = fakeTags()
    open(() => renameTag('Make', a))
    click('Save')
    expect(a.rename).not.toHaveBeenCalled()
    expect(toastText() ?? '').toBe('')
    expect(dialogOpen()).toBe(false)
  })
  it('an empty name keeps the dialog open and renames nothing', () => {
    const a = fakeTags()
    open(() => renameTag('Make', a))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } })
    click('Save')
    expect(dialogOpen()).toBe(true)
    expect(a.rename).not.toHaveBeenCalled()
  })
  it('Cancel does nothing', () => {
    const a = fakeTags()
    open(() => renameTag('Make', a))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Other' } })
    click('Cancel')
    expect(a.rename).not.toHaveBeenCalled()
    expect(toastText() ?? '').toBe('')
  })
})

describe('delete a tag', () => {
  it('says how many clips lose it, then deletes and toasts', () => {
    const a = fakeTags(4)
    open(() => deleteTag('Make', a))
    expect(screen.getByText('Delete the tag "Make"?')).toBeTruthy()
    expect(screen.getByText('It comes off 4 clips. The clips stay.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Delete' }).className).toContain('danger')
    click('Delete')
    expect(a.remove).toHaveBeenCalledWith('Make')
    expect(toastText()).toBe('Tag "Make" deleted')
  })
  it('one clip: singular', () => {
    open(() => deleteTag('Make', fakeTags(1)))
    expect(screen.getByText('It comes off 1 clip. The clips stay.')).toBeTruthy()
  })
  it('no clip: "No clip has it."', () => {
    open(() => deleteTag('Make', fakeTags(0)))
    expect(screen.getByText('No clip has it.')).toBeTruthy()
  })
  it('Cancel deletes nothing', () => {
    const a = fakeTags()
    open(() => deleteTag('Make', a))
    click('Cancel')
    expect(a.remove).not.toHaveBeenCalled()
    expect(toastText() ?? '').toBe('')
  })
})

describe('rename a playlist', () => {
  it('shows the dialog with the name, saves the trimmed name, no toast', () => {
    const a = fakePl([pl('a', 'Slams'), pl('b', 'Other')])
    open(() => renamePlaylist(pl('a', 'Slams'), a))
    expect(screen.getByText('Rename the playlist')).toBeTruthy()
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Slams')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' Best tricks ' } })
    click('Save')
    expect(a.updatePlaylist).toHaveBeenCalledWith('a', { name: 'Best tricks' })
    expect(toastText() ?? '').toBe('')
  })
  it('Cancel and an empty name save nothing', () => {
    const a = fakePl([pl('a', 'Slams')])
    open(() => renamePlaylist(pl('a', 'Slams'), a))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } })
    click('Save')
    expect(dialogOpen()).toBe(true)
    click('Cancel')
    expect(a.updatePlaylist).not.toHaveBeenCalled()
  })
})

describe('delete a playlist', () => {
  const slams = pl('a', 'Slams', 2)
  const other = pl('b', 'Other')
  it('last playlist: no dialog, toast', () => {
    const a = fakePl([slams])
    open(() => deletePlaylist(slams, a))
    expect(dialogOpen()).toBe(false)
    expect(toastText()).toBe("The last playlist can't be deleted")
    expect(a.deletePlaylist).not.toHaveBeenCalled()
  })
  it('playing: no dialog, nothing deleted, toast', () => {
    const a = fakePl([slams, other], true)
    open(() => deletePlaylist(slams, a))
    expect(dialogOpen()).toBe(false)
    expect(toastText()).toBe('"Slams" is playing. Stop the playlist first.')
    expect(a.deletePlaylist).not.toHaveBeenCalled()
  })
  it('the last-playlist refusal comes first when both apply', () => {
    open(() => deletePlaylist(slams, fakePl([slams], true)))
    expect(toastText()).toBe("The last playlist can't be deleted")
  })
  it('otherwise asks, deletes, toasts and reports what is left', () => {
    const a = fakePl([slams, other])
    open(() => deletePlaylist(slams, a))
    expect(screen.getByText('Delete the playlist "Slams"?')).toBeTruthy()
    expect(screen.getByText('2 clips in it. The clips stay under Clips.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Delete' }).className).toContain('danger')
    click('Delete')
    expect(a.deletePlaylist).toHaveBeenCalledWith('a')
    expect(toastText()).toBe('Playlist "Slams" deleted')
    expect(a.afterDelete).toHaveBeenCalledWith(slams, [other])
  })
  it('one clip: singular', () => {
    open(() => deletePlaylist(pl('a', 'Slams', 1), fakePl([slams, other])))
    expect(screen.getByText('1 clip in it. The clips stay under Clips.')).toBeTruthy()
  })
  it('Cancel deletes nothing', () => {
    const a = fakePl([slams, other])
    open(() => deletePlaylist(slams, a))
    click('Cancel')
    expect(a.deletePlaylist).not.toHaveBeenCalled()
    expect(toastText() ?? '').toBe('')
  })
})

describe('tag store (the server)', () => {
  const fakeApi = (tags: { name: string; count: number }[], clips: { id: string; rev?: string; tags: string[] }[] = []) => {
    const calls: unknown[][] = []
    const rec = (name: string, ret?: () => unknown) => vi.fn(async (...a: unknown[]) => (calls.push([name, ...a]), ret?.()))
    return {
      calls,
      api: {
        listTags: rec('listTags', () => tags) as never,
        createTag: rec('createTag') as never,
        renameTag: rec('renameTag') as never,
        deleteTag: rec('deleteTag') as never,
        listClipTags: rec('listClipTags', () => clips) as never,
        setClipTags: rec('setClipTags') as never,
      },
    }
  }
  const loaded = async (f: ReturnType<typeof fakeApi>) => {
    const s = createTagStore('g1', f.api)
    await s.refresh()
    f.calls.length = 0
    return s
  }
  const list = [{ name: 'Foul', count: 3 }, { name: 'Goal', count: 1 }, { name: 'Save', count: 0 }]

  it('the counts from the server feed the delete dialog text', async () => {
    const s = await loaded(fakeApi(list))
    expect(s.clipCount('Foul')).toBe(3)
    open(() => deleteTag('Foul', s))
    expect(screen.getByText('It comes off 3 clips. The clips stay.')).toBeTruthy()
    act(() => void fireEvent.click(screen.getByRole('button', { name: 'Cancel' })))
    act(() => deleteTag('Save', s))
    expect(screen.getByText('No clip has it.')).toBeTruthy()
  })
  it('delete: DELETE the tag, and it is out of the list at once', async () => {
    const f = fakeApi(list)
    const s = await loaded(f)
    s.remove('Goal')
    expect(s.tags().map((t) => t.name)).toEqual(['Foul', 'Save'])
    await s.settled()
    expect(f.calls).toEqual([['deleteTag', 'g1', 'Goal']])
  })
  it('rename to a new name: one PATCH, the name keeps its place', async () => {
    const f = fakeApi(list)
    const s = await loaded(f)
    s.rename('Goal', 'Kickflip')
    expect(s.tags().map((t) => t.name)).toEqual(['Foul', 'Kickflip', 'Save'])
    await s.settled()
    expect(f.calls.map((c) => c[0])).toEqual(['renameTag', 'listTags'])
    expect(f.calls[0]).toEqual(['renameTag', 'g1', 'Goal', 'Kickflip'])
  })
  it('rename to a name that exists: retag the clips (merging), then delete the old tag', async () => {
    const f = fakeApi(list, [
      { id: 'c1', rev: 'r1', tags: ['Foul'] },
      { id: 'c2', rev: 'r2', tags: ['Foul', 'Goal'] },
      { id: 'c3', rev: 'r3', tags: ['Save'] },
    ])
    const s = await loaded(f)
    s.rename('Foul', 'Goal')
    expect(s.tags().map((t) => t.name)).toEqual(['Goal', 'Save'])
    await s.settled()
    expect(f.calls.filter((c) => c[0] !== 'listTags')).toEqual([
      ['listClipTags', 'g1'],
      ['setClipTags', 'c1', ['Goal'], 'r1'],
      ['setClipTags', 'c2', ['Goal'], 'r2'],
      ['deleteTag', 'g1', 'Foul'],
    ])
  })
  it('a 409 on a plain rename (old list) falls back to the merge', async () => {
    const f = fakeApi(list, [{ id: 'c1', rev: 'r1', tags: ['Goal'] }])
    ;(f.api.renameTag as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new ApiError('exists', 409))
    const s = await loaded(f)
    s.rename('Goal', 'Hidden')
    await s.settled()
    expect(f.calls.map((c) => c[0])).toContain('deleteTag')
    expect(f.calls).toContainEqual(['setClipTags', 'c1', ['Hidden'], 'r1'])
  })
  it('a refusal toasts and puts the server list back', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = fakeApi(list)
    ;(f.api.deleteTag as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'))
    const s = await loaded(f)
    render(<OverlayHost />)
    s.remove('Goal')
    await act(async () => void (await s.settled()))
    expect(s.tags().map((t) => t.name)).toEqual(['Foul', 'Goal', 'Save'])
    expect(toastText()).toBe('Could not delete the tag')
  })
  it('create ignores a tag that exists', async () => {
    const f = fakeApi(list)
    ;(f.api.createTag as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new ApiError('exists', 409))
    const s = await loaded(f)
    await s.create('Foul')
    expect(f.calls.map((c) => c[0])).toEqual(['listTags'])
  })
})

describe('save a copy', () => {
  const run = async (a: PlaylistActions, name?: string) => {
    open(() => saveCopy(pl('b', 'Slams'), a))
    if (name !== undefined) fireEvent.change(screen.getByRole('textbox'), { target: { value: name } })
    click('Save')
    await act(async () => {})
  }
  it('copies the chip\'s playlist under the typed name, opens the copy and toasts', async () => {
    const a = fakePl([pl('a', 'Open one'), pl('b', 'Slams')])
    await run(a, 'Slams v2')
    expect(a.copyPlaylist).toHaveBeenCalledWith('b', 'Slams v2')
    expect(a.open).toHaveBeenCalledWith('new')
    expect(toastText()).toBe('Saved "Slams v2"')
  })
  it('the prompt starts at "<name> (copy)"', async () => {
    const a = fakePl([])
    await run(a)
    expect(a.copyPlaylist).toHaveBeenCalledWith('b', 'Slams (copy)')
  })
  it('a refusal toasts the reason and opens nothing', async () => {
    const a = fakePl([])
    vi.mocked(a.copyPlaylist).mockRejectedValue(new Error('name taken'))
    await run(a, 'X')
    expect(a.open).not.toHaveBeenCalled()
    expect(toastText()).toBe('Could not save the playlist: name taken')
  })
  it('the menu item starts the flow', () => {
    const items = playlistMenuItems(pl('b', 'Slams'), fakePl([]))
    const item = items[1]
    open(() => void (item && item !== '-' && item.run()))
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'Slams (copy)')
  })
})
