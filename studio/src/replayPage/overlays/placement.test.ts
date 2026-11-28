import { describe, expect, it } from 'vitest'
import { CLICK_WINDOW_MS, dialogPosition, dialogWidth, menuPosition, panelForClick } from './placement'

describe('dialogWidth', () => {
  it('is 420 px, or the panel width minus 24 px when that is smaller', () => {
    expect(dialogWidth(900)).toBe(420)
    expect(dialogWidth(444)).toBe(420)
    expect(dialogWidth(400)).toBe(376)
  })
})

describe('dialogPosition', () => {
  const win = { width: 1440, height: 880 }
  it('centres the box on the panel', () => {
    const panel = { left: 800, top: 100, width: 600, height: 400 }
    expect(dialogPosition(panel, { width: 420, height: 200 }, win)).toEqual({ left: 890, top: 200 })
  })
  it('keeps the box 8 px inside the window', () => {
    const panel = { left: 1400, top: 850, width: 40, height: 30 }
    const p = dialogPosition(panel, { width: 116, height: 300 }, win)
    expect(p.left).toBe(1440 - 116 - 8)
    expect(p.top).toBe(880 - 300 - 8)
    expect(dialogPosition({ left: -50, top: -50, width: 100, height: 100 }, { width: 100, height: 100 }, win)).toEqual({ left: 8, top: 8 })
  })
})

describe('panelForClick', () => {
  const panel = document.createElement('section')
  panel.className = 'rp-panel'
  const inner = document.createElement('button')
  panel.append(inner)
  const outside = document.createElement('div')
  document.body.append(panel, outside)

  it('finds the panel of a click less than 800 ms old', () => {
    expect(panelForClick({ target: inner, at: 1000 }, 1000 + CLICK_WINDOW_MS - 1)).toBe(panel)
  })
  it('is null (window-centred) for an old click, no click, or a click outside every panel', () => {
    expect(panelForClick({ target: inner, at: 1000 }, 1000 + CLICK_WINDOW_MS)).toBeNull()
    expect(panelForClick(null, 5)).toBeNull()
    expect(panelForClick({ target: outside, at: 1000 }, 1100)).toBeNull()
  })
})

describe('menuPosition', () => {
  const win = { width: 1000, height: 600 }
  it('leaves a menu that fits where the mouse is', () => {
    expect(menuPosition(100, 120, { width: 170, height: 80 }, win)).toEqual({ left: 100, top: 120 })
  })
  it('moves left and up to stay 8 px inside the window', () => {
    expect(menuPosition(990, 590, { width: 170, height: 80 }, win)).toEqual({ left: 1000 - 170 - 8, top: 600 - 80 - 8 })
  })
})
