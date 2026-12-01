/** What a clip row shows when its camera is not one of the group's cameras. */
export const UNKNOWN_CAMERA = 'Unknown camera'

/**
 * The camera's text and its tooltip. A camera in the group shows its label (also the tooltip). One that is not
 * shows "Unknown camera", never the stream ID; the ID goes in the tooltip.
 */
export function cameraText(label: string | undefined, streamId: string): { text: string; title: string } {
  return label ? { text: label, title: label } : { text: UNKNOWN_CAMERA, title: streamId }
}
