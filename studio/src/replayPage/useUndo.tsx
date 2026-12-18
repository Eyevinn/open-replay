import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import './undo.css'

/** How long the Undo bar stays, ms (ADR-0016). */
export const UNDO_MS = 5000

/**
 * What is on offer to put back (ADR-0016), for the Undo bar: the playlist's removed entry and the cleared marks. It holds one offer; a later one
 * replaces it, and it goes by itself after `UNDO_MS`. Set it to null to take the bar away, or with a function to drop an offer that no longer applies.
 */
export function useUndoOffer<T>(): [T | null, Dispatch<SetStateAction<T | null>>] {
  const [offer, setOffer] = useState<T | null>(null)
  useEffect(() => {
    if (!offer) return
    const t = setTimeout(() => setOffer(null), UNDO_MS)
    return () => clearTimeout(t)
  }, [offer])
  return [offer, setOffer]
}

/** The bar: what was removed, and Undo. */
export function UndoBar({ text, onUndo }: { text: string; onUndo: () => void }) {
  return (
    <div className="undobar" role="status">
      <span>{text}</span>
      <button type="button" onClick={onUndo}>
        Undo
      </button>
    </div>
  )
}
