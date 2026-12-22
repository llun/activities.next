import type { Database } from '@/lib/database/types'
import { createBlueskyIdentityResolver } from '@/lib/services/bluesky/identityResolver'
import {
  isResolvableDid,
  readErrorCode
} from '@/lib/services/pds/outsideService'
import { consumePdsConsentLookupRateLimit } from '@/lib/services/pds/rateLimit'
import { INVALID_HANDLE } from '@/lib/services/pds/reads'
import { isHostedPdsRepo } from '@/lib/services/pds/spaces/notify'
import { logger } from '@/lib/utils/logger'

// The screen waits for these, so an authority whose server is slow is shown by
// its DID instead.
const HANDLE_TIMEOUT_MS = 4_000

// Its DID document's handle, if the handle points back at the DID.
const readOutsideHandle = async (did: string): Promise<string | null> => {
  const signal = AbortSignal.timeout(HANDLE_TIMEOUT_MS)
  // The DNS lookup of a handle takes no signal.
  const expired = new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), {
      once: true
    })
  })
  const { handle } = await Promise.race([
    createBlueskyIdentityResolver().resolve(did, { signal }),
    expired
  ])
  return handle === INVALID_HANDLE ? null : handle
}

/**
 * The handles of the space `authorities` (DIDs) an app asks a permission for,
 * for the sign-in screen, by DID. An account hosted here answers from its row;
 * any other DID is looked up, once per screen, which spends one of the signed-in
 * `account`'s lookups for this screen. One with no handle that points back at it, or
 * that could not be read in time, is left out: the screen shows its DID.
 */
export const resolvePdsSpaceAuthorityHandles = async (
  database: Database,
  { account, authorities }: { account: string; authorities: string[] }
): Promise<Record<string, string>> => {
  const entries = await Promise.all(
    authorities.map(async (did): Promise<[string, string][]> => {
      const repo = await database.getPdsRepo({ did })
      if (isHostedPdsRepo(repo)) return repo.handle ? [[did, repo.handle]] : []
      if (!isResolvableDid(did)) return []
      const limit = await consumePdsConsentLookupRateLimit(database, account)
      if (!limit.allowed) return []
      try {
        const handle = await readOutsideHandle(did)
        return handle ? [[did, handle]] : []
      } catch (error) {
        logger.info({
          message: 'A space authority handle could not be read',
          // Whom the account deals with is not for the log.
          code: readErrorCode(error)
        })
        return []
      }
    })
  )
  return Object.fromEntries(entries.flat())
}
