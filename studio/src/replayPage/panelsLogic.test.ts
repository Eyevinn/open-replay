import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadHideMenu, saveHideMenu, allShown, gridFor, gridVars, onlyShown, panelFromSegment, phoneAreas, popupName, POPUP_SIZE, loadShown, PANELS, saveShown, segmentOf, speedColumnFor, type PanelId } from './panelsLogic'

const without = (...hidden: PanelId[]) => ({ ...allShown(), ...Object.fromEntries(hidden.map((h) => [h, false])) })
const grid = (...hidden: PanelId[]) => {
  const s = without(...hidden)
  return gridFor(s, speedColumnFor(s))
}

describe('gridFor: every case of the table in #46', () => {
  const cases: [string, PanelId[], string[], string, string][] = [
    ['nothing', [], ['top pl', 'snab pl', 'ang ut'], '1.58fr 1fr', 'auto auto 1fr'],
    ['Screens', ['screens'], ['spd top pl', 'spd snab pl', 'spd ang ut'], '60px 1.58fr 1fr', 'auto auto 1fr'],
    ['Speed', ['speed'], ['top pl', 'snab pl', 'ang ut'], '1.58fr 1fr', 'auto auto 1fr'],
    ['Clip', ['clip'], ['top pl', 'ang ut'], '1.58fr 1fr', 'auto 1fr'],
    ['Cameras', ['cameras'], ['top pl', 'snab ut'], '1.58fr 1fr', 'auto 1fr'],
    ['Library', ['library'], ['top ut', 'snab ut', 'ang ut'], '1.58fr 1fr', 'auto auto 1fr'],
    ['Output', ['output'], ['top pl', 'snab pl', 'ang pl'], '1.58fr 1fr', 'auto auto 1fr'],
    ['Library and Output', ['library', 'output'], ['top', 'snab', 'ang'], '1fr', 'auto auto 1fr'],
    ['Clip and Cameras', ['clip', 'cameras'], ['top pl', 'top ut'], '1.58fr 1fr', '1fr minmax(0,auto)'],
    ['Screens, Clip, Cameras', ['screens', 'clip', 'cameras'], ['spd top pl', 'spd top ut'], '60px 1.58fr 1fr', '1fr minmax(0,auto)'],
  ]
  it.each(cases)('%s', (_n, hidden, areas, columns, rows) => {
    expect(grid(...hidden)).toEqual({ areas, columns, rows })
  })

  it('everything hidden: the transport fills the page', () => {
    expect(grid(...PANELS)).toEqual({ areas: ['top'], columns: '1fr', rows: '1fr' })
  })
  it('Screens and Speed hidden: no Speed column', () => {
    expect(grid('screens', 'speed').columns).toBe('1.58fr 1fr')
    expect(grid('screens', 'speed').areas[0]).toBe('top pl')
  })
  it('one panel left on the left (Clip): Library full height, Output under it', () => {
    expect(grid('screens', 'speed', 'cameras', 'library', 'output')).toEqual({ areas: ['top', 'snab'], columns: '1fr', rows: 'auto 1fr' })
    expect(grid('cameras', 'clip')).toEqual(grid('clip', 'cameras'))
  })
  it('one panel left on the right', () => {
    expect(grid('library')).toMatchObject({ areas: ['top ut', 'snab ut', 'ang ut'] })
    expect(grid('output', 'clip', 'cameras')).toEqual({ areas: ['top pl'], columns: '1.58fr 1fr', rows: '1fr' })
    expect(grid('library', 'clip', 'cameras')).toEqual({ areas: ['top ut'], columns: '1.58fr 1fr', rows: '1fr' })
  })
  it('as custom properties for main', () => {
    expect(gridVars(grid('clip'))).toEqual({ '--rp-cols': 'minmax(0,1.58fr) minmax(0,1fr)', '--rp-rows': 'auto 1fr', '--rp-areas': '"top pl" "ang ut"' })
  })
  it('the default page keeps minmax(0, fr) tracks', () => {
    expect(gridVars(gridFor(allShown(), speedColumnFor(allShown())))['--rp-cols']).toBe('minmax(0,1.58fr) minmax(0,1fr)')
  })
  it('wraps only fr tracks, not 60px', () => {
    const g = { areas: ['a b'], columns: '60px 1fr', rows: '1fr' }
    expect(gridVars(g)['--rp-cols']).toBe('60px minmax(0,1fr)')
  })
})

describe('the saved panel set', () => {
  afterEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })
  it('shows all by default and after garbage', () => {
    expect(loadShown()).toEqual(allShown())
    localStorage.setItem('open-replay.replay.hiddenPanels', 'not json')
    expect(loadShown()).toEqual(allShown())
    localStorage.setItem('open-replay.replay.hiddenPanels', '["nope",3,"clip"]')
    expect(loadShown()).toEqual(without('clip'))
  })
  it('round-trips', () => {
    saveShown(without('screens', 'output'))
    expect(loadShown()).toEqual(without('screens', 'output'))
  })
  it('works without storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(loadShown()).toEqual(allShown())
    expect(() => saveShown(without('clip'))).not.toThrow()
  })
})

