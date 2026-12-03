import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import {
  ask,
  isOverlayOpen,
  isShortcutBlocked,
  modal,
  openContextMenu,
  OverlayHost,
  toast,
} from './index'
import { getOverlayState, resetOverlays } from './overlayStore'

let alertSpy: MockInstance
let confirmSpy: MockInstance
let promptSpy: MockInstance

beforeEach(() => {
  vi.useFakeTimers()
  alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
  confirmSpy = vi.spyOn(window, 'confirm').mockImplementation(() => true)
  promptSpy = vi.spyOn(window, 'prompt').mockImplementation(() => 'x')
})
afterEach(() => {
  act(() => resetOverlays())
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const press = (key: string, target: Element | Window = window) => act(() => void fireEvent.keyDown(target, { key }))

describe('ask: the dialog', () => {
  it('without a field, OK has focus and Enter confirms', () => {
    const onOk = vi.fn()
    render(<OverlayHost />)
    act(() => ask({ title: 'Delete the clip?', text: 'It cannot be undone.', ok: 'Delete', danger: true }, onOk))
    const ok = screen.getByRole('button', { name: 'Delete' })
    expect(document.activeElement).toBe(ok)
    expect(ok.className).toContain('danger')
    expect(screen.getByText('It cannot be undone.')).toBeTruthy()
    press('Enter', ok)
    expect(onOk).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('reads OK when no label is given, and is not red', () => {
    render(<OverlayHost />)
    act(() => ask({ title: 'Sure?' }, () => {}))
    expect(screen.getByRole('button', { name: 'OK' }).className).not.toContain('danger')
  })

  it('Enter on Cancel cancels, it does not confirm', () => {
    const onOk = vi.fn()
    const onCancel = vi.fn()
    render(<OverlayHost />)
    act(() => ask({ title: 'Sure?' }, onOk, onCancel))
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    act(() => cancel.focus())
    press('Enter', cancel)
    expect(onOk).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('with a field: the field holds the value, has focus and its text is selected', () => {
    render(<OverlayHost />)
    act(() => ask({ title: 'Rename the tag', input: true, value: 'Make', ok: 'Save' }, () => {}))
    const input = screen.getByRole('textbox') as HTMLInputElement
    expect(input.value).toBe('Make')
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4])
  })

  it('Enter in the field confirms with the trimmed text', () => {
    const onOk = vi.fn()
    render(<OverlayHost />)
    act(() => ask({ title: 'Rename', input: true, value: 'Make' }, onOk))
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '  Kickflip  ' } })
    press('Enter', input)
    expect(onOk).toHaveBeenCalledWith('Kickflip')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('an empty name keeps the dialog open and puts focus back in the field', () => {
    const onOk = vi.fn()
    render(<OverlayHost />)
    act(() => ask({ title: 'Rename', input: true, value: 'Make' }, onOk))
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '   ' } })
    act(() => screen.getByRole('button', { name: 'OK' }).focus())
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(onOk).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(document.activeElement).toBe(input)
    press('Enter', input)
    expect(onOk).not.toHaveBeenCalled()
  })

  it('Esc cancels', () => {
    const onOk = vi.fn()
    const onCancel = vi.fn()
    render(<OverlayHost />)
    act(() => ask({ title: 'Sure?' }, onOk, onCancel))
    press('Escape')
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onOk).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a click on the backdrop cancels, a click inside the box does not', () => {
    const onCancel = vi.fn()
    render(<OverlayHost />)
    act(() => ask({ title: 'Sure?' }, () => {}, onCancel))
    fireEvent.click(screen.getByRole('dialog'))
    expect(onCancel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('dialog').parentElement!)
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('the Cancel button cancels', () => {
    const onCancel = vi.fn()
    render(<OverlayHost />)
    act(() => ask({ title: 'Sure?' }, () => {}, onCancel))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('opening a dialog replaces the one that is open', () => {
    render(<OverlayHost />)
    act(() => ask({ title: 'First' }, () => {}))
    act(() => ask({ title: 'Second' }, () => {}))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByText('Second')).toBeTruthy()
  })
})

describe('where the overlays render', () => {
  it('in document.body, not inside .rp (so the page zoom never scales them)', () => {
    render(
      <div className="rp" data-testid="page">
        <OverlayHost />
      </div>,
    )
    act(() => {
      ask({ title: 'Sure?' }, () => {})
      toast('Done')
      openContextMenu({ clientX: 5, clientY: 5, preventDefault() {} }, [{ label: 'Rename', run() {} }])
    })
    const page = screen.getByTestId('page')
    for (const el of [screen.getByRole('dialog'), screen.getByText('Done'), screen.getByRole('menu')]) {
      expect(page.contains(el)).toBe(false)
      expect(el.closest('.rp-ov')!.parentElement).toBe(document.body)
    }
  })
})

describe('the overlay guard', () => {
  const blocked = [' ', '1', '5', '9', 'j', 'k', 'l', 'i', 'o', 'm', 'J', 'M', 'Enter']
  const allowed = ['0', 'a']

  it('lets every key through while nothing is open', () => {
    expect(isOverlayOpen()).toBe(false)
    for (const key of [...blocked, ...allowed]) expect(isShortcutBlocked({ key })).toBe(false)
  })

  it('blocks Space, Enter, 1 to 9, J, K, L, I, O and M while a dialog is open, and only those', () => {
    render(<OverlayHost />)
    act(() => ask({ title: 'Sure?' }, () => {}))
    expect(isOverlayOpen()).toBe(true)
    for (const key of blocked) expect(isShortcutBlocked({ key }), key).toBe(true)
    for (const key of allowed) expect(isShortcutBlocked({ key }), key).toBe(false)
  })

  it('blocks them while a box is open, and lets them through again once it closes', () => {
    render(<OverlayHost />)
    let box!: { close: () => void }
    act(() => void (box = modal(<span>Tags</span>)))
    expect(isShortcutBlocked({ key: ' ' })).toBe(true)
    act(() => box.close())
    expect(isShortcutBlocked({ key: ' ' })).toBe(false)
  })

  it('does not stay dead after a dialog replaces a box (the mockup bug)', () => {
    render(<OverlayHost />)
    act(() => void modal(<span>Tags</span>))
    act(() => ask({ title: 'Rename the tag' }, () => {}))
    expect(screen.queryByText('Tags')).toBeNull()
    press('Escape')
    expect(isShortcutBlocked({ key: 'j' })).toBe(false)
    expect(isOverlayOpen()).toBe(false)
  })

  it('a menu or a toast alone does not block the keys', () => {
    render(<OverlayHost />)
    act(() => {
      toast('Hi')
      openContextMenu({ clientX: 5, clientY: 5, preventDefault() {} }, [{ label: 'Rename', run() {} }])
    })
    expect(isShortcutBlocked({ key: ' ' })).toBe(false)
  })
})

describe('modal: the pop-up box', () => {
  it('shows what the caller draws, in the dialog look', () => {
    render(<OverlayHost />)
    act(() => void modal(<div>Tags box</div>))
    const box = screen.getByRole('dialog')
    expect(box.className).toContain('mbox')
    expect(box.textContent).toBe('Tags box')
  })

  it('closes on Esc, on the backdrop and on a [data-close] element, and says so', () => {
    const onClose = vi.fn()
    render(<OverlayHost />)
    act(() => void modal(<button data-close>Done</button>, onClose))
    press('Escape')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)

    act(() => void modal(<span>x</span>, onClose))
    fireEvent.click(screen.getByRole('dialog').parentElement!)
    expect(screen.queryByRole('dialog')).toBeNull()

    act(() => void modal(<button data-close>Done</button>, onClose))
    fireEvent.click(screen.getByText('Done'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('a click on its content does not close it, and a function gets a close handle', () => {
    render(<OverlayHost />)
    act(() => void modal(({ close }) => <button onClick={close}>Close me</button>))
    fireEvent.click(screen.getByRole('dialog'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByText('Close me'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('placement of the dialog in the DOM', () => {
  it('is centred on the panel that was clicked, no wider than the panel minus 24 px', () => {
    vi.stubGlobal('innerWidth', 1440)
    vi.stubGlobal('innerHeight', 880)
    render(
      <>
        <section className="rp-panel" data-testid="panel">
          <button>in panel</button>
        </section>
        <OverlayHost />
      </>,
    )
    const rect = (r: Partial<DOMRect>) => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() {}, ...r }) as DOMRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.classList.contains('rp-panel')) return rect({ left: 900, top: 100, width: 300, height: 400 })
      if (this.classList.contains('box')) return rect({ width: parseFloat((this as HTMLElement).style.width) || 420, height: 200 })
      return rect({})
    })
    fireEvent.pointerDown(screen.getByText('in panel'))
    act(() => ask({ title: 'Delete clip?' }, () => {}))
    const box = screen.getByRole('dialog')
    expect(box.style.width).toBe('276px')
    expect(box.style.position).toBe('fixed')
    expect(box.style.left).toBe('912px') // 900 + (300 - 276) / 2
    expect(box.style.top).toBe('200px') // 100 + (400 - 200) / 2
  })

  it('stays centred in the window (no inline position) when there was no recent click in a panel', () => {
    render(
      <>
        <section className="rp-panel">
          <button>in panel</button>
        </section>
        <OverlayHost />
      </>,
    )
    fireEvent.pointerDown(screen.getByText('in panel'))
    act(() => void vi.advanceTimersByTime(0))
    // a click 800 ms or more ago does not count
    const now = vi.spyOn(performance, 'now')
    now.mockReturnValue(performance.now() + 800)
    act(() => ask({ title: 'Delete clip?' }, () => {}))
    const box = screen.getByRole('dialog')
    expect(box.style.position).toBe('')
    expect(box.style.width).toBe('')
  })
})

describe('toast', () => {
  it('shows the text and hides it 1.9 s later', () => {
    render(<OverlayHost />)
    act(() => toast('Tag renamed to Kickflip'))
    const el = screen.getByText('Tag renamed to Kickflip')
    expect(el.className).toContain('show')
    act(() => void vi.advanceTimersByTime(1899))
    expect(el.className).toContain('show')
    act(() => void vi.advanceTimersByTime(1))
    expect(el.className).not.toContain('show')
  })

  it('a new toast replaces the text and starts the 1.9 s again', () => {
    render(<OverlayHost />)
    act(() => toast('First'))
    act(() => void vi.advanceTimersByTime(1500))
    act(() => toast('Second'))
    expect(screen.queryByText('First')).toBeNull()
    const el = screen.getByText('Second')
    act(() => void vi.advanceTimersByTime(1500)) // 3.0 s after the first, 1.5 s after the last
    expect(el.className).toContain('show')
    act(() => void vi.advanceTimersByTime(400))
    expect(el.className).not.toContain('show')
  })
})

describe('right-click menu', () => {
  const rect = (w: number, h: number) => ({ left: 0, top: 0, width: w, height: h, right: w, bottom: h, x: 0, y: 0, toJSON() {} }) as DOMRect
  const open = (x: number, y: number, run: () => void = vi.fn()) =>
    act(() => openContextMenu({ clientX: x, clientY: y, preventDefault: vi.fn() }, [{ label: 'Rename "Slams"', run }, '-', { label: 'Delete playlist', danger: true, run: vi.fn() }]))

  beforeEach(() => {
    vi.stubGlobal('innerWidth', 1000)
    vi.stubGlobal('innerHeight', 600)
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.classList.contains('cmenu') ? rect(170, 80) : rect(0, 0)
    })
  })

  it('stops the browser menu and shows the items, Delete in red, with a divider', () => {
    const preventDefault = vi.fn()
    render(<OverlayHost />)
    act(() => openContextMenu({ clientX: 100, clientY: 120, preventDefault }, [{ label: 'Rename "Slams"', run() {} }, '-', { label: 'Delete playlist', danger: true, run() {} }]))
    expect(preventDefault).toHaveBeenCalled()
    const items = screen.getAllByRole('menuitem')
    expect(items.map((b) => b.textContent)).toEqual(['Rename "Slams"', 'Delete playlist'])
    expect(items[1]!.className).toBe('danger')
    expect(screen.getByRole('menu').querySelector('hr')).toBeTruthy()
    expect(screen.getByRole('menu').style.left).toBe('100px')
    expect(screen.getByRole('menu').style.top).toBe('120px')
  })

  it('moves left and up to stay 8 px inside the window', () => {
    render(<OverlayHost />)
    open(995, 595)
    const m = screen.getByRole('menu')
    expect(m.style.left).toBe(`${1000 - 170 - 8}px`)
    expect(m.style.top).toBe(`${600 - 80 - 8}px`)
  })

  it('closes on Esc', () => {
    render(<OverlayHost />)
    open(10, 10)
    press('Escape')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('closes on a press outside, but not on a press inside', () => {
    render(
      <>
        <p>page</p>
        <OverlayHost />
      </>,
    )
    open(10, 10)
    fireEvent.pointerDown(screen.getByRole('menu'))
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.pointerDown(screen.getByText('page'))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('clicking an item closes the menu, then runs the item', () => {
    const seen: boolean[] = []
    render(<OverlayHost />)
    open(10, 10, vi.fn(() => seen.push(getOverlayState().menu === null)))
    fireEvent.click(screen.getByText('Rename "Slams"'))
    expect(seen).toEqual([true])
  })

  it('an item that opens a dialog works from the menu: the dialog is window-centred', () => {
    render(<OverlayHost />)
    open(10, 10, () => ask({ title: 'Rename the playlist', input: true, value: 'Slams', ok: 'Save' }, () => {}))
    fireEvent.pointerDown(screen.getByText('Rename "Slams"'))
    fireEvent.click(screen.getByText('Rename "Slams"'))
    const box = screen.getByRole('dialog')
    expect(box.style.position).toBe('')
  })
})

describe('Studio class collisions', () => {
  it('the dialog button row does not carry the global `row` class', () => {
    const { container } = render(<OverlayHost />)
    act(() => {
      ask({ title: 'Delete?' }, () => {})
    })
    const ok = container.querySelector('.ok') ?? document.querySelector('.ok')
    expect(ok?.parentElement?.classList.contains('rp-row')).toBe(true)
    expect(ok?.parentElement?.classList.contains('row')).toBe(false)
  })
})

describe('the browser dialogs', () => {
  it('alert, confirm and prompt are never called by the overlays', () => {
    render(<OverlayHost />)
    act(() => {
      ask({ title: 'Delete?', danger: true }, () => {})
      toast('x')
      modal(<span />)
      openContextMenu({ clientX: 1, clientY: 1, preventDefault() {} }, [{ label: 'a', run() {} }])
    })
    press('Enter')
    press('Escape')
    expect(alertSpy).not.toHaveBeenCalled()
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(promptSpy).not.toHaveBeenCalled()
  })
})
