// The Clips tab, part B (#9): the tag filter row, the More tags box, "+" New tag, the tag menus, and the + panel under a clip row (#51).
// Runs the real store, the real tag store and the real library client against a small in-memory fake of the API
// (`../lib/api`), so what is asserted on the wire is what the page would send.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Doc = Record<string, unknown> & { id: string; tags?: string[] }
const srv = vi.hoisted(() => ({
  clips: [] as Doc[],
  playlists: [] as Doc[],
  /** Tags made with "+" (no clip yet); the list also holds every tag on a clip. */
  made: [] as string[],
  calls: [] as { method: string; path: string; json?: unknown }[],
}))

vi.mock('../lib/api', () => {
  class ApiError extends Error {
    constructor(
      message: string,
      readonly status: number,
    ) {
      super(message)
    }
  }
  const tagList = () => {
    const names = new Set<string>([...srv.made, ...srv.clips.flatMap((c) => c.tags ?? [])])
    return [...names].sort().map((name) => ({ name, count: srv.clips.filter((c) => (c.tags ?? []).includes(name)).length }))
  }
  const api = async (path: string, init?: { method?: string; json?: unknown }) => {
    const method = init?.method ?? 'GET'
    const json = init?.json as Record<string, unknown> | undefined
    if (method !== 'GET') srv.calls.push({ method, path, json })
    const tag = /^\/groups\/g1\/tags\/(.+)$/.exec(path)
    if (path === '/groups/g1/tags') {
      if (method === 'GET') return tagList()
      const name = json!.name as string
      if (tagList().some((t) => t.name === name)) throw new ApiError('exists', 409)
      srv.made.push(name)
      return { name, count: 0 }
    }
    if (tag) {
      const from = decodeURIComponent(tag[1]!)
      if (method === 'PATCH') {
        const to = json!.name as string
        srv.made = srv.made.map((n) => (n === from ? to : n))
        for (const c of srv.clips) if (c.tags?.includes(from)) c.tags = [...new Set(c.tags.map((t) => (t === from ? to : t)))]
        return { name: to, count: 0 }
      }
      srv.made = srv.made.filter((n) => n !== from)
      for (const c of srv.clips) c.tags = (c.tags ?? []).filter((t) => t !== from)
      return null
    }
    if (path.startsWith('/clips?groupId=')) return srv.clips.map((c) => ({ id: c.id, tags: c.tags ?? [] }))
    if (path.startsWith('/clips?')) return srv.clips
    if (path.startsWith('/playlists?')) return srv.playlists
    if (path.startsWith('/marks?')) return []
    const clip = /^\/clips\/(.+)$/.exec(path)
    if (clip) {
      const id = decodeURIComponent(clip[1]!)
      if (method === 'DELETE') {
        srv.clips = srv.clips.filter((c) => c.id !== id)
        return null
      }
      Object.assign(srv.clips.find((c) => c.id === id)!, json)
      return srv.clips.find((c) => c.id === id)
    }
    if (path === '/playlists' && method === 'POST') {
      srv.playlists.push({ ...(json as Doc) })
      return json
    }
    const pl = /^\/playlists\/(.+)$/.exec(path)
    if (pl) {
      const id = decodeURIComponent(pl[1]!)
      if (method === 'PATCH') Object.assign(srv.playlists.find((p) => p.id === id)!, json)
      return srv.playlists.find((p) => p.id === id) ?? null
    }
    throw new Error(`unexpected ${method} ${path}`)
  }
  return { api, ApiError, API_URL: 'http://api.test' }
})
vi.mock('../lib/replayApi', () => ({ setPreview: vi.fn(), take: vi.fn(), playlistRun: vi.fn(async () => ({ running: false })) }))

import { OverlayHost } from './overlays'
import { getOverlayState, resetOverlays } from './overlays/overlayStore'
import { SidePanel } from './ClipsTab'
import type { CardRowHooks } from './CardRows'
import { createTagStore, type TagStore } from './chipMenus'
import { fitChips } from './fitChips'
import { filterClips, liveFilter, orderTags } from './clipsTabLogic'
import { fakeReplayClient } from './testView'
import { useCardClip } from './useCardClip'
import { useClipping } from './useClipping'
import { usePageKeys } from './pageKeys'

const T0 = 1_000_000_000_000_000_000n
const ns = (s: number) => (T0 + BigInt(s) * 1_000_000_000n).toString()
const clipDoc = (n: number, tags: string[] = []): Doc => ({ id: `clip:${n}`, groupId: 'g1', number: n, name: `Clip ${n}`, streamId: 'cam-1', inT: ns(n * 10), outT: ns(n * 10 + 5), utcMs: 0, tags, rev: 'r' })
const plDoc = (id: string, name: string, clips: string[] = [], groupId = 'g1'): Doc => ({ id, name, groupId, items: clips.map((clipId) => ({ clipId, speed: 1 })), autoPlay: false, endAction: 'freeze' })

const hooks = { onPlaylistLeave: vi.fn(), onPlaylistJoin: vi.fn() } satisfies CardRowHooks
let store: TagStore

/** Stands in for the viewer, which mounts before the side panel and leaves the open clip on Esc. */
const Leave = ({ on }: { on: () => void }) => (usePageKeys({ escape: on }), null)

function setup(leave?: () => void) {
  const { client } = fakeReplayClient()
  store = createTagStore('g1')
  const Host = () => {
    const clipping = useClipping('g1', client, () => 'cam-1')
    const card = useCardClip(clipping.clips, clipping.open?.id ?? null)
    return (
      <>
        {leave && <Leave on={leave} />}
        <SidePanel client={client} clipping={clipping} speed={1} setSpeed={vi.fn()} groupId="g1" cameraName={() => 'Camera 1'} card={card} tagStore={store} hooks={hooks} />
        <OverlayHost />
      </>
    )
  }
  localStorage.setItem('open-replay.replay.sideTab', 'clips')
  return render(<Host />)
}

