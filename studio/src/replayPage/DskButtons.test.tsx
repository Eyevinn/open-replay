import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ setDsk: vi.fn(), toast: vi.fn(), settings: { shortcuts: { keys: { dsk1: ['KeyG'] } } } }))
vi.mock('../lib/graphicsApi', () => ({ setDsk: h.setDsk, graphicsApi: { list: vi.fn(async () => [{ id: 'gfx-1', name: 'Score bug' }]) } }))
vi.mock('../lib/replaySetsApi', () => ({ replaySetsApi: { list: vi.fn(async () => [{ id: 'r1', dsk1: 'gfx-1' }]) } }))
vi.mock('../state/store', () => ({ useData: () => ({ settings: h.settings }) }))
vi.mock('./overlays', () => ({ toast: h.toast, isOverlayOpen: () => false, isShortcutBlocked: () => false }))

import { DskButtons } from './DskButtons'

const layers = (on1: boolean, loaded1 = true) => ({ dsk1: { loaded: loaded1, on: on1 }, dsk2: { loaded: false, on: false } })
const view = (l = layers(false), connected = true) => <DskButtons replayId="r1" flowId="f1" layers={l} connected={connected} />
const button = () => screen.getByRole('button', { name: /DSK 1/ })

beforeEach(() => {
  h.setDsk.mockReset().mockResolvedValue({})
  h.toast.mockReset()
})
afterEach(cleanup)

describe('the DSK buttons', () => {
  it('draws nothing for a replay with no graphics', () => {
    const { container } = render(view(layers(false, false)))
    expect(container.innerHTML).toBe('')
  })

  it('has a button, with the name, only for a layer with a graphic, lit as the shared state says', async () => {
    const { rerender } = render(view(layers(true)))
    expect(await screen.findByText('Score bug')).toBeTruthy()
    expect(button().getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button', { name: /DSK 2/ })).toBeNull()
    // Another window turned it off.
    rerender(view(layers(false)))
    expect(button().getAttribute('aria-pressed')).toBe('false')
  })

  it('turns the layer on and off', async () => {
    const { rerender } = render(view())
    fireEvent.click(button())
    await waitFor(() => expect(h.setDsk).toHaveBeenCalledWith('r1', 1, true))
    rerender(view(layers(true)))
    fireEvent.click(button())
    await waitFor(() => expect(h.setDsk).toHaveBeenLastCalledWith('r1', 1, false))
  })

  it('goes back and shows the reason when it fails', async () => {
    let fail!: (e: Error) => void
    h.setDsk.mockImplementation(() => new Promise((_, r) => (fail = r)))
    render(view())
    fireEvent.click(button())
    expect(button().getAttribute('aria-pressed')).toBe('true')
    await act(async () => fail(new Error('The replay is not playing.')))
    expect(button().getAttribute('aria-pressed')).toBe('false')
    expect(h.toast).toHaveBeenCalledWith('Could not turn DSK 1 on: The replay is not playing.')
  })

  it('takes the shortcut set for it, but not from a text field', async () => {
    render(
      <>
        <input type="text" aria-label="field" />
        {view()}
      </>,
    )
    fireEvent.keyDown(screen.getByLabelText('field'), { key: 'g', code: 'KeyG' })
    expect(h.setDsk).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'g', code: 'KeyG' })
    await waitFor(() => expect(h.setDsk).toHaveBeenCalledWith('r1', 1, true))
  })

  it('is off while the replay socket is down', () => {
    render(view(layers(false), false))
    expect((button() as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(window, { key: 'g', code: 'KeyG' })
    expect(h.setDsk).not.toHaveBeenCalled()
  })
})
