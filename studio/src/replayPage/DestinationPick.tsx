import { LOCAL, useDestinations } from './exportDestination'

/** Where the Export button sends the file: Local disk, or a storage connection. Nothing is shown while there is no connection. */
export function DestinationPick() {
  const { connections, choice, choose } = useDestinations()
  if (connections.length === 0) return null
  return (
    <label className="expick" title="Where an export goes: this computer (the browser downloads it) or a bucket set under Settings">
      <span>Save to</span>
      <select aria-label="Export destination" value={choice} onChange={(e) => choose(e.target.value)}>
        <option value={LOCAL}>Local disk</option>
        {connections.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} ({c.bucket})
          </option>
        ))}
      </select>
    </label>
  )
}
