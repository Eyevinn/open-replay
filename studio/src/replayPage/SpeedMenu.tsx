import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { menuPosition } from './angleMenuLogic'
import './speedMenu.css'

/** The speeds a clip or entry can be saved at, in menu order (ADR-0015). */
export const SPEED_CHOICES = [1, 0.5, 0.25] as const

/** `50%` for 0.5. */
export const speedText = (speed: number): string => `${Math.round(speed * 100)}%`

const zoomOf = (el: HTMLElement): number => {
  const z = parseFloat((el.closest('.rp') as HTMLElement | null)?.style.zoom ?? '')
  return z > 0 ? z : 1
}

/**
 * A clip's or entry's saved speed as plain text, `50% ⌄`, after the name. Muted at 100 %, amber and bolder at any other speed. A click opens a menu of
 * 100%, 50% and 25% with a tick on the current one; picking applies at once; a click outside or Escape closes it with no change.
 * Clicks in it never reach the row.
 */
export function SpeedMenu({ speed, onPick, label = 'Speed' }: { speed: number; onPick: (speed: number) => void; label?: string }) {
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
    <span ref={root} className="spm" onClick={stop} onDoubleClick={stop}>
      <button ref={button} type="button" className={`spmbtn ${speed === 1 ? 'muted' : 'changed'}`} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {speedText(speed)} ⌄
      </button>
      {open && (
        <div ref={menu} className="angmenu" role="menu" aria-label="Speed" style={style}>
          {SPEED_CHOICES.map((s) => {
            const on = s === speed
            return (
              <button
                key={s}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                className={on ? 'on' : undefined}
                onClick={() => {
                  setOpen(false)
                  onPick(s)
                }}
              >
                <span className="tick" aria-hidden="true">
                  {on ? '✓' : ''}
                </span>
                {speedText(s)}
              </button>
            )
          })}
        </div>
      )}
    </span>
  )
}
