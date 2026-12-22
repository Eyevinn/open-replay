import type { AudioChannel, Clip, PlaylistItem } from '../model'
import { channelText } from './channelSelectorLogic'
import { channelsPlayed } from './playlistTabLogic'

/**
 * The channel selector (ADR-0022), shared by a playlist entry and a clip row: one button per audio channel of the camera, labelled with the
 * channel's saved name or label, on when its index is in the list `what` plays (a clip or an entry; with no list, its `audio` flag decides). A camera with fewer than two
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
        const { text, named, title, aria } = channelText(ch)
        return (
          <button key={ch.index} type="button" className={`ck${named ? ' named' : ''}${on ? ' on' : ''}`} role="checkbox" aria-checked={on} aria-label={aria} title={title} onClick={(e) => (e.stopPropagation(), onToggle(ch.index, all))}>
            {text}
          </button>
        )
      })}
    </div>
  )
}
