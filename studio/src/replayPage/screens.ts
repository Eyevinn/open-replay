import { useMemo, useSyncExternalStore } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import type { ReplayView } from '../lib/replayV3/types'
import { useReplayView } from '../lib/replayV3/useReplayV3'
import { numberMarks, stepTarget } from './marksLogic'
import { toast } from './overlays'
import type { ClippingCtl } from './useClipping'
import { type MarksCtl, playheadT } from './useMarks'
import { type SetSpeed, type SharedSpeeds, useSetSpeeds } from './speedState'
import type { ScreenId } from './viewScreens'

/** What a control needs of a replay client: it only sends. */
export type Sender = Pick<ReplayV3Client, 'send'>

/**
 * A client that sends nothing. PRV on the same group as PGM (both on the cameras) has no player of its own: its time controls
 * look the same but must not move the shared timeline, which is PGM's.
 */
export const NO_CLIENT: Sender = { send: () => Promise.resolve({ motion: null, clientRef: null, mark: null }) }

/** What the controls follow: one screen's client, view and set speed. */
export interface Driven extends SetSpeed {
  screen: ScreenId
  client: Sender
  view: ReplayView
  /** True when the controls send nothing (PRV on a camera). */
  inert: boolean
  /** The cameras' group behind PGM's strip, when `client` is a clip player that feeds program instead: Back to live lets it go and sends it live too (#204). */
  strip?: Sender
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
 * The two screens' own players (#41, ADR-0007). `client` is the player that feeds PGM now (the cameras' replay group, or a clip
 * player while a playlist or a Take has put one on program). `prvClient` is the player that feeds PRV when that is another
 * group; null when PRV shows the same group as PGM, where it can only mirror PGM's view and sends nothing.
 * Each screen has its own set speed (it follows its group on a Take), which goes back to 100 % when that screen's own player reaches live (with `speeds`, the replay's shared values, the backend does that).
 */
export function useScreenPlayers({ client, prvClient, active, onAir, stripClient, speeds }: { client: ReplayV3Client; prvClient: ReplayV3Client | null; active: ScreenId; onAir?: 'a' | 'b'; stripClient?: ReplayV3Client; speeds?: SharedSpeeds }): ScreenPlayers {
  const pgmView = useReplayView(client)
  const bView = useViewOf(prvClient, pgmView)
  const prvOwn = prvClient !== null
  // Each speed belongs to its group: after a Take (`onAir`) it goes with the group to the other screen.
  const { pgm: pgmSpeed, prv: prvSpeed } = useSetSpeeds({ pgm: pgmView.motion.live, prv: prvOwn ? bView.motion.live : null }, onAir, speeds)
  const pgm: Driven = { screen: 'pgm', client, view: pgmView, inert: false, ...(stripClient && stripClient !== client ? { strip: stripClient } : {}), ...pgmSpeed }
  const prv: Driven = prvOwn
    ? { screen: 'prv', client: prvClient, view: bView, inert: false, ...prvSpeed }
    : { screen: 'prv', client: NO_CLIENT, view: pgmView, inert: true, ...prvSpeed }
  return { pgm, prv, active: active === 'prv' ? prv : pgm }
}

const sendTo = (d: Driven, cmd: Parameters<Sender['send']>[0]) =>
  void Promise.resolve(d.client.send(cmd)).catch((e: unknown) => toast(`Could not send: ${e instanceof Error ? e.message : String(e)}`))

/**
 * The marks the transport and timeline get while `d` is the active screen. PGM keeps the page's. For PRV, M, previous /
 * next, going to a mark, the list (`marks`) and Clear marks all use PRV's own `own` marks (its client and view: on a camera they
 * send nothing), so what the Transport enables and what Clear acts on are one list. Deleting one stays the group's.
 * Without `own`, PRV can only go by its view and the group's marks.
 */
export function marksFor(d: Driven, marks: MarksCtl | undefined, own?: MarksCtl): MarksCtl | undefined {
  if (!marks || d.screen === 'pgm') return marks
  const goto = own ? own.goto : (m: { t: string }) => sendTo(d, { cmd: 'seek', to: { t: m.t }, speed: 0 })
  return {
    marks: own ? own.marks : marks.marks,
    remove: marks.remove,
    // The marks the arrows work on: PRV's own when it has them, else the group's.
    clear: own ? own.clear : marks.clear,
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

/**
 * The clip edit the transport and timeline get while `d` is active. PGM's are the page's. For PRV they are PRV's own
 * (`own`, a second `useClipping` on PRV's client, clip player B): Mark In and Mark Out, and, while a clip is on PRV (#42),
 * the clip itself (its IN and OUT range, the handles, closing, re-cueing). On a camera PRV has no time and no clip, so
 * opening, leaving and trimming do nothing here and Mark In / Out say why.
 */
export function clippingFor(d: Driven, clipping: ClippingCtl | undefined, own?: ClippingCtl): ClippingCtl | undefined {
  if (!clipping || d.screen === 'pgm') return clipping
  const mark = (f: (() => void) | undefined) => () => (d.inert || !f ? void toast(PRV_INERT) : f())
  const base = { ...clipping, ...noOpen(), adopt: undefined, inT: own?.inT ?? null, outT: own?.outT ?? null, clips: [], markIn: mark(own?.markIn), markOut: mark(own?.markOut) }
  if (!own?.open || d.inert) return base
  return { ...base, open: own.open, closeClip: own.closeClip, leave: own.leave, gotoMark: own.gotoMark, trim: own.trim, preparePlay: own.preparePlay }
}

function noOpen(): Pick<ClippingCtl, 'open' | 'openClip' | 'closeClip' | 'leave' | 'gotoMark' | 'trim' | 'preparePlay'> {
  return { open: null, openClip: () => Promise.resolve(), closeClip: () => {}, leave: () => {}, gotoMark: () => {}, trim: () => {}, preparePlay: () => Promise.resolve() }
}
