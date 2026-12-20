import type { P256Keypair } from '@atproto/crypto'

import type { Database } from '@/lib/database/types'
import {
  createPdsKemKey,
  encryptPdsKemKey,
  loadPdsKemKey
} from '@/lib/services/pds/keys'
import { withPdsRepoLock } from '@/lib/services/pds/lock'

/**
 * The account's KEM keypair, created on first use: a space that the account
 * creates needs one to answer MAC requests. Under the repo lock, and stored
 * only while the row has none, so concurrent calls keep one key. Throws when
 * the repo is missing or deleted. It does not check that the account may
 * write (deactivated, taken down or moved out): callers check that first.
 * Never log the key.
 */
export const ensurePdsKemKey = async (
  database: Database,
  did: string
): Promise<P256Keypair> =>
  withPdsRepoLock(database, did, async () => {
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
  })
