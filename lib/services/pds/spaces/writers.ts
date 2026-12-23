import { TID } from '@atproto/common'
import type { SpaceRef } from '@atproto/syntax'

import type { PdsSpaceUpdate } from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import { MAX_PDS_SPACE_WRITERS } from '@/lib/services/pds/constants'
import { PdsError } from '@/lib/services/pds/errors'
import { consumePdsSpaceStrangerUpdateRateLimit } from '@/lib/services/pds/rateLimit'

import {
  PDS_SPACE_DECISION_ROUNDS,
  PdsSpaceUndecidedError,
  askPdsManagingApp,
  spendPdsSpaceCheck
} from './managedApp'
import { readPdsSpaceAuthorityState } from './noticeQueue'
import {
  type PdsManagingAppAnswer,
  hasOwnPdsSpaceShare,
  mayWritePdsSpace,
  readPdsManagingApp
} from './policy'
import { PdsSpaceNotFoundError } from './ref'
import { PdsSpaceLookupLimitError } from './rememberedKeys'

// The writers of a space hosted here: who the space's policy counts as one when
// an account's server, or this one for its own account, says that it wrote.

/** The `spaceRev` after a space's current one; TIDs always move forward. */
export const nextPdsSpaceRev = (current: string | null): string =>
  TID.nextStr(current ?? undefined)

/** `403 Forbidden`, whether or not the space exists. */
export class PdsSpaceWriterForbiddenError extends PdsError {
  constructor() {
    super('Repo is not authorized to write to the space', 'Forbidden', 403)
  }
}

/**
 * Moves the account's place among the space's writers to its commit `repoRev`,
 * if the space's policy lets it write; null when that is not news. The policy
 * is asked with the space's row held. A managed space's app is asked before
 * that, and its answer counts only if the space still names that app then; if
 * not, all is decided again. Nobody is asked in the name of an authority that
 * is turned off, taken down or not allowed Spaces: that is undecided, where the
 * other policies go on. `req` is the caller's, null for a job.
 *
 * A refused account is `PdsSpaceWriterForbiddenError`, also when there is no
 * such space, and stays a writer if it was one. `PdsSpaceUndecidedError` and
 * `PdsSpaceLookupLimitError` say "not now", and a new writer the member list
 * does not name is `TooManyWriters` past `MAX_PDS_SPACE_WRITERS`.
 */
export const recordPdsSpaceRepoUpdate = async (
  database: Database,
  req: Request | null,
  {
    ref,
    did,
    repoRev,
    data
  }: { ref: SpaceRef; did: string; repoRev: string; data: Uint8Array }
): Promise<PdsSpaceUpdate | null> => {
  const authorityDid = ref.spaceDid
  const uri = ref.toString()
  const isAuthorityActive = async () =>
    (await readPdsSpaceAuthorityState(database, authorityDid)) === 'active'
  let answer: PdsManagingAppAnswer | null = null
  for (let round = 0; round < PDS_SPACE_DECISION_ROUNDS; round += 1) {
    const space = await database.getPdsSpace({ did: authorityDid, uri })
    // Asked about a space that is not there too, for the same work either way.
    const member = await database.getPdsSpaceMember({
      spaceId: space?.id ?? 0,
      memberDid: did
    })
    const policy = space?.policy ?? null
    const mayWrite = (given: PdsManagingAppAnswer | null) =>
      mayWritePdsSpace({ authorityDid, did }, given)
    const decision = mayWrite(answer)(policy, member)
    const managingApp = readPdsManagingApp(policy)
    if (decision === 'unanswered' && managingApp !== null) {
      if (!(await isAuthorityActive())) {
        // Costs what asking about any other space costs.
        await spendPdsSpaceCheck(database, req, { ref, did })
        throw new PdsSpaceUndecidedError()
      }
      answer = await askPdsManagingApp(database, req, { ref, did, managingApp })
      // The call can take seconds.
      if (!(await isAuthorityActive())) throw new PdsSpaceUndecidedError()
    } else if (did !== authorityDid) {
      if (decision !== true) {
        await spendPdsSpaceCheck(database, req, { ref, did })
      } else if (!hasOwnPdsSpaceShare(policy, member)) {
        const limit = await consumePdsSpaceStrangerUpdateRateLimit(
          database,
          uri
        )
        if (!limit.allowed) throw new PdsSpaceLookupLimitError(limit)
      }
    }

    const outcome = await database.recordPdsSpaceWriter({
      authorityDid,
      uri,
      writerDid: did,
      repoRev,
      data,
      nextSpaceRev: nextPdsSpaceRev,
      mayWrite: mayWrite(answer),
      maxWriters: MAX_PDS_SPACE_WRITERS
    })
    switch (outcome.status) {
      case 'recorded':
        return outcome.update
      case 'unanswered':
        continue
      case 'full':
        throw new PdsError(
          `The space takes ${MAX_PDS_SPACE_WRITERS} writers`,
          'TooManyWriters'
        )
      case 'notFound':
        if (did === authorityDid) throw new PdsSpaceNotFoundError()
        throw new PdsSpaceWriterForbiddenError()
      case 'forbidden':
        throw new PdsSpaceWriterForbiddenError()
    }
  }
  throw new PdsSpaceUndecidedError()
}
