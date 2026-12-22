import { afterEach, describe, expect, it } from 'vitest'
import { clampSplit, DEFAULT_SHARE, handleShows, loadSplit, MIN_RIGHT_SIDE, minRight, percentLabel, saveSplit, shareFromDrag, shareFromKey, splitColumns, splitRoom, transportMinLeft, isHeld, KEY_STEP, MIN_LIST, MIN_TILE_ROW, minCameraRow, minUpper, rowHandleShows, SPLIT_KEYS, TILE_ROW } from './splitLogic'

afterEach(() => localStorage.clear())

describe('the saved split', () => {
  it('is null without storage, for text and for anything outside 0 to 1', () => {
    expect(loadSplit()).toBeNull()
    for (const bad of ['abc', '0', '1', '-0.2', '1.5', '  ']) {
      localStorage.setItem('open-replay.replay.split', bad)
      expect(loadSplit(), bad).toBeNull()
    }
  })
  it('keeps a fraction, and null forgets it', () => {
    saveSplit(0.62)
    expect(loadSplit()).toBe(0.62)
    saveSplit(null)
    expect(loadSplit()).toBeNull()
  })
  it('the default is left 1.58 : right 1', () => {
    expect(DEFAULT_SHARE * 2.58).toBeCloseTo(1.58, 10)
  })
})

describe('splitRoom', () => {
  it('is the width less the gap', () => expect(splitRoom(1396, false)).toBe(1384))
  it('also leaves out the Speed column and its gap when it is a column of its own', () => expect(splitRoom(1396, true)).toBe(1312))
})

describe('transportMinLeft', () => {
  it('adds the buttons, the gaps between them and what is around the row', () => expect(transportMinLeft([40, 60, 50], 6, 100)).toBe(262))
  it('rounds up and ignores a negative chrome', () => expect(transportMinLeft([10.2], 6, -5)).toBe(11))
  it('an empty row needs nothing but its chrome', () => expect(transportMinLeft([], 6, 30)).toBe(30))
})

describe('minRight', () => {
  it('adds the tabs, the gaps between them and the column padding when that is over the floor', () => expect(minRight([150, 160, 170], 6, 60)).toBe(150 + 160 + 170 + 12 + 60))
  it('is never under the 440 floor', () => expect(minRight([100, 100], 6, 20)).toBe(440))
  it('no tab row needs only the floor, and the row rounds up', () => {
    expect(minRight([], 6, 30)).toBe(440)
    expect(minRight([200.2, 200], 6, 40)).toBe(447)
  })
  it('the clamp stops at the measured width', () => {
    const r = minRight([200, 200, 200], 6, 60)
    const c = clampSplit(0.95, 1500, 780, r)
    expect(c.stop).toBe('right')
    expect(c.share * 1500).toBeCloseTo(1500 - r, 6)
  })
})

describe('clampSplit', () => {
  const room = 1300
  it('leaves a share inside both minimums as it is', () => expect(clampSplit(0.6, room, 780, 440)).toEqual({ share: 0.6, stop: null }))
  it('stops at the left minimum', () => expect(clampSplit(0.2, room, 780, 440)).toEqual({ share: 780 / room, stop: 'left' }))
  it('stops at the right minimum (440)', () => {
    expect(MIN_RIGHT_SIDE).toBe(440)
    const c = clampSplit(0.95, room, 780, 440)
    expect(c.stop).toBe('right')
    expect(c.share * room).toBeCloseTo(860, 6)
  })
  it('is exactly on a stop without counting it as past it', () => {
    expect(clampSplit(860 / room, room, 780, 440).stop).toBeNull()
  })
  it('a room too small for both minimums shares it in their proportion', () => {
    const c = clampSplit(0.9, 1000, 780, 440)
    expect(c.share).toBeCloseTo(780 / 1220, 10)
    expect(c.stop).toBeNull()
  })
  it('no room measured: the share stays', () => expect(clampSplit(0.7, 0, 780, 440)).toEqual({ share: 0.7, stop: null }))
  it('does not change a saved value: it returns a new one and leaves the input', () => {
    const saved = 0.9
    clampSplit(saved, room, 780, 440)
    expect(saved).toBe(0.9)
  })
})

describe('drag and keys', () => {
  it('a drag adds the pointer movement to the left width', () => expect(shareFromDrag(600, 100, 1, 1000)).toBeCloseTo(0.7, 10))
  it('divides the movement by the zoom: at 0.5 a 50 px move is 100 design px', () => expect(shareFromDrag(600, 50, 0.5, 1000)).toBeCloseTo(0.7, 10))
  it('a drag to the left narrows it', () => expect(shareFromDrag(600, -100, 1, 1000)).toBeCloseTo(0.5, 10))
  it('a bad zoom counts as 1; no room gives 0', () => {
    expect(shareFromDrag(600, 100, 0, 1000)).toBeCloseTo(0.7, 10)
    expect(shareFromDrag(600, 100, 1, 0)).toBe(0)
  })
  it('a key moves the left side by the step in design px', () => {
    expect(shareFromKey(600, 20, 1000)).toBeCloseTo(0.62, 10)
    expect(shareFromKey(600, -20, 1000)).toBeCloseTo(0.58, 10)
  })
})

