import { useEffect, useRef, useState } from 'react'
import { LevelMeter } from '../components/LevelMeter'
import { RpIcon } from './overlays'

/** The headphone button and its mixer (#272): one strip per audio track, listen only. A press outside closes it. */
export function HeadphoneMixer({ tracks, onToggle }: { tracks: { name: string; peak: number[] | null; muted: boolean }[]; onToggle: (track: number) => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const out = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', out, true)
    return () => document.removeEventListener('pointerdown', out, true)
  }, [open])
  return (
    <div className="rp-hp" ref={box}>
      <button type="button" className="rp-hp-btn" aria-label="Headphone tracks" title="Choose the tracks you hear" aria-expanded={open} onClick={() => setOpen(!open)}>
        <RpIcon name="hp" />
        <RpIcon name="chevDown" />
      </button>
      {open && (
        <div className="rp-hp-mix" role="group" aria-label="Headphone mixer">
          {tracks.map((t, k) => (
            <div className={`rp-hp-strip${t.muted ? ' off' : ''}`} key={k}>
              <div className="rp-hp-body">
                <span className="rp-hp-name">{t.name}</span>
                <LevelMeter label={`Headphones ${t.name} level`} peak={t.peak} off={t.muted} />
              </div>
              <button type="button" className="rp-hp-m" aria-label={`Mute ${t.name} in the headphones`} aria-pressed={t.muted} onClick={() => onToggle(k)}>
                M
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
