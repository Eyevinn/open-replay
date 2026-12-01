import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/whep', () => ({ connectWhep: vi.fn(), WHEP_CONNECT_DELAY_MS: 0 }))
import { WhepVideo } from './WhepVideo'

afterEach(cleanup)

describe('WhepVideo sound', () => {
  it('is silent by default, as in the multiview', () => {
    const { container } = render(<WhepVideo url={null} />)
    expect(container.querySelector('video')!.muted).toBe(true)
  })
  it('follows muted and volume, also after the first render', () => {
    const { container, rerender } = render(<WhepVideo url={null} muted={false} volume={0.5} />)
    const v = container.querySelector('video')!
    expect(v.muted).toBe(false)
    expect(v.volume).toBe(0.5)
    rerender(<WhepVideo url={null} muted volume={2} />)
    expect(v.muted).toBe(true)
    expect(v.volume).toBe(1)
  })
})
