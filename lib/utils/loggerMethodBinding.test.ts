import { parseSync } from '@swc/core'
import fs from 'fs'
import path from 'path'

// pino's level methods read the logger through `this`, so a method taken off
// the logger (`const log = cond ? logger.info : logger.warn; log({...})`)
// throws a TypeError instead of logging. The tests mock the logger, where a
// detached method still works, so only a real run saw it: a failed Bluesky
// Home sync threw before saving its error, and a failed Bluesky OAuth start
// threw instead of answering. Call the method on the logger
// (`logger[cond ? 'info' : 'warn']({...})`).
//
// Read from the AST, so comments and strings do not count. Only the module
// logger named `logger` is checked; an alias or a child logger is not.

const LEVELS = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal'])

const SCANNED_ROOTS = ['app', 'lib'].map((root) =>
  path.join(process.cwd(), root)
)

const collectSourceFiles = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : collectSourceFiles(fullPath)
    }
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [fullPath]
      : []
  })

type Node = Record<string, unknown> & { type?: string }

const walk = (
  node: unknown,
  parent: Node | null,
  visit: (node: Node, parent: Node | null) => void
): void => {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    node.forEach((child) => walk(child, parent, visit))
    return
  }
  const current = node as Node
  visit(current, parent)
  Object.values(current).forEach((child) =>
    walk(child, current.type ? current : parent, visit)
  )
}

const isLogger = (node: unknown) =>
  (node as Node | undefined)?.type === 'Identifier' &&
  (node as { value?: string }).value === 'logger'

// The level a member access names: `logger.info`, `logger['info']`.
const levelOf = (node: Node) => {
  if (node.type !== 'MemberExpression' || !isLogger(node.object)) return null
  const property = node.property as Node & {
    value?: string
    expression?: Node & { value?: string }
  }
  if (property.type === 'Identifier') return property.value ?? null
  if (
    property.type === 'Computed' &&
    property.expression?.type === 'StringLiteral'
  ) {
    return property.expression.value ?? null
  }
  return null
}

const findDetachedLoggerMethods = (file: string, source: string) => {
  const module = parseSync(source, {
    syntax: 'typescript',
    tsx: file.endsWith('.tsx'),
    target: 'es2022'
  })
  const found: string[] = []
  walk(module, null, (node, parent) => {
    const level = levelOf(node)
    if (level && LEVELS.has(level)) {
      // Called (`logger.info(...)`, `logger.info?.(...)`) or used through a
      // further member (`logger.info.bind(logger)`) keeps `this`.
      const called =
        (parent?.type === 'CallExpression' && parent.callee === node) ||
        (parent?.type === 'OptionalChainingExpression' &&
          parent.base === node) ||
        (parent?.type === 'MemberExpression' && parent.object === node)
      if (!called) found.push(`${file}: logger.${level}`)
      return
    }
    // `const { info } = logger`
    if (
      node.type === 'VariableDeclarator' &&
      isLogger(node.init) &&
      (node.id as Node | undefined)?.type === 'ObjectPattern'
    ) {
      found.push(`${file}: destructured from logger`)
    }
  })
  return found
}

describe('logger method binding', () => {
  it('throws when a level method is called detached from a real pino logger', async () => {
    const { default: pino } = await import('pino')
    const real = pino({ level: 'info' }, { write: () => undefined })
    const detached = real.info
    expect(() => detached({ message: 'detached' })).toThrow(TypeError)
  })

  it('finds detached methods and leaves calls alone', () => {
    expect(
      findDetachedLoggerMethods(
        'example.ts',
        [
          '// const log = logger.warn in a comment does not count',
          "const text = 'image/*' // an opening /* inside a string",
          'logger.info({ message: "called" })',
          'logger.warn?.({ message: "optional call" })',
          'const bound = logger.error.bind(logger)',
          'const log = failed ? logger.info : logger.warn',
          "const pick = logger['debug']",
          'promise.catch(logger.error)',
          'const { fatal } = logger',
          'const child = logger.child({ name: "x" })'
        ].join('\n')
      )
    ).toEqual([
      'example.ts: logger.info',
      'example.ts: logger.warn',
      'example.ts: logger.debug',
      'example.ts: logger.error',
      'example.ts: destructured from logger'
    ])
  })

  it('never takes a level method off the logger in app/ or lib/', () => {
    const files = SCANNED_ROOTS.flatMap(collectSourceFiles)
    expect(files.length).toBeGreaterThan(500)
    const offenders = files.flatMap((file) =>
      findDetachedLoggerMethods(
        path.relative(process.cwd(), file),
        fs.readFileSync(file, 'utf8')
      )
    )
    expect(offenders).toEqual([])
  })
})
