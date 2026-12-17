import type { AudioChannel, Clip, PlaylistItem } from '../model'
import { channelsPlayed } from './playlistTabLogic'

/**
 * The channel selector (ADR-0022), shared by a playlist entry and a clip row: one button per audio channel of the camera, labelled from the
 * channel, on when its index is in the list `what` plays (a clip or an entry; with no list, its `audio` flag decides). A camera with fewer than two
 * channels shows nothing (`slot`: an empty box stays, for a grid row that has a column for it). `onToggle` gets the channel and the camera's channel indices.
 */
export function ChannelSelector({ channels, what, onToggle, slot = false }: { channels: AudioChannel[]; what: Pick<Clip | PlaylistItem, 'audio' | 'audioChannels'>; onToggle: (channel: number, all: number[]) => void; slot?: boolean }) {
  if (channels.length < 2) return slot ? <div className="trks" /> : null
  const all = channels.map((c) => c.index)
  const played = channelsPlayed(what, all)
  return (
    <div className="trks">
      {channels.map((ch) => {
        const on = played.includes(ch.index)
        const name = ch.label || String(ch.index + 1)
        return (
          <button key={ch.index} type="button" className={`ck${on ? ' on' : ''}`} role="checkbox" aria-checked={on} aria-label={`Channel ${name}`} title={`Audio channel ${name}`} onClick={(e) => (e.stopPropagation(), onToggle(ch.index, all))}>
            {name}
          </button>
        )
      })}
    </div>
  )
}
