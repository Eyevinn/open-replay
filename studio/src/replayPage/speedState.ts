import { useCallback, useEffect, useRef, useState } from 'react'

export interface SetSpeed {
  /** Where the cap is (Play from pause sets it back to 1): a factor, 1 is normal, negative after J. Studio state only. */
  speed: number
  /** Move the cap at once: no ramp, no pulse. For J / L, Back to live, Play from 0, and #8 and #10. */
  setSpeed: (factor: number) => void
}

/** The page's set speed. It goes back to 1 when Strom goes live by itself (`live` turning true). */
export function useSetSpeed(live: boolean | null): SetSpeed {
  const [speed, set] = useState(1)
  const setSpeed = useCallback((f: number) => set(f), [])
  const was = useRef(live === true)
  useEffect(() => {
    if (live === true && !was.current) set(1)
    was.current = live === true
  }, [live])
  return { speed, setSpeed }
}
