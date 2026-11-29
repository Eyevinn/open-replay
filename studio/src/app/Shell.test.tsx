import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ groups: [] as { id: string; name: string; lastOpenedAt: number | null }[] }))
vi.mock('../state/store', () => ({ useData: () => ({ groups: h.groups }) }))
vi.mock('../screens/Groups', () => ({ Groups: () => <div>groups screen</div> }))
vi.mock('../screens/GroupDetail', () => ({ GroupDetail: () => <div>group detail</div> }))
vi.mock('../screens/Streams', () => ({ Streams: () => <div>streams screen</div> }))
vi.mock('../screens/Outputs', () => ({ Outputs: () => <div>outputs screen</div> }))
vi.mock('../screens/Settings', () => ({ SettingsScreen: () => <div>settings screen</div> }))
vi.mock('../screens/Replay', () => ({ Replay: ({ groupId }: { groupId?: string }) => <div>replay page of {groupId}</div> }))
vi.mock('../screens/DevReplayV3', () => ({ DevReplayV3: () => <div>dev page</div> }))

import { Shell, legacyTarget } from './Shell'

const group = (id: string, lastOpenedAt: number | null) => ({ id, name: id, lastOpenedAt })

beforeEach(() => {
  h.groups = []
  window.location.hash = '#/groups'
})
afterEach(cleanup)

describe('the side menu', () => {
  it('shows exactly Groups, Streams, Outputs and, at the bottom, Settings', () => {
    render(<Shell />)
    const links = within(screen.getByRole('navigation', { name: 'Main' })).getAllByRole('link')
    // The first link is the logo mark; the rest are the menu entries, in order.
    expect(links.slice(1).map((a) => a.getAttribute('aria-label'))).toEqual(['Groups', 'Streams', 'Outputs', 'Settings'])
    expect(screen.queryByRole('link', { name: 'Library' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Playlists' })).toBeNull()
  })
})

describe('old links', () => {
  it.each(['library', 'playlists'])('#/%s lands on the replay page of the group opened last', async (old) => {
    h.groups = [group('g1', 100), group('g2', 300), group('g3', 200), group('g4', null)]
    window.location.hash = `#/${old}`
    render(<Shell />)
    await waitFor(() => expect(window.location.hash).toBe('#/replay/g2'))
    expect(await screen.findByText('replay page of g2')).toBeTruthy()
  })

  it.each(['library', 'playlists'])('#/%s lands on Groups when no group was opened', async (old) => {
    h.groups = [group('g1', null)]
    window.location.hash = `#/${old}`
    render(<Shell />)
    await waitFor(() => expect(window.location.hash).toBe('#/groups'))
    expect(await screen.findByText('groups screen')).toBeTruthy()
  })

  it('goes to Groups when there are no groups at all', () => {
    expect(legacyTarget([])).toBe('groups')
  })
})
