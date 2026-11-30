import { VIEW_MODES, type ViewMode } from './viewerPrefs'

const LABEL: Record<ViewMode, string> = { both: 'Both', prv: 'PRV', pgm: 'PGM' }

/** The header's switch for which screens to show (#vseg). */
export function ViewSwitch({ mode, onChange }: { mode: ViewMode; onChange: (mode: ViewMode) => void }) {
  return (
    <div className="rp-vseg" id="vseg" role="group" aria-label="Which screens to show" title="Which screens to show">
      {VIEW_MODES.map((m) => (
        <button key={m} type="button" className={m === mode ? 'on' : ''} aria-pressed={m === mode} onClick={() => onChange(m)}>
          {LABEL[m]}
        </button>
      ))}
    </div>
  )
}
