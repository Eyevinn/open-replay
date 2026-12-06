import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ sets: [] as { id: string; name: string }[] }))
vi.mock('../state/store', () => ({ useData: () => ({ sets: h.sets }) }))
vi.mock('../screens/Groups', () => ({ Groups: ({ openNew }: { openNew?: boolean }) => <div>groups screen{openNew ? ' opening the wizard' : ''}</div> }))
vi.mock('../screens/GroupDetail', () => ({ GroupDetail: () => <div>group detail</div> }))
vi.mock('../screens/Streams', () => ({ Streams: () => <div>streams screen</div> }))
vi.mock('../screens/Outputs', () => ({ Outputs: () => <div>outputs screen</div> }))
vi.mock('../screens/Settings', () => ({ SettingsScreen: () => <div>settings screen</div> }))
vi.mock('../screens/Replay', () => ({ Replay: ({ groupId, panel }: { groupId?: string; panel?: string }) => <div>replay page of {groupId}{panel ? ` panel ${panel}` : ''}</div> }))
vi.mock('../screens/DevReplayV3', () => ({ DevReplayV3: () => <div>dev page</div> }))

import { Shell, legacyTarget } from './Shell'

const replay = (id: string) => ({ id, name: id })

beforeEach(() => {
  h.sets = []
  window.location.hash = '#/groups'
})
afterEach(cleanup)

describe('the side menu', () => {
  it('shows exactly Replays, Streams, Outputs and, at the bottom, Settings', () => {
    render(<Shell />)
    const links = within(screen.getByRole('navigation', { name: 'Main' })).getAllByRole('link')
    // The first link is the logo mark; the rest are the menu entries, in order.
    expect(links.slice(1).map((a) => a.getAttribute('aria-label'))).toEqual(['Replays', 'Streams', 'Outputs', 'Settings'])
    expect(screen.queryByRole('link', { name: 'Library' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Playlists' })).toBeNull()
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
    expect(links.slice(1).map((a) => a.getAttribute('aria-label'))).toEqual(['Replays', 'Streams', 'Outputs', 'Settings'])
    // The replay belongs to Replays, so that entry is the current one.
    expect(screen.getByRole('link', { name: 'Replays' }).getAttribute('aria-current')).toBe('page')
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
