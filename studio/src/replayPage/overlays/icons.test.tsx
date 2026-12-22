import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ICON_PATHS, type IconName, RpIcon } from './icons'

describe('RpIcon', () => {
  it('has the 21 map icons plus markPrev, markNext, save, chevUp, chevDown, flag, lines, cards and copy', () => {
    expect(Object.keys(ICON_PATHS)).toHaveLength(30)
  })
  it('draws every icon from its path with stroke width 2', () => {
    for (const name of Object.keys(ICON_PATHS) as IconName[]) {
      if (name === 'markPrev' || name === 'markNext') continue
      const { container, unmount } = render(<RpIcon name={name} />)
      const svg = container.querySelector('svg')!
      expect(svg.getAttribute('class')).toBe('ic')
      expect(svg.getAttribute('viewBox')).toBe('0 0 24 24')
      expect(svg.getAttribute('stroke-width')).toBe('2')
      expect(svg.getAttribute('stroke')).toBe('currentColor')
      expect(svg.getAttribute('fill')).toBe('none')
      expect(svg.innerHTML.length).toBeGreaterThan(10)
      unmount()
    }
  })
  it('check keeps its own 3.2 stroke width on the path', () => {
    const { container } = render(<RpIcon name="check" />)
    expect(container.querySelector('path')!.getAttribute('stroke-width')).toBe('3.2')
  })
  it('draws the previous and next mark without stroke attributes on the svg', () => {
    for (const name of ['markPrev', 'markNext'] as const) {
      const { container, unmount } = render(<RpIcon name={name} />)
      const svg = container.querySelector('svg')!
      expect(svg.hasAttribute('stroke')).toBe(false)
      expect(svg.hasAttribute('stroke-width')).toBe(false)
      unmount()
    }
  })
  it('takes a size', () => {
    const { container } = render(<RpIcon name="plus" size={12} />)
    expect(container.querySelector('svg')!.style.width).toBe('12px')
  })
})
