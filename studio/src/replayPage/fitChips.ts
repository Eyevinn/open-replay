// Fit the tag chips to two rows (#9). Mockup `fitTabs`: hide chips from the end, never the active one, until the row's
// content no longer overflows its two-row box; the hidden ones sit behind "+ More (n)". DOM-based because only the
// browser knows how wide the chips are; the test stubs `scrollHeight` and `clientHeight`.

/**
 * `row` holds the chips `.pt[data-tag]` or `.pt[data-pl]` (the Playlist tab's; not "All": it has neither), the `.pt.more` chip and the "+" chip.
 * Resets every chip first, so it is safe to call after any render or resize. Returns how many chips are hidden.
 */
export function fitChips(row: HTMLElement): number {
  const more = row.querySelector<HTMLElement>('.pt.more')
  if (!more) return 0
  const chips = [...row.querySelectorAll<HTMLElement>('.pt[data-tag], .pt[data-pl]')]
  chips.forEach((c) => (c.style.display = ''))
  more.style.display = 'none'
  more.textContent = ''
  let hidden = 0
  for (let i = chips.length - 1; i >= 0 && row.scrollHeight > row.clientHeight + 1; i--) {
    if (chips[i]!.classList.contains('on')) continue
    chips[i]!.style.display = 'none'
    hidden++
    more.style.display = ''
    more.textContent = `+ More (${hidden})`
  }
  return hidden
}
