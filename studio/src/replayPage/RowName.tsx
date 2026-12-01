import { useEffect, useRef } from 'react'
import type { Clip } from '../model'
import { actions } from '../state/store'
import { toast } from './overlays'

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** A clip's name that turns into a field on double-click (Enter or clicking away saves with the toast "Renamed to <name>", Esc cancels). */
export function RowName({ clip, editing, onEdit, onDone, tip = 'Double-click the name to rename' }: { clip: Clip; editing: boolean; onEdit: () => void; onDone: () => void; tip?: string }) {
  const done = useRef(false)
  useEffect(() => {
    if (editing) done.current = false
  }, [editing])
  if (!editing) {
    return (
      <div className="n" title={tip} onDoubleClick={(e) => (e.stopPropagation(), onEdit())}>
        {clip.name}
      </div>
    )
  }
  const finish = (text: string, save: boolean) => {
    if (done.current) return
    done.current = true
    onDone()
    const name = text.trim()
    if (!save || !name || name === clip.name) return
    actions.renameClip(clip.id, name).then(
      () => toast(`Renamed to ${name}`),
      (e: unknown) => toast(`Could not rename the clip: ${why(e)}`),
    )
  }
  return (
    <input
      className="nedit"
      autoFocus
      aria-label="Clip name"
      defaultValue={clip.name}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation() // typing in a field never triggers page shortcuts
        if (e.key === 'Enter') finish(e.currentTarget.value, true)
        else if (e.key === 'Escape') finish('', false)
      }}
      onBlur={(e) => finish(e.currentTarget.value, true)}
    />
  )
}
