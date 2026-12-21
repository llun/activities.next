import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const WORKFLOWS_DIR = import.meta.dirname

// `yarn test:interop` pulls third-party images and runs the reference PDS in
// Docker. It runs on a developer's machine only (docs/setup.md, "Running the
// atproto Spaces interop suite"), never in GitHub Actions.
describe('the interop suite', () => {
  it('is not run by any workflow', () => {
    const mentions = readdirSync(WORKFLOWS_DIR)
      .filter((name) => /\.ya?ml$/.test(name))
      .flatMap((name) =>
        readFileSync(join(WORKFLOWS_DIR, name), 'utf8')
          .split('\n')
          .flatMap((line, index) =>
            /test:interop|PDS_INTEROP_URL|test\/interop/.test(line)
              ? [`${name}:${index + 1}: ${line.trim()}`]
              : []
          )
      )
    expect(mentions).toEqual([])
  })
})
