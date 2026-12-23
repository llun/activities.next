import type { Secp256k1Keypair } from '@atproto/crypto'
import { isDeepStrictEqual } from 'node:util'

import { isPdsSpacesAllowedOnDomain } from '@/lib/config/blueskyPds'
import type { PdsRepo } from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import {
  getHostedBlueskyAccountState,
  requireRepoDomainContext,
  requireRotationKeypair,
  requireUpdatableRepo,
  withPlcUpdateLock,
  writeLiveRepo
} from '@/lib/services/pds/accounts'
import {
  PdsHostedAccountInactiveError,
  PdsSpacesKeyConflictError,
  PdsSpacesKeyNotAllowedError
} from '@/lib/services/pds/errors'
import { formatPdsIdentityEvent } from '@/lib/services/pds/events'
import {
  getPlcOperationPdsEndpoint,
  isPlcOperationPointingAway
} from '@/lib/services/pds/moved'
import {
  PLC_KEM_METHOD,
  type PlcAuditEntry,
  type PlcData,
  PlcDirectoryError,
  type PlcSignedOperation,
  type PlcUnsignedOperation,
  buildUpdateOperation,
  cidForOperation,
  getLastPlcOperation,
  getPlcAuditLog,
  getPlcData,
  isPlcSignedOperation,
  signPlcOperation,
  submitPlcOperation,
  verifyPlcOperationSignature
} from '@/lib/services/pds/plc'
import { consumeHostedBlueskyRateLimit } from '@/lib/services/pds/rateLimit'
import type { Actor } from '@/lib/types/domain/actor'
import type {
  HostedBlueskyAccountState,
  HostedBlueskySpacesKeyReview
} from '@/lib/utils/blueskyHosted'

import { ensurePdsKemKey } from './kem'

// Publishing the account's Spaces key: one PLC operation that adds
// `atproto_kem` to its DID document. Only the account holder starts it, in
// Settings, after a review that signs and submits nothing. The key stays
// published when Spaces is turned off for the account.

// The did:plc recovery window: a key with more authority can undo an
// operation this long after it.
const PLC_RECOVERY_WINDOW_MS = 72 * 60 * 60 * 1000

/** Of two operations, or an operation and `/data`, what the DID resolves to. */
const identityOf = ({
  rotationKeys,
  verificationMethods,
  alsoKnownAs,
  services
}: Pick<
  PlcUnsignedOperation,
  'rotationKeys' | 'verificationMethods' | 'alsoKnownAs' | 'services'
>) => ({ rotationKeys, verificationMethods, alsoKnownAs, services })

const readDirectory = (did: string): Promise<[PlcAuditEntry[], PlcData]> =>
  Promise.all([getPlcAuditLog(did), getPlcData(did)])

/**
 * Whether the directory's current operation is `operation`: the audit log's
 * last one still standing, and what `/data` answers.
 */
const isCurrentOperation = async (
  did: string,
  operation: PlcSignedOperation,
  [audit, data]: [PlcAuditEntry[], PlcData]
): Promise<boolean> =>
  audit.filter((entry) => !entry.nullified).at(-1)?.cid ===
    (await cidForOperation(operation)) &&
  data.did === did &&
  isDeepStrictEqual(identityOf(data), identityOf(operation))

/** Whether every operation of the last 72 hours stands and is the server's. */
const isUnchangedByOthers = async (
  audit: PlcAuditEntry[],
  serverKeyDid: string
): Promise<boolean> => {
  const now = Date.now()
  for (const { nullified, createdAt, operation } of audit) {
    // An unreadable date counts as recent.
    if (now - Date.parse(createdAt) >= PLC_RECOVERY_WINDOW_MS) continue
    if (
      nullified ||
      !isPlcSignedOperation(operation) ||
      !(await verifyPlcOperationSignature(operation, [serverKeyDid]))
    ) {
      return false
    }
  }
  return true
}

/** Refuses an operation that does anything but add the account's own key. */
const assertOnlyAddsKemKey = (
  last: PlcSignedOperation,
  next: PlcUnsignedOperation,
  kemKeyDid: string
): void => {
  const { [PLC_KEM_METHOD]: added, ...methods } = next.verificationMethods
  if (
    added !== kemKeyDid ||
    !isDeepStrictEqual(
      identityOf({ ...next, verificationMethods: methods }),
      identityOf(last)
    )
  ) {
    throw new Error('The Spaces key operation changes more than the key')
  }
}

/**
 * The actor's hosted repo when it may publish its Spaces key. Every refusal
 * here comes before any directory request and before a key is created: an
 * account `spaces.allowDids` does not list is never touched.
 */
const requirePublishableRepo = async (
  database: Database,
  actor: Actor
): Promise<PdsRepo> => {
  const repo = await requireUpdatableRepo(database, actor)
  if (!isPdsSpacesAllowedOnDomain(repo.domain, repo.did)) {
    throw new PdsSpacesKeyNotAllowedError()
  }
  if (repo.status !== 'active') {
    throw new PdsHostedAccountInactiveError(
      'Turn the Bluesky account on before publishing its Spaces key.'
    )
  }
  await requireRepoDomainContext(database, actor, repo)
  return repo
}

