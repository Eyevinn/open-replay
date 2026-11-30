import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// On macOS and Windows a file system ignores case, so `CardRows.tsx` and `cardRows.ts` are the same name to an import:
// `./CardRows` finds `cardRows.ts` first (`.ts` is tried before `.tsx`) and loads the wrong module. Linux, where CI runs,
// tells them apart, so a collision passes every pull request and only breaks a developer's machine. This finds it early.

/** The files an import can resolve without an extension. Stylesheets and other assets are always imported with theirs. */
const MODULE = /\.(ts|tsx|js|jsx|mjs|mts|json)$/

/** Folders of module files whose names are equal when case and the final extension are ignored. */
function collisions(root: string): string[][] {
  const found: string[][] = []
  const walk = (dir: string) => {
    const entries = readdirSync(dir, { withFileTypes: true })
    const byName = new Map<string, string[]>()
    for (const e of entries) {
      if (e.isDirectory()) {
        if (e.name !== 'node_modules') walk(join(dir, e.name))
      } else if (MODULE.test(e.name)) {
        const key = e.name.replace(/\.[^.]+$/, '').toLowerCase()
        byName.set(key, [...(byName.get(key) ?? []), join(dir, e.name)])
      }
    }
    for (const files of byName.values()) if (files.length > 1) found.push(files.sort())
  }
  walk(root)
  return found
}

describe('file names', () => {
  it('has no two module files in a folder whose names differ only in case or in the extension', () => {
    const all = ['src', 'scripts'].flatMap((root) => collisions(root))
    // The failure names the files, so a builder sees what to rename.
    expect(all.map((files) => files.join(' and '))).toEqual([])
  })
})
