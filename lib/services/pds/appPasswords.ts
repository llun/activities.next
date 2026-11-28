import crypto from 'node:crypto'

import type {
  PdsAppPassword,
  PdsAppPasswordSummary
} from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import { isUniqueConstraintError } from '@/lib/database/utils/isUniqueConstraintError'
import { comparePassword, hashPassword } from '@/lib/services/auth/passwordHash'

import {
  PdsAppPasswordLimitError,
  PdsAppPasswordNameTakenError,
  PdsValidationError
} from './errors'
import { withPdsRepoLock } from './lock'

export const MAX_APP_PASSWORDS_PER_DID = 25
export const MAX_APP_PASSWORD_NAME_LENGTH = 64

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'
const APP_PASSWORD_LENGTH = 16
const NORMALIZED_APP_PASSWORD = /^[a-z2-7]{16}$/

// A cost-10 bcrypt hash of a random value nobody knows: a miss compares against
// it so the response time does not tell whether the password exists.
export const DUMMY_PASSWORD_HASH =
  '$2b$10$MSTrVizIezQxPaLM4K8MJ./.gtHurp2c7q65k.LVRMQu8TFLvgxgS'

/** 16 base32 characters (80 bits) from the CSPRNG, as `xxxx-xxxx-xxxx-xxxx`. */
export const generateAppPassword = (): string => {
  const bytes = crypto.randomBytes((APP_PASSWORD_LENGTH * 5) / 8)
  let chars = ''
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      chars += BASE32_ALPHABET[(buffer >> bits) & 31]
    }
  }
  return chars.match(/.{4}/g)!.join('-')
}

/**
 * The password as stored for lookup: lowercase without dashes or whitespace,
 * or null when that is not 16 base32 characters.
 */
export const normalizeAppPassword = (input: string): string | null => {
  const normalized = input.toLowerCase().replace(/[-\s]/g, '')
  return NORMALIZED_APP_PASSWORD.test(normalized) ? normalized : null
}

// The first 4 characters: 20 of the 80 bits, too few to guess the rest from,
// enough to narrow sign-in to (normally) one bcrypt compare.
const APP_PASSWORD_PREFIX_LENGTH = 4
const appPasswordPrefix = (normalized: string): string =>
  normalized.slice(0, APP_PASSWORD_PREFIX_LENGTH)

/**
 * Creates an app password for `did`. The plaintext is returned once and is
 * never stored or logged: only its first 4 characters and bcrypt hash are kept.
 */
export const createAppPassword = async ({
  database,
  did,
  name,
  privileged
}: {
  database: Database
  did: string
  name: string
  privileged: boolean
}): Promise<{
  name: string
  password: string
  privileged: boolean
  createdAt: number
}> => {
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > MAX_APP_PASSWORD_NAME_LENGTH) {
    throw new PdsValidationError(
      `App password names are 1 to ${MAX_APP_PASSWORD_NAME_LENGTH} characters.`
    )
  }

  const password = generateAppPassword()
  const normalized = normalizeAppPassword(password)!
  const passwordHash = await hashPassword(normalized)

  // The lock keeps two creates from both passing the count check.
  return withPdsRepoLock(database, `app-passwords:${did}`, async () => {
    if (
      (await database.countPdsAppPasswords({ did })) >=
      MAX_APP_PASSWORDS_PER_DID
    ) {
      throw new PdsAppPasswordLimitError(MAX_APP_PASSWORDS_PER_DID)
    }
    // A duplicate name trips the (did, name) unique index.
    try {
      const created = await database.createPdsAppPassword({
        id: crypto.randomUUID(),
        did,
        name: trimmed,
        prefix: appPasswordPrefix(normalized),
        passwordHash,
        privileged
      })
      return {
        name: created.name,
        password,
        privileged: created.privileged,
        createdAt: created.createdAt
      }
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new PdsAppPasswordNameTakenError()
      }
      throw error
    }
  })
}

/**
 * What `verifyAppPassword` does for an account that does not exist: the same
 * shape check and, for a well-formed password, one bcrypt compare against the
 * dummy hash, so a sign-in for an unknown account costs one bcrypt, as a wrong
 * password normally does (the database work differs). Always null.
 */
export const verifyAppPasswordForNoAccount = async (
  password: string
): Promise<null> => {
  const normalized = normalizeAppPassword(password)
  if (normalized) await comparePassword(normalized, DUMMY_PASSWORD_HASH)
  return null
}

/**
 * The app password row `password` belongs to for `did`, or null. Input that is
 * not an app password's shape is refused before any hashing. Otherwise the
 * account's rows with the same 4-character prefix are compared with bcrypt
 * (normally one); with none, one compare against a dummy hash, so timing does
 * not reveal whether the account has such a password. No keyed hash of the
 * password exists anywhere.
 */
export const verifyAppPassword = async ({
  database,
  did,
  password
}: {
  database: Database
  did: string
  password: string
}): Promise<PdsAppPassword | null> => {
  const normalized = normalizeAppPassword(password)
  if (!normalized) return null
  const candidates = await database.listPdsAppPasswordsByPrefix({
    did,
    prefix: appPasswordPrefix(normalized)
  })
  if (candidates.length === 0) {
    await comparePassword(normalized, DUMMY_PASSWORD_HASH)
    return null
  }
  for (const row of candidates) {
    if (await comparePassword(normalized, row.passwordHash)) return row
  }
  return null
}

export const listAppPasswords = ({
  database,
  did
}: {
  database: Database
  did: string
}): Promise<PdsAppPasswordSummary[]> => database.listPdsAppPasswords({ did })

/** Deletes the named app password and every session it signed in. */
export const revokeAppPassword = ({
  database,
  did,
  name
}: {
  database: Database
  did: string
  name: string
}): Promise<boolean> =>
  database.deletePdsAppPassword({ did, name: name.trim() })
