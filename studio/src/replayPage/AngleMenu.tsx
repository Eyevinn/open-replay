import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { menuPosition, type CameraChoice } from './angleMenuLogic'
import { cameraText } from './cameraLabelLogic'
import './angleMenu.css'

export interface AngleMenuProps {
  /** The group's cameras in their key order. Without any, the camera is shown as plain text. */
  cameras: readonly CameraChoice[]
  /** The stream id the clip or entry plays from now. */
  streamId: string
  /** The camera's name, when it is one of the group's. */
  name: string | undefined
  /** A camera was picked (not the current one). */
  onPick: (streamId: string) => void
  /** `+ Add another angle`. Left out: no such item. */
  onAdd?: () => void
  /** Whether the add item can be used (it needs another camera than the current one). Default true. */
  canAdd?: boolean
  /** The look: the Clips tab's rows, the Playlist tab's or the Last clip card's pill. */
  variant: 'clip' | 'entry' | 'card'
}

const zoomOf = (el: HTMLElement): number => {
  const z = parseFloat((el.closest('.rp') as HTMLElement | null)?.style.zoom ?? '')
  return z > 0 ? z : 1
}

/**
 * The camera line of a clip or entry as a small button, `<camera> ▾`, and the menu under it: the group's cameras with the current one
 * ticked, and `+ Add another angle`. The menu is `position: fixed`, so the scrolling list cannot clip it. A click or double-click in it
 * never reaches the row (no select, load or play).
 */
export function AngleMenu({ cameras, streamId, name, onPick, onAdd, canAdd = true, variant }: AngleMenuProps) {
  const cam = cameraText(name, streamId)
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const root = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  // Placed once it is in the page and has a size; not shown before that, so it does not jump.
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
      e.stopPropagation() // Esc closes the menu only: it does not also leave the open clip
      close()
    }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', esc, true)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true) // the list scrolling away from the button
    return () => {
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', esc, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [open])

  if (cameras.length === 0) {
    return (
      <span className={`cam angm-plain ${variant}${variant === 'card' ? ' lcc' : ''}`} title={cam.title}>
        {cam.text}
      </span>
    )
  }
  const style: CSSProperties = pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: 'hidden' }
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()
  return (
    <span ref={root} className={`angm ${variant}${open ? ' open' : ''}`} onClick={stop} onDoubleClick={stop}>
      <button ref={button} type="button" className="cam angbtn" title={`${cam.text}: pick the angle`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="nm" title={cam.title}>
          {cam.text}
        </span>
        <span className="car" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div ref={menu} className="angmenu" role="menu" aria-label="Angle" style={style}>
          {cameras.map((c) => {
            const on = c.streamId === streamId
            return (
              <button
                key={c.streamId}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                className={on ? 'on' : undefined}
                onClick={() => {
                  setOpen(false)
                  if (!on) onPick(c.streamId)
                }}
              >
                <span className="tick" aria-hidden="true">
                  {on ? '✓' : ''}
                </span>
                {c.label}
              </button>
            )
          })}
          {onAdd && (
            <>
              <div className="div" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="add"
                disabled={!canAdd}
                onClick={() => {
                  setOpen(false)
                  onAdd()
                }}
              >
                + Add another angle
              </button>
            </>
          )}
        </div>
      )}
    </span>
  )
}
