import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from '../model'
import type { TagStore } from './chipMenus'
import { CardRows } from './CardRows'
import { resetOverlays } from './overlays/overlayStore'
import { setKey, setPattern, type ShortcutPrefs } from './shortcuts'
import { Transport } from './Transport'
import { fakeReplayClient, makeView } from './testView'
import { actions } from '../state/store'

const bind = (p: ShortcutPrefs | undefined) => act(() => actions.updateSettings({ shortcuts: p }))
beforeEach(() => act(() => actions.clearStudioData()))
afterEach(() => {
  cleanup()
  act(() => resetOverlays())
  vi.restoreAllMocks()
})

const key = (init: KeyboardEventInit, target: Element = document.body) => fireEvent.keyDown(target, init)

function transport() {
  const view = makeView({ motion: { live: false, speed: 0, cursor: null } })
  const { client, send } = fakeReplayClient(view)
  render(
    <>
      <input aria-label="field" />
      <Transport client={client} view={view} resumeSpeed={1} setResumeSpeed={() => {}} />
    </>,
  )
  return send
}

describe('keys read from the settings on the replay page', () => {
  it('works with today\'s keys by default', () => {
    const send = transport()
    key({ key: ' ' })
    expect(send).toHaveBeenCalledWith({ cmd: 'play', speed: 1 })
  })

  it('a new key works at once, with no reload, and the old one stops', () => {
    const send = transport()
    bind(setKey(undefined, 'play', 'KeyP'))
    key({ key: ' ' })
    expect(send).not.toHaveBeenCalled()
    key({ key: 'p' })
    expect(send).toHaveBeenCalledWith({ cmd: 'play', speed: 1 })
    expect(screen.getByRole('button', { name: 'Play' }).title).toBe('Play / pause (P)')
  })

  it('a cleared action does nothing on any key and shows no key', () => {
    const send = transport()
    bind(setKey(undefined, 'play', null))
    key({ key: ' ' })
    key({ key: 'p' })
    expect(send).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Play' }).title).toBe('Play / pause')
  })

  it('an action that never had a key shows none and does nothing', () => {
    const send = transport()
    expect(screen.getByTitle('Jump forward 1 s')).toBeTruthy()
    key({ key: '+' })
    key({ key: '¡', code: 'Digit1', altKey: true })
    expect(send).not.toHaveBeenCalled()
    bind(setKey(undefined, 'jumpFwd1', 'Shift+KeyG'))
    expect(screen.getByTitle('Jump forward 1 s (Shift+G)')).toBeTruthy()
  })

  it('the numpad keys work like their main-keyboard twins (arrows with NumLock off, NumpadEnter)', () => {
    const send = transport()
    key({ key: 'ArrowRight', code: 'Numpad6' })
    expect(send).toHaveBeenCalledWith({ cmd: 'jog', frames: 1 })
    key({ key: 'ArrowLeft', code: 'Numpad4', shiftKey: true })
    expect(send).toHaveBeenCalledTimes(2)
    bind(setKey(undefined, 'play', 'Enter'))
    key({ key: 'Enter', code: 'NumpadEnter' })
    expect(send).toHaveBeenLastCalledWith({ cmd: 'play', speed: 1 })
  })

  it('Shift+Space still goes back to live and Space does not, with the default keys', () => {
    const view = makeView({ motion: { live: false, speed: 0, cursor: null } })
    const { client, send } = fakeReplayClient(view)
    render(<Transport client={client} view={view} resumeSpeed={1} setResumeSpeed={() => {}} />)
    key({ key: ' ', shiftKey: true })
    expect(send).toHaveBeenCalledWith({ cmd: 'unfollow' })
  })

  it('a modified key does not fire the plain key, and a plain key does not fire the modified one', () => {
    const send = transport()
    bind(setKey(undefined, 'play', 'Alt+KeyP'))
    key({ key: 'p' })
    expect(send).not.toHaveBeenCalled()
    key({ key: 'π', code: 'KeyP', altKey: true })
    expect(send).toHaveBeenCalledWith({ cmd: 'play', speed: 1 })
  })

  it('a text field still swallows the keys, bound or not', () => {
    const send = transport()
    bind(setKey(undefined, 'play', 'KeyP'))
    const field = screen.getByLabelText('field')
    key({ key: 'p' }, field)
    key({ key: ' ' }, field)
    key({ key: 'π', code: 'KeyP', altKey: true }, field)
    expect(send).not.toHaveBeenCalled()
  })
})

const clip: Clip = { id: 'c1', groupId: 'g', number: 1, name: 'Clip 1', streamId: 's', inT: '0', outT: '1', at: 0, durationMs: 1, tags: [] }
const tagStore = { tags: () => [], refresh: async () => {}, create: async () => {}, subscribe: () => () => {}, settled: async () => {}, clipCount: () => 0, rename: vi.fn(), remove: vi.fn() } as unknown as TagStore

describe('Option+1 tags the last clip', () => {
  const card = () => render(<CardRows clip={clip} groupId="g" tagStore={tagStore} fixed={['Goal', 'Foul']} onSaved={() => {}} hooks={{}} keys />)
  const OPT = (n: number) => ({ key: '¡', code: `Digit${n}`, altKey: true })

  it('does nothing until the row has a pattern, then the keys tag in the order of the card', () => {
    const set = vi.spyOn(actions, 'setClipTags').mockResolvedValue(undefined)
    card()
    key(OPT(1))
    expect(set).not.toHaveBeenCalled()
    bind(setPattern(undefined, 'tag', 'alt'))
    key(OPT(2))
    expect(set).toHaveBeenCalledWith('c1', ['Foul'])
    key(OPT(1))
    expect(set).toHaveBeenLastCalledWith('c1', ['Goal'])
    key(OPT(5)) // past the last tag: nothing
    expect(set).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: 'Goal' }).title).toBe('Goal (' + (/mac/i.test(navigator.platform) ? 'Option' : 'Alt') + '+1)')
  })

  it('a single box can have a key of its own', () => {
    const set = vi.spyOn(actions, 'setClipTags').mockResolvedValue(undefined)
    card()
    bind(setKey(undefined, 'tag.2', 'Shift+KeyF'))
    key({ key: 'F', code: 'KeyF', shiftKey: true })
    expect(set).toHaveBeenCalledWith('c1', ['Foul'])
  })

  it('Shift+1 works the same way', () => {
    const set = vi.spyOn(actions, 'setClipTags').mockResolvedValue(undefined)
    card()
    bind(setPattern(undefined, 'tag', 'shift'))
    key({ key: '!', code: 'Digit1', shiftKey: true })
    expect(set).toHaveBeenCalledWith('c1', ['Goal'])
  })
})