describe('labels and columns', () => {
  it('shows whole percentages that add up to 100', () => {
    expect(percentLabel(0.62)).toBe('62 / 38')
    expect(percentLabel(DEFAULT_SHARE)).toBe('61 / 39')
    expect(percentLabel(0.625)).toBe('63 / 37')
  })
  it('splitColumns adds up to 100 fr', () => {
    for (const s of [0.3, DEFAULT_SHARE, 0.68, 0.1234567]) {
      const [l, r] = splitColumns(s)
      expect(parseFloat(l) + parseFloat(r)).toBeCloseTo(100, 6)
    }
    expect(splitColumns(0.5)).toEqual(['50fr', '50fr'])
  })
})

describe('handleShows', () => {
  const on = { library: true, output: true }
  it('shows with a panel on each side', () => {
    expect(handleShows(on, false, false)).toBe(true)
    expect(handleShows({ library: true, output: false }, false, false)).toBe(true)
    expect(handleShows({ library: false, output: true }, false, false)).toBe(true)
  })
  it('not with one column, in a popped-out window or at phone width', () => {
    expect(handleShows({ library: false, output: false }, false, false)).toBe(false)
    expect(handleShows(on, true, false)).toBe(false)
    expect(handleShows(on, false, true)).toBe(false)
  })
})

describe('the upper / lower splits (#257)', () => {
  it('each side is saved and read back under its own key, next to the left / right one', () => {
    expect(SPLIT_KEYS).toEqual({ columns: 'open-replay.replay.split', left: 'open-replay.replay.split.left', right: 'open-replay.replay.split.right' })
    saveSplit(0.7, SPLIT_KEYS.left)
    expect(loadSplit(SPLIT_KEYS.left)).toBe(0.7)
    expect(loadSplit(SPLIT_KEYS.right)).toBeNull()
    expect(loadSplit()).toBeNull()
    saveSplit(null, SPLIT_KEYS.left)
    expect(loadSplit(SPLIT_KEYS.left)).toBeNull()
  })
  it('a held position reads as a share and says it is held; a saved one is not', () => {
    saveSplit(0.6, SPLIT_KEYS.right, true)
    expect(loadSplit(SPLIT_KEYS.right)).toBe(0.6)
    expect(isHeld(SPLIT_KEYS.right)).toBe(true)
    saveSplit(0.6, SPLIT_KEYS.right)
    expect(isHeld(SPLIT_KEYS.right)).toBe(false)
  })
  it('the upper part may shrink by what the picture can give up, and by nothing when it can give up none', () => {
    expect(minUpper(600, 400, 258.75)).toBe(459)
    expect(minUpper(600, 0, 258.75)).toBe(600)
    expect(minUpper(600, 200, 258.75)).toBe(600)
  })
  it('the Cameras keep one row of tiles: a tile at its own size, or each row of the scaled strip', () => {
    expect(minCameraRow(null, 115)).toBe(115)
    expect(minCameraRow(null, 0)).toBe(TILE_ROW)
    expect(minCameraRow({ height: 150, tile: 150 }, 150)).toBe(MIN_TILE_ROW)
    expect(minCameraRow({ height: 300, tile: 150 }, 150)).toBe(2 * MIN_TILE_ROW)
    expect(minCameraRow({ height: 0, tile: 0 }, 0)).toBe(MIN_TILE_ROW)
    expect(MIN_LIST).toBeGreaterThan(0)
  })
  it('a small window clamps the saved position to the minimums, and the key step is the same', () => {
    expect(clampSplit(0.9, 600, 300, 150).share).toBeCloseTo(450 / 600, 10)
    expect(clampSplit(0.1, 600, 300, 150).share).toBeCloseTo(300 / 600, 10)
    expect(shareFromKey(400, KEY_STEP, 800)).toBeCloseTo(420 / 800, 10)
  })
  it('the handle needs both parts of its side, a desktop window and no popped-out window', () => {
    const all = { cameras: true, library: true, output: true }
    expect(rowHandleShows('left', all, false, false)).toBe(true)
    expect(rowHandleShows('right', all, false, false)).toBe(true)
    expect(rowHandleShows('left', { ...all, cameras: false }, false, false)).toBe(false)
    expect(rowHandleShows('right', { ...all, output: false }, false, false)).toBe(false)
    expect(rowHandleShows('right', { ...all, library: false }, false, false)).toBe(false)
    for (const side of ['left', 'right'] as const) {
      expect(rowHandleShows(side, all, true, false)).toBe(false)
      expect(rowHandleShows(side, all, false, true)).toBe(false)
    }
  })
})
