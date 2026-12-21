import { useEffect } from 'react'
import type { ImportJob } from '../lib/libraryApi'
import { RpIcon } from './overlays'
import { clearFinishedImports, isDoneImport, loadImports, removeImport, useImports } from './mediaImport'

const label = (j: ImportJob) => (j.state === 'waiting' ? 'Waiting' : j.state === 'downloading' ? 'Downloading' : j.state === 'importing' ? 'Importing' : j.state === 'finished' ? 'Imported' : 'Failed')

function Row({ job }: { job: ImportJob }) {
  const live = job.state === 'downloading' || job.state === 'importing'
  return (
    <li className={`exrow ${job.state}`} data-state={job.state} title={job.state === 'failed' ? (job.error ?? 'The import failed.') : job.key}>
      <RpIcon name="film" size={16} />
      <div className="exinfo">
        <b className="exname">{job.fileName}</b>
        <span className="exmeta">Import · {job.connectionName ?? 'Storage'}</span>
        {job.state === 'failed' && (
          <span className="exerr" role="alert">
            {job.error ?? 'The import failed.'}
          </span>
        )}
        {live && <span className="exmeta">{Math.round(job.progress * 100)}%</span>}
      </div>
      {live && (
        <div className="exbar" role="progressbar" aria-label={`Progress of ${job.fileName}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(job.progress * 100)}>
          <i style={{ width: `${Math.round(job.progress * 100)}%` }} />
        </div>
      )}
      <span className={`extag ${job.state === 'waiting' ? 'wait' : job.state === 'finished' ? 'done' : job.state === 'failed' ? 'fail' : 'run'}`}>{label(job)}</span>
      <button type="button" className="exx" aria-label={isDoneImport(job) ? `Remove import ${job.fileName}` : `Cancel import ${job.fileName}`} title={isDoneImport(job) ? 'Remove from the list' : 'Cancel'} onClick={() => void removeImport(job)}>
        ×
      </button>
    </li>
  )
}

/** The imports of the group, above the exports in the Output panel (#239). Nothing is shown while there is none. */
export function ImportQueue({ groupId }: { groupId?: string }) {
  const jobs = useImports()
  useEffect(() => void loadImports(groupId), [groupId])
  if (jobs.length === 0) return null
  return (
    <section className="exq imq" aria-label="Imports">
      <div className="exhead">
        <h3>
          Imports <span className="excount">{jobs.length}</span>
        </h3>
        {jobs.some(isDoneImport) && (
          <button type="button" className="exclear" onClick={() => void clearFinishedImports()}>
            Clear finished
          </button>
        )}
      </div>
      <ul className="exlist imlist">
        {jobs.map((j) => (
          <Row key={j.jobId} job={j} />
        ))}
      </ul>
    </section>
  )
}
