import { useEffect, useRef, useState, type RefObject } from 'react'
import { useTabHidden } from '../lib/tabHidden'
import { canMix, createTrackMix, type TrackMix } from '../lib/trackMix'
import { connectWhep, WHEP_CONNECT_DELAY_MS } from '../lib/whep'

/** As in Open Live: this many tries in a row, a few seconds apart, then one try every half minute, and at once when the network is back. */
export const WHEP_MAX_TRIES = 5
export const WHEP_RETRY_S = 3
export const WHEP_BACKGROUND_RETRY_MS = 30_000

/** What the viewer is told: connecting for the first time, trying again (in `seconds`), or no signal (still trying in the background). */
type Phase = { kind: 'connecting' } | { kind: 'retrying'; attempt: number; seconds: number } | { kind: 'lost'; reason: string } | { kind: 'live' }

/**
 * One video over its own WebRTC connection. Reconnects when `url` changes; an empty `url` shows nothing. A loader shows until the first
 * picture is there, and a failed or dropped connection is tried again (WHEP_MAX_TRIES, then in the background) with the state shown on it.
 * A silent video is closed while the tab has been hidden for a while, and connected again when it is shown (see tabHidden.ts).
 */
export function WhepVideo({
  url,
  label,
  className,
  videoRef,
  muted = true,
  volume = 1,
  shown = true,
  audioTracks = 0,
  gains,
}: {
  url: string | null
  label?: string
  className?: string
  videoRef?: RefObject<HTMLVideoElement | null>
  /** Silent by default (the multiview tiles); the program viewer turns the sound on. */
  muted?: boolean
  /** 0 to 1, linear. */
  volume?: number
  /** False while the screen is hidden (`display: none`); a screen that becomes shown is played again if it is paused. */
  shown?: boolean
  /** How many audio tracks the video carries apart (#272). Above 0 the sound goes through Web Audio, one gain per track, then `volume`. */
  audioTracks?: number
  /** The gain of each track, track k at index k; a track without one is heard. */
  gains?: readonly number[]
}) {
  const own = useRef<HTMLVideoElement>(null)
  const ref = videoRef ?? own
  const [phase, setPhase] = useState<Phase>({ kind: 'connecting' })
  const tracks = canMix() ? audioTracks : 0
  // With the tracks mixed in Web Audio the element itself is always silent.
  const silent = muted || tracks > 0
  const want = useRef({ muted: silent, volume })
  want.current = { muted: silent, volume }
  const mix = useRef<TrackMix | null>(null)
  const level = useRef({ gains, master: 0 })
  level.current = { gains, master: muted ? 0 : Math.min(1, Math.max(0, volume)) }
  const closeMix = () => {
    mix.current?.close()
    mix.current = null
  }
  const retrySound = useRef<(() => void) | null>(null)
  const onFrame = useRef<() => void>(() => {})
  // `muted` is what is wanted, not `v.muted`: the element is also muted while the browser refuses to autoplay the sound.
  const away = useTabHidden() && muted

  const clearRetry = () => {
    retrySound.current?.()
    retrySound.current = null
  }

  // Browsers refuse to autoplay with sound, so a stream starts muted and the wanted sound is applied after it plays.
  // If the sound itself is refused, the video keeps playing silent and the next press on the page tries again.
  const start = (v: HTMLVideoElement) => {
    const play = (): Promise<void> => {
      try {
        return Promise.resolve(v.play())
      } catch (e) {
        return Promise.reject(e)
      }
    }
    const applySound = () => {
      const w = want.current
      v.volume = Math.min(1, Math.max(0, w.volume))
      v.muted = w.muted
      if (w.muted) return
      play().catch((e: unknown) => {
        if ((e as { name?: string } | null)?.name !== 'NotAllowedError') return
        v.muted = true
        play().catch(() => {})
        if (retrySound.current) return
        const again = () => {
          clearRetry()
          applySound()
        }
        document.addEventListener('pointerdown', again)
        document.addEventListener('keydown', again)
        retrySound.current = () => {
          document.removeEventListener('pointerdown', again)
          document.removeEventListener('keydown', again)
        }
      })
    }
    v.muted = true
    play().then(applySound, () => {
      // Refused or interrupted: not a connection failure. A later change of sound or visibility plays it again.
    })
  }

  useEffect(() => {
    let kind: Phase['kind'] = 'connecting'
    const show = (p: Phase) => {
      kind = p.kind
      setPhase(p)
    }
    show({ kind: 'connecting' })
    if (!url || away) {
      if (ref.current) ref.current.srcObject = null
      return
    }
    let stop: (() => void) | undefined
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let ticker: ReturnType<typeof setInterval> | undefined
    let tries = 0 // failures in a row; a picture on screen starts it again
    let generation = 0 // an answer from a connection that has been replaced is dropped
    const clearTimers = () => {
      clearTimeout(timer)
      clearInterval(ticker)
      ticker = undefined
    }
    const drop = () => {
      closeMix()
      stop?.()
      stop = undefined
    }
    const failed = (reason: string) => {
      if (cancelled) return
      drop()
      clearTimers()
      tries++
      if (tries >= WHEP_MAX_TRIES) {
        show({ kind: 'lost', reason })
        // One try per cycle: the next failure comes straight back here instead of counting five again.
        timer = setTimeout(() => {
          tries = WHEP_MAX_TRIES - 1
          connect()
        }, WHEP_BACKGROUND_RETRY_MS)
        return
      }
      let seconds = WHEP_RETRY_S
      show({ kind: 'retrying', attempt: tries + 1, seconds })
      ticker = setInterval(() => {
        seconds = Math.max(0, seconds - 1)
        show({ kind: 'retrying', attempt: tries + 1, seconds })
      }, 1000)
      timer = setTimeout(connect, WHEP_RETRY_S * 1000)
    }
    // Strom's video endpoints come up a few seconds after a replay starts, so a refused connection is tried again.
    const connect = () => {
      if (cancelled) return
      clearTimers()
      drop()
      const mine = ++generation
      if (tries === 0) show({ kind: 'connecting' })
      else show({ kind: 'retrying', attempt: tries + 1, seconds: 0 })
      connectWhep(
        url,
        (stream, audio) => {
          if (!cancelled && generation === mine && ref.current && ref.current.srcObject !== stream) {
            ref.current.srcObject = stream
            start(ref.current)
            if (audio) {
              closeMix()
              mix.current = createTrackMix(audio)
              mix.current.set(level.current.gains, level.current.master)
            }
          }
        },
        () => {
          if (generation === mine) failed('the connection was lost')
        },
        tracks,
      )
        .then((s) => {
          if (cancelled || generation !== mine) s()
          else stop = s
        })
        .catch((e: Error) => {
          if (generation === mine) failed(e.message)
        })
    }
    onFrame.current = () => {
      tries = 0
      show({ kind: 'live' })
    }
    const online = () => {
      if (cancelled || (kind !== 'retrying' && kind !== 'lost')) return
      tries = WHEP_MAX_TRIES - 1 // one try now; if it fails the background cycle starts again
      connect()
    }
    window.addEventListener('online', online)
    // Wait a moment first: a connection dropped before it was ever needed is not opened at all (see whep.ts).
    timer = setTimeout(connect, WHEP_CONNECT_DELAY_MS)
    return () => {
      cancelled = true
      window.removeEventListener('online', online)
      onFrame.current = () => {}
      clearTimers()
      clearRetry()
      drop()
    }
  }, [url, away, tracks])

  // `muted` is also set as a property: React only writes the attribute, which does not follow later changes.
  useEffect(() => {
    const v = ref.current
    if (!v) return
    v.muted = silent
    v.volume = Math.min(1, Math.max(0, volume))
    if (v.srcObject && v.paused && shown) start(v)
  }, [silent, volume])

  useEffect(() => {
    mix.current?.set(level.current.gains, level.current.master)
  }, [muted, volume, gains?.join()])

  useEffect(() => {
    const v = ref.current
    if (shown && v?.srcObject && v.paused) start(v)
  }, [shown])

  return (
    <div className={`mv-frame ${className ?? ''}`}>
      <video ref={ref as RefObject<HTMLVideoElement>} autoPlay playsInline muted={silent} className="mv-video" aria-label={label} onPlaying={() => onFrame.current()} />
      {url && phase.kind !== 'live' && (
        <div className={`mv-loader ${phase.kind === 'lost' ? 'mv-loader-lost' : ''}`} role="status" aria-live="polite">
          {phase.kind !== 'lost' && <span className="mv-spinner" aria-hidden="true" />}
          <span className="mv-loader-text">
            {phase.kind === 'connecting' && 'Connecting…'}
            {phase.kind === 'retrying' && (phase.seconds > 0 ? `Retrying in ${phase.seconds} s (try ${phase.attempt} of ${WHEP_MAX_TRIES})` : `Retrying (try ${phase.attempt} of ${WHEP_MAX_TRIES})`)}
            {phase.kind === 'lost' && `Signal lost: ${phase.reason}. Trying again every ${WHEP_BACKGROUND_RETRY_MS / 1000} s.`}
          </span>
        </div>
      )}
    </div>
  )
}
