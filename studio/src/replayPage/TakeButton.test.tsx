import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { take, toast } = vi.hoisted(() => ({ take: vi.fn(), toast: vi.fn() }))
vi.mock('../lib/replayApi', () => ({ take }))
vi.mock('./overlays', async (orig) => ({ ...(await orig<typeof import('./overlays')>()), toast }))

import { TakeButton, canTake } from './TakeButton'

beforeEach(() => {
  take.mockReset().mockResolvedValue({ program: 1, preview: 0 })
  toast.mockReset()
})
afterEach(cleanup)

const button = () => screen.getByRole('button', { name: 'Take' }) as HTMLButtonElement

describe('canTake', () => {
  it('needs a source in preview that is not the one on program', () => {
    expect(canTake(0, 1)).toBe(true)
    expect(canTake(0, 0)).toBe(false)
    expect(canTake(null, 1)).toBe(false)
    expect(canTake(0, null)).toBe(false)
  })
})

describe('the Take button', () => {
  it('cuts the preview to program and hands the mixer it answered to the page', async () => {
    const onMixer = vi.fn()
    render(<TakeButton groupId="g1" program={0} preview={1} onMixer={onMixer} />)
    expect(button().disabled).toBe(false)
    fireEvent.click(button())
    await waitFor(() => expect(onMixer).toHaveBeenCalledWith({ program: 1, preview: 0 }))
    expect(take).toHaveBeenCalledTimes(1)
    expect(take).toHaveBeenCalledWith('g1')
  })

  it('is disabled, and says why, when preview and program are the same camera', () => {
    render(<TakeButton groupId="g1" program={1} preview={1} onMixer={vi.fn()} />)
    expect(button().disabled).toBe(true)
    expect(button().title).toMatch(/Nothing to take/)
    fireEvent.click(button())
    expect(take).not.toHaveBeenCalled()
  })

  it('is disabled while nothing is known about the mixer', () => {
    render(<TakeButton groupId="g1" program={null} preview={null} onMixer={vi.fn()} />)
    expect(button().disabled).toBe(true)
  })

  it('takes on the T key, once per press', async () => {
    const onMixer = vi.fn()
    render(<TakeButton groupId="g1" program={0} preview={1} onMixer={onMixer} />)
    fireEvent.keyDown(window, { key: 't' })
    fireEvent.keyDown(window, { key: 't', repeat: true })
    await waitFor(() => expect(onMixer).toHaveBeenCalledTimes(1))
    expect(take).toHaveBeenCalledTimes(1)
  })

  it('does not take on T typed into a text field', () => {
    render(
      <>
        <input aria-label="name" />
        <TakeButton groupId="g1" program={0} preview={1} onMixer={vi.fn()} />
      </>,
    )
    fireEvent.keyDown(screen.getByLabelText('name'), { key: 't' })
    expect(take).not.toHaveBeenCalled()
  })

  it('does not take on T when there is nothing to take', () => {
    render(<TakeButton groupId="g1" program={1} preview={1} onMixer={vi.fn()} />)
    fireEvent.keyDown(window, { key: 't' })
    expect(take).not.toHaveBeenCalled()
  })

  it('says so, and leaves the mixer alone, when the API refuses', async () => {
    take.mockRejectedValue(new Error('The source in preview is on air already.'))
    const onMixer = vi.fn()
    render(<TakeButton groupId="g1" program={0} preview={1} onMixer={onMixer} />)
    fireEvent.click(button())
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Could not take: The source in preview is on air already.'))
    expect(onMixer).not.toHaveBeenCalled()
    expect(button().disabled).toBe(false) // and can be tried again
  })

  it('cannot be pressed twice while a take is on its way', async () => {
    let done: (m: { program: number; preview: number }) => void = () => {}
    take.mockReturnValue(new Promise((r) => (done = r)))
    render(<TakeButton groupId="g1" program={0} preview={1} onMixer={vi.fn()} />)
    fireEvent.click(button())
    fireEvent.click(button())
    expect(take).toHaveBeenCalledTimes(1)
    done({ program: 1, preview: 0 })
    await waitFor(() => expect(button().disabled).toBe(false))
  })
})
