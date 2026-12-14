import { beforeEach, describe, expect, it } from 'vitest'
import { dbToVolume, loadSoundPrefs, loadViewMode, saveSound, saveViewMode, saveVolumeDb } from './viewerPrefs'

beforeEach(() => localStorage.clear())

describe('the remembered sound settings', () => {
  it('start with sound on at -6 dB', () => expect(loadSoundPrefs()).toEqual({ on: true, volumeDb: -6 }))
  it('keep the switch and the volume', () => {
    saveSound(false)
    saveVolumeDb(-20)
    expect(loadSoundPrefs()).toEqual({ on: false, volumeDb: -20 })
  })
  it('keep 0 dB as 0, not as the default', () => {
    saveVolumeDb(0)
    expect(loadSoundPrefs().volumeDb).toBe(0)
  })
  it('ignore a value that is not a number, and clamp one out of range', () => {
    localStorage.setItem('open-replay.replay.volumeDb', 'loud')
    expect(loadSoundPrefs().volumeDb).toBe(-6)
    localStorage.setItem('open-replay.replay.volumeDb', '-90')
    expect(loadSoundPrefs().volumeDb).toBe(-40)
  })
})

describe('dbToVolume', () => {
  it('is 1 at 0 dB, about half at -6 dB and 0 at the bottom of the slider', () => {
    expect(dbToVolume(0)).toBe(1)
    expect(dbToVolume(-6)).toBeCloseTo(0.501, 3)
    expect(dbToVolume(-40)).toBe(0)
  })
})

describe('the remembered view', () => {
  it('is PRV only by default', () => expect(loadViewMode()).toBe('prv'))
  it('keeps the choice under an open-replay.replay key', () => {
    saveViewMode('prv')
    expect(loadViewMode()).toBe('prv')
    expect(localStorage.getItem('open-replay.replay.view')).toBe('prv')
  })
  it('falls back to PRV only on a value it does not know', () => {
    localStorage.setItem('open-replay.replay.view', 'quad')
    expect(loadViewMode()).toBe('prv')
  })
})
