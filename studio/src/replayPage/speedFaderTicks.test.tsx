import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SpeedFader } from './SpeedFader'
import { fakeReplayClient, makeView } from './testView'

afterEach(cleanup)

describe('speed fader ticks', () => {
  it('gives each tick its speed as a title and keeps its number in the DOM', () => {
    const view = makeView({ motion: { live: false, speed: 1 } })
    const { client } = fakeReplayClient(view)
    const { container } = render(<SpeedFader client={client} view={view} speed={1} setSpeed={() => {}} />)
    const ticks = [...container.querySelectorAll('.tk')]
    expect(ticks.map((t) => t.getAttribute('data-d'))).toEqual(['25', '50', '100', '200'])
    for (const t of ticks) {
      const d = t.getAttribute('data-d')
      expect(t.getAttribute('title')).toBe(`${d} %`)
      expect(t.querySelector('span')!.textContent).toBe(d)
    }
  })
})
