import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api', () => ({ api: vi.fn(async () => ({ liveMarginMs: null })) }))

import { actions } from '../state/store'
import { SettingsScreen } from './Settings'

beforeEach(() => act(() => actions.clearStudioData()))
afterEach(cleanup)

const open = () => {
  render(<SettingsScreen />)
  fireEvent.click(screen.getByRole('tab', { name: 'Shortcuts' }))
}
const cap = (name: string) => screen.getByRole('button', { name: `Key for ${name}` })
/** Click the key cap, then press a key on it. */
const press = (name: string, init: KeyboardEventInit) => {
  fireEvent.click(cap(name))
  fireEvent.keyDown(cap(name), init)
}
const OPT1 = { key: '¡', code: 'Digit1', altKey: true }

describe('the settings tabs', () => {
  it('opens on General with today\'s sections, and Shortcuts is the other tab', () => {
    render(<SettingsScreen />)
    expect(screen.getByRole('tab', { name: 'General', selected: true })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'TAMS stores' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Live margin' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Numbered buttons' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Shortcuts' }))
    expect(screen.getByRole('heading', { name: 'Numbered buttons' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'TAMS stores' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    expect(screen.getByRole('heading', { name: 'TAMS stores' })).toBeTruthy()
  })
})

describe('the Shortcuts tab', () => {
  it('shows today\'s keys and an empty key as a dash', () => {
    open()
    expect(cap('Play / pause').textContent).toBe('Space')
    expect(cap('Back to live').textContent).toBe('N')
    expect(cap('Jump back 10 s').textContent).toBe('Shift+←')
    expect(cap('Camera 3').textContent).toBe('3')
    expect(cap('Jump back 1 s').textContent).toBe('–')
    expect(cap('Tag the last clip 1').textContent).toBe('–')
  })

  it('rebinds an action: click the key, press the new one', () => {
    open()
    fireEvent.click(cap('Jump back 1 s'))
    expect(cap('Jump back 1 s').textContent).toBe('Press a key…')
    fireEvent.keyDown(cap('Jump back 1 s'), { key: 'q', code: 'KeyQ' })
    expect(cap('Jump back 1 s').textContent).toBe('Q')
    expect(cap('Play / pause').textContent).toBe('Space')
  })

  it('the keyup of the captured key does not click the key cap and start capture again', () => {
    open()
    fireEvent.click(cap('Jump back 1 s'))
    fireEvent.keyDown(cap('Jump back 1 s'), { key: 'q', code: 'KeyQ' })
    expect(cap('Jump back 1 s').textContent).toBe('Q')
    // A browser clicks a button on the keyup of Space or Enter unless that is prevented.
    expect(fireEvent.keyUp(cap('Jump back 1 s'), { key: 'q', code: 'KeyQ' })).toBe(false)
    // Later keyups are left alone.
    expect(fireEvent.keyUp(cap('Jump back 1 s'), { key: 'q', code: 'KeyQ' })).toBe(true)
  })

  it('Esc cancels, Backspace clears, and a modifier alone waits for the key', () => {
    open()
    press('Play / pause', { key: 'Escape' })
    expect(cap('Play / pause').textContent).toBe('Space')
    fireEvent.click(cap('Play / pause'))
    fireEvent.keyDown(cap('Play / pause'), { key: 'Shift', shiftKey: true })
    expect(cap('Play / pause').textContent).toBe('Press a key…')
    fireEvent.keyDown(cap('Play / pause'), { key: 'Backspace' })
    expect(cap('Play / pause').textContent).toBe('–')
  })

  it('takes a key with Option held, by the physical key', () => {
    open()
    press('Mark in', OPT1)
    expect(cap('Mark in').textContent).toMatch(/^(Alt|Option)\+1$/)
  })

  it('refuses a key the browser keeps, with a message, and changes nothing', () => {
    open()
    press('Mark in', { key: '1', code: 'Digit1', metaKey: true })
    expect(screen.getByRole('alert').textContent).toMatch(/kept by the browser/)
    expect(cap('Mark in').textContent).toBe('I')
    press('Mark in', { key: 'w', code: 'KeyW', ctrlKey: true })
    expect(cap('Mark in').textContent).toBe('I')
  })

  it('asks before taking a key another action has: Move it here', () => {
    open()
    press('Mark in', { key: 'o', code: 'KeyO' }) // Mark out has O
    const note = screen.getByRole('alert')
    expect(note.textContent).toMatch(/O is already used by Mark out\. Use it for Mark in instead\?/)
    expect(cap('Mark in').textContent).toBe('I') // not yet
    fireEvent.click(within(note).getByRole('button', { name: 'Move it here' }))
    expect(cap('Mark in').textContent).toBe('O')
    expect(cap('Mark out').textContent).toBe('–')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('asks before taking a key another action has: Keep it there', () => {
    open()
    press('Mark in', { key: 'o', code: 'KeyO' })
    fireEvent.click(screen.getByRole('button', { name: 'Keep it there' }))
    expect(cap('Mark in').textContent).toBe('I')
    expect(cap('Mark out').textContent).toBe('O')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a pattern switch sets a whole row at once', () => {
    open()
    const tags = screen.getByRole('group', { name: 'Tag the last clip' })
    fireEvent.click(within(tags).getByRole('radio', { name: /Shift\+1–9/ }))
    expect(cap('Tag the last clip 1').textContent).toBe('Shift+1')
    expect(cap('Tag the last clip 9').textContent).toBe('Shift+9')
    expect(cap('Camera 1').textContent).toBe('1')
    expect(within(tags).getByRole('radio', { name: /Shift\+1–9/ }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(tags).getByRole('radio', { name: 'None' }))
    expect(cap('Tag the last clip 1').textContent).toBe('–')
  })

  it('offers the plain 1–9 pattern only for Cameras', () => {
    open()
    expect(within(screen.getByRole('group', { name: 'Cameras' })).getByRole('radio', { name: '1–9' })).toBeTruthy()
    expect(within(screen.getByRole('group', { name: 'Tag the last clip' })).queryByRole('radio', { name: '1–9' })).toBeNull()
  })

  it('a single box can have its own key, and the pattern again resets the row', () => {
    open()
    const tags = screen.getByRole('group', { name: 'Tag the last clip' })
    fireEvent.click(within(tags).getByRole('radio', { name: /Shift\+1–9/ }))
    press('Tag the last clip 2', { key: 'x', code: 'KeyX' })
    expect(cap('Tag the last clip 2').textContent).toBe('X')
    expect(cap('Tag the last clip 3').textContent).toBe('Shift+3')
    fireEvent.click(within(tags).getByRole('radio', { name: /Shift\+1–9/ }))
    expect(cap('Tag the last clip 2').textContent).toBe('Shift+2')
  })

  it('a pattern that meets another action asks too, and Keep it there leaves the row alone', () => {
    open()
    const speed = screen.getByRole('group', { name: 'Speed' })
    fireEvent.click(within(speed).getByRole('radio', { name: /Shift\+1–4/ }))
    expect(cap('Speed 25 %').textContent).toBe('Shift+1')
    // a box of its own with a key the cameras have
    press('Speed 50 %', { key: '1', code: 'Digit1' })
    expect(screen.getByRole('alert').textContent).toMatch(/1 is already used by Camera 1/)
    fireEvent.click(screen.getByRole('button', { name: 'Keep it there' }))
    expect(cap('Speed 50 %').textContent).toBe('Shift+2')
  })

  it('resets everything to the defaults, and Clear Studio data does too', () => {
    open()
    press('Play / pause', { key: 'p', code: 'KeyP' })
    fireEvent.click(within(screen.getByRole('group', { name: 'Cameras' })).getByRole('radio', { name: 'None' }))
    expect(cap('Camera 1').textContent).toBe('–')
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }))
    expect(cap('Play / pause').textContent).toBe('Space')
    expect(cap('Camera 1').textContent).toBe('1')
    press('Play / pause', { key: 'p', code: 'KeyP' })
    act(() => actions.clearStudioData())
    expect(cap('Play / pause').textContent).toBe('Space')
  })

  it('keeps the keys in the browser with the other settings', () => {
    open()
    press('Play / pause', { key: 'p', code: 'KeyP' })
    const stored = Object.values(localStorage).find((v) => v.includes('"shortcuts"')) ?? ''
    expect(JSON.parse(stored).settings.shortcuts.keys).toEqual({ play: ['KeyP'] })
  })
})