const chips = () =>
  [...document.querySelectorAll<HTMLElement>('.pltabs .pt:not(.add):not(.more)')]
    .filter((b) => b.style.display !== 'none')
    .map((b) => `${b.querySelector('span')!.textContent} ${b.querySelector('b')!.textContent}`)
const chip = (name: string) => document.querySelector<HTMLElement>(`.pltabs .pt[data-tag="${name}"]`)!
const rowNames = () => [...document.querySelectorAll('.crow .n')].map((n) => n.textContent)
const moreChip = () => document.querySelector<HTMLElement>('.pltabs .pt.more')!
const calls = (method: string) => srv.calls.filter((c) => c.method === method)
const press = (key: string) => fireEvent.keyDown(document.body, { key })

beforeEach(() => {
  srv.clips = [clipDoc(1, ['Goal', 'Save']), clipDoc(2, ['Goal']), clipDoc(3)]
  srv.playlists = [plDoc('p1', 'Highlights'), plDoc('p2', 'Replays', ['clip:3']), plDoc('px', 'Other group', [], 'g2')]
  srv.made = ['Foul', 'Offside', 'Zed']
  srv.calls = []
  hooks.onPlaylistLeave.mockClear()
  hooks.onPlaylistJoin.mockClear()
  localStorage.clear()
  resetOverlays()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
  delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
})

describe('logic', () => {
  it('orders tags most used first, then A to Z, without touching the input', () => {
    const list = [{ name: 'Foul', count: 0 }, { name: 'Goal', count: 2 }, { name: 'Save', count: 1 }, { name: 'Offside', count: 1 }, { name: 'Dive', count: 0 }]
    expect(orderTags(list).map((t) => t.name)).toEqual(['Goal', 'Offside', 'Save', 'Dive', 'Foul'])
    expect(list[0]!.name).toBe('Foul')
  })
  it('filters clips by tag and drops a tag that is gone', () => {
    const cs = [{ tags: ['a'] }, { tags: [] }] as never[]
    expect(filterClips(cs, null)).toHaveLength(2)
    expect(filterClips(cs, 'a')).toHaveLength(1)
    expect(liveFilter('a', ['a', 'b'])).toBe('a')
    expect(liveFilter('x', ['a'])).toBeNull()
    expect(liveFilter(null, ['a'])).toBeNull()
  })
})

describe('filter row', () => {
  it('lists All plus every tag with counts, most used first then A to Z', async () => {
    setup()
    await screen.findAllByText('Clip 1')
    await vi.waitFor(() => expect(chips()).toEqual(['All 3', 'Goal 2', 'Save 1', 'Foul 0', 'Offside 0', 'Zed 0']))
    expect(document.querySelector('.pltabs .pt.add')!.getAttribute('title')).toBe('New tag')
    expect(document.querySelector('.pltabs .pt.on')!.textContent).toContain('All')
  })
  it('click a tag to filter, All to clear, and "No clips match." when nothing is left', async () => {
    setup()
    await screen.findAllByText('Clip 1')
    await vi.waitFor(() => expect(chip('Goal')).toBeTruthy())
    fireEvent.click(chip('Goal'))
    expect(rowNames()).toEqual(['Clip 2', 'Clip 1'])
    expect(chip('Goal').className).toContain('on')
    fireEvent.click(chip('Zed'))
    expect(rowNames()).toEqual([])
    expect(screen.getByText('No clips match.')).toBeTruthy()
    fireEvent.click(screen.getByText('All'))
    expect(rowNames()).toEqual(['Clip 3', 'Clip 2', 'Clip 1'])
    expect(screen.queryByText('No clips match.')).toBeNull()
  })
  it('a selected clip hidden by the tag filter still shows in the footer and can be cued (#153)', async () => {
    setup()
    await screen.findAllByText('Clip 1')
    await vi.waitFor(() => expect(chip('Goal')).toBeTruthy())
    fireEvent.click(chip('Goal')) // Clip 3 (the newest, selected) is not Goal
    expect(rowNames()).toEqual(['Clip 2', 'Clip 1'])
    expect(document.querySelector('.cfoot .csel')!.textContent).toBe('Selected Clip 3 00:05')
    const cue = document.querySelector<HTMLButtonElement>('#cueClip')!
    expect(cue.disabled).toBe(false)
    await act(async () => void fireEvent.click(cue))
    expect(getOverlayState().toast.text).toBe('Cued Clip 3. Space rolls it.')
  })
  it('says "No clips yet." with no clips, even with tags', async () => {
    srv.clips = []
    setup()
    await vi.waitFor(() => expect(chip('Zed')).toBeTruthy())
    expect(screen.getByText('No clips yet.')).toBeTruthy()
    fireEvent.click(chip('Zed'))
    expect(screen.queryByText('No clips match.')).toBeNull()
  })
  it('keeps the filter across a switch to the Playlist tab and back', async () => {
    setup()
    await screen.findAllByText('Clip 1')
    await vi.waitFor(() => expect(chip('Goal')).toBeTruthy())
    fireEvent.click(chip('Goal'))
    fireEvent.click(screen.getByText('Playlist'))
    fireEvent.click(screen.getByText('Clips'))
    expect(chip('Goal').className).toContain('on')
    expect(rowNames()).toEqual(['Clip 2', 'Clip 1'])
  })
})

