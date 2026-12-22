import { describe, expect, it } from 'vitest'
import { channelButton } from './channelSelectorLogic'

describe('channelButton (#255)', () => {
  it('takes the saved name, trimmed, before the recording label', () => {
    expect(channelButton({ index: 2, label: 'SRC', name: '  Commentator ' })).toEqual({ text: 'Commentator', named: true, title: 'A3: Commentator', ariaLabel: 'Channel Commentator (A3)' })
  })
  it('takes the recording label when there is no name, or a name of spaces', () => {
    for (const name of [undefined, '', '   ']) expect(channelButton({ index: 0, label: 'Main', name })).toEqual({ text: 'Main', named: true, title: 'A1: Main', ariaLabel: 'Channel Main (A1)' })
  })
  it('falls back to A<n> when both are empty', () => {
    expect(channelButton({ index: 2, label: ' ', name: ' ' })).toEqual({ text: 'A3', named: false, title: 'A3', ariaLabel: 'Channel A3' })
  })
})
