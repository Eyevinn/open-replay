import { useEffect, useRef } from 'react'
import { actions } from '../state/store'
import { MARK_NAME_MAX, markLabel, type NumberedMark } from './marksLogic'
import { toast } from './overlays'

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * A mark's name that turns into a field on double-click, like `RowName` for a clip: Enter or clicking away saves
 * ("Renamed to <name>"), Esc cancels. Unlike a clip, saving an empty field clears the name and the row reads
 * `Mark <n>` again (the toast then says "Renamed to Mark <n>").
 */
export function MarkName({ mark, editing, onEdit, onDone }: { mark: Pick<NumberedMark, 'n' | 'name'> & { id: string }; editing: boolean; onEdit: () => void; onDone: () => void }) {
  const done = useRef(false)
  useEffect(() => {
    if (editing) done.current = false
  }, [editing])
  if (!editing) {
    return (
      <span className="nm" title="Double-click the name to rename" onDoubleClick={(e) => (e.stopPropagation(), onEdit())}>
        {markLabel(mark)}
      </span>
    )
  }
  const finish = (text: string, save: boolean) => {
    if (done.current) return
    done.current = true
    onDone()
    const name = text.trim()
    if (!save || name === (mark.name ?? '')) return
    actions.renameMark(mark.id, name).then(
      () => toast(`Renamed to ${markLabel({ n: mark.n, name })}`),
      (e: unknown) => toast(`Could not rename the mark: ${why(e)}`),
    )
  }
  return (
    <input
      className="nedit"
      autoFocus
      aria-label="Mark name"
      maxLength={MARK_NAME_MAX}
      placeholder={`Mark ${mark.n}`}
      defaultValue={mark.name ?? ''}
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
