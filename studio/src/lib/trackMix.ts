// The headphone sound of a screen whose audio tracks come apart (#272): one gain per track, summed, then the volume. All in this browser.

export interface TrackMix {
  /** `gains[k]` is track k's (1 when there is none); `volume` is 0 to 1 and applies to the sum. */
  set: (gains: readonly number[] | undefined, volume: number) => void
  close: () => void
}

export const canMix = (): boolean => typeof AudioContext !== 'undefined'

// One for the page: browsers allow only a few.
let shared: AudioContext | null = null

export function createTrackMix(tracks: readonly MediaStreamTrack[]): TrackMix {
  const ctx = (shared ??= new AudioContext())
  const master = ctx.createGain()
  master.gain.value = 0
  master.connect(ctx.destination)
  const inputs = tracks.map((track) => {
    const source = ctx.createMediaStreamSource(new MediaStream([track]))
    const gain = ctx.createGain()
    source.connect(gain)
    gain.connect(master)
    return { source, gain }
  })
  // A browser holds a new context until the page has been pressed.
  const resume = () => {
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
  }
  resume()
  document.addEventListener('pointerdown', resume)
  document.addEventListener('keydown', resume)
  return {
    set: (gains, volume) => {
      inputs.forEach(({ gain }, k) => {
        gain.gain.value = gains?.[k] ?? 1
      })
      master.gain.value = volume
      resume()
    },
    close: () => {
      document.removeEventListener('pointerdown', resume)
      document.removeEventListener('keydown', resume)
      for (const { source, gain } of inputs) {
        source.disconnect()
        gain.disconnect()
      }
      master.disconnect()
    },
  }
}
