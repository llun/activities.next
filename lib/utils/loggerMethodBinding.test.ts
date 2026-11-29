import fs from 'fs'
import path from 'path'

import { logger } from '@/lib/utils/logger'

// pino's level methods read the logger through `this`, so a method taken off
// the logger (`const log = cond ? logger.info : logger.warn; log({...})`)
// throws a TypeError instead of logging. The tests mock the logger, where a
// detached method still works, so only production saw it: a failed Bluesky
// Home sync threw before saving its error, and a failed Bluesky OAuth start
// threw instead of answering. Call the method on the logger
// (`logger[cond ? 'info' : 'warn']({...})`).
const DETACHED_LOGGER_METHOD =
  /\blogger\.(trace|debug|info|warn|error|fatal)\b(?!\s*\()/g

const SOURCE_ROOTS = ['app', 'lib']

const collectSourceFiles = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) return collectSourceFiles(entryPath)
    if (!/\.tsx?$/.test(entry.name)) return []
    if (/\.test\.tsx?$/.test(entry.name)) return []
    return [entryPath]
  })

describe('logger method binding', () => {
  it('throws when a level method is called detached from the real logger', async () => {
    const { default: pino } = await import('pino')
    const real = pino({ level: 'info' }, { write: () => undefined })
    const detached = real.info
    expect(() => detached({ message: 'detached' })).toThrow(TypeError)
    expect(typeof logger.info).toBe('function')
  })

  it('never takes a level method off the logger without calling it', () => {
    const files = SOURCE_ROOTS.flatMap((root) =>
      collectSourceFiles(path.join(process.cwd(), root))
    )
    expect(files.length).toBeGreaterThan(100)
    const offenders = files.flatMap((file) => {
      // Comments may name a method (`logger.warn`) without calling it.
      const text = fs
        .readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
      return [...text.matchAll(DETACHED_LOGGER_METHOD)].map(
        (match) =>
          `${path.relative(process.cwd(), file)}: ${match[0]} (call it on the logger instead)`
      )
    })
    expect(offenders).toEqual([])
  })
})
