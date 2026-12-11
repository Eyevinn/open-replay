import { describe, expect, it } from 'vitest'
import type { ReplayStatus } from '../lib/replayApi'
import { change } from './replayWatch'

const on = (flowId: string, onAir: 'a' | 'b' = 'a') => ({ running: true, flowId, onAir }) as unknown as ReplayStatus
const off = { running: false } as ReplayStatus

describe('what a new status means', () => {
  it('stopped: it ran and does not now', () => expect(change(on('a'), off)).toBe('stopped'))
  it('restarted: it runs on another flow', () => expect(change(on('a'), on('b'))).toBe('restarted'))
  it('taken: the same flow, the other group on air', () => expect(change(on('a', 'a'), on('a', 'b'))).toBe('taken'))
  it('started: it was stopped and runs now', () => expect(change(off, on('a'))).toBe('started'))
  it('nothing: the same flow, or nothing was running to lose', () => {
    expect(change(on('a'), on('a'))).toBeNull()
    expect(change(off, off)).toBeNull()
    expect(change(null, off)).toBeNull()
  })
})
