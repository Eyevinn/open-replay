import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  connections: [] as unknown[],
  addConnection: vi.fn(),
  testConnection: vi.fn(),
  removeConnection: vi.fn(),
}))
vi.mock('../state/store', () => ({
  useData: () => ({ settings: { markTags: ['Goal'] }, store: { status: 'ok', streams: [{}, {}] }, connections: h.connections, connectionId: 'default' }),
  actions: { updateSettings: vi.fn(), clearStudioData: vi.fn(), addConnection: h.addConnection, testConnection: h.testConnection, removeConnection: h.removeConnection },
}))

import { SettingsScreen } from './Settings'

const def = { id: 'default', name: 'Default', gatewayUrl: 'https://a.eyevinn-tams-gateway.auto.prod.osaas.io', oscServiceId: 'eyevinn-tams-gateway', readOnly: true, createdAt: null }
const dev = { id: 'tamsconn-1', name: 'Dev store', gatewayUrl: 'https://b.eyevinn-tams-gateway.auto.prod-se.osaas.io', oscServiceId: 'eyevinn-tams-gateway', readOnly: false, createdAt: 'x' }

beforeEach(() => {
  h.connections = [def, dev]
  h.addConnection.mockReset().mockResolvedValue(dev)
  h.testConnection.mockReset().mockResolvedValue({ ok: true, latencyMs: 43 })
  h.removeConnection.mockReset().mockResolvedValue(undefined)
})
afterEach(cleanup)

describe('the settings screen', () => {
  it('shows the stores and the mark tags, and no Integrations block', () => {
    render(<SettingsScreen />)
    expect(screen.getByRole('heading', { name: 'TAMS stores' })).toBeTruthy()
    expect(screen.getByText('Goal')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Integrations' })).toBeNull()
    expect(screen.queryByText(/Link Open Live/)).toBeNull()
  })
})

describe('the logo', () => {
  it('shows the Open Replay wordmark at the top of the page', () => {
    render(<SettingsScreen />)
    const logo = screen.getByRole('img', { name: 'Open Replay' })
    expect(logo.getAttribute('src')).toBe('/wordmark-light.svg')
  })
})

describe('the TAMS stores', () => {
  it('lists each store with its address, marks the Default one, and shows the one being read', () => {
    render(<SettingsScreen />)
    expect(screen.getByText('Dev store')).toBeTruthy()
    expect(screen.getByText('https://b.eyevinn-tams-gateway.auto.prod-se.osaas.io')).toBeTruthy()
    expect(screen.getAllByText('Default').length).toBeGreaterThan(0)
    expect(screen.getByText('Showing · 2 streams')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Delete Default' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Delete Dev store' })).toBeTruthy()
  })

  it('tests a store and says how it answered, or why not', async () => {
    render(<SettingsScreen />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Test' })[1]!)
    expect(await screen.findByText('Works (43 ms)')).toBeTruthy()
    h.testConnection.mockResolvedValue({ ok: false, error: 'the store answered 403 for /flows?limit=1' })
    fireEvent.click(screen.getAllByRole('button', { name: 'Test' })[0]!)
    expect(await screen.findByText('the store answered 403 for /flows?limit=1')).toBeTruthy()
  })

  it('adds a store, and shows why the backend refused one', async () => {
    render(<SettingsScreen />)
    const add = screen.getByRole('button', { name: 'Add store' }) as HTMLButtonElement
    expect(add.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New' } })
    fireEvent.change(screen.getByLabelText('Gateway address'), { target: { value: 'https://example.com' } })
    h.addConnection.mockRejectedValueOnce(new Error('Only an OSC gateway of eyevinn-tams-gateway is accepted'))
    fireEvent.click(add)
    expect((await screen.findByRole('alert')).textContent).toContain('Only an OSC gateway')
    fireEvent.change(screen.getByLabelText('Gateway address'), { target: { value: 'https://c.eyevinn-tams-gateway.auto.prod.osaas.io' } })
    fireEvent.click(add)
    await waitFor(() => expect(h.addConnection).toHaveBeenLastCalledWith('New', 'https://c.eyevinn-tams-gateway.auto.prod.osaas.io'))
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(''))
  })

  it('asks before it deletes a store, and shows why one could not be deleted', async () => {
    h.removeConnection.mockRejectedValueOnce(new Error('1 replay is made on this connection. Delete them first.'))
    const { container } = render(<SettingsScreen />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete Dev store' }))
    expect(h.removeConnection).not.toHaveBeenCalled()
    fireEvent.click(within(container.querySelector('.confirm') as HTMLElement).getByRole('button', { name: 'Delete store' }))
    expect((await screen.findByRole('alert')).textContent).toContain('1 replay is made on this connection')
    expect(h.removeConnection).toHaveBeenCalledWith('tamsconn-1')
  })

  it('says how to set one when there are none', () => {
    h.connections = []
    render(<SettingsScreen />)
    expect(screen.getByText(/No store is set/)).toBeTruthy()
  })
})