type KemPublishPlan = HostedBlueskySpacesKeyReview & {
  /** The directory's last operation. */
  last: PlcSignedOperation
  /** What Publish signs; null when a check failed or the key is there. */
  next: PlcUnsignedOperation | null
}

const planKemPublish = async (
  database: Database,
  repo: PdsRepo,
  rotationKeypair: Secp256k1Keypair
): Promise<KemPublishPlan> => {
  const { did } = repo
  const key = (await ensurePdsKemKey(database, did)).did()
  const [last, [audit, data]] = await Promise.all([
    getLastPlcOperation(did),
    readDirectory(did)
  ])
  if (!(await isCurrentOperation(did, last, [audit, data]))) {
    throw new PdsSpacesKeyConflictError(
      'The account’s identity record is changing right now. Try again shortly.'
    )
  }

  const prev = await cidForOperation(last)
  const published = last.verificationMethods[PLC_KEM_METHOD]
  const lastJson = JSON.stringify(last)
  const checks = {
    canSign: last.rotationKeys.includes(rotationKeypair.did()),
    hostedHere:
      getPlcOperationPdsEndpoint(lastJson) !== null &&
      !isPlcOperationPointingAway(lastJson, repo.domain) &&
      last.verificationMethods.atproto === repo.signingKeyDid,
    unchanged: await isUnchangedByOthers(audit, rotationKeypair.did()),
    noOtherKey: published === undefined || published === key
  }
  const alreadyPublished = published === key
  let next: PlcUnsignedOperation | null = null
  if (!alreadyPublished && Object.values(checks).every(Boolean)) {
    next = buildUpdateOperation({
      previous: last,
      previousCid: prev,
      changes: {
        verificationMethods: {
          ...last.verificationMethods,
          [PLC_KEM_METHOD]: key
        }
      }
    })
    assertOnlyAddsKemKey(last, next, key)
  }
  return { key, prev, alreadyPublished, checks, last, next }
}

/**
 * What publishing would add and whether it may, from the directory as it is
 * now. Signs and submits nothing; it only creates the key here when the
 * account has none yet.
 */
export const reviewPdsKemPublish = async ({
  database,
  actor
}: {
  database: Database
  actor: Actor
}): Promise<HostedBlueskySpacesKeyReview> => {
  const repo = await requirePublishableRepo(database, actor)
  const rotationKeypair = await requireRotationKeypair()
  await consumeHostedBlueskyRateLimit(database, repo.did, 'spacesKeyReview')
  const { key, prev, alreadyPublished, checks } = await planKemPublish(
    database,
    repo,
    rotationKeypair
  )
  return { key, prev, alreadyPublished, checks }
}

const reviewAgain = () =>
  new PdsSpacesKeyConflictError(
    'The account changed since this review. Close it and review again.'
  )

// 412: another operation landed between the review's read and this submit.
const submitKemOperation = async (
  did: string,
  operation: PlcSignedOperation,
  ifMatch: string
): Promise<void> => {
  try {
    await submitPlcOperation(did, operation, { ifMatch })
  } catch (error) {
    if (error instanceof PlcDirectoryError && error.statusCode === 412) {
      throw reviewAgain()
    }
    throw error
  }
}

/**
 * Publishes the reviewed key. The caller has already checked the account's
 * current password. The review runs again under the lock and must end on
 * `reviewedPrev`, the operation the owner saw.
 *
 * Publishing is recorded here only once the directory reads back exactly the
 * new operation, so a crash or a lost answer leaves the key unrecorded: the
 * next publish finds it in the directory (`alreadyPublished`) and only records
 * it, or signs the same operation again when it never arrived.
 */
export const publishPdsKemKey = async ({
  database,
  actor,
  reviewedPrev
}: {
  database: Database
  actor: Actor
  reviewedPrev: string
}): Promise<HostedBlueskyAccountState> => {
  await requirePublishableRepo(database, actor)
  const rotationKeypair = await requireRotationKeypair()

  await withPlcUpdateLock(database, actor, async () => {
    const repo = await requirePublishableRepo(database, actor)
    const { did } = repo
    const plan = await planKemPublish(database, repo, rotationKeypair)
    if (!Object.values(plan.checks).every(Boolean)) throw reviewAgain()

    let operation = plan.last
    if (plan.next) {
      if (plan.prev !== reviewedPrev) throw reviewAgain()
      await consumeHostedBlueskyRateLimit(database, did, 'spacesKey')
      operation = await signPlcOperation(plan.next, rotationKeypair)
      await submitKemOperation(did, operation, plan.prev)
      if (
        !(await isCurrentOperation(did, operation, await readDirectory(did)))
      ) {
        throw new PdsSpacesKeyConflictError(
          'The key was sent, but the directory does not show it yet. Wait a minute, then review again.'
        )
      }
    } else if (
      (await database.getPdsRepoKemKey({ did }))?.kemPublishedAt != null
    ) {
      return
    }

    await writeLiveRepo(database, did, (current) =>
      database.publishPdsRepoKemKey({
        did,
        kemKeyDid: plan.key,
        plcOperation: JSON.stringify(operation),
        event: {
          type: 'identity',
          payload: formatPdsIdentityEvent({
            did,
            handle: current.handle ?? undefined
          })
        }
      })
    )
  })

  return getHostedBlueskyAccountState({ database, actor })
}
