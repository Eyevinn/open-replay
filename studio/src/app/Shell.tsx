import { useEffect } from 'react'
import { Icon, type IconName } from './icons'
import { go, href, useRoute } from './router'
import { Empty } from './Page'
import { Groups } from '../screens/Groups'
import { GroupDetail } from '../screens/GroupDetail'
import { Streams } from '../screens/Streams'
import { Outputs } from '../screens/Outputs'
import { SettingsScreen } from '../screens/Settings'
import { Replay } from '../screens/Replay'
import { useIsFullWindow } from './fullWindow'
import { DevReplayV3 } from '../screens/DevReplayV3'
import { useData } from '../state/store'
import type { Group } from '../model'

const NAV: { path: string; label: string; icon: IconName }[] = [
  { path: 'groups', label: 'Groups', icon: 'groups' },
  { path: 'streams', label: 'Streams', icon: 'streams' },
  { path: 'outputs', label: 'Outputs', icon: 'outputs' },
]

/** Where the old `#/library` and `#/playlists` links land: the replay page of the group opened last, else Groups. */
export function legacyTarget(groups: Group[]): string {
  let last: Group | undefined
  for (const g of groups) if (g.lastOpenedAt !== null && (!last || g.lastOpenedAt > (last.lastOpenedAt ?? 0))) last = g
  return last ? `replay/${encodeURIComponent(last.id)}` : 'groups'
}

/** Replaces the address (no history entry, so Back does not return to the removed screen). */
function LegacyRedirect() {
  const { groups } = useData()
  const target = legacyTarget(groups)
  useEffect(() => {
    window.location.replace(href(target))
  }, [target])
  return null
}

function Screen({ route }: { route: string[] }) {
  const [a, b] = route
  if (!a || (a === 'groups' && !b)) return <Groups />
  if (a === 'groups' && b) return <GroupDetail id={b} />
  if (a === 'streams') return <Streams />
  if (a === 'library' || a === 'playlists') return <LegacyRedirect />
  if (a === 'outputs') return <Outputs />
  if (a === 'settings') return <SettingsScreen />
  if (a === 'replay') return <Replay groupId={b} />
  if (a === 'dev' && b === 'replay-v3') return <DevReplayV3 />
  return (
    <div className="page">
      <Empty title="That page doesn't exist" action={<a className="btn" href={href('groups')}>Back to groups</a>}>
        Check the address, or start from your groups.
      </Empty>
    </div>
  )
}

/** The rail, then the current screen. */
export function Shell() {
  const route = useRoute()
  const full = useIsFullWindow()
  const active = !route[0] || route[0] === 'replay' ? 'groups' : route[0]
  useEffect(() => {
    if (!window.location.hash) go('groups')
  }, [])
  return (
    <div className={`shell${full ? ' shell-full' : ''}`}>
      {!full && <nav className="rail" aria-label="Main">
        <a className="rail-mark" href={href('groups')} aria-label="Open Replay, groups" title="Open Replay">
          OR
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
      </nav>}
      <main className="content">
        <Screen route={route} />
      </main>
    </div>
  )
}
