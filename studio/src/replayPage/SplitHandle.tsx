import type { SplitState } from './useSplit'

/**
 * The handle between the two sides (#151): the gap itself, as tall as `main`. A thin line and a grip show on hover, the line
 * is amber at a stop and a label shows the split while dragging. Focusable: Left / Right move it, Home resets.
 */
export function SplitHandle({ split }: { split: SplitState }) {
  if (!split.visible) return null
  const pct = Math.round(split.now * 100)
  return (
    <div
      className={`rp-split${split.dragging ? ' dragging' : ''}${split.atStop ? ' stop' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the left and right side"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      style={split.edge === null ? undefined : { left: split.edge }}
      {...split.props}
    >
      <i className="grip" />
      {split.dragging && <span className="lbl">{split.label}</span>}
    </div>
  )
}
