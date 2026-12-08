import { useState } from 'react'
import { PANELS, type PanelId, type Shown } from './panelsLogic'
import './panelStrip.css'

/** Strip label and the full name used in the tooltips (#46), in the order of the strip. */
export const PANEL_LABEL: Record<PanelId, { label: string; name: string }> = {
  screens: { label: 'Screens', name: 'Screens' },
  speed: { label: 'Speed', name: 'Speed' },
  clip: { label: 'Clip', name: 'Replay and clip' },
  cameras: { label: 'Cameras', name: 'Cameras' },
  library: { label: 'Library', name: 'Clips and playlist' },
  output: { label: 'Output', name: 'Output' },
}

/** The header's layout button and the strip that slides out of it: one button per panel. Starts closed, and is not remembered. */
export function PanelStrip({ shown, toggle, marksOn, toggleMarks, hideMenu, toggleHideMenu, popOut }: { shown: Shown; toggle: (id: PanelId) => void; marksOn: boolean; toggleMarks: () => void; hideMenu: boolean; toggleHideMenu: () => void; popOut?: (id: PanelId) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`rp-layout${open ? ' open' : ''}`} id="layout">
      <button type="button" className="rp-layout-btn" aria-expanded={open} aria-label="Panels" title={open ? 'Hide the panel buttons' : 'Show, hide or pop out panels'} onClick={() => setOpen((o) => !o)}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="1.5" />
          <path d="M9.5 2.25v11.5M1.75 8h7.75" />
        </svg>
      </button>
      <div className="rp-strip-track">
        <div className="rp-strip" role="group" aria-label="Panels">
          {PANELS.map((id) => (
            <span key={id} className="seg">
              <button
                type="button"
                className={shown[id] ? '' : 'off'}
                aria-pressed={shown[id]}
                tabIndex={open ? 0 : -1}
                title={`${shown[id] ? 'Hide' : 'Show'} ${PANEL_LABEL[id].name} on this page`}
                onClick={() => toggle(id)}
              >
                {PANEL_LABEL[id].label}
              </button>
              {popOut && (
                <button type="button" className="pop" tabIndex={open ? 0 : -1} title={`Open ${PANEL_LABEL[id].name} in its own window`} aria-label={`Open ${PANEL_LABEL[id].name} in its own window`} onClick={() => popOut(id)}>
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                    <path d="M9 2h5v5M14 2 7.5 8.5M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5" />
                  </svg>
                </button>
              )}
            </span>
          ))}
          <button type="button" className={marksOn ? '' : 'off'} aria-pressed={marksOn} tabIndex={open ? 0 : -1} title={`${marksOn ? 'Hide' : 'Show'} the Marks tab on this page`} onClick={toggleMarks}>
            Marks
          </button>
          <button type="button" className={hideMenu ? '' : 'off'} aria-pressed={hideMenu} tabIndex={open ? 0 : -1} title={hideMenu ? 'Show the menu' : 'Hide the menu'} onClick={toggleHideMenu}>
            Hide menu
          </button>
        </div>
      </div>
    </div>
  )
}
