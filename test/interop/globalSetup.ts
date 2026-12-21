import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Brings the reference stack (`spaces/compose.yml`) up before the interop
// suite and removes it, volumes included, afterwards, whether the suite
// passed or not. The secrets are throwaway values written to the git-ignored
// `spaces/.env.interop` for this run only.
//
// With PDS_INTEROP_URL already set, the stack is someone else's (brought up
// by hand to iterate on the suite) and is left alone.

const DIR = join(import.meta.dirname, 'spaces')
const COMPOSE = join(DIR, 'compose.yml')
const ENV_FILE = join(DIR, '.env.interop')

const compose = (...args: string[]) =>
  execFileSync(
    'docker',
    ['compose', '-f', COMPOSE, '--env-file', ENV_FILE, ...args],
    { stdio: 'inherit' }
  )

const hex = (bytes: number) => randomBytes(bytes).toString('hex')

export default function setup() {
  if (process.env.PDS_INTEROP_URL) return undefined

  writeFileSync(
    ENV_FILE,
    [
      `PLC_DB_PASSWORD=${hex(16)}`,
      `PDS_JWT_SECRET=${hex(32)}`,
      `PDS_ADMIN_PASSWORD=${hex(16)}`,
      // Any 32 random bytes are a valid secp256k1 private key but for a
      // chance of about 2^-128.
      `PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=${hex(32)}`,
      ''
    ].join('\n'),
    { mode: 0o600 }
  )

  const teardown = () => {
    try {
      compose('down', '--volumes', '--remove-orphans')
    } finally {
      rmSync(ENV_FILE, { force: true })
    }
  }

  try {
    // A stack left up by an interrupted run keeps its database volume,
    // whose old password would not match the new secrets above: remove it,
    // volumes included, before starting a fresh one.
    compose('down', '--volumes', '--remove-orphans')
    compose('up', '--detach', '--wait', '--wait-timeout', '180')
  } catch (error) {
    teardown()
    throw error
  }
  return teardown
}
