import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TimesFooter } from './TimesFooter'

describe('TimesFooter (#131)', () => {
  it('no segments: one grey track, no fill', () => {
    const { container } = render(<TimesFooter segments={[]} total={0} played={0} left={0} playing={false} />)
    expect(container.querySelectorAll('.tseg .s')).toHaveLength(1)
    expect(container.querySelector('.tseg b')).toBeNull()
    expect(container.textContent).toBe('Played00:00Left00:00|Total00:00')
  })
})
