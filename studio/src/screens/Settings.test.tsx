import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../state/store', () => ({
  useData: () => ({ settings: { markTags: ['Goal'] }, store: { status: 'ok', streams: [] } }),
  actions: { updateSettings: vi.fn(), clearStudioData: vi.fn() },
}))

import { SettingsScreen } from './Settings'

afterEach(cleanup)

describe('the settings screen', () => {
  it('shows the store and the mark tags, and no Integrations block', () => {
    render(<SettingsScreen />)
    expect(screen.getByRole('heading', { name: 'Store' })).toBeTruthy()
    expect(screen.getByText('Goal')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Integrations' })).toBeNull()
    expect(screen.queryByText(/Link Open Live/)).toBeNull()
  })
})
