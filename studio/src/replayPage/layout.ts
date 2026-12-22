// How the replay page fills the window (from docs/design/openreplaymock.html: scaleApp and fitPlayer).

export const DESIGN_WIDTH = 1440
export const DESIGN_HEIGHT = 880
/** At this width or less the panels stack, the page scrolls and the zoom is 1. */
export const PHONE_WIDTH = 700

/** The zoom that scales the whole page as one piece: never above 1, and 1 on a phone-width window. */
export function zoomFor(width: number, height: number): number {
  return width <= PHONE_WIDTH ? 1 : Math.min(1, width / DESIGN_WIDTH, height / DESIGN_HEIGHT)
}

/** The page's height in its own (zoomed) pixels, so that it still fills the window. */
export const appHeightFor = (windowHeight: number, zoom: number): number => windowHeight / zoom

/** The width of one screen's level meter box (viewer.css). */
export const METER_BOX = 40
/** Both screens: the two meters and the 6 px between the screens are counted so that 16 px stay free at the sides. */
export const BOTH_MARGIN = 2 * METER_BOX + 22
/** The space between the two screens: room for the active screen's 3 px frame, 3 px outside the picture. */
export const SCREEN_GAP = 6
/** The right column (Library, Output) is never made narrower than this when the screens grow into the room under the panels. */
export const MIN_RIGHT = 560
/** The space between two panels of `main`. */
export const PANEL_GAP = 12

/**
 * The width of each screen in Both: half of what is left of the viewer. The height is 16:9 of it.
 * OPEN QUESTION (issue #40): the issue also says "never under 300 px", but at the design size (viewer 705.6 px) the
 * rule gives 293.8 and the criteria ask for about 294. The floor is left out until the issue says which one wins.
 */
export const bothScreenWidth = (viewerWidth: number): number => Math.max(0, (viewerWidth - BOTH_MARGIN) / 2)

/**
 * The width of each screen in Both with the left handle dragged (#280): the widest 16:9 picture that fits the height above
 * the handle, up to `bothScreenWidth`.
 */
export const bothWidthFromHandle = (viewerWidth: number, heightAboveHandle: number): number =>
  Math.min(bothScreenWidth(viewerWidth), (Math.max(0, heightAboveHandle) * 16) / 9)

/** A screen (`#vid` PGM, `#vid2` PRV) if it shows. One that does not stays in the page, hidden, to keep its video: it is not counted. */
export function shownScreen(app: ParentNode, selector: '#vid' | '#vid2'): HTMLElement | null {
  const el = app.querySelector<HTMLElement>(selector)
  return el && el.style.display !== 'none' ? el : null
}

interface Box {
  bottom: number
  width: number
  height: number
}

/**
 * The lowest panel of the left column that shows (Cameras, else Clip, else the top row), and the element whose bottom
 * is where its content ends (#46): the Angles tiles, the Clip panel's last child or the transport.
 */
export function lowestLeft(app: ParentNode): { panel: HTMLElement; content: Element } {
  const cameras = app.querySelector<HTMLElement>('.a-ang')
  // Each screen has its own tiles and the inactive one stays in the page, hidden (it keeps its video): measure the shown one.
  const tiles = cameras ? shownTiles(cameras) : undefined
  if (cameras) return { panel: cameras, content: tiles ?? cameras }
  const clip = app.querySelector<HTMLElement>('.a-snab')
  if (clip) return { panel: clip, content: clip.lastElementChild ?? clip }
  const top = app.querySelector<HTMLElement>('.a-top')!
  const prog = top.querySelector('#prog')
  return { panel: top, content: prog?.lastElementChild ?? top }
}

/** The height an element's content takes: its padding and border, and from its first child's top to its last child's bottom. */
export function naturalHeight(el: HTMLElement): number {
  const css = getComputedStyle(el)
  const px = (v: string) => parseFloat(v) || 0
  const kids = (Array.from(el.children) as HTMLElement[]).filter((c) => c.offsetHeight > 0 && !['absolute', 'fixed'].includes(getComputedStyle(c).position))
  const inner = kids.length ? Math.max(...kids.map((c) => c.offsetTop + c.offsetHeight)) - Math.min(...kids.map((c) => c.offsetTop)) : 0
  return inner + px(css.paddingTop) + px(css.paddingBottom) + px(css.borderTopWidth) + px(css.borderBottomWidth)
}

