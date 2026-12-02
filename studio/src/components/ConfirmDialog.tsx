import { useEffect, useRef } from 'react'

/** A small yes/no box. The shared dialog component is #2's; this one only serves Stop replay. */
export function ConfirmDialog({ text, confirmLabel, cancelLabel = 'Cancel', busy, onConfirm, onCancel }: { text: string; confirmLabel: string; cancelLabel?: string; busy?: boolean; onConfirm: () => void; onCancel: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    cancel.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])
  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="alertdialog" aria-modal="true" aria-label={text}>
        <p>{text}</p>
        <div className="btn-row">
          <button ref={cancel} onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button className="danger" onClick={onConfirm} disabled={busy}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
