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

/** How far the meter box sits from the viewer's left edge so that the pair (meters, then picture) is centred in it. */
export const meterOffset = (viewerWidth: number, pictureWidth: number, meterWidth: number): number => Math.max(0, (viewerWidth - pictureWidth - meterWidth) / 2)

/** Both screens: the meter box (96) and the 6 px between the screens are counted so that 16 px stay free at the sides. */
export const BOTH_MARGIN = 118
/** The space between the two screens: room for the active screen's 3 px frame, 3 px outside the picture. */
export const SCREEN_GAP = 6

/**
 * The width of each screen in Both: half of what is left of the viewer. The height is 16:9 of it.
 * OPEN QUESTION (issue #40): the issue also says "never under 300 px", but at the design size (viewer 705.6 px) the
 * rule gives 293.8 and the criteria ask for about 294. The floor is left out until the issue says which one wins.
 */
export const bothScreenWidth = (viewerWidth: number): number => Math.max(0, (viewerWidth - BOTH_MARGIN) / 2)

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
  if (cameras) return { panel: cameras, content: app.querySelector('#angles') ?? cameras }
  const clip = app.querySelector<HTMLElement>('.a-snab')
  if (clip) return { panel: clip, content: clip.lastElementChild ?? clip }
  const top = app.querySelector<HTMLElement>('.a-top')!
  const prog = top.querySelector('#prog')
  return { panel: top, content: prog?.lastElementChild ?? top }
}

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
    const pgm = app.querySelector<HTMLElement>('#vid')
    const prv = app.querySelector<HTMLElement>('#vid2')
    const viewer = app.querySelector<HTMLElement>('#viewer')
    const main = app.querySelector<HTMLElement>('main')
    const v = pgm ?? prv // the screen that sets the size when one shows alone
    if (!v || !viewer || !main) return
    const both = pgm !== null && prv !== null
    const meters = viewer.querySelector<HTMLElement>('.rp-vleft')
    // meters and picture(s) are joined, and the group is centred in the panel (mockup: centerVid)
    const centre = () => {
      const pictures = both ? v.offsetWidth * 2 + SCREEN_GAP : v.offsetWidth
      if (meters) {
        meters.style.marginLeft = `${meterOffset(viewer.clientWidth, pictures, meters.offsetWidth)}px`
        // In Both the viewer is taller than the two smaller screens (it keeps the height of one big one): the meter box is as tall as the screens, centred like them.
        meters.style.height = both ? `${v.offsetHeight}px` : ''
        meters.style.alignSelf = both ? 'center' : ''
      }
    }
    if (window.innerWidth <= PHONE_WIDTH) {
      if (pgm) pgm.style.width = ''
      if (prv) prv.style.width = ''
      viewer.style.minHeight = ''
      if (meters) meters.style.marginLeft = ''
      return
    }
    const maxW = viewer.clientWidth - 96 // room for the meter box (#3) and space either side of the picture
    const padB = parseFloat(getComputedStyle(main).paddingBottom) || 0
    // In Both the viewer is as tall as one big screen would make it, so the page does not jump on a switch; the
    // two smaller screens sit in the middle of it. Alone, the picture sets the height itself.
    const sized = both ? viewer : v
    const bothW = bothScreenWidth(viewer.clientWidth)
    if (both) {
      pgm.style.width = `${bothW}px`
      prv.style.width = `${bothW}px`
    } else {
      viewer.style.minHeight = ''
    }
    for (let i = 0; i < 4; i++) {
      const ut = app.querySelector('.a-ut')
      const utEnd = ut && ut.lastElementChild ? R(ut.lastElementChild).bottom : 0
      const low = lowestLeft(app)
      const end = Math.min(R(main).bottom - padB, R(low.panel).bottom) - 16
      const slack = Math.min(end - R(low.content).bottom, end - utEnd) // the left column's last panel must fit its content, and the Output panel
      const h = R(sized).height
      const w = Math.max(Math.min(460, maxW), Math.min(maxW, ((h + slack) * 16) / 9)) // never narrower than 460: shrink the page instead
      if (both) {
        const target = Math.max((w * 9) / 16, (bothW * 9) / 16)
        if (Math.abs(target - h) < 1) break
        viewer.style.minHeight = `${target}px`
      } else {
        if (Math.abs(w - R(v).width) < 1) break
        v.style.width = `${w}px`
      }
    }
    centre()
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
  const byWidth = both ? bothScreenWidth(viewerWidth) : viewerWidth - 96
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
    const pgm = app.querySelector<HTMLElement>('#vid')
    const prv = app.querySelector<HTMLElement>('#vid2')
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
    const meters = viewer.querySelector<HTMLElement>('.rp-vleft')
    if (meters) {
      meters.style.marginLeft = `${meterOffset(viewer.clientWidth, both ? w * 2 + SCREEN_GAP : w, meters.offsetWidth)}px`
      meters.style.height = both ? `${(pgm ?? prv)!.offsetHeight}px` : ''
      meters.style.alignSelf = both ? 'center' : ''
    }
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
