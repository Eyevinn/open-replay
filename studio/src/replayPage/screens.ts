import { useMemo, useSyncExternalStore } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import type { ReplayView } from '../lib/replayV3/types'
import { useReplayView } from '../lib/replayV3/useReplayV3'
import { numberMarks, stepTarget } from './marksLogic'
import { toast } from './overlays'
import type { ClippingCtl } from './useClipping'
import { type MarksCtl, playheadT } from './useMarks'
import { type SetSpeed, useSetSpeed } from './speedState'
import type { ScreenId } from './viewScreens'

/** What a control needs of a replay client: it only sends. */
export type Sender = Pick<ReplayV3Client, 'send'>

/**
 * A client that sends nothing. PRV on a camera has no player of its own until Eyevinn/open-replay#11: its time controls
 * look the same but must not move the cameras' shared timeline, which is PGM's.
 */
export const NO_CLIENT: Sender = { send: () => Promise.resolve({ motion: null, clientRef: null, mark: null }) }

/** What the controls follow: one screen's client, view and set speed. */
export interface Driven extends SetSpeed {
  screen: ScreenId
  client: Sender
  view: ReplayView
  /** True when the controls send nothing (PRV on a camera). */
  inert: boolean
}

const never = () => () => {}

/** A client's view, or `fallback` while there is no client (a replay without clip player B). */
function useViewOf(client: ReplayV3Client | null, fallback: ReplayView): ReplayView {
  const sub = useMemo(() => (client ? client.subscribe : never), [client])
  const get = useMemo(() => (client ? client.getView : () => fallback), [client, fallback])
  return useSyncExternalStore(sub, get)
}

export interface ScreenPlayers {
  pgm: Driven
  prv: Driven
  /** The active screen's player. */
  active: Driven
}

/**
 * The two screens' own players (#41). PGM is the cameras' replay group. PRV is clip player B's replay group while a
 * clip is on PRV (`prvClip`), otherwise it is on the cameras: it then shows the shared view and sends nothing.
 * Each screen has its own set speed, which goes back to 100 % when that screen's own player reaches live.
 */
export function useScreenPlayers({ client, clientB, active, prvClip }: { client: ReplayV3Client; clientB: ReplayV3Client | null; active: ScreenId; prvClip: boolean }): ScreenPlayers {
  const pgmView = useReplayView(client)
  const bView = useViewOf(clientB, pgmView)
  const pgmSpeed = useSetSpeed(pgmView.motion.live)
  const prvOnClip = prvClip && clientB !== null
  const prvSpeed = useSetSpeed(prvOnClip ? bView.motion.live : null)
  const pgm: Driven = { screen: 'pgm', client, view: pgmView, inert: false, ...pgmSpeed }
  const prv: Driven = prvOnClip
    ? { screen: 'prv', client: clientB, view: bView, inert: false, ...prvSpeed }
    : { screen: 'prv', client: NO_CLIENT, view: pgmView, inert: true, ...prvSpeed }
  return { pgm, prv, active: active === 'prv' ? prv : pgm }
}

const sendTo = (d: Driven, cmd: Parameters<Sender['send']>[0]) =>
  void Promise.resolve(d.client.send(cmd)).catch((e: unknown) => toast(`Could not send: ${e instanceof Error ? e.message : String(e)}`))

/**
 * The marks the transport and timeline get while `d` is the active screen. PGM keeps the page's. For PRV, M, previous /
 * next and going to a mark use PRV's own `own` marks (its client and view: on a camera they send nothing). The marks
 * themselves and deleting one stay the group's. Without `own`, PRV can only go by its view.
 */
export function marksFor(d: Driven, marks: MarksCtl | undefined, own?: MarksCtl): MarksCtl | undefined {
  if (!marks || d.screen === 'pgm') return marks
  const goto = own ? own.goto : (m: { t: string }) => sendTo(d, { cmd: 'seek', to: { t: m.t }, speed: 0 })
  return {
    marks: marks.marks,
    remove: marks.remove,
    goto,
    drop: () => {
      if (d.inert) return void toast(PRV_INERT)
      own?.drop()
    },
    step: (dir) => {
      if (own) return own.step(dir)
      if (marks.marks.length === 0) return void toast('No marks yet (M)')
      const t = playheadT(d.view)
      const target = t ? stepTarget(numberMarks(marks.marks), t, dir) : null
      if (!target) return void toast('No more marks')
      goto(target)
    },
  }
}

const PRV_INERT = "PRV has no time of its own on a camera yet, so it cannot mark"
const PRV_CLIP = 'A clip cannot be loaded into PRV yet. Select PGM.'

/**
 * The clip edit the transport and timeline get while `d` is active. An open clip is PGM's, so for PRV none is open,
 * no clip bars are drawn (loading a clip into PRV is #42) and opening, leaving, trimming and re-cueing do nothing here.
 * Mark In and Mark Out are PRV's own (`own`, a second `useClipping` on PRV's client): its pending In and Out are shown,
 * and on a camera, where PRV has no time, they do nothing.
 */
export function clippingFor(d: Driven, clipping: ClippingCtl | undefined, own?: ClippingCtl): ClippingCtl | undefined {
  if (!clipping || d.screen === 'pgm') return clipping
  const mark = (f: (() => void) | undefined) => () => (d.inert || !f ? void toast(PRV_INERT) : f())
  return { ...clipping, ...noOpen(), inT: own?.inT ?? null, outT: own?.outT ?? null, clips: [], markIn: mark(own?.markIn), markOut: mark(own?.markOut) }
}

/**
 * The clip controls the Quick panel and the Clips and Playlist tabs get: PGM's as they are. For PRV, nothing opens,
 * leaves or closes a clip, so none of them can cue or affect PGM. The clips stay listed. #42 loads clips into PRV.
 */
export function panelClippingFor(d: Driven, clipping: ClippingCtl): ClippingCtl {
  return d.screen === 'pgm' ? clipping : { ...clipping, ...noOpen() }
}

/** True when a control may load a clip here; otherwise it has said why. */
export function canOpen(clipping: ClippingCtl): boolean {
  if (clipping.canOpen !== false) return true
  toast(PRV_CLIP)
  return false
}

function noOpen(): Pick<ClippingCtl, 'open' | 'canOpen' | 'openClip' | 'closeClip' | 'leave' | 'gotoMark' | 'trim' | 'preparePlay'> {
  return { open: null, canOpen: false, openClip: () => Promise.resolve(), closeClip: () => {}, leave: () => {}, gotoMark: () => {}, trim: () => {}, preparePlay: () => Promise.resolve() }
}
