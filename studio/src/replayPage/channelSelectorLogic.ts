import type { AudioChannel } from '../model'

/**
 * What a track button says (#255): the name from Settings > Sound, else the label from the recording, else `A<n>`.
 * `named` is true when the text is a word rather than the number, so it gets the UI font and the room to be read.
 */
export function channelButton(ch: AudioChannel): { text: string; named: boolean; title: string; ariaLabel: string } {
  const number = `A${ch.index + 1}`
  const word = ch.name?.trim() || ch.label.trim()
  if (!word) return { text: number, named: false, title: number, ariaLabel: `Channel ${number}` }
  return { text: word, named: true, title: `${number}: ${word}`, ariaLabel: `Channel ${word} (${number})` }
}
