import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { LevelMeter } from './LevelMeter'

afterEach(cleanup)

describe('LevelMeter', () => {
  it('is a labelled meter on the -60 to 0 dB scale showing the loudest peak', () => {
    render(<LevelMeter label="PGM level" peak={[-12, -20]} />)
    const m = screen.getByRole('meter', { name: 'PGM level' })
    expect(m.getAttribute('aria-valuemin')).toBe('-60')
    expect(m.getAttribute('aria-valuemax')).toBe('0')
    expect(m.getAttribute('aria-valuenow')).toBe('-12')
    expect(m.getAttribute('aria-valuetext')).toBe('-12.0 dB')
    expect(m.getAttribute('data-zone')).toBe('amber')
  })
  it('covers what is above the level on each channel, and draws a hold line', () => {
    render(<LevelMeter label="x" peak={[-30, -60]} />)
    const covers = [...document.querySelectorAll<HTMLElement>('.lvl-cover')]
    expect(covers.map((c) => c.style.height)).toEqual(['50%', '100%'])
    expect(document.querySelectorAll('.lvl-hold')).toHaveLength(2)
  })
  it('is empty and silent without a level, with no hold line', () => {
    render(<LevelMeter label="x" peak={null} readout />)
    const m = screen.getByRole('meter')
    expect(m.getAttribute('aria-valuenow')).toBe('-60')
    expect(m.getAttribute('aria-valuetext')).toBe('silent')
    expect(document.querySelectorAll('.lvl-hold')).toHaveLength(0)
    expect(document.querySelector('.lvl-read')!.textContent).toBe('−∞')
  })
  it('reads -120 (Strom\'s floor) as silent', () => {
    render(<LevelMeter label="x" peak={[-120, -120]} />)
    expect(screen.getByRole('meter').getAttribute('aria-valuetext')).toBe('silent')
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('-60')
  })
  it('shows the peak as a number when asked, and goes red above -6', () => {
    render(<LevelMeter label="x" peak={[-2.26, -9]} readout />)
    expect(document.querySelector('.lvl-read')!.textContent).toBe('-2.3')
    expect(screen.getByRole('meter').getAttribute('data-zone')).toBe('red')
  })
  it('draws horizontally for a camera tile, and dims when muted', () => {
    render(<LevelMeter label="x" peak={[-30]} orientation="horizontal" muted />)
    const m = screen.getByRole('meter')
    expect(m.className).toContain('h')
    expect(m.className).toContain('muted')
    expect((document.querySelector('.lvl-cover') as HTMLElement).style.width).toBe('50%')
  })
})
