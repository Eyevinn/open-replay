import { useEffect, useRef, useState, type RefObject } from 'react'
import { connectWhep, WHEP_CONNECT_DELAY_MS } from '../lib/whep'

/** One video over its own WebRTC connection. Reconnects when `url` changes; an empty `url` shows nothing. */
export function WhepVideo({
  url,
  label,
  className,
  videoRef,
  muted = true,
  volume = 1,
  shown = true,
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
}) {
  const own = useRef<HTMLVideoElement>(null)
  const ref = videoRef ?? own
  const [error, setError] = useState<string | null>(null)
  const want = useRef({ muted, volume })
  want.current = { muted, volume }
  const retrySound = useRef<(() => void) | null>(null)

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
    setError(null)
    if (!url) {
      if (ref.current) ref.current.srcObject = null
      return
    }
    let stop: (() => void) | undefined
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    // Strom's video endpoints come up a few seconds after a replay starts, so a refused connection is tried again.
    const connect = (attempt: number) => {
      connectWhep(url, (stream) => {
        if (!cancelled && ref.current && ref.current.srcObject !== stream) {
          ref.current.srcObject = stream
          start(ref.current)
        }
      })
        .then((s) => {
          if (cancelled) s()
          else {
            stop = s
            setError(null)
          }
        })
        .catch((e: Error) => {
          if (cancelled) return
          if (attempt >= 6) setError(e.message)
          else timer = setTimeout(() => connect(attempt + 1), 2500)
        })
    }
    // Wait a moment first: a connection dropped before it was ever needed is not opened at all (see whep.ts).
    timer = setTimeout(() => connect(0), WHEP_CONNECT_DELAY_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
      clearRetry()
      stop?.()
    }
  }, [url])

  // `muted` is also set as a property: React only writes the attribute, which does not follow later changes.
  useEffect(() => {
    const v = ref.current
    if (!v) return
    v.muted = muted
    v.volume = Math.min(1, Math.max(0, volume))
    if (v.srcObject && v.paused && shown) start(v)
  }, [muted, volume])

  useEffect(() => {
    const v = ref.current
    if (shown && v?.srcObject && v.paused) start(v)
  }, [shown])

  return (
    <div className={`mv-frame ${className ?? ''}`}>
      <video ref={ref as RefObject<HTMLVideoElement>} autoPlay playsInline muted={muted} className="mv-video" aria-label={label} />
      {error && <div className="mv-badge mv-badge-err">Cannot connect: {error}</div>}
    </div>
  )
}
