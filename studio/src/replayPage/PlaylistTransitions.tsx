import type { AudioTransition, Playlist } from '../model'
import { actions } from '../state/store'
import { TransitionFields, type ShownTransition } from './TransitionFields'
import { useTransitionNote } from './useTransitionNote'
import { PlaylistVideoTransitions } from './PlaylistVideoTransitions'
import { entryTransition, hasOwnTransition, playlistTransition, type TransitionKey } from './transitionFieldsModel'

/** The settings an entry can override. */
const ENTRY_KEYS = ['type', 'durationMs', 'alignment', 'offsetMs', 'curve'] as const

export type TransitionView = 'video' | 'audio'
const VIEWS = [['video', 'Video'], ['audio', 'Audio']] as const

/** The transitions panel of the Playlist tab: the video settings (#331) or the audio settings (#309), one kind at a time. */
export function PlaylistTransitions({ playlist, selected, view, onView, onClose }: { playlist: Playlist; selected: number[]; view: TransitionView; onView: (view: TransitionView) => void; onClose: () => void }) {
  return (
    <div className="tpanel" role="group" aria-label={view === 'video' ? 'Video transitions' : 'Audio transitions'}>
      <div className="thead-row">
        {VIEWS.map(([v, label]) => (
          <button key={v} type="button" aria-pressed={view === v} aria-label={`${label} transitions`} onClick={() => onView(v)}>
            {label}
          </button>
        ))}
        <button type="button" className="tclose" title="Close" aria-label="Close the transitions" onClick={onClose}>
          ×
        </button>
      </div>
      {view === 'video' ? <PlaylistVideoTransitions playlist={playlist} selected={selected} /> : <PlaylistAudioTransitions playlist={playlist} selected={selected} />}
    </div>
  )
}

/** The open playlist's audio transition, and that of the selected entries (#309). Nothing here starts, stops or cues. */
function PlaylistAudioTransitions({ playlist, selected }: { playlist: Playlist; selected: number[] }) {
  const all = selected.map((i) => entryTransition(playlist.audioTransition, playlist.items[i]!.audioTransition))
  // A value is shown when every selected entry has it; else the field reads Mixed.
  const values: ShownTransition = Object.fromEntries(ENTRY_KEYS.map((k) => [k, all.every((v) => v[k] === all[0]?.[k]) ? all[0]?.[k] : undefined]))
  const own = new Set<TransitionKey>(selected.flatMap((i) => Object.keys(playlist.items[i]!.audioTransition ?? {}) as (keyof AudioTransition)[]))
  const n = selected[0]
  const note = useTransitionNote()
  return (
    <>
      {note && <p className="muted small">{note}</p>}
      <h4>Playlist</h4>
      <TransitionFields key={playlist.id} values={playlistTransition(playlist.audioTransition)} onChange={(p) => actions.setPlaylistTransition(playlist.id, p)} />
      {selected.length === 0 ? (
        <p className="muted small">Select entries to give them their own transition.</p>
      ) : (
        <>
          <h4>{selected.length === 1 ? `Into entry ${n! + 1}, from the entry before it` : `Into each of ${selected.length} selected entries, from the entry before it`}</h4>
          <TransitionFields
            key={`${playlist.id}:${selected.join(',')}`}
            values={values}
            onChange={(p) => actions.setItemsTransition(playlist.id, selected, p)}
            entry={{
              own,
              onReset: (k) => actions.resetItemsTransition(playlist.id, selected, k as keyof AudioTransition),
              durationOff: all.some((v) => v.type === 'cut'),
              curveOff: all.some((v) => v.type !== 'mix'),
            }}
          />
          <button type="button" disabled={!selected.some((i) => hasOwnTransition(playlist.items[i]!.audioTransition))} onClick={() => actions.resetItemsTransition(playlist.id, selected)}>
            Use the playlist's audio settings
          </button>
        </>
      )}
    </>
  )
}