describe('fit to two rows', () => {
  // Every child of the row is 10 px tall; the box holds `cap` of them. jsdom lays nothing out, so the sizes are stubbed.
  let cap = 100
  let resize: () => void = () => {}
  let observed: Element | null = null
  const stubSizes = () => {
    const visible = (el: HTMLElement) => [...el.children].filter((c) => (c as HTMLElement).style.display !== 'none').length
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('pltabs') ? visible(this) * 10 : 0 } })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('pltabs') ? cap * 10 : 0 } })
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resize = cb } observe(el: Element) { observed = el } disconnect() {} })
  }
  const many = () => {
    srv.made = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6']
    srv.clips = [clipDoc(1, ['T6']), clipDoc(2)]
  }
  beforeEach(() => {
    cap = 100
    stubSizes()
    many()
  })

  it('hides nothing while the chips fit, and shows no More chip', async () => {
    setup()
    await vi.waitFor(() => expect(chips()).toHaveLength(7))
    expect(moreChip().style.display).toBe('none')
  })
  it('hides chips from the end behind "+ More (n)", keeping All, and "+" stays', async () => {
    cap = 5
    setup()
    await vi.waitFor(() => expect(moreChip().textContent).toBe('+ More (4)'))
    expect(chips()).toEqual(['All 2', 'T6 1', 'T1 0'])
    expect(moreChip().style.display).toBe('')
    expect(document.querySelector('.pltabs .pt.add')).toBeTruthy()
  })
  it('never hides the active chip', async () => {
    cap = 5
    setup()
    await vi.waitFor(() => expect(chip('T3')).toBeTruthy())
    fireEvent.click(chip('T3'))
    expect(chips()).toContain('T3 0')
    expect(chips()).toContain('All 2')
    expect(moreChip().textContent).toBe('+ More (4)')
  })
  it('re-fits when the panel changes size, watching the tab body', async () => {
    cap = 5
    setup()
    await vi.waitFor(() => expect(moreChip().textContent).toBe('+ More (4)'))
    expect((observed as HTMLElement).id).toBe('sideBody')
    cap = 100
    act(() => resize())
    expect(chips()).toHaveLength(7)
    expect(moreChip().style.display).toBe('none')
    cap = 7
    act(() => resize())
    expect(moreChip().textContent).toBe('+ More (2)')
  })
  it('fitChips alone: no More chip means nothing to do', () => {
    const row = document.createElement('div')
    expect(fitChips(row)).toBe(0)
  })
  it('the More tags box lists every tag with its count, filters on a click and closes', async () => {
    cap = 5
    setup()
    await vi.waitFor(() => expect(moreChip().textContent).toBe('+ More (4)'))
    fireEvent.click(moreChip())
    const box = screen.getByRole('dialog')
    expect(within(box).getByText('Tags')).toBeTruthy()
    expect(within(box).getByText('Show only the clips with this tag.')).toBeTruthy()
    expect([...box.querySelectorAll('.rp-tag')].map((t) => t.textContent)).toEqual(['T6 1', 'T1 0', 'T2 0', 'T3 0', 'T4 0', 'T5 0'])
    fireEvent.click(within(box).getByText('T4 0'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(chip('T4').className).toContain('on')
    expect(rowNames()).toEqual([])
  })
  it('the More tags box closes with Close, Esc and a click outside', async () => {
    cap = 5
    setup()
    await vi.waitFor(() => expect(moreChip().textContent).toBe('+ More (4)'))
    fireEvent.click(moreChip())
    fireEvent.click(screen.getByText('Close'))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(moreChip())
    press('Escape')
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(moreChip())
    fireEvent.click(screen.getByRole('dialog').parentElement!)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('+ New tag', () => {
  const open = async () => {
    setup()
    await vi.waitFor(() => expect(chip('Zed')).toBeTruthy())
    fireEvent.click(document.querySelector('.pltabs .pt.add')!)
    return screen.getByRole('dialog')
  }
  it('opens the dialog with the exact texts', async () => {
    const d = await open()
    expect(within(d).getByText('New tag')).toBeTruthy()
    expect(within(d).getByText('It shows up here and on the Last clip card, ready to tap.')).toBeTruthy()
    expect((within(d).getByLabelText('New tag') as HTMLInputElement).value).toBe('')
    expect([...d.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel', 'Add'])
  })
  it('Add with an empty field does nothing and keeps focus in it', async () => {
    const d = await open()
    fireEvent.click(within(d).getByText('Add'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(document.activeElement).toBe(within(d).getByLabelText('New tag'))
    expect(calls('POST')).toHaveLength(0)
  })
  it('Enter adds the tag with count 0 and shows the toast', async () => {
    const d = await open()
    const input = within(d).getByLabelText('New tag')
    fireEvent.change(input, { target: { value: ' Dive ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await vi.waitFor(() => expect(chips()).toContain('Dive 0'))
    expect(calls('POST')).toEqual([{ method: 'POST', path: '/groups/g1/tags', json: { name: 'Dive' } }])
    expect(getOverlayState().toast.text).toBe('Tag "Dive" added')
    expect(store.tags().map((t) => t.name)).toContain('Dive') // the Last clip card reads the same list
  })
  it('Cancel adds nothing', async () => {
    const d = await open()
    fireEvent.click(within(d).getByText('Cancel'))
    expect(calls('POST')).toHaveLength(0)
  })
})

describe('tag menus', () => {
  const ready = async () => {
    setup()
    await screen.findAllByText('Clip 1')
    await vi.waitFor(() => expect(chip('Goal')).toBeTruthy())
  }
  it('right-click on a tag chip offers Rename tag and Delete tag; All has no menu', async () => {
    await ready()
    fireEvent.contextMenu(screen.getByText('All'))
    expect(getOverlayState().menu).toBeNull()
    fireEvent.contextMenu(chip('Zed'))
    expect(getOverlayState().menu!.items.map((i) => (i === '-' ? '-' : i.label))).toEqual(['Rename tag "Zed"', '-', 'Delete tag'])
  })
  it('rename: dialog, toast, and the filter follows the new name', async () => {
    await ready()
    fireEvent.click(chip('Goal'))
    fireEvent.contextMenu(chip('Goal'))
    fireEvent.click(screen.getByText('Rename tag "Goal"'))
    const d = screen.getByRole('dialog')
    expect(within(d).getByText('Rename the tag')).toBeTruthy()
    const input = within(d).getByLabelText('Rename the tag') as HTMLInputElement
    expect(input.value).toBe('Goal')
    expect([...d.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel', 'Save'])
    fireEvent.change(input, { target: { value: 'Goals' } })
    fireEvent.click(within(d).getByText('Save'))
    expect(getOverlayState().toast.text).toBe('Tag renamed to Goals')
    await vi.waitFor(() => expect(calls('PATCH')).toEqual([{ method: 'PATCH', path: '/groups/g1/tags/Goal', json: { name: 'Goals' } }]))
    await vi.waitFor(() => expect(chips()).toContain('Goals 2'))
    expect(chip('Goals').className).toContain('on')
    await vi.waitFor(() => expect(rowNames()).toEqual(['Clip 2', 'Clip 1'])) // the clips were read again with the new tag
    expect(document.querySelector('.pltabs .pt.on')!.textContent).toContain('Goals')
  })
  it('renaming a tag that is not active leaves the filter alone', async () => {
    await ready()
    fireEvent.click(chip('Save'))
    fireEvent.contextMenu(chip('Goal'))
    fireEvent.click(screen.getByText('Rename tag "Goal"'))
    fireEvent.change(screen.getByDisplayValue('Goal'), { target: { value: 'Goals' } })
    fireEvent.click(screen.getByText('Save', { selector: 'button.ok' }))
    expect(chip('Save').className).toContain('on')
  })
  it.each([
    ['Goal', 'It comes off 2 clips. The clips stay.'],
    ['Save', 'It comes off 1 clip. The clips stay.'],
    ['Zed', 'No clip has it.'],
  ])('delete %s: dialog text, toast, tag leaves the row', async (tag, text) => {
    await ready()
    fireEvent.contextMenu(chip(tag))
    fireEvent.click(screen.getByText('Delete tag'))
    const d = screen.getByRole('dialog')
    expect(within(d).getByText(`Delete the tag "${tag}"?`)).toBeTruthy()
    expect(within(d).getByText(text)).toBeTruthy()
    expect(within(d).getByText('Delete').className).toContain('danger')
    fireEvent.click(within(d).getByText('Delete'))
    expect(getOverlayState().toast.text).toBe(`Tag "${tag}" deleted`)
    await vi.waitFor(() => expect(calls('DELETE')).toEqual([{ method: 'DELETE', path: `/groups/g1/tags/${tag}`, json: undefined }]))
    await vi.waitFor(() => expect(chip(tag)).toBeNull())
  })
  it('deleting the active tag falls back to All with every clip listed', async () => {
    await ready()
    fireEvent.click(chip('Goal'))
    expect(rowNames()).toHaveLength(2)
    fireEvent.contextMenu(chip('Goal'))
    fireEvent.click(screen.getByText('Delete tag'))
    fireEvent.click(screen.getByText('Delete', { selector: 'button.ok' }))
    await vi.waitFor(() => expect(rowNames()).toEqual(['Clip 3', 'Clip 2', 'Clip 1']))
    expect(document.querySelector('.pltabs .pt.on')!.textContent).toContain('All')
  })
})

describe('the + panel', () => {
  const rowOf = (name: string) => screen.getAllByText(name)[0]!.closest('.crow') as HTMLElement
  const addBtn = (name: string) => rowOf(name).querySelector<HTMLElement>('[data-a="add"]')!
  const panels = () => [...document.querySelectorAll<HTMLElement>('.cmore')]
  const panelOf = (id: string) => document.querySelector<HTMLElement>(`.cmore[data-for="${id}"]`)
  // jsdom runs no animations: the end of one is sent by hand. React listens under the prefixed name when jsdom's style lacks `animation`.
  const ended = (el: HTMLElement) => {
    fireEvent.animationEnd(el)
    fireEvent(el, new Event('webkitAnimationEnd', { bubbles: true }))
  }
  const ready = async (leave?: () => void) => {
    setup(leave)
    await screen.findAllByText('Clip 1')
    await vi.waitFor(() => expect(chip('Goal')).toBeTruthy())
  }
  const open = async (name = 'Clip 1') => {
    await ready()
    fireEvent.click(addBtn(name))
    return document.querySelector<HTMLElement>('.cmore')!
  }
  const pv = (box: HTMLElement, label: string) => [...box.querySelectorAll('.pv')].find((r) => r.querySelector('.pvl')!.textContent === label) as HTMLElement
  const texts = (el: HTMLElement) => [...el.querySelectorAll('.pchip')].map((c) => c.textContent)
  const reduceMotion = (on: boolean) =>
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: on && q.includes('prefers-reduced-motion'), media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  afterEach(() => vi.unstubAllGlobals())

  describe('opening', () => {
    it('opens the Playlist and Tags rows right under the row, with no dialog', async () => {
      const box = await open()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(rowOf('Clip 1').nextElementSibling).toBe(box)
      expect(box.dataset.for).toBe('clip:1')
      expect(box.querySelector('.cmore-in > .cmore-pad')).toBeTruthy()
      expect([...box.querySelectorAll('.pv .pvl')].map((l) => l.textContent)).toEqual(['Playlist', 'Tags'])
      expect(rowOf('Clip 1').className).toContain('open')
    })
    it('the + turns into ×: on, tooltip Close (Esc), aria-expanded; back to + when closed', async () => {
      const box = await open()
      const b = addBtn('Clip 1')
      expect(b.className).toContain('on')
      expect(b.getAttribute('title')).toBe('Close (Esc)')
      expect(b.getAttribute('aria-expanded')).toBe('true')
      fireEvent.click(b)
      ended(box)
      expect(b.className).not.toContain('on')
      expect(b.getAttribute('title')).toBe('Add to a playlist, set tags')
      expect(b.getAttribute('aria-expanded')).toBe('false')
    })
    it('clicking + does not select the row', async () => {
      await ready()
      const sel = () => document.querySelector('.crow.sel')?.getAttribute('data-clip') ?? null
      const before = sel()
      fireEvent.click(addBtn('Clip 2'))
      expect(panels()).toHaveLength(1)
      expect(sel()).toBe(before)
      expect(before).not.toBe('clip:2')
    })
    it('scrolls the panel into view, nearest', async () => {
      const scroll = vi.fn()
      Element.prototype.scrollIntoView = scroll
      try {
        const box = await open()
        expect(scroll).toHaveBeenCalled()
        expect(scroll.mock.contexts.at(-1)).toBe(box)
        expect(scroll).toHaveBeenLastCalledWith({ block: 'nearest' })
      } finally {
        // @ts-expect-error jsdom has none
        delete Element.prototype.scrollIntoView
      }
    })
    it('a selected row and its panel are both selected', async () => {
      await ready()
      fireEvent.click(rowOf('Clip 1'))
      fireEvent.click(addBtn('Clip 1'))
      expect(rowOf('Clip 1').className).toMatch(/sel/)
      expect(rowOf('Clip 1').className).toMatch(/open/)
      expect(rowOf('Clip 1').nextElementSibling).toBe(panelOf('clip:1')) // `.crow.open.sel+.cmore` colours it
    })
  })

  describe('content', () => {
    it('Playlist row first then Tags; every known tag, this clip\'s on', async () => {
      const box = await open()
      expect(texts(pv(box, 'Playlist'))).toEqual(['Highlights', 'Replays', '+ Playlist']) // the other group's list is not here
      expect(texts(pv(box, 'Tags'))).toEqual(['Goal', 'Save', 'Foul', 'Offside', 'Zed', '+ Tag'])
      expect([...pv(box, 'Tags').querySelectorAll('.pchip.on')].map((c) => c.textContent)).toEqual(['Goal', 'Save'])
    })
    it('a tag the server list lacks but the clip has is still shown', async () => {
      srv.clips[0]!.tags = ['Goal', 'Save']
      const box = await open('Clip 3')
      expect(texts(pv(box, 'Tags'))).not.toContain('Dive')
      fireEvent.click(within(pv(box, 'Tags')).getByText('Zed'))
      await vi.waitFor(() => expect(calls('PATCH')).toEqual([{ method: 'PATCH', path: '/clips/clip%3A3', json: { tags: ['Zed'] } }]))
    })
    it('a playlist tap applies at once: the clip goes in with no speed of its own, the panel stays open, and #10 hears of it', async () => {
      const box = await open()
      fireEvent.click(within(pv(box, 'Playlist')).getByText('Highlights'))
      await vi.waitFor(() => expect(calls('PATCH')).toEqual([{ method: 'PATCH', path: '/playlists/p1', json: { items: [{ clipId: 'clip:1', enabled: true, audio: true }] } }]))
      await vi.waitFor(() => expect(within(pv(box, 'Playlist')).getByText('✓ Highlights')).toBeTruthy())
      expect(hooks.onPlaylistJoin).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }))
      expect(panelOf('clip:1')).toBe(box)
    })
    it('a second tap takes the clip out and tells #10 to stop that playlist', async () => {
      srv.playlists[0]!.items = [{ clipId: 'clip:1', speed: 1 }]
      const box = await open()
      fireEvent.click(within(pv(box, 'Playlist')).getByText('✓ Highlights'))
      await vi.waitFor(() => expect(calls('PATCH')).toEqual([{ method: 'PATCH', path: '/playlists/p1', json: { items: [] } }]))
      await vi.waitFor(() => expect(hooks.onPlaylistLeave).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' })))
      expect(hooks.onPlaylistJoin).not.toHaveBeenCalled()
    })
    it('a tag tap puts the tag on or off at once', async () => {
      const box = await open()
      fireEvent.click(within(pv(box, 'Tags')).getByText('Foul'))
      await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
      expect(calls('PATCH')[0]).toEqual({ method: 'PATCH', path: '/clips/clip%3A1', json: { tags: ['Goal', 'Save', 'Foul'] } })
      await vi.waitFor(() => expect(within(pv(box, 'Tags')).getByText('Foul').className).toContain('on'))
      fireEvent.click(within(pv(box, 'Tags')).getByText('Goal'))
      await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(2))
      expect(calls('PATCH')[1]!.json).toEqual({ tags: ['Save', 'Foul'] })
      await vi.waitFor(() => expect(chips()).toContain('Foul 1')) // the counts follow
    })
    it('"+ Playlist" makes a new playlist in this group with Auto-play on and puts the clip in it', async () => {
      const box = await open()
      fireEvent.click(within(box).getByText('+ Playlist'))
      const input = within(box).getByPlaceholderText('New playlist name')
      expect(document.activeElement).toBe(input)
      fireEvent.change(input, { target: { value: 'Best of' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
      const [post] = calls('POST')
      expect(post!.path).toBe('/playlists')
      expect(post!.json).toMatchObject({ name: 'Best of', groupId: 'g1', autoPlay: true, items: [] })
      const created = (post!.json as { id: string }).id
      expect(calls('PATCH')[0]).toEqual({ method: 'PATCH', path: `/playlists/${encodeURIComponent(created)}`, json: { items: [{ clipId: 'clip:1', enabled: true, audio: true }] } })
      expect(getOverlayState().toast.text).toBe('Clip 1 → Best of')
    })
    it('"+ Playlist" matches an existing name without regard to case: no new playlist', async () => {
      const box = await open()
      fireEvent.click(within(box).getByText('+ Playlist'))
      const input = within(box).getByPlaceholderText('New playlist name')
      fireEvent.change(input, { target: { value: 'rEpLaYs' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
      expect(calls('POST')).toHaveLength(0)
      expect(calls('PATCH')[0]).toEqual({ method: 'PATCH', path: '/playlists/p2', json: { items: [{ clipId: 'clip:3', speed: 1, audio: true }, { clipId: 'clip:1', enabled: true, audio: true }] } })
    })
    it('"+ Playlist" does not match a playlist of another group', async () => {
      const box = await open()
      fireEvent.click(within(box).getByText('+ Playlist'))
      const input = within(box).getByPlaceholderText('New playlist name')
      fireEvent.change(input, { target: { value: 'other group' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await vi.waitFor(() => expect(calls('POST')).toHaveLength(1))
      expect(calls('POST')[0]!.json).toMatchObject({ name: 'other group', groupId: 'g1' })
    })
    it('"+ Tag" makes the tag and puts it on the clip', async () => {
      const box = await open()
      fireEvent.click(within(box).getByText('+ Tag'))
      const input = within(box).getByPlaceholderText('New or existing tag')
      fireEvent.change(input, { target: { value: 'Dive' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1))
      expect(calls('POST')).toEqual([{ method: 'POST', path: '/groups/g1/tags', json: { name: 'Dive' } }])
      expect(calls('PATCH')[0]!.json).toEqual({ tags: ['Goal', 'Save', 'Dive'] })
    })
    it('right-click on a tag chip in the panel offers the tag menu', async () => {
      const box = await open()
      fireEvent.contextMenu(within(pv(box, 'Tags')).getByText('Zed'))
      expect(getOverlayState().menu!.items.map((i) => (i === '-' ? '-' : i.label))).toEqual(['Rename tag "Zed"', '-', 'Delete tag'])
    })
  })

  describe('closing', () => {
    it('the same button again slides the panel shut: it stays drawn, closing, until the animation ends, and the row stays joined', async () => {
      const box = await open()
      fireEvent.click(addBtn('Clip 1'))
      expect(panelOf('clip:1')).toBe(box)
      expect(box.className).toContain('closing')
      expect(rowOf('Clip 1').className).toContain('open')
      expect(addBtn('Clip 1').getAttribute('aria-expanded')).toBe('false')
      ended(box)
      expect(panels()).toHaveLength(0)
      expect(rowOf('Clip 1').className).not.toContain('open')
    })
    it('an animation ending inside the panel does not remove a closing panel early', async () => {
      const box = await open()
      fireEvent.click(addBtn('Clip 1'))
      ended(box.querySelector('.pv')!)
      expect(panels()).toHaveLength(1)
    })
    it('the opening animation ending does not close it', async () => {
      const box = await open()
      ended(box)
      expect(panels()).toHaveLength(1)
    })
    it('Esc slides it shut', async () => {
      const box = await open()
      press('Escape')
      expect(box.className).toContain('closing')
      ended(box)
      expect(panels()).toHaveLength(0)
    })
    it('Esc does not leave the open clip', async () => {
      const leave = vi.fn()
      await ready(leave)
      fireEvent.click(addBtn('Clip 1'))
      press('Escape')
      expect(leave).not.toHaveBeenCalled()
      expect(panels()[0]!.className).toContain('closing')
    })
    it('with no panel open, Esc is left to the viewer', async () => {
      const leave = vi.fn()
      await ready(leave)
      press('Escape')
      expect(leave).toHaveBeenCalledTimes(1)
    })
    it('Esc with a menu on top closes the menu first, not the panel, and does not leave the clip', async () => {
      const leave = vi.fn()
      await ready(leave)
      fireEvent.click(addBtn('Clip 1'))
      fireEvent.contextMenu(within(panelOf('clip:1')!).getByText('Zed'))
      expect(getOverlayState().menu).toBeTruthy()
      press('Escape')
      expect(getOverlayState().menu).toBeNull()
      expect(panels()[0]!.className).not.toContain('closing')
      expect(addBtn('Clip 1').getAttribute('aria-expanded')).toBe('true')
      expect(leave).not.toHaveBeenCalled()
      press('Escape')
      expect(panels()[0]!.className).toContain('closing')
    })
    it('Esc with a box on top closes the box first, not the panel', async () => {
      await ready()
      fireEvent.click(addBtn('Clip 1'))
      fireEvent.click(document.querySelector('.pltabs .pt.add')!) // the New tag box
      expect(screen.getByRole('dialog')).toBeTruthy()
      press('Escape')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(addBtn('Clip 1').getAttribute('aria-expanded')).toBe('true')
    })
    it('Esc in the add field closes only the field, the next Esc closes the panel', async () => {
      const leave = vi.fn()
      await ready(leave)
      fireEvent.click(addBtn('Clip 1'))
      const box = panelOf('clip:1')!
      fireEvent.click(within(box).getByText('+ Tag'))
      const input = within(box).getByPlaceholderText('New or existing tag')
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(box.className).not.toContain('closing')
      expect(within(box).queryByPlaceholderText('New or existing tag')).toBeNull()
      expect(within(box).getByText('+ Tag')).toBeTruthy()
      expect(leave).not.toHaveBeenCalled()
      press('Escape')
      expect(box.className).toContain('closing')
    })
    it('Esc in the "+ Playlist" field closes only the field', async () => {
      const box = await open()
      fireEvent.click(within(box).getByText('+ Playlist'))
      const input = within(box).getByPlaceholderText('New playlist name')
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(box.className).not.toContain('closing')
      expect(within(box).queryByPlaceholderText('New playlist name')).toBeNull()
    })
    it('a click inside the panel keeps it open and does not select the row', async () => {
      await ready()
      const sel = () => document.querySelector('.crow.sel')?.getAttribute('data-clip') ?? null
      const before = sel()
      fireEvent.click(addBtn('Clip 2'))
      const box = panelOf('clip:2')!
      fireEvent.click(box.querySelector('.pvl')!)
      fireEvent.click(box)
      fireEvent.doubleClick(box)
      expect(panels()).toHaveLength(1)
      expect(box.className).not.toContain('closing')
      expect(sel()).toBe(before)
      expect(before).not.toBe('clip:2')
    })
    it('a click elsewhere does not close it', async () => {
      const box = await open()
      fireEvent.click(document.body)
      fireEvent.click(rowOf('Clip 2'))
      expect(box.className).not.toContain('closing')
      expect(panels()).toHaveLength(1)
    })
  })

  describe('one at a time', () => {
    it('+ on another row slides the first shut and opens the new one; only the new icon is on', async () => {
      await ready()
      fireEvent.click(addBtn('Clip 1'))
      fireEvent.click(addBtn('Clip 3'))
      expect(panelOf('clip:1')!.className).toContain('closing')
      expect(panelOf('clip:3')!.className).not.toContain('closing')
      expect(addBtn('Clip 1').className).not.toContain('on')
      expect(addBtn('Clip 3').className).toContain('on')
      expect(addBtn('Clip 1').getAttribute('aria-expanded')).toBe('false')
      ended(panelOf('clip:1')!)
      expect(panels().map((p) => p.dataset.for)).toEqual(['clip:3'])
    })
    it('never two open, however fast: a third + drops the one still shutting', async () => {
      await ready()
      fireEvent.click(addBtn('Clip 1'))
      fireEvent.click(addBtn('Clip 2'))
      fireEvent.click(addBtn('Clip 3'))
      expect(panels().map((p) => p.dataset.for).sort()).toEqual(['clip:2', 'clip:3'])
      expect(panels().filter((p) => !p.className.includes('closing')).map((p) => p.dataset.for)).toEqual(['clip:3'])
    })
    it('+ while the panel slides shut reopens it, with one copy only', async () => {
      const box = await open()
      fireEvent.click(addBtn('Clip 1'))
      expect(box.className).toContain('closing')
      fireEvent.click(addBtn('Clip 1'))
      expect(panels()).toHaveLength(1)
      expect(panels()[0]!.className).not.toContain('closing')
      expect(addBtn('Clip 1').getAttribute('aria-expanded')).toBe('true')
      ended(panels()[0]!) // a stale end of the old animation does not remove it
      expect(panels()).toHaveLength(1)
    })
    it('+ on the row whose panel is shutting, while another is open, leaves one open and one shutting at most', async () => {
      await ready()
      fireEvent.click(addBtn('Clip 1'))
      fireEvent.click(addBtn('Clip 2')) // clip 1 shutting
      fireEvent.click(addBtn('Clip 1')) // clip 1 reopens, clip 2 shuts
      expect(panels().filter((p) => !p.className.includes('closing')).map((p) => p.dataset.for)).toEqual(['clip:1'])
      expect(panels()).toHaveLength(2)
    })
  })

  describe('a clip that goes', () => {
    it('deleted while its panel is open: the panel goes with the row', async () => {
      await ready()
      fireEvent.click(addBtn('Clip 2'))
      fireEvent.click(rowOf('Clip 2').querySelector('[data-a="del"]')!)
      fireEvent.click(rowOf('Clip 2').querySelector('[data-a="del"]')!)
      await vi.waitFor(() => expect(rowNames()).toEqual(['Clip 3', 'Clip 1']))
      expect(panels()).toHaveLength(0)
    })
  })

  describe('reduced motion', () => {
    it('closes at once with the same button', async () => {
      reduceMotion(true)
      await open()
      fireEvent.click(addBtn('Clip 1'))
      expect(panels()).toHaveLength(0)
      expect(rowOf('Clip 1').className).not.toContain('open')
    })
    it('closes at once with Esc', async () => {
      reduceMotion(true)
      await open()
      press('Escape')
      expect(panels()).toHaveLength(0)
    })
    it('+ on another row swaps at once', async () => {
      reduceMotion(true)
      await ready()
      fireEvent.click(addBtn('Clip 1'))
      fireEvent.click(addBtn('Clip 3'))
      expect(panels().map((p) => p.dataset.for)).toEqual(['clip:3'])
    })
    it('without the setting a close waits for the animation', async () => {
      reduceMotion(false)
      await open()
      fireEvent.click(addBtn('Clip 1'))
      expect(panels()).toHaveLength(1)
    })
  })

  describe('Open all (#52)', () => {
    const fold = () => document.querySelector<HTMLElement>('.tagbar > .fold')
    const names = ['Clip 3', 'Clip 2', 'Clip 1']
    const shown = () => panels().map((p) => p.dataset.for)
    it('sits beside the tag row, outside .pltabs, and is not a chip', async () => {
      await ready()
      const f = fold()!
      expect(f.parentElement!.className).toBe('tagbar')
      expect(f.previousElementSibling!.className).toBe('pltabs')
      expect(document.querySelector('.pltabs')!.contains(f)).toBe(false)
      expect(f.querySelector('svg')).toBeTruthy()
      expect(f.textContent).toBe('')
      expect(f.getAttribute('aria-label')).toBe('Open all')
      expect(f.getAttribute('aria-pressed')).toBe('false')
      expect(f.title).toBe("Open all: every clip's playlists and tags")
      expect(f.className).not.toContain('on')
    })
    it('is hidden with no rows', async () => {
      setup()
      await screen.findAllByText('Clip 1')
      expect(fold()).toBeTruthy()
      cleanup()
      srv.clips = []
      setup()
      await screen.findByText('No clips yet.')
      expect(fold()).toBeNull()
    })
    it('opens every row panel, flips and turns teal, aria and tooltip change', async () => {
      await ready()
      fireEvent.click(fold()!)
      expect(shown().sort()).toEqual(['clip:1', 'clip:2', 'clip:3'])
      for (const n of names) expect(rowOf(n).className).toContain('open')
      const f = fold()!
      expect(f.className).toContain('on')
      expect(f.getAttribute('aria-label')).toBe('Close all')
      expect(f.getAttribute('aria-pressed')).toBe('true')
      expect(f.title).toBe('Close all (Esc)')
    })
    it('opens only the rows as filtered', async () => {
      await ready()
      fireEvent.click(chip('Goal'))
      fireEvent.click(fold()!)
      expect(panels()).toHaveLength(rowNames().length)
      expect(rowNames().length).toBeLessThan(3)
    })
    it('the chevron again slides every panel shut', async () => {
      await ready()
      fireEvent.click(fold()!)
      fireEvent.click(fold()!)
      expect(panels().every((p) => p.className.includes('closing'))).toBe(true)
      expect(panels()).toHaveLength(3)
      const f = fold()!
      expect(f.getAttribute('aria-label')).toBe('Open all')
      expect(f.getAttribute('aria-pressed')).toBe('false')
      expect(f.title).toBe("Open all: every clip's playlists and tags")
      panels().forEach(ended)
      expect(panels()).toHaveLength(0)
    })
    it('Esc slides every panel shut and does not leave the open clip', async () => {
      const leave = vi.fn()
      setup(leave)
      await screen.findAllByText('Clip 1')
      fireEvent.click(fold()!)
      press('Escape')
      expect(panels().every((p) => p.className.includes('closing'))).toBe(true)
      expect(fold()!.getAttribute('aria-pressed')).toBe('false')
      panels().forEach(ended)
      expect(panels()).toHaveLength(0)
      expect(leave).not.toHaveBeenCalled()
    })
    it('with all open a row + closes only that row, and opens it again', async () => {
      await ready()
      fireEvent.click(fold()!)
      fireEvent.click(addBtn('Clip 2'))
      expect(panelOf('clip:2')!.className).toContain('closing')
      expect(panelOf('clip:1')!.className).not.toContain('closing')
      expect(panelOf('clip:3')!.className).not.toContain('closing')
      expect(fold()!.getAttribute('aria-pressed')).toBe('true')
      ended(panelOf('clip:2')!)
      expect(shown().sort()).toEqual(['clip:1', 'clip:3'])
      fireEvent.click(addBtn('Clip 2'))
      expect(shown().sort()).toEqual(['clip:1', 'clip:2', 'clip:3'])
      expect(panelOf('clip:2')!.className).not.toContain('closing')
    })
    it('a row + opened again while still shutting stays open', async () => {
      await ready()
      fireEvent.click(fold()!)
      fireEvent.click(addBtn('Clip 2'))
      fireEvent.click(addBtn('Clip 2'))
      expect(panelOf('clip:2')!.className).not.toContain('closing')
      expect(addBtn('Clip 2').getAttribute('aria-expanded')).toBe('true')
    })
    it('after closing every row by hand the chevron offers Open all again, and the + is one at a time again', async () => {
      await ready()
      fireEvent.click(fold()!)
      for (const n of names) fireEvent.click(addBtn(n))
      expect(fold()!.getAttribute('aria-label')).toBe('Open all')
      expect(fold()!.getAttribute('aria-pressed')).toBe('false')
      panels().forEach(ended)
      fireEvent.click(addBtn('Clip 1'))
      fireEvent.click(addBtn('Clip 3'))
      expect(panels().filter((p) => !p.className.includes('closing')).map((p) => p.dataset.for)).toEqual(['clip:3'])
      expect(fold()!.getAttribute('aria-pressed')).toBe('false')
      fireEvent.click(fold()!)
      expect(shown().sort()).toEqual(['clip:1', 'clip:2', 'clip:3'])
    })
    it('without Open all the + keeps one at a time', async () => {
      await ready()
      fireEvent.click(addBtn('Clip 1'))
      fireEvent.click(addBtn('Clip 3'))
      expect(panels().filter((p) => !p.className.includes('closing')).map((p) => p.dataset.for)).toEqual(['clip:3'])
      expect(fold()!.getAttribute('aria-pressed')).toBe('false')
    })
    it('Open all with one panel already open opens the rest', async () => {
      await ready()
      fireEvent.click(addBtn('Clip 1'))
      fireEvent.click(fold()!)
      expect(shown().sort()).toEqual(['clip:1', 'clip:2', 'clip:3'])
    })
    it('with reduced motion Close all closes at once', async () => {
      reduceMotion(true)
      await ready()
      fireEvent.click(fold()!)
      fireEvent.click(fold()!)
      expect(panels()).toHaveLength(0)
    })
    it('the stylesheet carries the tagbar and fold rules', () => {
      const css = readFileSync(resolve(__dirname, 'clipsTab.css'), 'utf8')
      expect(css).toMatch(/\.tagbar\{display:flex;align-items:flex-start;gap:6px/)
      expect(css).toMatch(/\.tagbar>\.pltabs\{flex:1 1 auto;min-width:0;margin:0\}/)
      expect(css).toMatch(/\.tagbar>\.fold\{[^}]*min-height:24px[^}]*border:1px solid var\(--line2\)[^}]*background:none/)
      expect(css).toMatch(/\.fold\.on \.ic\{transform:rotate\(180deg\)\}/)
    })
  })

  // Layout and pixel values are not checked here (studio/CLAUDE.md): the stylesheet carries them; this pins the rules the markup relies on.
  describe('the stylesheet', () => {
    const css = readFileSync(resolve(__dirname, 'clipsTab.css'), 'utf8')
    it('has the slide times, the joined look and the reduced-motion rule', () => {
      expect(css).toMatch(/\.cmore\{[^}]*margin:-4px 0 2px[^}]*animation:cmore-open \.2s ease-out/)
      expect(css).toMatch(/\.cmore\.closing\{[^}]*grid-template-rows:0fr[^}]*animation:cmore-shut \.16s ease-in/)
      expect(css).toMatch(/\.cmore-pad\{[^}]*row-gap:5px;padding:2px 8px 7px 8px/)
      expect(css).toMatch(/\.pvl\{flex:0 0 52px;font-size:11px/)
      expect(css).toMatch(/\.cmore \.pchip\{font-size:12px;padding:2px 10px/)
      expect(css).toMatch(/\.more\.on \.ic\{transform:rotate\(45deg\)\}/)
      expect(css).toMatch(/prefers-reduced-motion:reduce\)\{[^}]*animation:none/)
    })
  })
})
