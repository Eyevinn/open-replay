import { mmss } from './quickLogic'

/**
 * The flat Total / Played / Left footer with a segmented progress line (#131). `segments` are the entries' lengths and
 * fills (one for the Clips tab); none draws one grey track. `playing` colours Left.
 */
export function TimesFooter({ segments, total, played, left, playing }: { segments: readonly { ms: number; fill: number }[]; total: number; played: number; left: number; playing: boolean }) {
  return (
    <div className="tfoot">
      <div className="tseg" aria-hidden="true">
        {segments.length === 0 ? (
          <i className="s" style={{ flex: 1 }} />
        ) : (
          segments.map((s, i) => (
            <i key={i} className="s" style={{ flex: s.ms }}>
              {s.fill > 0 && <b style={{ width: `${s.fill * 100}%` }} />}
            </i>
          ))
        )}
      </div>
      <div className="trow">
        <span>
          <span className="lb">Played</span>
          <span className="n" data-k="played">{mmss(played)}</span>
        </span>
        <span className="gap" />
        <span>
          <span className="lb">Left</span>
          <span className={`n${playing ? ' on' : ''}`} data-k="left">{mmss(left)}</span>
        </span>
        <span className="div">|</span>
        <span>
          <span className="lb">Total</span>
          <span className="n" data-k="total">{mmss(total)}</span>
        </span>
      </div>
    </div>
  )
}
