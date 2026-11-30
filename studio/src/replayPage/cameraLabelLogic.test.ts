import { describe, expect, it } from 'vitest'
import { cameraText, UNKNOWN_CAMERA } from './cameraLabelLogic'

describe('cameraText', () => {
  it('shows the label of a camera in the group, also as the tooltip', () => {
    expect(cameraText('Camera 1', 'cam-1')).toEqual({ text: 'Camera 1', title: 'Camera 1' })
  })
  it('shows Unknown camera for an unknown ID and puts the ID in the tooltip', () => {
    expect(cameraText(undefined, 'cam-gone')).toEqual({ text: UNKNOWN_CAMERA, title: 'cam-gone' })
    expect(cameraText('', 'cam-gone').text).toBe('Unknown camera')
  })
})
