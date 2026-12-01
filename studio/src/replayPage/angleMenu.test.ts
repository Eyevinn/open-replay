import { describe, expect, it } from 'vitest'
import { menuPosition, nextCamera } from './angleMenuLogic'

const cams = [
  { streamId: 'a', label: 'A' },
  { streamId: 'b', label: 'B' },
  { streamId: 'c', label: 'C' },
]

describe('nextCamera', () => {
  it('takes the camera after the current one, and wraps round after the last', () => {
    expect(nextCamera(cams, 'a')?.streamId).toBe('b')
    expect(nextCamera(cams, 'c')?.streamId).toBe('a')
  })
  it('takes the first when the current camera is not in the group', () => {
    expect(nextCamera(cams, 'gone')?.streamId).toBe('a')
  })
  it('has none when there is no other camera', () => {
    expect(nextCamera([], 'a')).toBeNull()
    expect(nextCamera([cams[0]!], 'a')).toBeNull()
  })
})

describe('menuPosition', () => {
  const win = { width: 1000, height: 800 }
  it('sits just under the button', () => {
    expect(menuPosition({ left: 100, bottom: 50 }, { width: 180, height: 120 }, win, 1)).toEqual({ left: 100, top: 52 })
  })
  it('divides the button\'s zoomed position by the page zoom', () => {
    expect(menuPosition({ left: 100, bottom: 50 }, { width: 180, height: 120 }, win, 0.5)).toEqual({ left: 200, top: 102 })
  })
  it('stays inside the window, and opens upward-clamped near the bottom', () => {
    expect(menuPosition({ left: 990, bottom: 700 }, { width: 180, height: 120 }, win, 1)).toEqual({ left: 816, top: 676 })
  })
})
