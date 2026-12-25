import { useEffect } from 'react'
import type { ExportJob } from '../lib/libraryApi'
import { RpIcon } from './overlays'
import { clearFinished, downloadExport, isDone, loadExports, removeExport, retryExport, toBucket, useExports } from './playlistExport'

/** `00:38` for a playing time in ms. */
export const clock = (ms: number): string => {
  const s = Math.round(ms / 1000)
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

/** `Playlist · 5 clips · 00:38`, or for a clip (#183) `Clip · Camera 2 · 00:12` (the camera is left out when the API could not read it). */
export const metaOf = (j: ExportJob): string =>
  j.kind === 'clip' ? ['Clip', ...(j.camera ? [j.camera] : []), clock(j.totalMs)].join(' · ') : `Playlist · ${j.clips} ${j.clips === 1 ? 'clip' : 'clips'} · ${clock(j.totalMs)}`

function Row({ job, downloaded }: { job: ExportJob; downloaded: boolean }) {
  const running = job.state === 'starting' || job.state === 'running'
  const bucketRow = toBucket(job)
  const failed = job.state === 'failed'
  const gone = job.state === 'finished' ? (job.fileGone ?? (downloaded ? 'downloaded' : undefined)) : undefined
  return (
    <li className={`exrow ${job.state}`} data-state={gone ?? job.state} title={failed ? (job.error ?? 'The export failed.') : undefined}>
      <RpIcon name={job.kind === 'clip' ? 'film' : 'plist'} size={16} />
      <div className="exinfo">
        <b className="exname">{job.name}</b>
        <span className="exmeta">{metaOf(job)}</span>
        {job.state === 'finished' && bucketRow && job.bucket && (
          <span className="exwhere" title={`${job.connectionName ?? 'Storage'}: ${job.bucket}/${job.key ?? ''}`}>
            {job.connectionName ?? 'Storage'} · {job.bucket}/{job.key}
          </span>
        )}
        {failed && (
          <span className="exerr" role="alert">
            {job.error ?? (bucketRow ? 'The upload failed.' : 'The export failed.')}
          </span>
        )}
        {running && job.progress > 0 && (
          <div className="exbar" role="progressbar" aria-label={`Exporting ${job.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(job.progress * 100)}>
            <i style={{ width: `${Math.round(job.progress * 100)}%` }} />
          </div>
        )}
      </div>
      {job.state === 'waiting' && <span className="extag wait">Waiting</span>}
      {running && <span className="extag run">Exporting</span>}
      {job.state === 'uploading' && <span className="extag run">Uploading</span>}
      {gone === 'downloaded' && <span className="extag wait">Downloaded</span>}
      {gone === 'expired' && (
        <>
          <span className="extag wait">Expired</span>
          <button type="button" className="exact" onClick={() => void retryExport(job)}>
            Export again
          </button>
        </>
      )}
      {job.state === 'finished' && !gone && bucketRow && <span className="extag done">Uploaded</span>}
      {job.state === 'finished' && !gone && !bucketRow && (
        <button type="button" className="exact dl" onClick={() => downloadExport(job)}>
          Download
        </button>
      )}
      {failed && (
        <>
          <span className="extag fail">Failed</span>
          <button type="button" className="exact" onClick={() => void retryExport(job)}>
            Retry
          </button>
        </>
      )}
      <button type="button" className="exx" aria-label={isDone(job) ? `Remove ${job.name}` : `Cancel ${job.name}`} title={isDone(job) ? 'Remove from the list' : 'Cancel'} onClick={() => void removeExport(job.jobId)}>
        ×
      </button>
    </li>
  )
}

/** The export queue at the bottom of the Output panel (#192): one row per job, newest at the bottom, a list that takes the room the panel has left and scrolls. */
export function ExportQueue() {
  const { jobs, downloaded } = useExports()
  // After a reload the list comes back from the API.
  useEffect(() => void loadExports(), [])
  return (
    <section className="exq" aria-label="Exports">
      <div className="exhead">
        <h3>
          Exports <span className="excount">{jobs.length}</span>
        </h3>
        {jobs.some(isDone) && (
          <button type="button" className="exclear" onClick={() => void clearFinished()}>
            Clear finished
          </button>
        )}
      </div>
      {jobs.length === 0 ? (
        <p className="exempty">No exports yet. Press Export on a playlist or a clip and it shows up here.</p>
      ) : (
        <ul className="exlist">
          {jobs.map((j) => (
            <Row key={j.jobId} job={j} downloaded={downloaded.has(j.jobId)} />
          ))}
        </ul>
      )}
    </section>
  )
}
