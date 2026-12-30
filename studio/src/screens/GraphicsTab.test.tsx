import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), sets: vi.fn() }))
vi.mock('../lib/graphicsApi', () => ({ graphicsApi: { list: h.list, create: h.create, update: h.update, remove: h.remove } }))
vi.mock('../lib/replaySetsApi', () => ({ replaySetsApi: { list: h.sets } }))

import { GraphicsTab } from './GraphicsTab'

const bug = { id: 'gfx-1', name: 'Score bug', address: 'https://graphics.example.com/bug' }

beforeEach(() => {
  h.list.mockReset().mockResolvedValue([bug])
  h.create.mockReset().mockResolvedValue(bug)
  h.update.mockReset().mockResolvedValue(bug)
  h.remove.mockReset().mockResolvedValue(undefined)
  h.sets.mockReset().mockResolvedValue([])
})
afterEach(cleanup)

const addForm = () => within(screen.getByRole('form', { name: 'Add a graphic' }))
const fill = (name: string, address: string) => {
  fireEvent.change(addForm().getByLabelText('Name'), { target: { value: name } })
  fireEvent.change(addForm().getByLabelText('Address'), { target: { value: address } })
  fireEvent.click(addForm().getByRole('button', { name: 'Add graphic' }))
}

describe('the graphics list', () => {
  it('adds, changes and deletes through the API and reads the list again', async () => {
    render(<GraphicsTab />)
    expect(await screen.findByText('Score bug')).toBeTruthy()
    fill('Logo', 'https://graphics.example.com/logo.png')
    await waitFor(() => expect(h.create).toHaveBeenCalledWith('Logo', 'https://graphics.example.com/logo.png'))
    await waitFor(() => expect(h.list).toHaveBeenCalledTimes(2))

    fireEvent.click(screen.getByRole('button', { name: 'Change Score bug' }))
    const edit = within(screen.getByRole('form', { name: 'Change Score bug' }))
    fireEvent.change(edit.getByLabelText('Name'), { target: { value: 'Clock' } })
    fireEvent.click(edit.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(h.update).toHaveBeenCalledWith('gfx-1', { name: 'Clock', address: bug.address }))

    fireEvent.click(await screen.findByRole('button', { name: 'Delete Score bug' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(h.remove).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete graphic' }))
    await waitFor(() => expect(h.remove).toHaveBeenCalledWith('gfx-1'))
  })

  it('says which replay sets use the graphic before deleting it', async () => {
    h.sets.mockResolvedValue([{ id: 'r1', name: 'Semi-final', dsk2: 'gfx-1' }, { id: 'r2', name: 'Other' }])
    render(<GraphicsTab />)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Score bug' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('It is used by "Semi-final"')
    expect(dialog.textContent).not.toContain('Other')
  })

  it('shows the line about OGraf at the address field', async () => {
    render(<GraphicsTab />)
    const field = addForm().getByLabelText('Address')
    expect(document.getElementById(field.getAttribute('aria-describedby')!)!.textContent).toMatch(/OGraf server’s renderer page/)
  })

  it("shows the API's reason at the field when it refuses an address", async () => {
    h.create.mockRejectedValue(new Error('localhost and private, loopback and link-local addresses are refused.'))
    render(<GraphicsTab />)
    fill('Logo', 'http://localhost/x')
    const alert = await addForm().findByRole('alert')
    expect(alert.textContent).toBe('localhost and private, loopback and link-local addresses are refused.')
    expect(addForm().getByLabelText('Address').getAttribute('aria-invalid')).toBe('true')
  })
})
