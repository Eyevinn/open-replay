/** The NOT ON AIR / ON AIR light (#11), in the header and in the Output panel. Not a control: it cannot be clicked and has no tooltip. */
export function OnAirPill({ on, id }: { on: boolean; id?: string }) {
  return (
    <span className={`rp-pill air${on ? ' on' : ''}`} id={id}>
      <i />
      <span>{on ? 'ON AIR' : 'NOT ON AIR'}</span>
    </span>
  )
}
