import { describe, expect, it } from 'vitest'
import { ACTIONS, bindingsOf, codeOf, comboOf, conflictsOf, keyLabel, labelOf, moveKeys, reservedReason, rowIds, setKey, setPattern, withKey } from './shortcuts'

describe('the action list', () => {
  it('keeps today\'s keys and starts everything new empty', () => {
    expect(bindingsOf(undefined, 'play')).toEqual(['Space'])
    expect(bindingsOf(undefined, 'live')).toEqual(['KeyN', 'Shift+Space'])
    expect(bindingsOf(undefined, 'jumpBack10')).toEqual(['Shift+ArrowLeft'])
    expect(bindingsOf(undefined, 'prevMark')).toEqual(['BracketLeft'])
    expect(bindingsOf(undefined, 'take')).toEqual(['KeyT'])
    expect(bindingsOf(undefined, 'camera.3')).toEqual(['Digit3'])
    for (const id of ['jumpBack1', 'replay', 'clip', 'cueClip', 'showPrv', 'speedUp', 'cuePlaylist', 'tag.1', 'playlist.9', 'length.4', 'speed.3']) expect(bindingsOf(undefined, id)).toEqual([])
  })

  it('has unique ids and no Esc', () => {
    const ids = ACTIONS.map((a) => a.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ACTIONS.some((a) => a.defaults.includes('Escape'))).toBe(false)
  })
})

describe('writing a key down', () => {
  it('reads a letter from its character and anything else from the physical key', () => {
    expect(codeOf({ key: 'j' })).toBe('KeyJ')
    expect(codeOf({ key: 'J' })).toBe('KeyJ')
    expect(codeOf({ key: '¡', code: 'Digit1' })).toBe('Digit1')
    expect(codeOf({ key: '!', code: 'Digit1' })).toBe('Digit1')
    expect(codeOf({ key: '1' })).toBe('Digit1')
    expect(codeOf({ key: ' ' })).toBe('Space')
    expect(codeOf({ key: '[' })).toBe('BracketLeft')
    expect(codeOf({ key: 'å', code: 'BracketLeft' })).toBe('BracketLeft')
  })

  it('puts the modifiers in a fixed order and gives no combo for a modifier alone', () => {
    expect(comboOf({ key: '¡', code: 'Digit1', altKey: true })).toBe('Alt+Digit1')
    expect(comboOf({ key: 'ArrowLeft', shiftKey: true, ctrlKey: true })).toBe('Ctrl+Shift+ArrowLeft')
    expect(comboOf({ key: 'Shift', shiftKey: true })).toBeNull()
    expect(comboOf({ key: 'Meta', metaKey: true })).toBeNull()
  })

  it('shows a combo for people', () => {
    expect(labelOf('Shift+ArrowLeft')).toBe('Shift+←')
    expect(labelOf('KeyN')).toBe('N')
    expect(labelOf('Alt+Digit1')).toMatch(/^(Alt|Option)\+1$/)
    expect(labelOf('BracketLeft')).toBe('[')
  })
})

describe('keys the browser keeps', () => {
  it('refuses Cmd and Ctrl with 1 to 9, and the tab and window keys', () => {
    for (const c of ['Meta+Digit1', 'Ctrl+Digit9', 'Meta+KeyW', 'Meta+KeyT', 'Meta+KeyQ', 'Ctrl+KeyW', 'Ctrl+Tab', 'Meta+BracketLeft', 'Meta+Shift+KeyT', 'F5', 'Tab']) expect(reservedReason(c), c).toBeTruthy()
  })
  it('lets the keys the page can have through', () => {
    for (const c of ['Alt+Digit1', 'Shift+Digit1', 'KeyP', 'Shift+KeyP', 'Digit1', 'F6', 'Alt+KeyJ', 'Shift+ArrowLeft']) expect(reservedReason(c), c).toBeNull()
  })
})

describe('changing the bindings', () => {
  it('a pattern gives every box of a row its key, and a box of its own overrides it', () => {
    const p = setPattern(undefined, 'tag', 'alt')
    expect(bindingsOf(p, 'tag.1')).toEqual(['Alt+Digit1'])
    expect(bindingsOf(p, 'tag.9')).toEqual(['Alt+Digit9'])
    expect(bindingsOf(p, 'playlist.1')).toEqual([])
    const own = setKey(p, 'tag.2', 'Shift+KeyX')
    expect(bindingsOf(own, 'tag.2')).toEqual(['Shift+KeyX'])
    expect(bindingsOf(own, 'tag.3')).toEqual(['Alt+Digit3'])
    // picking a pattern again resets the row
    expect(bindingsOf(setPattern(own, 'tag', 'alt'), 'tag.2')).toEqual(['Alt+Digit2'])
    expect(bindingsOf(setPattern(undefined, 'camera', 'none'), 'camera.1')).toEqual([])
  })

  it('finds the action that already has a key, and moves it away without touching its other keys', () => {
    const base = setPattern(undefined, 'playlist', 'alt')
    const next = setKey(base, 'tag.1', 'Alt+Digit1')
    const c = conflictsOf(next, ['tag.1'])
    expect(c).toEqual([{ combo: 'Alt+Digit1', other: 'playlist.1', owner: 'tag.1' }])
    const moved = moveKeys(next, c)
    expect(bindingsOf(moved, 'tag.1')).toEqual(['Alt+Digit1'])
    expect(bindingsOf(moved, 'playlist.1')).toEqual([])
    expect(conflictsOf(moved, ['tag.1'])).toEqual([])
    // Back to live has two keys: taking one leaves the other
    const live = moveKeys(setKey(undefined, 'jumpBack1', 'KeyN'), conflictsOf(setKey(undefined, 'jumpBack1', 'KeyN'), ['jumpBack1']))
    expect(bindingsOf(live, 'live')).toEqual(['Shift+Space'])
  })

  it('a pattern that meets another action names it', () => {
    const c = conflictsOf(setPattern(undefined, 'speed', 'plain' as never), rowIds('speed'))
    expect(c.map((x) => x.other)).toEqual(['camera.1', 'camera.2', 'camera.3', 'camera.4'])
  })

  it('shows the first key in a tooltip and nothing when there is none', () => {
    expect(withKey(undefined, 'Back to live', 'live')).toBe('Back to live (N)')
    expect(withKey(undefined, 'Clip', 'clip')).toBe('Clip')
    expect(keyLabel(setKey(undefined, 'play', null), 'play')).toBeNull()
  })
})
