import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SCRIPTS = path.resolve(
  fileURLToPath(new URL('../scripts', import.meta.url))
)

const listFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return listFiles(full)
    return entry.isFile() ? [full] : []
  })

// A script with a shebang is run as `scripts/<area>/<name>.ts`, which the
// shell refuses ("permission denied") unless the file is executable: git
// keeps that bit, so it has to be committed with the script.
const shebangScripts = listFiles(SCRIPTS).filter(
  (file) =>
    file.endsWith('.ts') &&
    !file.endsWith('.test.ts') &&
    readFileSync(file, 'utf8').startsWith('#!')
)

describe('scripts with a shebang', () => {
  it('finds the scripts', () => {
    expect(shebangScripts.length).toBeGreaterThan(10)
  })

  it.each(shebangScripts.map((file) => [path.relative(SCRIPTS, file), file]))(
    '%s is executable',
    (_name, file) => {
      expect(statSync(file).mode & 0o111).not.toBe(0)
    }
  )

  it.each(shebangScripts.map((file) => [path.relative(SCRIPTS, file), file]))(
    '%s runs through the CommonJS bootstrap',
    (_name, file) => {
      expect(readFileSync(file, 'utf8').split('\n', 1)[0]).toBe(
        '#!/usr/bin/env -S node scripts/run.cjs'
      )
    }
  )
})