/** The height the upper part of the left side needs as it is now: the screens with the transport, and the Last clip panel under them. */
export function upperHeight(app: ParentNode): number {
  const prog = app.querySelector<HTMLElement>('#prog')
  const clip = app.querySelector<HTMLElement>('.a-snab')
  return (prog ? naturalHeight(prog) : 0) + (clip ? PANEL_GAP + naturalHeight(clip) : 0)
}

/** The Angles of the Cameras panel that show: each screen has its own and the inactive one stays in the page, hidden. */
export const shownTiles = (cameras: ParentNode): HTMLElement | undefined =>
  Array.from(cameras.querySelectorAll<HTMLElement>('#angles')).find((el) => el.style.display !== 'none')

/**
 * Keeps the page exactly as tall as the window: zooms it down on a small window, then sizes the program picture
 * (`#vid`, 16:9) so the bottom row ends 16 px above the bottom. Returns a function that stops it.
 * `getBoundingClientRect` reports zoomed pixels, so every measure divides by the zoom.
 */
export function startFit(app: HTMLElement): () => void {
  let zoom = 1
  // The page sits beside the side menu, so it fits the room it has, not the window's width.
  const roomWidth = () => app.parentElement?.clientWidth || window.innerWidth
  const scaleApp = (z?: number) => {
    zoom = z ?? zoomFor(roomWidth(), window.innerHeight)
    app.style.zoom = String(zoom)
    app.style.height = `${appHeightFor(window.innerHeight, zoom)}px`
  }
  const R = (el: Element): Box => {
    const r = el.getBoundingClientRect()
    return { bottom: r.bottom / zoom, width: r.width / zoom, height: r.height / zoom }
  }

  const fitPlayer = (tries = 0) => {
    if (!tries) scaleApp()
    const viewer = app.querySelector<HTMLElement>('#viewer')
    const pgm = shownScreen(app, '#vid')
    const prv = shownScreen(app, '#vid2')
    const main = app.querySelector<HTMLElement>('main')
    const v = pgm ?? prv // the screen that sets the size when one shows alone
    if (!v || !viewer || !main) return
    const both = pgm !== null && prv !== null
    if (window.innerWidth <= PHONE_WIDTH) {
      if (pgm) pgm.style.width = ''
      if (prv) prv.style.width = ''
      viewer.style.minHeight = ''
      main.style.gridTemplateColumns = ''
      return
    }
    const maxW = viewer.clientWidth - 2 * METER_BOX // room for the meter(s) (#3) and space either side of the picture
    const padB = parseFloat(getComputedStyle(main).paddingBottom) || 0
    // In Both the viewer is only as tall as the two screens and the meter box gets the same height; the room that
    // frees goes to the panels below. Alone, the picture sets the height itself.
    const sized = both ? viewer : v
    let bothW = bothScreenWidth(viewer.clientWidth)
    if (both) {
      pgm.style.width = `${bothW}px`
      prv.style.width = `${bothW}px`
    } else {
      viewer.style.minHeight = ''
    }
    // An upper / lower split (#257). `columns`: each side divides its own height. `upper`: where the left one was dragged to.
    const columns = main.hasAttribute('data-rows')
    const upper = main.dataset.upper === undefined ? null : Number(main.dataset.upper)
    const contentHeight = () => main.clientHeight - (parseFloat(getComputedStyle(main).paddingTop) || 0) - padB
    // What the default layout would have left under each column, worked out so that no handle changes it: the Both screens
    // widen by it, and with only the right side dragged the screen follows it, so each side stays on its own.
    const leftSlack = () => {
      const cameras = app.querySelector<HTMLElement>('.a-ang')
      // Without the Cameras panel the left column is stacked from the top in every layout: measure it.
      if (!cameras) return R(main).bottom - padB - 16 - R(lowestLeft(app).content).bottom
      const tiles = shownTiles(cameras)
      const strip = tiles?.querySelector<HTMLElement>('.strip')
      // The strip is scaled to the panel here: count it at the full width of the panel, as the default layout has it.
      const tilesH = !tiles ? 0 : strip && strip.offsetWidth > 0 ? (tiles.clientWidth * strip.offsetHeight) / strip.offsetWidth : tiles.offsetHeight
      const css = getComputedStyle(cameras)
      const top = (parseFloat(css.paddingTop) || 0) + (parseFloat(css.borderTopWidth) || 0)
      return contentHeight() - 16 - upperHeight(app) - PANEL_GAP - top - tilesH
    }
    // In the default layout Output starts one gap under the upper part and runs to the bottom of the page.
    const outputSlack = () => {
      const ut = app.querySelector('.a-ut')
      const last = ut?.lastElementChild
      if (!ut || !last) return Infinity
      const bottom = R(main).bottom - padB
      const box = R(ut)
      const at = R(last)
      const start = bottom - contentHeight() + upperHeight(app) + PANEL_GAP
      const inside = box.bottom - box.height // the top of the panel as it is now
      // A last child that takes the height left (the export queue) ends at the panel's padding, however tall that is.
      let utEnd = start + (at.bottom - inside)
      if (parseFloat(getComputedStyle(last).flexGrow) > 0) {
        const css = getComputedStyle(ut)
        const under = (parseFloat(css.paddingBottom) || 0) + (parseFloat(css.borderBottomWidth) || 0)
        utEnd = Math.max(bottom - under, start + (at.bottom - at.height - inside))
      }
      return bottom - 16 - utEnd
    }
    const slackNow = () => {
      if (columns) return Math.min(leftSlack(), outputSlack())
      const ut = app.querySelector('.a-ut')
      const utEnd = ut && ut.lastElementChild ? R(ut.lastElementChild).bottom : 0
      const low = lowestLeft(app)
      const end = R(main).bottom - padB - 16 // the room under the left column's last panel counts: that panel stretches to the bottom of the page, but the fit measures its content (the tiles), not the panel
      return Math.min(end - R(low.content).bottom, end - utEnd) // the left column's last panel must fit its content, and the Output panel
    }
    // What the screen(s) may grow by: with the left handle set, up to the handle.
    const pictureSlack = () => (upper === null ? slackNow() : (contentHeight() - PANEL_GAP) * upper - upperHeight(app))
    // In Both the screens are as wide as the left column allows, so room left under the panels is used by widening the
    // left column (the screens grow, and so do the boxes around them) instead of leaving it empty. The right column keeps a minimum.
    main.style.gridTemplateColumns = ''
    // A split the operator dragged to wins: the left side widens by itself only while the split is the default (#151).
    if (both && !main.hasAttribute('data-split')) {
      const cols = getComputedStyle(main).gridTemplateColumns.split(' ').map(parseFloat)
      if (cols.length === 2 && cols.every((c) => c > 0)) {
        const maxExtra = Math.max(0, (cols[1]! - MIN_RIGHT) / 2)
        // Widening also makes the camera tiles taller, so the gain is measured, not predicted: step until the room left
        // is small and never negative (a negative one would overflow the window and make the page rescale and flicker).
        const apply = (extra: number) => {
          main.style.gridTemplateColumns = extra > 0 ? `${Math.round(cols[0]! + extra * 2)}px minmax(0, 1fr)` : ''
          bothW = Math.round(bothScreenWidth(viewer.clientWidth))
          pgm!.style.width = `${bothW}px`
          prv!.style.width = `${bothW}px`
          viewer.style.minHeight = `${(bothW * 9) / 16}px`
          return slackNow()
        }
        let extra = 0
        let slack = apply(0)
        for (let k = 0; k < 6 && slack > 6 && extra < maxExtra; k++) {
          extra = Math.min(maxExtra, extra + ((slack * 16) / 9) * 0.5)
          slack = apply(extra)
        }
        // Over: back off until it fits.
        for (let k = 0; k < 6 && slack < 0 && extra > 0; k++) {
          extra = Math.max(0, extra + ((slack * 16) / 9) * 0.75 - 1)
          slack = apply(extra)
        }
      }
    }
    for (let i = 0; i < 4; i++) {
      const slack = pictureSlack()
      const h = R(sized).height
      if (both && upper !== null) {
        // The handle sizes both screens together; the column keeps its width and what they leave of it stays empty (#280).
        const target = bothWidthFromHandle(viewer.clientWidth, h + slack)
        const done = Math.abs(target - bothW) < 1
        bothW = target
        pgm.style.width = `${bothW}px`
        prv.style.width = `${bothW}px`
        // Written before stopping: with `data-split` nothing else rewrites a height the widening left behind.
        viewer.style.minHeight = `${(bothW * 9) / 16}px`
        if (done) break
        continue
      }
      const w = Math.max(Math.min(460, maxW), Math.min(maxW, ((h + slack) * 16) / 9)) // never narrower than 460: shrink the page instead
      if (both) {
        const target = (bothW * 9) / 16
        if (Math.abs(target - h) < 1) break
        viewer.style.minHeight = `${target}px`
      } else {
        if (Math.abs(w - R(v).width) < 1) break
        v.style.width = `${w}px`
      }
    }
    // Still taller than the window at the smallest picture: scale the page down a little more and fit again.
    const over = document.documentElement.scrollHeight - window.innerHeight
    if (over > 1 && tries < 6) {
      scaleApp((zoom * window.innerHeight) / (window.innerHeight + over))
      fitPlayer(tries + 1)
    }
  }

  const refit = () => requestAnimationFrame(() => fitPlayer())
  const main = app.querySelector('main')
  const observer = new ResizeObserver(refit)
  const viewerEl = app.querySelector('#viewer')
  if (viewerEl) observer.observe(viewerEl)
  // A switch between Both, PRV and PGM changes the screens, not the viewer's own size: fit again.
  const switches = new MutationObserver(refit)
  if (viewerEl) switches.observe(viewerEl, { attributes: true, attributeFilter: ['data-view'] })
  if (main) observer.observe(main)
  // An upper / lower handle moves inside `main`, which keeps its size: fit again when its position changes (#257).
  if (main) switches.observe(main, { attributes: true, attributeFilter: ['data-upper', 'data-rows'] })
  const card = app.querySelector('#lastC')
  if (card) observer.observe(card) // the Last clip card (#8) grows and shrinks with its rows
  window.addEventListener('resize', refit)
  refit()
  const t1 = setTimeout(() => fitPlayer(), 300) // fonts and layout settling
  const t2 = setTimeout(() => fitPlayer(), 1000)
  return () => {
    observer.disconnect()
    switches.disconnect()
    window.removeEventListener('resize', refit)
    clearTimeout(t1)
    clearTimeout(t2)
    app.style.zoom = ''
    app.style.height = ''
  }
}

