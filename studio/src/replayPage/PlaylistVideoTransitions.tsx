import type { Playlist } from '../model'
import { actions } from '../state/store'
import { hasOwnTransition } from './transitionFieldsModel'
import { useVideoTransitionNote } from './useTransitionNote'
import { VideoFields, type ShownVideo } from './VideoFields'
import { VIDEO_ENTRY_KEYS, entryVideo, playlistVideo, usesSetting, type VideoKey } from './videoTransitionModel'

/** The open playlist's video transition, and that of the selected entries (#331). Nothing here starts, stops or cues. */
export function PlaylistVideoTransitions({ playlist, selected }: { playlist: Playlist; selected: number[] }) {
  const all = selected.map((i) => entryVideo(playlist.videoTransition, playlist.items[i]!.videoTransition))
  // A value is shown when every selected entry has it; else the field reads Mixed.
  const values: ShownVideo = Object.fromEntries(VIDEO_ENTRY_KEYS.map((k) => [k, all.every((v) => v[k] === all[0]?.[k]) ? all[0]?.[k] : undefined]))
  const own = new Set<VideoKey>(selected.flatMap((i) => Object.keys(playlist.items[i]!.videoTransition ?? {}) as VideoKey[]))
  const n = selected[0]
  const note = useVideoTransitionNote()
  return (
    <>
      {note && <p className="muted small">{note}</p>}
      <h4>Playlist</h4>
      <VideoFields key={playlist.id} values={playlistVideo(playlist.videoTransition)} onChange={(p) => actions.setPlaylistVideoTransition(playlist.id, p)} />
      {selected.length === 0 ? (
        <p className="muted small">Select entries to give them their own transition.</p>
      ) : (
        <>
          <h4>{selected.length === 1 ? `Into entry ${n! + 1}, from the entry before it` : `Into each of ${selected.length} selected entries, from the entry before it`}</h4>
          <VideoFields
            key={`${playlist.id}:${selected.join(',')}`}
            values={values}
            onChange={(p) => actions.setItemsVideoTransition(playlist.id, selected, p)}
            entry={{
              own,
              onReset: (k) => actions.resetItemsVideoTransition(playlist.id, selected, k),
              off: (k) => all.some((v) => !usesSetting(v.type, k)),
            }}
          />
          <button type="button" disabled={!selected.some((i) => hasOwnTransition(playlist.items[i]!.videoTransition))} onClick={() => actions.resetItemsVideoTransition(playlist.id, selected)}>
            Use the playlist's video settings
          </button>
        </>
      )}
    </>
  )
}
