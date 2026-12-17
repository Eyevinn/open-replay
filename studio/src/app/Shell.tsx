import { useEffect } from 'react'
import { startKeepAlive } from '../lib/keepAlive'
import { takeRestoredRoute } from '../lib/signinState'
import { Icon, type IconName } from './icons'
import { go, href, useRoute } from './router'
import { Empty } from './Page'
import { Groups } from '../screens/Groups'
import { GroupDetail } from '../screens/GroupDetail'
import { Streams } from '../screens/Streams'
import { Outputs } from '../screens/Outputs'
import { SettingsScreen } from '../screens/Settings'
import { Replay } from '../screens/Replay'
import { DevReplayV3 } from '../screens/DevReplayV3'
import { useData } from '../state/store'
import type { ReplaySet } from '../model'
import { panelFromSegment } from '../replayPage/panelsLogic'
import { useHideMenu } from '../replayPage/hideMenu'

const NAV: { path: string; label: string; icon: IconName }[] = [
  { path: 'groups', label: 'Replays', icon: 'groups' },
  { path: 'sources', label: 'Sources', icon: 'sources' },
  { path: 'outputs', label: 'Outputs', icon: 'outputs' },
]

/** Where the old `#/library` and `#/playlists` links land: the replay page when there is exactly one replay, else the list. */
export function legacyTarget(sets: ReplaySet[]): string {
  return sets.length === 1 ? `replay/${encodeURIComponent(sets[0]!.id)}` : 'groups'
}

/** Replaces the address (no history entry, so Back does not return to the removed screen). */
function LegacyRedirect() {
  const { sets } = useData()
  const target = legacyTarget(sets)
  useEffect(() => {
    window.location.replace(href(target))
  }, [target])
  return null
}

function Screen({ route }: { route: string[] }) {
  const [a, b] = route
  if (!a || (a === 'groups' && !b)) return <Groups />
  if (a === 'groups' && b === 'new') return <Groups openNew />
  if (a === 'groups' && b) return <GroupDetail id={b} />
  if (a === 'sources' || a === 'streams') return <Streams />
  if (a === 'library' || a === 'playlists') return <LegacyRedirect />
  if (a === 'outputs') return <Outputs />
  if (a === 'settings') return <SettingsScreen />
  if (a === 'replay') return <Replay groupId={b} />
  if (a === 'dev' && b === 'replay-v3') return <DevReplayV3 />
  return (
    <div className="page">
      <Empty title="That page doesn't exist" action={<a className="btn" href={href('groups')}>Back to replays</a>}>
        Check the address, or start from your replays.
      </Empty>
    </div>
  )
}

/** The rail, then the current screen. A popped-out panel (`#/replay/<group>/<panel>`, #47) has no rail: the window is the panel's. */
export function Shell() {
  const route = useRoute()
  const popped = route[0] === 'replay' && route[1] && route[2] ? panelFromSegment(route[2]) : null
  const hideMenu = useHideMenu()
  // The menu goes only on the replay page itself, never on another screen.
  const noRail = hideMenu && route[0] === 'replay' && !!route[1] && !route[2]
  // `#/streams` is the old address of Sources and keeps the rail item lit.
  const active = !route[0] || route[0] === 'replay' ? 'groups' : route[0] === 'streams' ? 'sources' : route[0]
  useEffect(() => {
    // After a whole-page sign-in the address has lost its hash: the route saved before it comes first, then the replays list.
    const restored = takeRestoredRoute()
    if (!window.location.hash) {
      if (restored) window.location.hash = restored
      else go('groups')
    }
  }, [])
  // The platform sign-in is renewed while the Studio is open; the timer and the listener go with the Shell.
  useEffect(() => startKeepAlive(), [])
  if (popped) return <main className="content popped"><Replay groupId={route[1]} panel={popped} /></main>
  return (
    <div className={`shell${noRail ? ' no-rail' : ''}`}>
      {!noRail && (
      <nav className="rail" aria-label="Main">
        <a className="rail-mark" href={href('groups')} aria-label="Open Replay, replays" title="Open Replay">
          <img src="/favicon.svg" alt="" height={32} />
        </a>
        {NAV.map((n) => (
          <a key={n.path} className={`rail-item${active === n.path ? ' active' : ''}`} href={href(n.path)} title={n.label} aria-label={n.label} aria-current={active === n.path ? 'page' : undefined}>
            <Icon name={n.icon} size={20} />
            <span>{n.label}</span>
          </a>
        ))}
        <span className="rail-spacer" />
        <a className={`rail-item${active === 'settings' ? ' active' : ''}`} href={href('settings')} title="Settings" aria-label="Settings" aria-current={active === 'settings' ? 'page' : undefined}>
          <Icon name="settings" size={20} />
          <span>Settings</span>
        </a>
      </nav>
      )}
      <main className="content">
        <Screen route={route} />
      </main>
    </div>
  )
}
