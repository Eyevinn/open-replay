import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { actions, useData } from '../state/store'
import { Outputs } from './Outputs'

beforeEach(() => {
  const hook = renderHook(() => useData())
  const ids = hook.result.current.outputs.map((o) => o.id)
  hook.unmount()
  act(() => ids.forEach((id) => actions.removeOutput(id)))
})
afterEach(cleanup)

const add = (name: string, uri: string) =>
  act(() => {
    const id = actions.addOutput()
    actions.updateOutput(id, { name, uri })
  })

describe('the outputs screen', () => {
  it('has the title, an Add output button, no subtitle or hint, and a dim empty line', () => {
    const { container } = render(<Outputs />)
    expect(screen.getByRole('heading', { name: 'Outputs' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Add output/ })).toBeTruthy()
    expect(screen.getByText('No outputs yet.')).toBeTruthy()
    expect(container.querySelector('.page-sub')).toBeNull()
    expect(container.querySelector('.hint')).toBeNull()
    expect(screen.queryByText(/Open Live/)).toBeNull()
  })

  it('adds a card named Replay <N> with an empty address and focus in it', () => {
    add('A', 'srt://a:1')
    render(<Outputs />)
    fireEvent.click(screen.getByRole('button', { name: /Add output/ }))
    const name = screen.getByDisplayValue('Replay 2') as HTMLInputElement
    expect(name).toBeTruthy()
    const address = screen.getAllByPlaceholderText('srt://receiver.example.net:5031')[1] as HTMLInputElement
    expect(address.value).toBe('')
    expect(document.activeElement).toBe(address)
  })

  it('warns about a bad address only', () => {
    add('Bad', 'http://x')
    add('Good', 'srt://x:1')
    add('Empty', '')
    render(<Outputs />)
    expect(screen.getAllByText('Use an address starting with srt://')).toHaveLength(1)
  })

  it('asks before deleting: Keep leaves the output, Delete output removes it', () => {
    add('Main', 'srt://x:1')
    render(<Outputs />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete Main' }))
    expect(screen.getByText('Delete Main? Replays that use it keep the address.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByDisplayValue('Main')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Delete Main' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete output' }))
    expect(screen.queryByDisplayValue('Main')).toBeNull()
    expect(screen.getByText('No outputs yet.')).toBeTruthy()
  })
})
