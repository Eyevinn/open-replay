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

interface Box {
  bottom: number
  width: number
  height: number
}

/**
 * Keeps the page exactly as tall as the window: zooms it down on a small window, then sizes the program picture
 * (`#vid`, 16:9) so the bottom row ends 16 px above the bottom. Returns a function that stops it.
 * `getBoundingClientRect` reports zoomed pixels, so every measure divides by the zoom.
 */
export function startFit(app: HTMLElement): () => void {
  let zoom = 1
  const scaleApp = (z?: number) => {
    zoom = z ?? zoomFor(window.innerWidth, window.innerHeight)
    app.style.zoom = String(zoom)
    app.style.height = `${appHeightFor(window.innerHeight, zoom)}px`
  }
  const R = (el: Element): Box => {
    const r = el.getBoundingClientRect()
    return { bottom: r.bottom / zoom, width: r.width / zoom, height: r.height / zoom }
  }

  const fitPlayer = (tries = 0) => {
    if (!tries) scaleApp()
    const v = app.querySelector<HTMLElement>('#vid')
    const viewer = app.querySelector<HTMLElement>('#viewer')
    const main = app.querySelector<HTMLElement>('main')
    const ang = app.querySelector<HTMLElement>('.a-ang')
    const angles = app.querySelector<HTMLElement>('#angles')
    if (!v || !viewer || !main || !ang || !angles) return
    const meters = viewer.querySelector<HTMLElement>('.rp-vleft')
    // meters and picture are joined, and the pair is centred in the panel (mockup: centerVid)
    const centre = () => {
      if (meters) meters.style.marginLeft = `${meterOffset(viewer.clientWidth, v.offsetWidth, meters.offsetWidth)}px`
    }
    if (window.innerWidth <= PHONE_WIDTH) {
      v.style.width = ''
      if (meters) meters.style.marginLeft = ''
      return
    }
    const maxW = viewer.clientWidth - 96 // room for the meter box (#3) and space either side of the picture
    const padB = parseFloat(getComputedStyle(main).paddingBottom) || 0
    for (let i = 0; i < 4; i++) {
      const ut = app.querySelector('.a-ut')
      const utEnd = ut && ut.lastElementChild ? R(ut.lastElementChild).bottom : 0
      const end = Math.min(R(main).bottom - padB, R(ang).bottom) - 16
      const slack = Math.min(end - R(angles).bottom, end - utEnd) // the bottom row must fit the Angles tiles and the Output panel
      const h = R(v).height
      const w = Math.max(Math.min(460, maxW), Math.min(maxW, ((h + slack) * 16) / 9)) // never narrower than 460: shrink the page instead
      if (Math.abs(w - R(v).width) < 1) break
      v.style.width = `${w}px`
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
  if (main) observer.observe(main)
  const card = app.querySelector('#lastC')
  if (card) observer.observe(card) // the Last clip card (#8) grows and shrinks with its rows
  window.addEventListener('resize', refit)
  refit()
  const t1 = setTimeout(() => fitPlayer(), 300) // fonts and layout settling
  const t2 = setTimeout(() => fitPlayer(), 1000)
  return () => {
    observer.disconnect()
    window.removeEventListener('resize', refit)
    clearTimeout(t1)
    clearTimeout(t2)
    app.style.zoom = ''
    app.style.height = ''
  }
}
