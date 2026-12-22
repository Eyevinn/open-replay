import type { SplitSide, SplitState } from './useSplit'

const LABEL: Record<SplitSide, string> = {
  columns: 'Resize the left and right side',
  left: 'Resize the upper and lower part',
  right: 'Resize the Library and Output',
}

/**
 * The handle between the two sides (#151): the gap itself, as tall as `main`. A thin line and a grip show on hover, the line
 * is amber at a stop and a label shows the split while dragging. Focusable: Left / Right move it, Home resets.
 * On each side the gap between the upper and the lower part is a handle too (#257): the same, moved with Up / Down.
 */
export function SplitHandle({ split }: { split: SplitState }) {
  if (!split.visible) return null
  const pct = Math.round(split.now * 100)
  const rows = split.side !== 'columns'
  const at = split.edge === null ? undefined : rows ? { top: split.edge, ...split.span } : { left: split.edge }
  return (
    <div
      className={`rp-split${rows ? ' across' : ''}${split.dragging ? ' dragging' : ''}${split.atStop ? ' stop' : ''}`}
      role="separator"
      aria-orientation={rows ? 'horizontal' : 'vertical'}
      aria-label={LABEL[split.side]}
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      style={at}
      {...split.props}
    >
      <i className="grip" />
      {split.dragging && <span className="lbl">{split.label}</span>}
    </div>
  )
}
