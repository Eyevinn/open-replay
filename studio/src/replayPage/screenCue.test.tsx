// The screen a control drives is said in words too (its title), not only by the PRV green / PGM red.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SpeedFader } from './SpeedFader'
import { Timeline } from './Timeline'
import { Transport } from './Transport'
import { fakeReplayClient, makeView } from './testView'

afterEach(cleanup)
const { client } = fakeReplayClient()
const view = makeView()

describe('the screen in words', () => {
  it('the Play button says which screen it drives, and stays named Play', () => {
    render(<Transport client={client} view={view} resumeSpeed={1} setResumeSpeed={() => {}} screen="prv" />)
    const play = screen.getByRole('button', { name: 'Play' })
    expect(play.title).toBe('Play / pause (Space) · drives PRV')
    cleanup()
    render(<Transport client={client} view={view} resumeSpeed={1} setResumeSpeed={() => {}} />)
    expect(screen.getByRole('button', { name: 'Play' }).title).toBe('Play / pause (Space)')
  })
  it('the timeline and the speed fader say it in their titles', () => {
    const { container } = render(<Timeline client={client} view={view} screen="pgm" />)
    expect(container.querySelector('.rp-scrub')!.getAttribute('title')).toBe('PGM timeline')
    cleanup()
    const fader = render(<SpeedFader client={client} view={view} speed={1} setSpeed={() => {}} screen="prv" />)
    expect(fader.container.querySelector('#fader')!.getAttribute('title')).toMatch(/^PRV speed\. /)
  })
})
