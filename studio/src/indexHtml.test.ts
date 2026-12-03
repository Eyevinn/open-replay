import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The browser tab icon, the home-screen icon, the manifest and the theme colour are linked from index.html.
const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8')

describe('index.html', () => {
  it.each([
    '<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">',
    '<link rel="icon" href="/favicon.svg" type="image/svg+xml">',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180">',
    '<link rel="manifest" href="/site.webmanifest" crossorigin="use-credentials">',
    '<meta name="theme-color" content="#0A090D">',
  ])('has %s', (tag) => {
    expect(html).toContain(tag)
  })
})
