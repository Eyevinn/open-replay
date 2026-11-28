import { describe, expect, it } from 'vitest'
import { angleText, clipTagText, lenOf, liveTagText } from './viewerText'

const base = { live: false, speed: 0, behindMs: 3000, clip: false, cued: false }

describe('lenOf', () => {
  it('is mm:ss, and hh:mm:ss once there are hours', () => {
    expect(lenOf(3)).toBe('00:03')
    expect(lenOf(75)).toBe('01:15')
    expect(lenOf(3599.6)).toBe('01:00:00')
    expect(lenOf(3723)).toBe('01:02:03')
  })
  it('never goes negative', () => expect(lenOf(-4)).toBe('00:00'))
})

describe('the live tag', () => {
  it('says LIVE when live', () => expect(liveTagText({ ...base, live: true, speed: 1 })).toBe('LIVE'))
  it('says Paused with a minus sign (U+2212) and a middle dot (U+00B7)', () => {
    expect(liveTagText(base)).toBe('Paused · −00:03')
  })
  it('says Replay and the speed in percent while playing', () => {
    expect(liveTagText({ ...base, speed: 0.5, behindMs: 12000 })).toBe('Replay 50% · −00:12')
  })
  it('says Clip with U+25C0 for backwards', () => {
    expect(liveTagText({ ...base, speed: -1, clip: true })).toBe('Clip ◀ 100% · −00:03')
  })
  it('says Cued while paused with a cue', () => expect(liveTagText({ ...base, cued: true })).toBe('Cued · −00:03'))
  it('switches to hours', () => expect(liveTagText({ ...base, behindMs: 3_723_000 })).toBe('Paused · −01:02:03'))
  it('leaves the distance out while it is unknown, and the tag out while nothing is known', () => {
    expect(liveTagText({ ...base, behindMs: null })).toBe('Paused')
    expect(liveTagText({ ...base, live: null, speed: null })).toBeNull()
  })
})

describe('angleText', () => {
  it('uses one decimal for a whole speed and two otherwise, with an en dash', () => {
    expect(angleText('Camera 2', 1)).toBe('Angle: Camera 2 – 1.0x')
    expect(angleText('Camera 2', 0.5)).toBe('Angle: Camera 2 – 0.50x')
    expect(angleText('Camera 2', -1)).toBe('Angle: Camera 2 – -1.0x')
    expect(angleText('Camera 2', 2)).toBe('Angle: Camera 2 – 2.0x')
  })
  it('has a dash when the camera is not known', () => expect(angleText(null, 1)).toBe('Angle: – – 1.0x'))
})

describe('the clip tag', () => {
  it('is empty without a clip', () => expect(clipTagText(null, null)).toBe(''))
  it('names an edited clip and its length', () => expect(clipTagText({ name: 'Goal', lengthMs: 4200 }, null)).toBe('Editing · Goal · 4.2 s'))
  it('names the place in a playlist, counting from 1', () => expect(clipTagText({ name: 'Goal', lengthMs: 4200 }, { index: 1, total: 5 })).toBe('Playlist 2/5 · Goal'))
})
