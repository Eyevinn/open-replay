import type { ReactNode } from 'react'

export function Pill({ tone = 'neutral', children }: { tone?: 'neutral' | 'ok' | 'warn' | 'bad' | 'accent'; children: ReactNode }) {
  return <span className={`pill pill-${tone}`}>{children}</span>
}
