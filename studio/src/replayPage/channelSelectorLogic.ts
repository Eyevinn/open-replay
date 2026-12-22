import type { AudioChannel } from '../model'

/**
 * What a channel's button says (ADR-0022, #255). The text is the saved name, else the recording's label, else `A<n>`; `named` is true only for a
 * saved name, which is shown in the UI font. The tooltip gives the saved name in full; the accessible name also carries a label that is shown.
 */
export function channelText({ index, label, name }: AudioChannel): { text: string; named: boolean; title: string; aria: string } {
  const number = `A${index + 1}`
  const saved = name?.trim() ?? ''
  const shown = saved || label.trim()
  return {
    text: shown || number,
    named: saved !== '',
    title: saved ? `${number}: ${saved}` : number,
    aria: shown ? `Channel ${shown} (${number})` : `Channel ${number}`,
  }
}
