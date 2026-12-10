import type { ScreenId } from './viewScreens'

const SCREENS: ScreenId[] = ['prv', 'pgm']
const LABEL: Record<ScreenId, string> = { prv: 'PRV', pgm: 'PGM' }

/**
 * The PRV / PGM switch in the header of a popped-out window (#47): exactly one is on, and it is the screen the window's controls
 * and keys drive. Looks like the main header's switch (`rp-vseg`).
 */
export function ScreenPick({ active, onPick }: { active: ScreenId; onPick: (screen: ScreenId) => void }) {
  return (
    <div className="rp-vseg" role="group" aria-label="Which screen the controls drive" title="Which screen the controls drive">
      {SCREENS.map((s) => (
        <button key={s} type="button" className={active === s ? `${s} on` : s} aria-pressed={active === s} title={`Drive ${LABEL[s]}`} onClick={() => onPick(s)}>
          {LABEL[s]}
        </button>
      ))}
    </div>
  )
}
