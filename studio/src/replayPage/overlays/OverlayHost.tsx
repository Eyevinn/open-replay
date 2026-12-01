import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { type Anchor, cancelLayer, closeLayer, closeMenu, type Layer, type MenuItem, useOverlayState } from './overlayStore'
import { dialogPosition, dialogWidth, menuPosition } from './placement'
import './overlays.css'

/**
 * Draws the dialog, the pop-up box, the toast and the right-click menu through a portal on `document.body`, so they sit
 * outside the page frame that #1 zooms and are never scaled. Mount it once on the replay page. `.rp-ov` carries the tokens.
 */
export function OverlayHost() {
  const { layer, toast, menu } = useOverlayState()
  return createPortal(
    <div className="rp-ov">
      {layer?.kind === 'ask' && <AskDialog key={layer.id} layer={layer} />}
      {layer?.kind === 'modal' && <ModalBox key={layer.id} layer={layer} />}
      <div className={`toast${toast.show ? ' show' : ''}`} role="status">
        {toast.text}
      </div>
      {menu && <ContextMenu key={`${menu.x},${menu.y}`} x={menu.x} y={menu.y} items={menu.items} />}
    </div>,
    document.body,
  )
}

/** Centred in the window by the backdrop, or (once, when it opens) centred on the panel that was clicked. */
function usePlacement(anchor: Anchor) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!el || !anchor) return
    el.style.width = `${dialogWidth(anchor.width)}px`
    const r = el.getBoundingClientRect()
    const { left, top } = dialogPosition(anchor, r, { width: window.innerWidth, height: window.innerHeight })
    el.style.position = 'fixed'
    el.style.left = `${left}px`
    el.style.top = `${top}px`
  }, []) // placed once: a box whose content grows later grows downward
  return box
}

function Backdrop({ onBackdrop, children }: { onBackdrop: () => void; children: ReactNode }) {
  return (
    <div className="dlg show" onClick={(e) => e.target === e.currentTarget && onBackdrop()}>
      {children}
    </div>
  )
}

function AskDialog({ layer }: { layer: Extract<Layer, { kind: 'ask' }> }) {
  const { opts, onOk } = layer
  const box = usePlacement(layer.anchor)
  const input = useRef<HTMLInputElement>(null)
  const okBtn = useRef<HTMLButtonElement>(null)

  const confirm = () => {
    if (opts.input) {
      const v = input.current!.value.trim()
      if (!v) return input.current!.focus() // an empty name keeps the dialog open
      closeLayer()
      onOk(v)
    } else {
      closeLayer()
      onOk('')
    }
  }
  const confirmRef = useRef(confirm)
  confirmRef.current = confirm

  useEffect(() => {
    if (input.current) {
      input.current.focus()
      input.current.select()
    } else okBtn.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.stopPropagation()
        cancelLayer()
      } else if (e.key === 'Enter') {
        e.stopPropagation()
        e.preventDefault()
        const t = e.target
        // Enter presses the focused button (Cancel cancels, OK confirms); in the field, or with nothing focused, it confirms
        if (t instanceof HTMLButtonElement) t.click()
        else confirmRef.current()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  return (
    <Backdrop onBackdrop={cancelLayer}>
      <div className="box" role="dialog" aria-modal="true" aria-label={opts.title} ref={box}>
        <h3>{opts.title}</h3>
        {opts.text && <p>{opts.text}</p>}
        {opts.input && <input ref={input} defaultValue={opts.value ?? ''} aria-label={opts.title} />}
        <div className="rp-row">
          <button type="button" onClick={cancelLayer}>
            Cancel
          </button>
          <button type="button" ref={okBtn} className={`ok${opts.danger ? ' danger' : ''}`} onClick={confirm}>
            {opts.ok ?? 'OK'}
          </button>
        </div>
      </div>
    </Backdrop>
  )
}

function ModalBox({ layer }: { layer: Extract<Layer, { kind: 'modal' }> }) {
  const box = usePlacement(layer.anchor)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Esc in a field inside the box is the field's own (it closes only the field, as the + box's "+ Tag" does)
      if (e.target instanceof HTMLInputElement && e.target.closest('.mbox')) return
      e.stopPropagation()
      cancelLayer()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  const close = closeLayer
  const { content } = layer
  return (
    <Backdrop onBackdrop={close}>
      <div
        className="box mbox"
        role="dialog"
        aria-modal="true"
        ref={box}
        onClick={(e) => (e.target as Element).closest('[data-close]') && close()}
      >
        {typeof content === 'function' ? content({ close }) : content}
      </div>
    </Backdrop>
  )
}

function ContextMenu({ x, y, items }: { x: number; y: number; items: MenuItem[] }) {
  const el = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const m = el.current!
    const r = m.getBoundingClientRect()
    const p = menuPosition(x, y, r, { width: window.innerWidth, height: window.innerHeight })
    m.style.left = `${p.left}px`
    m.style.top = `${p.top}px`
  }, [x, y])
  useEffect(() => {
    const out = (e: PointerEvent) => {
      if (!el.current?.contains(e.target as Node)) closeMenu()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      closeMenu()
    }
    window.addEventListener('pointerdown', out, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', out, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [])
  return (
    <div className="cmenu show" role="menu" ref={el} style={{ left: x, top: y }}>
      {items.map((it, i) =>
        it === '-' ? (
          <hr key={i} />
        ) : (
          <button
            key={i}
            type="button"
            role="menuitem"
            className={it.danger ? 'danger' : undefined}
            onClick={() => {
              closeMenu() // closes the menu, then runs the item
              it.run()
            }}
          >
            {it.label}
          </button>
        ),
      )}
    </div>
  )
}
