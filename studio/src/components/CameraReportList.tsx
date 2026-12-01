import { Pill } from './Bits'
import { formatSpan } from '../lib/productionTags'
import type { SetReport } from '../lib/replaySetsApi'

/** What the backend found for a replay set, one line per camera: its key, its name, its size, and whether it passed the check. */
export function CameraReportList({ report }: { report: SetReport }) {
  return (
    <div className="camera-report">
      {report.problems.map((p) => (
        <p key={p} className="notice" role="alert">
          {p}
        </p>
      ))}
      {report.overlapMs !== undefined && report.overlapMs > 0 && <p className="muted small">All cameras have footage for {formatSpan(report.overlapMs)} together.</p>}
      {report.cameras.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>Camera</th>
              <th>Name</th>
              <th>Size</th>
              <th>Check</th>
            </tr>
          </thead>
          <tbody>
            {report.cameras.map((c) => (
              <tr key={c.flowId}>
                <td className="muted">{c.key}</td>
                <td className="strong">{c.label}</td>
                <td className="muted">{c.width && c.height ? `${c.width}×${c.height}` : ''}</td>
                <td>
                  {c.ok ? (
                    <>
                      <Pill tone="ok">OK</Pill>
                      {c.stale && <Pill tone="warn">Stopped?</Pill>}
                    </>
                  ) : (
                    <>
                      <Pill tone="bad">Failed</Pill> <span className="muted">{c.message ?? c.reason}</span>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
