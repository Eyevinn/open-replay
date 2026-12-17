import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ sets: [] as { id: string; name: string }[], mounts: 0 }))
vi.mock('../state/store', () => ({ useData: () => ({ sets: h.sets }) }))
vi.mock('../screens/Groups', () => ({ Groups: ({ openNew }: { openNew?: boolean }) => <div>groups screen{openNew ? ' opening the wizard' : ''}</div> }))
vi.mock('../screens/GroupDetail', () => ({ GroupDetail: () => <div>group detail</div> }))
vi.mock('../screens/Streams', () => ({ Streams: () => <div>streams screen</div> }))
vi.mock('../screens/Outputs', () => ({ Outputs: () => <div>outputs screen</div> }))
vi.mock('../screens/Settings', () => ({ SettingsScreen: () => <div>settings screen</div> }))
vi.mock('../screens/Replay', () => ({
  Replay: ({ groupId, panel }: { groupId?: string; panel?: string }) => {
    useEffect(() => {
      h.mounts++
    }, [])
    return <div>replay page of {groupId}{panel ? ` panel ${panel}` : ''}</div>
  },
}))
vi.mock('../screens/DevReplayV3', () => ({ DevReplayV3: () => <div>dev page</div> }))

import { useEffect } from 'react'
import { act } from '@testing-library/react'
import { reloadHideMenu, setHideMenu } from '../replayPage/hideMenu'
import * as keepAlive from '../lib/keepAlive'
import { resetSignInState } from '../lib/signinState'
import { Shell, legacyTarget } from './Shell'

const replay = (id: string) => ({ id, name: id })

beforeEach(() => {
  h.sets = []
  h.mounts = 0
  window.location.hash = '#/groups'
  localStorage.clear()
  reloadHideMenu()
})
afterEach(cleanup)

