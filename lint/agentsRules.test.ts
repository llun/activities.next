import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// Guards lint/agentsRules.mjs, the Oxlint JS plugin carrying the AGENTS.md
// conventions that used to be `no-restricted-syntax` selectors under ESLint.
// Oxlint's JS-plugin API is still alpha, so a routine oxlint bump could stop
// running these rules and silently un-enforce the conventions — `yarn lint`
// would stay green while nothing was checked. This runs the real binary over
// fixtures and asserts each rule fires exactly where it should, and nowhere
// else.
//
// Two kinds of test live here, and the split is deliberate:
//
//   `lint()` builds its OWN config, so the rules keep being guarded however
//   the repo's .oxlintrc.json evolves. It proves what a rule DECIDES.
//
//   `lintWithRepoConfig()` runs the repo's real configs — relocated, with only
//   the plugin path rewritten — over fixtures. It proves the rules are WIRED
//   to the paths they are supposed to cover, which a rule cannot prove about
//   itself: an override naming a driver that has since moved reports nothing
//   at all, and reports it silently.
const OXLINT = path.join(process.cwd(), 'node_modules', '.bin', 'oxlint')
const PLUGIN = path.join(process.cwd(), 'lint', 'agentsRules.mjs')
const MAIN_CONFIG = path.join(process.cwd(), '.oxlintrc.json')
const SCRIPTS_CONFIG = path.join(process.cwd(), 'lint', 'oxlintrc.scripts.json')

// The local storage drivers `agents/no-storage-path-builder` is scoped to.
const DRIVER_FILES = [
  'lib/services/medias/localFile.ts',
  'lib/services/fitness-files/localFile.ts'
]

interface Diagnostic {
  code: string
  filename: string
  labels: { span: { line: number } }[]
}

const runOxlint = (
  directory: string,
  configPath: string,
  target: string
): string[] => {
  let stdout: string
  try {
    // `--threads=1`: every case here lints a handful of tiny fixtures, where
    // oxlint's default fan-out buys nothing, and this runs inside a parallel
    // Vitest suite — a subprocess taking a core per CPU on each of several
    // workers oversubscribes the machine and destabilises timing-sensitive
    // tests elsewhere in the run.
    stdout = execFileSync(
      OXLINT,
      ['-c', configPath, '--format', 'json', '--threads=1', target],
      { cwd: directory, encoding: 'utf-8' }
    )
  } catch (error) {
    // oxlint exits 1 when it reports errors; the JSON is still on stdout.
    stdout = (error as { stdout?: string }).stdout ?? ''
  }

  // When every file in the target is ignored, oxlint prints `No files found to
  // lint.` and THEN an empty, perfectly valid report — so the JSON is there to
  // be parsed, and parsing it is the mistake. Nothing here should ever lint an
  // empty tree; a run that did would report no offenders for the wrong reason,
  // which is the failure that made the raw-text guard these rules replaced
  // worse than nothing. Refuse the run rather than skipping to the first `{`.
  if (!stdout.trimStart().startsWith('{')) {
    throw new Error(`oxlint produced no report for ${target}: ${stdout.trim()}`)
  }

  const { diagnostics } = JSON.parse(stdout) as { diagnostics: Diagnostic[] }
  return diagnostics
    .map(
      (diagnostic) =>
        `${diagnostic.filename}:${diagnostic.labels[0]?.span.line} ${diagnostic.code}`
    )
    .sort()
}

