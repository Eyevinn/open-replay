import type { ReactNode } from 'react'

/** The frame every screen sits in: a title row with optional actions, then the content. `wide` lets it use the full width of the window. */
export function Page({ title, subtitle, actions, wide, children }: { title: string; subtitle?: string; actions?: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <section className={wide ? 'page wide' : 'page'}>
      <div className="page-head">
        <div>
          <h1>{title}</h1>
          {subtitle && <p className="page-sub">{subtitle}</p>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </div>
      <div className="page-body">{children}</div>
    </section>
  )
}

export function Empty({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </div>
  )
}