describe('the side menu', () => {
  it('shows exactly Replays, Sources, Outputs and, at the bottom, Settings', () => {
    render(<Shell />)
    const links = within(screen.getByRole('navigation', { name: 'Main' })).getAllByRole('link')
    // The first link is the logo mark; the rest are the menu entries, in order.
    expect(links.slice(1).map((a) => a.getAttribute('aria-label'))).toEqual(['Replays', 'Sources', 'Outputs', 'Settings'])
    expect(screen.queryByRole('link', { name: 'Library' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Playlists' })).toBeNull()
  })
})

describe('the Sources page', () => {
  it.each(['sources', 'streams'])('opens on #/%s with Sources active in the rail', async (page) => {
    window.location.hash = `#/${page}`
    render(<Shell />)
    expect(await screen.findByText('streams screen')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Sources' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('link', { name: 'Replays' }).getAttribute('aria-current')).toBeNull()
    expect(screen.getByRole('link', { name: 'Sources' }).getAttribute('href')).toBe('#/sources')
  })
})

describe('the rail mark', () => {
  it('shows the logo image, not the text OR, and still links to Replays', () => {
    render(<Shell />)
    const mark = screen.getByRole('link', { name: 'Open Replay, replays' })
    expect(mark.getAttribute('title')).toBe('Open Replay')
    expect(mark.getAttribute('href')).toBe('#/groups')
    expect(mark.textContent).toBe('')
    const img = mark.querySelector('img')
    expect(img?.getAttribute('src')).toBe('/favicon.svg')
    expect(img?.getAttribute('alt')).toBe('')
  })
})

describe('the replay page', () => {
  it('keeps the side menu, so the other screens stay one click away', async () => {
    window.location.hash = '#/replay/g1'
    render(<Shell />)
    expect(await screen.findByText('replay page of g1')).toBeTruthy()
    const links = within(screen.getByRole('navigation', { name: 'Main' })).getAllByRole('link')
    expect(links.slice(1).map((a) => a.getAttribute('aria-label'))).toEqual(['Replays', 'Sources', 'Outputs', 'Settings'])
    // The replay belongs to Replays, so that entry is the current one.
    expect(screen.getByRole('link', { name: 'Replays' }).getAttribute('aria-current')).toBe('page')
  })
})

describe('the Hide menu switch (#72)', () => {
  const rail = () => screen.queryByRole('navigation', { name: 'Main' })
  it('removes the rail on the replay page and makes the shell one column', async () => {
    setHideMenu(true)
    window.location.hash = '#/replay/g1'
    const { container } = render(<Shell />)
    expect(await screen.findByText('replay page of g1')).toBeTruthy()
    expect(rail()).toBeNull()
    expect(container.querySelector('.shell')!.classList.contains('no-rail')).toBe(true)
  })
  it.each(['settings', 'sources', 'streams', 'groups', 'outputs'])('keeps the rail on #/%s with the flag on', async (page) => {
    setHideMenu(true)
    window.location.hash = `#/${page}`
    render(<Shell />)
    expect(await screen.findByText(`${page === 'sources' ? 'streams' : page} screen`)).toBeTruthy()
    expect(rail()).toBeTruthy()
  })
  it('keeps the rail on the replay page with the flag off', async () => {
    window.location.hash = '#/replay/g1'
    render(<Shell />)
    expect(await screen.findByText('replay page of g1')).toBeTruthy()
    expect(rail()).toBeTruthy()
  })
  it('shows and hides at once on a toggle, without mounting the replay screen again', async () => {
    window.location.hash = '#/replay/g1'
    const { container } = render(<Shell />)
    const text = await screen.findByText('replay page of g1')
    const main = container.querySelector('main.content')
    expect(h.mounts).toBe(1)
    act(() => setHideMenu(true))
    expect(rail()).toBeNull()
    act(() => setHideMenu(false))
    expect(rail()).toBeTruthy()
    expect(h.mounts).toBe(1)
    expect(container.querySelector('main.content')).toBe(main)
    expect(screen.getByText('replay page of g1')).toBe(text)
  })
})

describe('new replay', () => {
  it('#/groups/new opens the Replays page with the wizard, not a replay called new', async () => {
    window.location.hash = '#/groups/new'
    render(<Shell />)
    expect(await screen.findByText('groups screen opening the wizard')).toBeTruthy()
    expect(screen.queryByText('group detail')).toBeNull()
  })
})

describe('old links', () => {
  it.each(['library', 'playlists'])('#/%s lands on the replay page when there is exactly one replay', async (old) => {
    h.sets = [replay('g1')]
    window.location.hash = `#/${old}`
    render(<Shell />)
    await waitFor(() => expect(window.location.hash).toBe('#/replay/g1'))
    expect(await screen.findByText('replay page of g1')).toBeTruthy()
  })

  it.each(['library', 'playlists'])('#/%s lands on Replays when there are several', async (old) => {
    h.sets = [replay('g1'), replay('g2')]
    window.location.hash = `#/${old}`
    render(<Shell />)
    await waitFor(() => expect(window.location.hash).toBe('#/groups'))
    expect(await screen.findByText('groups screen')).toBeTruthy()
  })

  it('goes to Replays when there are none', () => {
    expect(legacyTarget([])).toBe('groups')
  })
})

describe('a popped-out panel (#47)', () => {
  it.each([['viewer', 'screens'], ['speed', 'speed'], ['clip', 'clip'], ['cameras', 'cameras'], ['library', 'library'], ['output', 'output']])('#/replay/g1/%s shows panel %s with no side menu', async (seg, panel) => {
    window.location.hash = `#/replay/g1/${seg}`
    render(<Shell />)
    expect(await screen.findByText(`replay page of g1 panel ${panel}`)).toBeTruthy()
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull()
  })

  it('an unknown panel shows the normal replay page, with the side menu', async () => {
    window.location.hash = '#/replay/g1/nope'
    render(<Shell />)
    expect(await screen.findByText('replay page of g1')).toBeTruthy()
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy()
  })
})

describe('after a whole-page sign-in', () => {
  beforeEach(() => {
    sessionStorage.clear()
    resetSignInState()
    window.location.hash = ''
  })
  afterEach(() => resetSignInState())

  it('goes back to the saved route instead of the replays list, once', async () => {
    sessionStorage.setItem('open-replay-signin-state', JSON.stringify({ route: '#/replay/g-1', nexts: {} }))
    render(<Shell />)
    expect(await screen.findByText('replay page of g-1')).toBeTruthy()
    expect(window.location.hash).toBe('#/replay/g-1')
    expect(sessionStorage.getItem('open-replay-signin-state')).toBeNull()
  })

  it('goes back to a popped-out panel', async () => {
    sessionStorage.setItem('open-replay-signin-state', JSON.stringify({ route: '#/replay/g-1/speed', nexts: {} }))
    render(<Shell />)
    expect(await screen.findByText('replay page of g-1 panel speed')).toBeTruthy()
  })

  it('falls back to the replays list with nothing saved', async () => {
    render(<Shell />)
    await waitFor(() => expect(window.location.hash).toBe('#/groups'))
  })

  it('starts the keep-alive and stops it on unmount', () => {
    const start = vi.spyOn(keepAlive, 'startKeepAlive')
    const unsub = vi.fn()
    start.mockReturnValue(unsub)
    const { unmount } = render(<Shell />)
    expect(start).toHaveBeenCalledTimes(1)
    unmount()
    expect(unsub).toHaveBeenCalledTimes(1)
    start.mockRestore()
  })
})