/**
 * The width of each picture in a popped-out Screens window (#47): what the width allows (Both: `bothScreenWidth`; one screen:
 * the viewer minus the meter box) and what the height left for the pictures allows (16:9), whichever is smaller.
 */
export function soloPictureWidth(viewerWidth: number, availableHeight: number, both: boolean): number {
  const byWidth = both ? bothScreenWidth(viewerWidth) : viewerWidth - 2 * METER_BOX
  return Math.max(0, Math.floor(Math.min(byWidth, (Math.max(0, availableHeight) * 16) / 9)))
}

/**
 * Fits the Screens panel of a popped-out window to the window (#47): no zoom. The pictures take the width of the window and
 * leave the height the timeline and transport need, so nothing scrolls. Returns a function that stops it.
 */
export function startSoloFit(app: HTMLElement): () => void {
  const fit = () => {
    const prog = app.querySelector<HTMLElement>('#prog')
    const viewer = app.querySelector<HTMLElement>('#viewer')
    const pgm = shownScreen(app, '#vid')
    const prv = shownScreen(app, '#vid2')
    if (!prog || !viewer || (!pgm && !prv)) return
    const css = getComputedStyle(prog)
    let rest = 0
    for (const el of Array.from(prog.children)) {
      if (el === viewer) continue
      const c = getComputedStyle(el)
      rest += (el as HTMLElement).offsetHeight + (parseFloat(c.marginTop) || 0) + (parseFloat(c.marginBottom) || 0)
    }
    const inner = prog.clientHeight - (parseFloat(css.paddingTop) || 0) - (parseFloat(css.paddingBottom) || 0)
    const both = pgm !== null && prv !== null
    const w = soloPictureWidth(viewer.clientWidth, inner - rest, both)
    if (pgm) pgm.style.width = `${w}px`
    if (prv) prv.style.width = `${w}px`
  }
  const refit = () => requestAnimationFrame(fit)
  const observer = new ResizeObserver(refit)
  observer.observe(app)
  for (const el of app.querySelectorAll('#prog, #prog > *')) observer.observe(el)
  const switches = new MutationObserver(refit)
  const viewerEl = app.querySelector('#viewer')
  if (viewerEl) switches.observe(viewerEl, { attributes: true, attributeFilter: ['data-view'] })
  window.addEventListener('resize', refit)
  refit()
  const t = setTimeout(fit, 300) // fonts and layout settling
  return () => {
    observer.disconnect()
    switches.disconnect()
    window.removeEventListener('resize', refit)
    clearTimeout(t)
  }
}
