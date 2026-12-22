import type { P256Keypair } from '@atproto/crypto'

import type { Database } from '@/lib/database/types'
import {
  createPdsKemKey,
  encryptPdsKemKey,
  loadPdsKemKey
} from '@/lib/services/pds/keys'
import { withPdsRepoLock } from '@/lib/services/pds/lock'

/**
 * The account's KEM keypair, created on first use: a space repo needs one to
 * answer MAC requests. Stored only while the row has none, so concurrent calls
 * keep one key. The caller holds the repo lock. Throws when the repo is missing
 * or deleted. It does not check that the account may write (deactivated, taken
 * down or moved out): callers check that first. Never log the key.
 */
export const ensurePdsKemKeyLocked = async (
  database: Database,
  did: string
): Promise<P256Keypair> => {
  const existing = await database.getPdsRepoKemKey({ did })
  if (existing) {
    return loadPdsKemKey({ did, kemKey: existing.kemKey })
  }
  const keypair = await createPdsKemKey()
  await database.setPdsRepoKemKey({
    did,
    kemKey: await encryptPdsKemKey(keypair, did),
    kemKeyDid: keypair.did()
  })
  // Re-read: another server may have stored its key first.
  const stored = await database.getPdsRepoKemKey({ did })
  if (!stored) {
    throw new Error('PDS repo has no KEM key and cannot store one')
  }
  return loadPdsKemKey({ did, kemKey: stored.kemKey })
}

/** `ensurePdsKemKeyLocked` under the repo lock. */
export const ensurePdsKemKey = async (
  database: Database,
  did: string
): Promise<P256Keypair> =>
  withPdsRepoLock(database, did, () => ensurePdsKemKeyLocked(database, did))
