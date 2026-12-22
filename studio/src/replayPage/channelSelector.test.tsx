import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChannelSelector } from './ChannelSelector'
import { channelText } from './channelSelectorLogic'

afterEach(cleanup)

describe('the text of a track button (#255)', () => {
  it('is the saved name, trimmed, before the recording label', () => {
    expect(channelText({ index: 2, label: 'SRC 3', name: '  Commentator ' })).toEqual({ text: 'Commentator', named: true, title: 'A3: Commentator', aria: 'Channel Commentator (A3)' })
  })
  it('is the recording label when there is no name, or a name of spaces only', () => {
    const expected = { text: 'SRC 3', named: false, title: 'A3', aria: 'Channel SRC 3 (A3)' }
    expect(channelText({ index: 2, label: 'SRC 3' })).toEqual(expected)
    expect(channelText({ index: 2, label: 'SRC 3', name: '   ' })).toEqual(expected)
  })
  it('is A<n> with neither', () => {
    expect(channelText({ index: 2, label: '' })).toEqual({ text: 'A3', named: false, title: 'A3', aria: 'Channel A3' })
    expect(channelText({ index: 0, label: '', name: ' ' }).text).toBe('A1')
  })
})

describe('ChannelSelector with track names (#255)', () => {
  const channels = [{ index: 0, label: 'Main', name: 'Commentator' }, { index: 1, label: '' }]

  it('shows the text, tooltip and accessible name, and marks only a named button', () => {
    render(<ChannelSelector channels={channels} what={{}} onToggle={() => {}} />)
    expect(screen.getAllByRole('checkbox').map((b) => [b.textContent, b.title, b.getAttribute('aria-label'), b.classList.contains('named')])).toEqual([
      ['Commentator', 'A1: Commentator', 'Channel Commentator (A1)', true],
      ['A2', 'A2', 'Channel A2', false],
    ])
  })
  it('still toggles the clicked channel with the camera\'s channel list', () => {
    const onToggle = vi.fn()
    render(<ChannelSelector channels={channels} what={{}} onToggle={onToggle} />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Channel Commentator (A1)' }))
    expect(onToggle).toHaveBeenCalledWith(0, [0, 1])
  })
  it('shows nothing below two channels, named or not', () => {
    const { container } = render(<ChannelSelector channels={[channels[0]!]} what={{}} onToggle={() => {}} />)
    expect(container.innerHTML).toBe('')
  })
})