const withFixtures = <T>(
  files: Record<string, string>,
  run: (directory: string) => T
): T => {
  const directory = mkdtempSync(path.join(tmpdir(), 'agents-rules-'))
  try {
    for (const [name, source] of Object.entries(files)) {
      const filePath = path.join(directory, name)
      mkdirSync(path.dirname(filePath), { recursive: true })
      writeFileSync(filePath, source)
    }
    return run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

const lint = (files: Record<string, string>): string[] =>
  withFixtures(files, (directory) => {
    writeFileSync(
      path.join(directory, '.oxlintrc.json'),
      JSON.stringify({
        plugins: [],
        categories: { correctness: 'off' },
        jsPlugins: [PLUGIN],
        rules: {
          'agents/no-resolved-path-prefix-check': 'error',
          'agents/no-history-state-address-write': 'error'
        },
        overrides: [
          {
            files: ['app/api/**/route.ts'],
            rules: {
              'agents/api-response-helpers': 'error',
              'agents/zod-safe-parse': 'error',
              'agents/no-direct-cookie-session': [
                'error',
                {
                  allowFiles: ['app/api/v1/accounts/sessions/route.ts']
                }
              ]
            }
          },
          {
            files: ['app/**/*.tsx', 'lib/components/**/*.tsx'],
            rules: {
              'agents/no-component-fetch': [
                'error',
                { allowFiles: ['app/legacy/Legacy.tsx'] }
              ]
            }
          },
          {
            files: DRIVER_FILES,
            rules: { 'agents/no-storage-path-builder': 'error' }
          }
        ]
      })
    )
    return runOxlint(directory, '.oxlintrc.json', '.')
  })

// Runs one of the REPO's configs over fixtures. Only the `jsPlugins` entry is
// rewritten, to an absolute path — everything else, including the override
// globs and `ignorePatterns`, is the file as committed, and oxlint resolves
// both relative to the config, which is why relocating the config is what
// makes the real globs apply to the fixture tree. The replacement is asserted
// rather than assumed: a config that no longer names the plugin would
// otherwise fail to load and take the whole test with it, which is loud, but a
// silently unreplaced path is not.
const lintWithRepoConfig = (
  configPath: string,
  target: string,
  files: Record<string, string>
): string[] =>
  withFixtures(files, (directory) => {
    const source = readFileSync(configPath, 'utf-8')
    // The main config sits at the root and the scripts config beside the
    // plugin in lint/, so each names it by its own relative path.
    const pluginReference =
      path.dirname(configPath) === path.dirname(PLUGIN)
        ? '"./agentsRules.mjs"'
        : '"./lint/agentsRules.mjs"'
    const relocated = source.replace(pluginReference, JSON.stringify(PLUGIN))
    expect(relocated).not.toEqual(source)
    writeFileSync(path.join(directory, '.oxlintrc.json'), relocated)
    // Only this plugin's diagnostics matter here; the real config turns on
    // eighty-odd other rules that have nothing to say about wiring.
    return runOxlint(directory, '.oxlintrc.json', target).filter((diagnostic) =>
      diagnostic.includes(' agents(')
    )
  })

describe('agents oxlint plugin', () => {
  it('flags Response.json, NextResponse.json and Zod parse in API routes only', () => {
    expect(
      lint({
        'app/api/x/route.ts': [
          "import { NextResponse } from 'next/server'",
          "import { z } from 'zod'",
          'export const GET = async () => {',
          '  const parsed = z.object({}).parse({})',
          "  JSON.parse('{}')",
          "  Date.parse('2026-01-01')",
          '  Response.json(parsed)',
          '  return NextResponse.json(parsed)',
          '}'
        ].join('\n'),
        'lib/services/other.ts': [
          "export const parsed = JSON.parse('{}')",
          'export const response = Response.json(parsed)'
        ].join('\n')
      })
    ).toEqual([
      'app/api/x/route.ts:4 agents(zod-safe-parse)',
      'app/api/x/route.ts:7 agents(api-response-helpers)',
      'app/api/x/route.ts:8 agents(api-response-helpers)'
    ])
  })

  it('flags fetch in components except allow-listed and test files', () => {
    expect(
      lint({
        'app/page.tsx': "export const P = () => { fetch('/x'); return null }",
        'app/legacy/Legacy.tsx':
          "export const L = () => { fetch('/x'); return null }",
        'app/page.test.tsx': "it('fetches', () => { fetch('/x') })",
        'lib/components/Widget.tsx':
          "export const W = () => { fetch('/x'); return null }"
      })
    ).toEqual([
      'app/page.tsx:1 agents(no-component-fetch)',
      'lib/components/Widget.tsx:1 agents(no-component-fetch)'
    ])
  })

  it('anchors allowFiles at the repo root instead of matching any path suffix', () => {
    // The allow-list is the frozen set of legacy fetch() callers and may only
    // ever shrink. Matching with `endsWith` on the absolute path would also
    // exempt a different file whose path merely *ends with* an allow-listed
    // entry — here `lib/components/app/legacy/Legacy.tsx` ends with the
    // allow-listed `app/legacy/Legacy.tsx` — quietly widening the list.
    expect(
      lint({
        'app/legacy/Legacy.tsx':
          "export const L = () => { fetch('/x'); return null }",
        'lib/components/app/legacy/Legacy.tsx':
          "export const N = () => { fetch('/x'); return null }"
      })
    ).toEqual([
      'lib/components/app/legacy/Legacy.tsx:1 agents(no-component-fetch)'
    ])
  })

  it('flags a direct cookie-session read in an API route except allow-listed files', () => {
    // A route that reads the cookie session by hand must apply the same
    // suspended/disabled/unconfirmed checks the shared guards do, or it becomes
    // a way around them. The allow-list is the frozen set of routes that must
    // keep working for a blocked account on purpose, or that need the session
    // token itself.
    expect(
      lint({
        'app/api/x/route.ts': [
          "import { getServerAuthSession } from '@/lib/services/auth/getSession'",
          'export const GET = async () => {',
          '  const session = await getServerAuthSession()',
          '  return session',
          '}'
        ].join('\n'),
        'app/api/v1/accounts/sessions/route.ts': [
          "import { getServerAuthSession } from '@/lib/services/auth/getSession'",
          'export const DELETE = async () => getServerAuthSession()'
        ].join('\n'),
        // The rule is scoped to API route files: lib code reads the session
        // freely.
        'lib/services/other.ts': [
          "import { getServerAuthSession } from '@/lib/services/auth/getSession'",
          'export const read = () => getServerAuthSession()'
        ].join('\n')
      })
    ).toEqual(['app/api/x/route.ts:1 agents(no-direct-cookie-session)'])
  })

  it('flags renamed and namespace imports of the cookie-session reader', () => {
    // A `callee.name` selector cannot see either spelling, so the rule reports
    // the import itself.
    expect(
      lint({
        'app/api/renamed/route.ts': [
          "import { getServerAuthSession as readSession } from '@/lib/services/auth/getSession'",
          'export const GET = async () => readSession()'
        ].join('\n'),
        'app/api/namespace/route.ts': [
          "import * as session from '@/lib/services/auth/getSession'",
          'export const GET = async () => session.getServerAuthSession()'
        ].join('\n')
      })
    ).toEqual([
      'app/api/namespace/route.ts:1 agents(no-direct-cookie-session)',
      'app/api/renamed/route.ts:1 agents(no-direct-cookie-session)'
    ])
  })

  it('flags a direct actor-session import in an API route', () => {
    expect(
      lint({
        'app/api/actor/route.ts': [
          "import { getActorFromSession } from '@/lib/utils/getActorFromSession'",
          'export const GET = async () => getActorFromSession()'
        ].join('\n'),
        'app/api/account/route.ts': [
          "import { getAccountFromSession as readAccount } from '@/lib/utils/getActorFromSession'",
          'export const GET = async () => readAccount()'
        ].join('\n'),
        // Importing a type from that module is not a cookie read.
        'app/api/other/route.ts': [
          "import { AuthSession } from '@/lib/utils/getActorFromSession'",
          'export type S = AuthSession'
        ].join('\n')
      })
    ).toEqual([
      'app/api/account/route.ts:1 agents(no-direct-cookie-session)',
      'app/api/actor/route.ts:1 agents(no-direct-cookie-session)'
    ])
  })

  it('flags relative and dynamic imports of the cookie-session readers', () => {
    // The `@/` alias is not the only spelling that reaches these modules: a
    // relative specifier resolves to the same file, and `import()` reads it
    // without any specifiers to inspect.
    expect(
      lint({
        'app/api/relative/route.ts': [
          "import { getServerAuthSession } from '../../lib/services/auth/getSession'",
          'export const GET = async () => getServerAuthSession()'
        ].join('\n'),
        'app/api/relative-actor/route.ts': [
          "import { getActorFromSession } from '../../lib/utils/getActorFromSession'",
          'export const GET = async () => getActorFromSession()'
        ].join('\n'),
        'app/api/dynamic/route.ts': [
          'export const GET = async () => {',
          "  const { getServerAuthSession } = await import('@/lib/services/auth/getSession')",
          '  return getServerAuthSession()',
          '}'
        ].join('\n'),
        'app/api/dynamic-relative/route.ts': [
          'export const GET = async () =>',
          "  (await import('../../lib/utils/getActorFromSession')).getActorFromSession()"
        ].join('\n'),
        // A relative import of an unrelated module is not a cookie read.
        'app/api/other/route.ts': [
          "import { helper } from '../../lib/utils/other'",
          'export const GET = async () => helper()'
        ].join('\n')
      })
    ).toEqual([
      'app/api/dynamic-relative/route.ts:2 agents(no-direct-cookie-session)',
      'app/api/dynamic/route.ts:2 agents(no-direct-cookie-session)',
      'app/api/relative-actor/route.ts:1 agents(no-direct-cookie-session)',
      'app/api/relative/route.ts:1 agents(no-direct-cookie-session)'
    ])
  })

  // Every spelling below defeated a version of the raw-text scan this rule
  // replaced: a renamed import and a destructured `const { resolve } = path`
  // beat alias tracking, `path['resolve']` beat a substring ban, and
  // `prettier --write` — step 1 of the commit gate — beat a single-line regex
  // by wrapping the call. An AST rule resolves the callee through scope, so
  // they are all the same node to it and formatting is invisible.
  //
  // The list is also the list docs/maintenance.md claims is caught, and every entry is
  // asserted here rather than taken on trust: emptying `PLATFORM_NAMESPACES`
  // or stubbing `isRequireOfPathModule` used to leave this file green.
  it('flags every spelling of a path builder in a local storage driver', () => {
    const driver = [
      "import path from 'path'",
      "import { resolve as pathResolve } from 'node:path'",
      '',
      'const { join } = path',
      "const requiredPath = require('node:path')",
      'type GenericResolver = <T extends string>(...args: string[]) => string',
      '',
      'export class Driver {',
      "  private _config = { path: './uploads' }",
      '',
      '  plain(filePath: string) {',
      '    return path.resolve(this._config.path, filePath)',
      '  }',
      '',
      '  computed(filePath: string) {',
      "    return path['resolve'](this._config.path, filePath)",
      '  }',
      '',
      '  renamed(filePath: string) {',
      '    return pathResolve(this._config.path, filePath)',
      '  }',
      '',
      '  destructured(filePath: string) {',
      '    return join(this._config.path, filePath)',
      '  }',
      '',
      '  optional(filePath: string) {',
      '    return path?.resolve(this._config.path, filePath)',
      '  }',
      '',
      '  // An optional chain in a VALUE position, which oxlint wraps in a',
      '  // ChainExpression — invisible until the predicates unwrapped it, while',
      '  // the inline call above was always caught.',
      '  aliasedOptional(filePath: string) {',
      '    const build = path?.resolve',
      '    return build(this._config.path, filePath)',
      '  }',
      '',
      '  // A rename chain. Each hop costs one unit of MAX_ALIAS_DEPTH; while a',
      '  // hop cost two, this exact shape went unflagged.',
      '  chainedRename(filePath: string) {',
      '    const p = path',
      '    const build = p.resolve',
      '    const resolvePath = build',
      '    return resolvePath(this._config.path, filePath)',
      '  }',
      '',
      '  // A non-null assertion is the other wrapper node that does not change',
      '  // a value, and it lands on the OBJECT rather than around the member.',
      '  nonNull(filePath: string) {',
      '    return path!.resolve(this._config.path, filePath)',
      '  }',
      '',
      '  // A bare generic instantiation — TS2635 in that form, TS2558 once you',
      '  // add call parens, which is a different node; see TRANSPARENT_WRAPPERS.',
      '  // but faking genericness through a cast compiles clean under this',
      '  // repo`s own typecheck, and this call was invisible while the node',
      '  // type was out of the wrapper set.',
      '  instantiated(filePath: string) {',
      '    const build = (path.resolve as unknown as GenericResolver)<string>',
      '    return build(this._config.path, filePath)',
      '  }',
      '',
      '  platform(filePath: string) {',
      '    return path.posix.join(this._config.path, filePath)',
      '  }',
      '',
      '  viaRequire(filePath: string) {',
      '    return requiredPath.resolve(this._config.path, filePath)',
      '  }',
      '',
      '  wrapped(filePath: string) {',
      '    return path.resolve(',
      '      this._config.path,',
      '      filePath',
      '    )',
      '  }',
      '',
      '  // Both drivers still make these: they READ a path rather than build',
      '  // one, and neither Array#join nor Promise.resolve is a path call at',
      '  // all.',
      '  reads(fullPath: string) {',
      '    return [path.extname(fullPath), path.dirname(fullPath)].join(fullPath)',
      '  }',
      '',
      '  settles() {',
      '    return Promise.resolve(null)',
      '  }',
      '}'
    ].join('\n')

    expect(
      lint({
        'lib/services/medias/localFile.ts': driver,
        'lib/services/fitness-files/localFile.ts': driver,
        // The rule is scoped to the drivers: everything else builds paths freely.
        'lib/services/medias/S3StorageFile.ts': driver,
        'lib/services/medias/localFile.test.ts': driver
      })
    ).toEqual([
      'lib/services/fitness-files/localFile.ts:12 agents(no-storage-path-builder)',
      'lib/services/fitness-files/localFile.ts:16 agents(no-storage-path-builder)',
      'lib/services/fitness-files/localFile.ts:20 agents(no-storage-path-builder)',
      'lib/services/fitness-files/localFile.ts:24 agents(no-storage-path-builder)',
      'lib/services/fitness-files/localFile.ts:28 agents(no-storage-path-builder)',
      'lib/services/fitness-files/localFile.ts:36 agents(no-storage-path-builder)',
      'lib/services/fitness-files/localFile.ts:45 agents(no-storage-path-builder)',
      'lib/services/fitness-files/localFile.ts:51 agents(no-storage-path-builder)',
      'lib/services/fitness-files/localFile.ts:61 agents(no-storage-path-builder)',
      'lib/services/fitness-files/localFile.ts:65 agents(no-storage-path-builder)',
      'lib/services/fitness-files/localFile.ts:69 agents(no-storage-path-builder)',
      'lib/services/fitness-files/localFile.ts:73 agents(no-storage-path-builder)',
      'lib/services/medias/localFile.ts:12 agents(no-storage-path-builder)',
      'lib/services/medias/localFile.ts:16 agents(no-storage-path-builder)',
      'lib/services/medias/localFile.ts:20 agents(no-storage-path-builder)',
      'lib/services/medias/localFile.ts:24 agents(no-storage-path-builder)',
      'lib/services/medias/localFile.ts:28 agents(no-storage-path-builder)',
      'lib/services/medias/localFile.ts:36 agents(no-storage-path-builder)',
      'lib/services/medias/localFile.ts:45 agents(no-storage-path-builder)',
      'lib/services/medias/localFile.ts:51 agents(no-storage-path-builder)',
      'lib/services/medias/localFile.ts:61 agents(no-storage-path-builder)',
      'lib/services/medias/localFile.ts:65 agents(no-storage-path-builder)',
      'lib/services/medias/localFile.ts:69 agents(no-storage-path-builder)',
      'lib/services/medias/localFile.ts:73 agents(no-storage-path-builder)'
    ])
  })

  // The residual the text scan named and could not reach. An extracted root
  // carries the identical missing-separator bug as the inline spelling, and
  // telling it apart from a same-shaped name that means something else needs
  // the declaration, not the text.
  it('flags a startsWith against a resolved path, inline or extracted', () => {
    expect(
      lint({
        'lib/services/medias/containment.ts': [
          "import path from 'path'",
          '',
          'export const inline = (base: string, fullPath: string) =>',
          '  fullPath.startsWith(path.resolve(base))',
          '',
          'export const extracted = (base: string, fullPath: string) => {',
          '  const root = path.resolve(base)',
          '  return fullPath.startsWith(root)',
          '}',
          '',
          '// Both halves again through a TypeScript assertion, which wraps the',
          '// CALL — the plainest-looking member of the wrapper class, and the',
          '// last one found.',
          'export const cast = (base: string, fullPath: string) =>',
          '  fullPath.startsWith(path.resolve(base) as string)',
          '',
          'export const castExtracted = (base: string, fullPath: string) => {',
          '  const root = path.resolve(base) satisfies string',
          '  return fullPath.startsWith(root)',
          '}',
          '',
          'export const angleCast = (base: string, fullPath: string) =>',
          '  fullPath.startsWith(<string>path.resolve(base))',
          '',
          '// Both halves again through an optional chain, which oxlint wraps in',
          '// a ChainExpression the predicates have to look through.',
          'export const optionalInline = (base: string, fullPath: string) =>',
          '  fullPath.startsWith(path?.resolve(base))',
          '',
          'export const optionalExtracted = (base: string, fullPath: string) => {',
          '  const root = path?.resolve(base)',
          '  return fullPath.startsWith(root)',
          '}',
          '',
          '// The shape an extracted-variable heuristic reported in',
          '// scripts/backup/productionArchive.ts: a name that reads like a',
          '// resolved path, bound to a string.',
          'export const nameReuse = (entry: string) => {',
          "  const resolvedArchivePath = 'database.'",
          '  return entry.startsWith(resolvedArchivePath)',
          '}',
          '',
          '// The idiom resolveStorageFilePath implements — the root plus a',
          '// separator — which the rule must leave alone.',
          'export const contained = (base: string, fullPath: string) => {',
          '  const root = path.resolve(base)',
          '  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`',
          '  return fullPath === root || fullPath.startsWith(prefix)',
          '}',
          '',
          'export const literal = (relativePath: string) =>',
          "  relativePath.startsWith('..')"
        ].join('\n')
      })
    ).toEqual([
      'lib/services/medias/containment.ts:15 agents(no-resolved-path-prefix-check)',
      'lib/services/medias/containment.ts:19 agents(no-resolved-path-prefix-check)',
      'lib/services/medias/containment.ts:23 agents(no-resolved-path-prefix-check)',
      'lib/services/medias/containment.ts:28 agents(no-resolved-path-prefix-check)',
      'lib/services/medias/containment.ts:32 agents(no-resolved-path-prefix-check)',
      'lib/services/medias/containment.ts:4 agents(no-resolved-path-prefix-check)',
      'lib/services/medias/containment.ts:8 agents(no-resolved-path-prefix-check)'
    ])
  })

  // Next's patched `replaceState` / `pushState` return before telling the
  // router about the new address when the state carries Next's own `__NA`
  // marker, and `history.state` always carries it after hydration.
  it('flags the stored history state passed to an address write', () => {
    expect(
      lint({
        'lib/components/address.ts': [
          'declare const form: { state: unknown }',
          'declare const store: { replaceState: Function }',
          'declare const props: { history: History }',
          '',
          'export const forbidden = (url: URL) => {',
          "  window.history.replaceState(window.history.state, '', url)",
          "  window.history.pushState(window.history.state, '', url)",
          "  history.replaceState(history.state, '', url)",
          "  globalThis.history.replaceState(globalThis.history.state, '', url)",
          "  self.history.replaceState(self.history.state, '', url)",
          "  window['history']['replaceState'](window.history?.state, '', url)",
          "  window.history.replaceState(window!.history!.state as object, '', url)",
          "  window.history.replaceState!(window.history.state, '', url)",
          '  // The shape prettier gives the call once the URL is long.',
          '  window.history.replaceState(',
          '    window.history.state,',
          "    '',",
          '    `${url.pathname}${url.search}${url.hash}`',
          '  )',
          '  // A copy spread from the stored state carries the marker with it.',
          "  window.history.replaceState({ ...window.history.state, seen: 1 }, '', url)",
          '}',
          '',
          'export const aliased = (url: URL) => {',
          '  const stored = window.history.state',
          "  window.history.replaceState(stored, '', url)",
          '  const { state } = window.history',
          "  window.history.pushState(state, '', url)",
          '  const browserHistory = window.history',
          "  browserHistory.replaceState(browserHistory.state, '', url)",
          '  const { history: renamed } = window',
          "  renamed.replaceState(renamed.state, '', url)",
          '  const next = { ...stored, seen: 1 }',
          "  window.history.replaceState(next, '', url)",
          '}',
          '',
          '// Five renames is the cap, and each one costs one unit of it.',
          'export const chained = (url: URL) => {',
          '  const hop1 = window.history.state',
          '  const hop2 = hop1',
          '  const hop3 = hop2',
          '  const hop4 = hop3',
          '  const hop5 = hop4',
          "  window.history.replaceState(hop5, '', url)",
          '}',
          '',
          'export const allowed = (url: URL, given: object) => {',
          "  window.history.replaceState(null, '', url)",
          "  window.history.replaceState({}, '', url)",
          '  // How the tests of each fixed call site seed the marker.',
          "  window.history.replaceState({ __NA: true }, '', '/path')",
          '  // No URL: the entry keeps its address, so the router misses nothing.',
          '  // useScrollOpenedPostIntoView stores its own key this way.',
          "  window.history.replaceState(window.history.state, '')",
          "  window.history.replaceState({ ...window.history.state, landed: 1 }, '')",
          '  // A state that is not the stored one.',
          "  window.history.replaceState(given, '', url)",
          "  window.history.replaceState({ ...given, seen: 1 }, '', url)",
          "  window.history.replaceState(form.state, '', url)",
          '  // An identifier nothing in the file binds, and one with no value.',
          "  window.history.replaceState(undefined, '', url)",
          "  window.history.replaceState(form, '', url)",
          "  window.history.replaceState(window.history.length, '', url)",
          '  const { length } = window.history',
          "  window.history.replaceState(length, '', url)",
          '  const { state } = form',
          "  window.history.replaceState(state, '', url)",
          '  const [entry] = window.history.state',
          "  window.history.replaceState(entry, '', url)",
          '  // Not one of the two writers.',
          "  window.history.go(window.history.state, '', url)",
          '}',
          '',
          '// An object that only has the name or the method is not the History',
          '// API: a parameter, a router`s own history, another window property.',
          'export const elsewhere = (',
          '  url: URL,',
          '  history: { state: unknown; replaceState: Function }',
          ') => {',
          "  history.replaceState(history.state, '', url)",
          "  store.replaceState(window.history.state, '', url)",
          "  props.history.replaceState(window.history.state, '', url)",
          "  parent.history.replaceState(window.history.state, '', url)",
          "  location.replaceState(window.history.state, '', url)",
          "  window.location.replaceState(window.history.state, '', url)",
          '  const { location: place } = window',
          "  place.replaceState(window.history.state, '', url)",
          '  const { history: theirs } = props',
          "  theirs.replaceState(window.history.state, '', url)",
          '  const [browser] = [window.history]',
          "  browser.replaceState(window.history.state, '', url)",
          '}',
          '',
          '// A local `self` or `window` is someone else`s object as well.',
          'export class Store {',
          '  history = { state: 1, replaceState(..._args: unknown[]) {} }',
          '  save(url: URL, window: { history: History }) {',
          '    const self = this',
          "    self.history.replaceState(self.history.state, '', url)",
          "    window.history.replaceState(window.history.state, '', url)",
          '    const { history: theirs } = window',
          "    theirs.replaceState(theirs.state, '', url)",
          '  }',
          '}',
          '',
          '// A declaration cycle ends at the alias cap, not at the stack.',
          'export const cyclic = (url: URL) => {',
          '  const first = second',
          '  const second = first',
          "  window.history.replaceState(first, '', url)",
          '  const here = there',
          '  const there = here',
          "  here.replaceState(window.history.state, '', url)",
          '}'
        ].join('\n'),
        // Tests are not exempt: nothing in one needs the stored state back.
        'lib/components/address.test.ts':
          "window.history.replaceState(window.history.state, '', '/next')"
      })
    ).toEqual([
      'lib/components/address.test.ts:1 agents(no-history-state-address-write)',
      'lib/components/address.ts:10 agents(no-history-state-address-write)',
      'lib/components/address.ts:11 agents(no-history-state-address-write)',
      'lib/components/address.ts:12 agents(no-history-state-address-write)',
      'lib/components/address.ts:13 agents(no-history-state-address-write)',
      'lib/components/address.ts:15 agents(no-history-state-address-write)',
      'lib/components/address.ts:21 agents(no-history-state-address-write)',
      'lib/components/address.ts:26 agents(no-history-state-address-write)',
      'lib/components/address.ts:28 agents(no-history-state-address-write)',
      'lib/components/address.ts:30 agents(no-history-state-address-write)',
      'lib/components/address.ts:32 agents(no-history-state-address-write)',
      'lib/components/address.ts:34 agents(no-history-state-address-write)',
      'lib/components/address.ts:44 agents(no-history-state-address-write)',
      'lib/components/address.ts:6 agents(no-history-state-address-write)',
      'lib/components/address.ts:7 agents(no-history-state-address-write)',
      'lib/components/address.ts:8 agents(no-history-state-address-write)',
      'lib/components/address.ts:9 agents(no-history-state-address-write)'
    ])
  })
})

describe('repo lint configuration', () => {
  const buildsAPath = [
    "import path from 'path'",
    'export const build = (root: string, filePath: string) =>',
    '  path.resolve(root, filePath)'
  ].join('\n')

  const comparesAgainstARoot = [
    "import path from 'path'",
    'export const contains = (base: string, fullPath: string) =>',
    '  fullPath.startsWith(path.resolve(base))'
  ].join('\n')

  it('scopes the path builder rule at local storage drivers that exist', () => {
    // An override naming a driver that has since moved matches nothing and
    // says nothing, so the paths are checked against the working tree too.
    for (const driver of DRIVER_FILES) {
      expect(existsSync(path.join(process.cwd(), driver))).toBe(true)
    }

    expect(
      lintWithRepoConfig(MAIN_CONFIG, '.', {
        [DRIVER_FILES[0]]: buildsAPath,
        [DRIVER_FILES[1]]: buildsAPath,
        // The list is exact rather than a `*/localFile.ts` glob, so a driver
        // that moves fails the assertion above instead of being covered by
        // accident.
        'lib/services/link-previews/localFile.ts': buildsAPath
      })
    ).toEqual([
      'lib/services/fitness-files/localFile.ts:3 agents(no-storage-path-builder)',
      'lib/services/medias/localFile.ts:3 agents(no-storage-path-builder)'
    ])
  })

  it('wires the direct cookie-session rule to routes and server actions with its frozen exception', () => {
    const readsSession = [
      "import { getServerAuthSession } from '@/lib/services/auth/getSession'",
      'export const GET = async () => getServerAuthSession()'
    ].join('\n')

    expect(
      lintWithRepoConfig(MAIN_CONFIG, '.', {
        'app/api/v1/example/route.ts': readsSession,
        // The documented exception: the sessions route needs the token itself.
        'app/api/v1/accounts/sessions/route.ts': readsSession,
        // Widened coverage: a non-route file under app/api and a server action.
        'app/api/v1/example/helper.ts': readsSession,
        'app/(timeline)/admin/example/actions.ts': readsSession,
        // Tests are exempted by the rule itself.
        'app/api/v1/example/route.test.ts': readsSession,
        // The rule is scoped to app/ route and action files.
        'lib/services/example.ts': readsSession
      })
    ).toEqual([
      'app/(timeline)/admin/example/actions.ts:1 agents(no-direct-cookie-session)',
      'app/api/v1/example/helper.ts:1 agents(no-direct-cookie-session)',
      'app/api/v1/example/route.ts:1 agents(no-direct-cookie-session)'
    ])
  })

  it('wires the stored history state rule to app and lib code, tests included', () => {
    const writesStoredState =
      "window.history.replaceState(window.history.state, '', '/next')"

    expect(
      lintWithRepoConfig(MAIN_CONFIG, '.', {
        'app/(timeline)/example/Example.tsx': writesStoredState,
        'lib/client/example.ts': writesStoredState,
        'lib/client/example.test.tsx': writesStoredState
      })
    ).toEqual([
      'app/(timeline)/example/Example.tsx:1 agents(no-history-state-address-write)',
      'lib/client/example.test.tsx:1 agents(no-history-state-address-write)',
      'lib/client/example.ts:1 agents(no-history-state-address-write)'
    ])
  })

  it('covers scripts/ with the second lint pass the main config cannot reach', () => {
    const fixture = {
      'scripts/maintenance/cleanupMediaStorage.ts': comparesAgainstARoot,
      // Linted by the main config, and carrying the same offence, so the
      // scripts file's absence below reads as "ignored" rather than as a run
      // that found nothing to look at.
      'lib/services/medias/containment.ts': comparesAgainstARoot
    }

    // `scripts/**` is in the main config's ignorePatterns, and that tree is
    // where the one real instance of this bug was found and fixed. Losing it
    // would narrow coverage to close a hole, which is what the second pass is
    // for.
    expect(lintWithRepoConfig(MAIN_CONFIG, '.', fixture)).toEqual([
      'lib/services/medias/containment.ts:3 agents(no-resolved-path-prefix-check)'
    ])
    expect(lintWithRepoConfig(SCRIPTS_CONFIG, 'scripts', fixture)).toEqual([
      'scripts/maintenance/cleanupMediaStorage.ts:3 agents(no-resolved-path-prefix-check)'
    ])
  })

  it('fails a lint run that matched no files rather than reporting none', () => {
    // The failure that made the deleted text scan worse than nothing was a
    // guard reporting no offenders because it had looked at nothing. Here that
    // would be a target every ignore pattern excludes, so `runOxlint` refuses
    // an empty run instead of returning an empty list — asserted, because a
    // guard nothing exercises is a guard nobody knows is broken.
    expect(() =>
      lintWithRepoConfig(SCRIPTS_CONFIG, 'scripts', {
        'scripts/README.md': '# not a file oxlint lints\n'
      })
    ).toThrow(/produced no report for scripts/)
  })

  it('runs the scripts lint pass from yarn lint', () => {
    const { scripts } = JSON.parse(
      readFileSync(path.join(process.cwd(), 'package.json'), 'utf-8')
    ) as { scripts: Record<string, string> }
    expect(scripts.lint).toContain('-c lint/oxlintrc.scripts.json scripts')
  })
})
