import { useEffect, useRef, useState } from 'react'
import { useKeyTitle } from './useShortcuts'
import type { ViewMode } from './viewerPrefs'
import type { ScreenId } from './viewScreens'

const SCREENS: ScreenId[] = ['prv', 'pgm']
const LABEL: Record<ScreenId, string> = { prv: 'PRV', pgm: 'PGM' }
/** How long the "only screen showing" shake stays, as a fallback if no animationend arrives. */
const SHAKE_MS = 400

const shows = (mode: ViewMode, s: ScreenId) => mode === 'both' || mode === s

/**
 * The header's switch for which screens to show (#vseg): one on/off toggle per screen. At least one screen always
 * shows, so the only lit toggle does nothing but shake. Turning a screen on also makes it active.
 */
export function ViewSwitch({ mode, onChange, onActivate }: { mode: ViewMode; onChange: (mode: ViewMode) => void; onActivate: (screen: ScreenId) => void }) {
  const keyTitle = useKeyTitle()
  const [shaking, setShaking] = useState<ScreenId | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const click = (s: ScreenId) => {
    const other: ScreenId = s === 'prv' ? 'pgm' : 'prv'
    if (!shows(mode, s)) {
      onChange('both')
      onActivate(s)
    } else if (mode === 'both') {
      onChange(other) // hides s; the other screen becomes active
    } else {
      setShaking(s)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setShaking(null), SHAKE_MS)
    }
  }

  return (
    <div className="rp-vseg" id="vseg" role="group" aria-label="Which screens to show" title="Which screens to show">
      {SCREENS.map((s) => {
        const on = shows(mode, s)
        const id = s === 'prv' ? 'showPrv' : 'showPgm'
        const title = !on ? keyTitle(`Show ${LABEL[s]}`, id) : mode === 'both' ? keyTitle(`Hide ${LABEL[s]}`, id) : `${LABEL[s]} is the only screen showing`
        const cls = [s, on ? 'on' : '', shaking === s ? 'shake' : ''].filter(Boolean).join(' ')
        return (
          <button key={s} type="button" className={cls} aria-pressed={on} title={title} onClick={() => click(s)} onAnimationEnd={() => setShaking(null)}>
            {LABEL[s]}
          </button>
        )
      })}
    </div>
  )
}
