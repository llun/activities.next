import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// The interop suite: checks against reference servers that `globalSetup.ts`
// runs in Docker. Only `yarn test:interop` uses this config; the root
// `vitest.config.ts` leaves `test/interop/` out of `yarn test`, and
// `.github/workflows/interop-local-only.test.ts` keeps it out of CI.
process.env.TZ = 'UTC'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const resolvePath = (relativePath: string) =>
  fileURLToPath(new URL(relativePath, new URL('../../', import.meta.url)))

// The reference PDS the compose stack publishes on loopback. Set
// PDS_INTEROP_URL to run against a stack that is already up; globalSetup then
// leaves it alone.
const PDS_INTEROP_URL = process.env.PDS_INTEROP_URL ?? 'http://localhost:2583'
const PDS_INTEROP_PLC_URL =
  process.env.PDS_INTEROP_PLC_URL ?? 'http://localhost:2582'

export default defineConfig({
  root: ROOT,
  resolve: {
    alias: [
      { find: /^@\/app\/(.*)$/, replacement: `${resolvePath('./app')}/$1` },
      { find: /^@\/lib\/(.*)$/, replacement: `${resolvePath('./lib')}/$1` },
      { find: /^@\/(.*)$/, replacement: `${ROOT}/$1` }
    ]
  },
  test: {
    globals: true,
    include: ['test/interop/**/*.test.ts'],
    environment: 'node',
    env: { LOG_LEVEL: 'silent', PDS_INTEROP_URL, PDS_INTEROP_PLC_URL },
    // The same setup as `yarn test`: the config mock, fetch passthrough and
    // the outbound network trap (loopback is allowed).
    setupFiles: [
      './test/setup/jest-global.ts',
      './test/setup/blockOutboundNetwork.ts',
      './test/setup/vitest.setup.ts'
    ],
    globalSetup: ['./test/interop/globalSetup.ts'],
    pool: 'forks',
    fileParallelism: false,
    sequence: { hooks: 'list' },
    testTimeout: 120_000,
    hookTimeout: 120_000,
    server: {
      deps: {
        inline: ['better-auth', '@better-auth', 'html-react-parser', 'uuid']
      }
    }
  }
})
