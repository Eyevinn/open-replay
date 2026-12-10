import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'

const renameClip = vi.fn<(id: string, name: string) => Promise<void>>(async () => {})
vi.mock('../state/store', async (orig) => ({ ...(await orig<typeof import('../state/store')>()), actions: { renameClip: (id: string, n: string) => renameClip(id, n) } }))
vi.mock('../components/WhepVideo', () => ({ WhepVideo: () => <div /> }))

import { modal } from './overlays'
import { resetOverlays } from './overlays/overlayStore'
import { RowName } from './RowName'
import { Viewer, type ViewerProps } from './Viewer'
import { fakeReplayClient, makeView } from './testView'

const prv = { view: makeView(), angle: 'Camera 3', resumeSpeed: 1, onClip: false, clip: null, onClose: () => {} }

function setup(props: Partial<ViewerProps> = {}) {
  const onSendToPgm = vi.fn()
  const { client } = fakeReplayClient()
  const out = render(<Viewer client={client} view={makeView()} programUrl={null} angle={null} prv={prv} mode="both" active="prv" onSendToPgm={onSendToPgm} {...props} />)
  return { ...out, onSendToPgm }
}

/** Fires Enter on the window; returns false when the page cancelled the key's default action. */
const enter = (init: KeyboardEventInit = {}, target: Window | Element = window) => fireEvent.keyDown(target, { key: 'Enter', code: 'Enter', ...init })

beforeEach(() => renameClip.mockClear())
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
})

describe('Enter sends PRV to PGM', () => {
  it('sends once when PRV is shown, and takes the key', () => {
    const { onSendToPgm } = setup()
    expect(enter()).toBe(false)
    expect(onSendToPgm).toHaveBeenCalledTimes(1)
  })
  it('also sends when PRV is the only screen', () => {
    const { onSendToPgm } = setup({ mode: 'prv' })
    enter()
    expect(onSendToPgm).toHaveBeenCalledTimes(1)
  })
  it('does not send again for a held key', () => {
    const { onSendToPgm } = setup()
    enter()
    enter({ repeat: true })
    enter({ repeat: true })
    expect(onSendToPgm).toHaveBeenCalledTimes(1)
  })
  it('does nothing, and leaves the default alone, without a PRV', () => {
    const { onSendToPgm } = setup({ onSendToPgm: undefined, prv: undefined })
    expect(enter()).toBe(true)
    expect(onSendToPgm).not.toHaveBeenCalled()
  })
  it('is Take: the button is greyed exactly when Enter does nothing', () => {
    const on = setup()
    expect((screen.getByRole('button', { name: 'Take' }) as HTMLButtonElement).disabled).toBe(false)
    enter()
    expect(on.onSendToPgm).toHaveBeenCalledTimes(1)
    cleanup()
    const off = setup({ mode: 'pgm' })
    expect((screen.getByRole('button', { name: 'Take' }) as HTMLButtonElement).disabled).toBe(true)
    enter()
    expect(off.onSendToPgm).not.toHaveBeenCalled()
  })
  it('does nothing, and leaves the default alone, in PGM view', () => {
    const { onSendToPgm } = setup({ mode: 'pgm' })
    expect(enter()).toBe(true)
    expect(onSendToPgm).not.toHaveBeenCalled()
  })
  it('does nothing, and leaves the default alone, with the screens hidden', () => {
    const { onSendToPgm } = setup({ hideScreens: true })
    expect(enter()).toBe(true)
    expect(onSendToPgm).not.toHaveBeenCalled()
  })
  it('does nothing while a modal box is open', () => {
    const { onSendToPgm } = setup()
    act(() => void modal(<span>Tags</span>))
    enter()
    expect(onSendToPgm).not.toHaveBeenCalled()
  })
  it('does nothing with Ctrl held', () => {
    const { onSendToPgm } = setup()
    enter({ ctrlKey: true })
    expect(onSendToPgm).not.toHaveBeenCalled()
  })
})

describe('Enter in a text field', () => {
  const clip = { id: 'c1', name: 'Goal' } as Clip
  function Editor() {
    const [editing, setEditing] = useState(true)
    return <RowName clip={clip} editing={editing} onEdit={() => setEditing(true)} onDone={() => setEditing(false)} />
  }
  it('saves the name and does not send to PGM', async () => {
    const { onSendToPgm } = setup()
    render(<Editor />)
    const field = screen.getByLabelText('Clip name') as HTMLInputElement
    field.value = 'Goal 2'
    await act(async () => void enter({}, field))
    expect(renameClip).toHaveBeenCalledWith('c1', 'Goal 2')
    expect(onSendToPgm).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Clip name')).toBeNull()
  })
  it('in the playhead time field jumps and does not send to PGM (#88)', () => {
    const { onSendToPgm } = setup()
    const field = document.getElementById('barT') as HTMLInputElement
    expect(field).not.toBeNull()
    fireEvent.focus(field)
    fireEvent.change(field, { target: { value: '1200' } })
    enter({}, field)
    expect(onSendToPgm).not.toHaveBeenCalled()
  })
})
