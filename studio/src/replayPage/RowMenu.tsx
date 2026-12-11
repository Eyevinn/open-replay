import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { menuPosition } from './angleMenuLogic'
import { RpIcon } from './overlays'
import './rowMenu.css'

const zoomOf = (el: HTMLElement): number => {
  const z = parseFloat((el.closest('.rp') as HTMLElement | null)?.style.zoom ?? '')
  return z > 0 ? z : 1
}

/**
 * The three-dot menu of a playlist row (ADR-0016): "Remove from playlist" in red, no confirmation (the row's Undo bar is the way back).
 * On the playing row the item is greyed out with the hint "Playing now". A click outside or Escape closes it; clicks in it never reach the row.
 */
export function RowMenu({ playing, onRemove, label = 'More' }: { playing: boolean; onRemove: () => void; label?: string }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const root = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!open || !button.current || !menu.current) return setPos(null)
    const b = button.current.getBoundingClientRect()
    const m = menu.current.getBoundingClientRect()
    const z = zoomOf(button.current)
    setPos(menuPosition(b, { width: m.width / z, height: m.height / z }, { width: window.innerWidth, height: window.innerHeight }, z))
  }, [open])

  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    const down = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) close()
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close()
    }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', esc, true)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', esc, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [open])

  const style: CSSProperties = pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: 'hidden' }
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()
  return (
    <span ref={root} className="rowmenu" onClick={stop} onDoubleClick={stop}>
      <button ref={button} type="button" className="more" title="More" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <RpIcon name="more" />
      </button>
      {open && (
        <div ref={menu} className="angmenu rmenu" role="menu" aria-label="Row" style={style}>
          <button
            type="button"
            role="menuitem"
            className="danger"
            disabled={playing}
            title={playing ? 'Playing now' : undefined}
            onClick={() => {
              setOpen(false)
              onRemove()
            }}
          >
            Remove from playlist
            {playing && <span className="hint">Playing now</span>}
          </button>
        </div>
      )}
    </span>
  )
}
