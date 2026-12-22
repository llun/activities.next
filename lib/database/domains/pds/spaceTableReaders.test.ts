import fs from 'fs'
import path from 'path'

// atproto permissioned spaces are private. Their rows live in tables of their
// own so that no public path (sync and repo reads, the firehose, backlinks,
// the app's native copies of hosted posts, the VM's read-only role) can serve
// them by missing a filter. This keeps it that way: only the space domain
// module, the space services and the generated DB types may name a space table.
// Anything else reads space data through those, never by table name. Tests are
// not readers and are left out; migrations and the schema dumps are outside the
// scanned roots.

const SOURCE_ROOTS = ['app', 'lib', 'scripts']

const ALLOWED_FILES = [
  'lib/database/domains/pds/spaces.ts',
  'lib/database/kysely/db.ts'
]
const ALLOWED_DIRECTORIES = ['lib/services/pds/spaces/']

// `pds_spaces` or any `pds_space_*` table.
const SPACE_TABLE = /\bpds_space(?:s\b|_)/

const collectSourceFiles = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : collectSourceFiles(entryPath)
    }
    if (!/\.(?:[cm]?[jt]s|tsx|jsx)$/.test(entry.name)) return []
    if (/\.test\.[cm]?[jt]sx?$/.test(entry.name)) return []
    return [entryPath]
  })

const isAllowed = (relative: string) =>
  ALLOWED_FILES.includes(relative) ||
  ALLOWED_DIRECTORIES.some((directory) => relative.startsWith(directory))

describe('space table readers', () => {
  it('names a space table only in the allowed files', () => {
    const files = SOURCE_ROOTS.flatMap((root) =>
      collectSourceFiles(path.join(process.cwd(), root))
    )
    // A walker that found nothing would pass vacuously.
    expect(files.length).toBeGreaterThan(100)

    const offenders = files
      .map((file) =>
        path.relative(process.cwd(), file).split(path.sep).join('/')
      )
      .filter((relative) => !isAllowed(relative))
      .filter((relative) =>
        SPACE_TABLE.test(
          fs.readFileSync(path.join(process.cwd(), relative), 'utf8')
        )
      )
    expect(offenders).toEqual([])
  })

  it('still matches the files it allows', () => {
    for (const file of ALLOWED_FILES) {
      expect(fs.existsSync(path.join(process.cwd(), file))).toBe(true)
    }
    // The domain module really names the tables, so the pattern is live.
    expect(
      SPACE_TABLE.test(
        fs.readFileSync(
          path.join(process.cwd(), 'lib/database/domains/pds/spaces.ts'),
          'utf8'
        )
      )
    ).toBe(true)
    expect(SPACE_TABLE.test('pds_space_record_blobs')).toBe(true)
    expect(SPACE_TABLE.test("'pds_spaces'")).toBe(true)
    // Every space table the schema has is caught, by its prefix.
    const schema = fs.readFileSync(
      path.join(process.cwd(), 'migrations/schema.sql'),
      'utf8'
    )
    const spaceTables = [
      ...schema.matchAll(/^CREATE TABLE public\.(pds_space\w*)/gm)
    ].map(([, table]) => table)
    expect(spaceTables).toEqual(
      expect.arrayContaining([
        'pds_spaces',
        'pds_space_members',
        'pds_space_writers',
        'pds_space_notify_registrations',
        'pds_space_revoked_credentials'
      ])
    )
    expect(spaceTables.filter((table) => !SPACE_TABLE.test(table))).toEqual([])
    expect(SPACE_TABLE.test('pds_record_blobs')).toBe(false)
    expect(SPACE_TABLE.test('PdsSpaceRecords')).toBe(false)
  })
})