describe('phoneAreas', () => {
  it('stacks every panel by default and leaves out the hidden ones', () => {
    expect(phoneAreas(allShown())).toBe('"top" "snab" "ang" "pl" "ut"')
    expect(phoneAreas({ ...allShown(), clip: false, library: false })).toBe('"top" "ang" "ut"')
    expect(phoneAreas({ ...allShown(), clip: false, cameras: false, library: false, output: false })).toBe('"top"')
  })
})

describe('the route of a popped-out panel (#47)', () => {
  it('maps the URL segment to a panel: viewer is Screens', () => {
    expect(panelFromSegment('viewer')).toBe('screens')
    for (const p of ['speed', 'clip', 'cameras', 'library', 'output']) expect(panelFromSegment(p)).toBe(p)
  })
  it('an unknown segment, `screens` itself or none is not a panel', () => {
    expect(panelFromSegment('nope')).toBeNull()
    expect(panelFromSegment('screens')).toBeNull()
    expect(panelFromSegment(undefined)).toBeNull()
    expect(panelFromSegment('')).toBeNull()
  })
  it('segmentOf is the inverse', () => {
    for (const p of PANELS) expect(panelFromSegment(segmentOf(p))).toBe(p)
  })
  it('has the sizes of the issue and a window name per group and panel', () => {
    expect(POPUP_SIZE).toEqual({
      screens: { width: 960, height: 600 },
      speed: { width: 180, height: 560 },
      clip: { width: 820, height: 260 },
      cameras: { width: 960, height: 280 },
      library: { width: 560, height: 780 },
      output: { width: 560, height: 260 },
    })
    expect(popupName('g1', 'speed')).toBe('or-g1-speed')
  })
  it('onlyShown shows one panel', () => {
    expect(PANELS.filter((p) => onlyShown('clip')[p])).toEqual(['clip'])
  })
})

describe('the Hide menu flag (#72)', () => {
  afterEach(() => localStorage.clear())
  it('is off when nothing is stored, also with an older saved panel list', () => {
    expect(loadHideMenu()).toBe(false)
    saveShown(without('clip'))
    expect(loadHideMenu()).toBe(false)
  })
  it('is saved and read back, under a key of its own', () => {
    saveShown(without('clip'))
    saveHideMenu(true)
    expect(loadHideMenu()).toBe(true)
    expect(JSON.parse(localStorage.getItem('open-replay.replay.hiddenPanels')!)).toEqual(['clip'])
    saveHideMenu(false)
    expect(loadHideMenu()).toBe(false)
  })
})

describe('gridFor with a split (#151)', () => {
  it('null is the default 1.58 : 1', () => expect(gridFor(allShown(), false, null).columns).toBe('1.58fr 1fr'))
  it('a share becomes two fr values of the room', () => expect(gridFor(allShown(), false, 0.62).columns).toBe('62fr 38fr'))
  it('the Speed column stays outside the share', () => {
    expect(gridFor(without('screens'), true, 0.62).columns).toBe('60px 62fr 38fr')
    expect(gridVars(gridFor(without('screens'), true, 0.62))['--rp-cols']).toBe('60px minmax(0,62fr) minmax(0,38fr)')
  })
  it('with one column the share is not used and the grid does not change', () => {
    expect(gridFor(without('library', 'output'), false, 0.62)).toEqual(gridFor(without('library', 'output'), false))
  })
  it('hiding Clip or Cameras changes the rows, not the columns', () => {
    for (const h of [['clip'], ['cameras'], ['clip', 'cameras']] as PanelId[][]) {
      const s = without(...h)
      expect(gridFor(s, speedColumnFor(s), 0.7).columns).toBe('70fr 30fr')
    }
  })
})

describe('gridFor with an upper / lower split (#257)', () => {
  it('neither side set is exactly the default grid, for every set of panels', () => {
    for (let mask = 0; mask < 64; mask++) {
      const s = without(...PANELS.filter((_, i) => mask & (1 << i)))
      expect(gridFor(s, speedColumnFor(s), 0.6, { left: null, right: null })).toEqual(gridFor(s, speedColumnFor(s), 0.6))
    }
  })
  it.each([[{ left: 0.7, right: null }], [{ left: null, right: 0.4 }], [{ left: 0.7, right: 0.4 }]])('%j: one row, a column per side', (h) => {
    expect(gridFor(allShown(), false, null, h)).toEqual({ columns: '1.58fr 1fr', rows: '1fr', areas: ['cl cr'] })
  })
  it('keeps the Speed column, the left / right split and a page with one side', () => {
    const s = without('screens')
    expect(gridFor(s, true, 0.62, { left: 0.7, right: null })).toEqual({ columns: '60px 62fr 38fr', rows: '1fr', areas: ['spd cl cr'] })
    expect(gridFor(without('library', 'output'), false, null, { left: 0.7, right: null })).toEqual({ columns: '1fr', rows: '1fr', areas: ['cl'] })
  })
})
