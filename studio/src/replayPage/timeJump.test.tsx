import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TimeJump } from './TimeJump'
import { usePageKeys } from './pageKeys'

afterEach(cleanup)

/** A page with an Enter key action (Send to PGM) and a Escape action, and the time field. */
function Page({ onEnter, onEsc }: { onEnter: () => void; onEsc: () => void }) {
  usePageKeys({ enter: () => onEnter(), escape: () => onEsc() })
  return <TimeJump clock="12:00:00:00" startUtc="2026-01-01T12:00:00.000Z" liveMs={3_600_000} known jump={() => {}} />
}

describe('page keys and the time field', () => {
  it('Enter and Esc typed in the field do not trigger page actions', () => {
    const enter = vi.fn()
    const esc = vi.fn()
    render(<Page onEnter={enter} onEsc={esc} />)
    const f = document.getElementById('barT')!
    fireEvent.focus(f)
    fireEvent.change(f, { target: { value: '1230' } })
    fireEvent.keyDown(f, { key: 'Enter' })
    fireEvent.keyDown(f, { key: 'Escape' })
    expect(enter).not.toHaveBeenCalled()
    expect(esc).not.toHaveBeenCalled()
  })
})
