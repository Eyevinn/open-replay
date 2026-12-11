import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useSetSpeeds } from './speedState'

describe('the set speeds follow their group on a Take', () => {
  it('PGM\'s speed goes to PRV and PRV\'s to PGM when the group on air changes', () => {
    const { result, rerender } = renderHook(({ onAir }: { onAir: 'a' | 'b' }) => useSetSpeeds({ pgm: false, prv: false }, onAir), { initialProps: { onAir: 'a' } })
    act(() => result.current.pgm.setSpeed(0.5))
    act(() => result.current.prv.setSpeed(-1))
    rerender({ onAir: 'b' })
    expect(result.current.pgm.speed).toBe(-1)
    expect(result.current.prv.speed).toBe(0.5)
    act(() => result.current.pgm.setSpeed(2)) // sets the group now on PGM
    rerender({ onAir: 'a' })
    expect(result.current.prv.speed).toBe(2)
    expect(result.current.pgm.speed).toBe(0.5)
  })
  it('a group that reaches live goes back to 1, wherever it is shown', () => {
    const { result, rerender } = renderHook(({ pgm, prv, onAir }: { pgm: boolean; prv: boolean; onAir: 'a' | 'b' }) => useSetSpeeds({ pgm, prv }, onAir), { initialProps: { pgm: false, prv: false, onAir: 'a' as 'a' | 'b' } })
    act(() => result.current.prv.setSpeed(0.25))
    rerender({ pgm: false, prv: false, onAir: 'b' }) // group b is PGM's now, with 0.25
    expect(result.current.pgm.speed).toBe(0.25)
    rerender({ pgm: true, prv: false, onAir: 'b' }) // its player reaches live
    expect(result.current.pgm.speed).toBe(1)
  })
})
