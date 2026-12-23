import { Secp256k1Keypair, parseDidKey } from '@atproto/crypto'
import { parseCid } from '@atproto/lex-data'
import { BlockMap, blocksToCarFile } from '@atproto/repo'
import { isValidHandle, normalizeHandle } from '@atproto/syntax'

import {
  type BlueskyPdsConfig,
  type BlueskyPdsDomainConfig,
  getPdsConfig,
  getPdsRotationKeyHex,
  isPdsSpacesAllowedOnDomain
} from '@/lib/config/blueskyPds'
import type {
  PdsPendingAccount,
  PdsRepo
} from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import { isUniqueConstraintError } from '@/lib/database/utils/isUniqueConstraintError'
import { getClaimableHost } from '@/lib/services/bluesky/claimableHost'
import { readStoredBlueskySession } from '@/lib/services/bluesky/client'
import type { StoredBlueskyMoveOutSession } from '@/lib/services/bluesky/client'
import { createBlueskyIdentityResolver } from '@/lib/services/bluesky/identityResolver'
import { getLocalDomainMatcher } from '@/lib/services/domains/localDomains'
import {
  isActorConfirmationPending,
  isActorModerationBlocked
} from '@/lib/services/guards/accountState'
import type { Actor } from '@/lib/types/domain/actor'
import type {
  HostedBlueskyAccountState,
  HostedBlueskyHandleChoice,
  HostedBlueskyMoveOutSummary,
  HostedBlueskyRepoSummary
} from '@/lib/utils/blueskyHosted'
import { normalizeServedDomainChoice } from '@/lib/utils/host'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { deletePdsBlobFilesBestEffort } from './blobStorage'
import { getEffectivePdsRepoStatus } from './effectiveStatus'
import {
  PdsAccountMovedError,
  PdsConfirmHandleMismatchError,
  PdsDisabledError,
  PdsHandleNotAllowedError,
  PdsHandleNotResolvedError,
  PdsHandleTakenError,
  PdsHostedAccountExistsError,
  PdsHostedAccountInactiveError,
  PdsHostedAccountLinkedError,
  PdsHostedAccountNotFoundError,
  PdsHostedAccountReplacedError,
  PdsIdentityMovedError,
  PdsMoveOutPendingError,
  PdsNotAllowedError,
  PdsRecoveryKeyInvalidError,
  PdsRepoNotFoundError,
  PdsRotationKeyMissingError,
  PdsValidationError
} from './errors'
import {
  formatPdsAccountEvent,
  formatPdsIdentityEvent,
  formatPdsSyncEvent
} from './events'
import {
  getHostedPdsUrl,
  isAtOrBelowPdsHostname,
  isReservedPdsSubdomainHandle
} from './host'
import { isHostingAllowed, isPdsClientSignInEnabled } from './hostingPolicy'
import {
  createPdsSigningKey,
  encryptPdsSigningKey,
  loadPdsSigningKey
} from './keys'
import { withPdsRepoLock } from './lock'
import {
  MOVE_LOCK_MS,
  MOVE_LOCK_WAIT_MS,
  deleteMoveOutSession,
  readMoveOutSession,
  revokeMoveOutTokens
} from './moveSession'
import { getMovedToHost } from './moved'
import { isPdsOAuthEnabled } from './oauth/gate'
import {
  PLC_DIRECTORY_TIMEOUT_MS,
  PlcDirectoryError,
  type PlcOperationChanges,
  type PlcSignedOperation,
  cidForOperation,
  createGenesisOperation,
  createUpdateOperation,
  getLastPlcOperation,
  submitPlcOperation
} from './plc'
import { syncHostedBlueskyProfile } from './profile'
import { enqueueHostedBlueskyProfileSync } from './profileQueue'
import { consumeHostedBlueskyRateLimit } from './rateLimit'
import { createPdsRepo } from './repo'
import { isReservedHostedHandle } from './reservedHandles'

// The hosted-account service behind Settings › Bluesky (D2.3a): creating a
// did:plc account on the embedded PDS, turning it off and on, changing its
// handle, adding a recovery key and deleting it. Every write that touches repo
// state takes the per-DID lock.

const stripPort = (hostname: string): string => hostname.replace(/:\d+$/, '')

type HostedAccountContext = {
  domain: string
  entry: BlueskyPdsDomainConfig
  config: BlueskyPdsConfig
  pdsEnabled: boolean
  allowed: boolean
  blocked: boolean
  available: boolean
}

const resolveHostedAccountContext = async (
  database: Database,
  actor: Actor
): Promise<HostedAccountContext | null> => {
  const domain = normalizeServedDomainChoice(actor.domain)
  if (!domain) return null
  const config = getPdsConfig()
  const entry = config?.[domain]
  if (!entry) return null

  const allowed = await isHostingAllowed({
    database,
    accountId: actor.account?.id,
    email: actor.account?.email,
    actorUsernameAtDomain: `${actor.username}@${domain}`,
    domain,
    config
  })
  const blocked =
    isActorModerationBlocked(actor) ||
    isActorConfirmationPending(actor) ||
    actor.account?.approvedAt == null ||
    Boolean(actor.deletionStatus)

  return {
    domain,
    entry,
    config,
    pdsEnabled: entry.enabled,
    allowed,
    blocked,
    available: entry.enabled && allowed && !blocked
  }
}

// The gate every hosted-account write passes: PDS enabled on the actor's
// domain, the actor allowlisted, and not blocked (unconfirmed, unapproved,
// suspended, disabled or being deleted).
const requireUsableHostedContext = async (
  database: Database,
  actor: Actor
): Promise<HostedAccountContext> => {
  const context = await resolveHostedAccountContext(database, actor)
  if (!context || !context.pdsEnabled) {
    throw new PdsDisabledError(actor.domain)
  }
  if (!context.allowed || context.blocked) {
    throw new PdsNotAllowedError(actor.id)
  }
  return context
}

// A management write (reactivate, handle, recovery key) passes the same gate as
// creating an account, on the repo's own domain: an actor renamed onto another
// domain must not manage the repo of the domain it left. A profile the hosting
// policy no longer allows can still turn its account off and delete it.
export const requireRepoDomainContext = async (
  database: Database,
  actor: Actor,
  repo: PdsRepo
): Promise<HostedAccountContext> => {
  const domain = normalizeServedDomainChoice(actor.domain)
  if (!domain || domain !== repo.domain) {
    throw new PdsNotAllowedError(actor.id)
  }
  const context = await requireUsableHostedContext(database, actor)
  // The repo's owner must not be blocked either (blueskyAccount/owner.ts): a
  // merged Bluesky actor suspended on its own keeps the account down. Its
  // stored status is left out, so an account turned off may come back on. A
  // repo deleted meanwhile is left to the write, which refuses a tombstone.
  const current = await database.getPdsRepo({ did: repo.did })
  if (
    current &&
    current.status !== 'deleted' &&
    (await getEffectivePdsRepoStatus(database, {
      did: repo.did,
      status: 'active'
    })) !== 'active'
  ) {
    throw new PdsNotAllowedError(actor.id)
  }
  return context
}

// The card shows the effective status, so a suspended or disabled profile's
// account reads as suspended and a deleting or unapproved one's as off.
const summarizeRepo = async (
  database: Database,
  repo: PdsRepo | null
): Promise<HostedBlueskyRepoSummary | null> =>
  repo && repo.status !== 'deleted'
    ? {
        did: repo.did,
        handle: repo.handle,
        status: await getEffectivePdsRepoStatus(database, repo),
        recoveryKeyDid: repo.recoveryKeyDid
      }
    : null

const pdsSubdomainHandle = (actor: Actor, entry: BlueskyPdsDomainConfig) =>
  `${actor.username}.${stripPort(entry.hostname)}`.toLowerCase()

// `keepHandle` (the repo's current handle, or a pending account's) is still
// offered when only the reserved-name or one-label rule would leave it out:
// an account that already holds a name keeps it.
const getHandleChoices = async (
  database: Database,
  actor: Actor,
  { entry, config }: Pick<HostedAccountContext, 'entry' | 'config'>,
  keepHandle?: string | null
): Promise<HostedBlueskyHandleChoice[]> => {
  const choices: HostedBlueskyHandleChoice[] = []
  const isServedDomain = await getLocalDomainMatcher(database)
  // A bare served domain, for an actor who may hold it by the same rule as a
  // linked account's claim (an active admin's profile on that domain, or the
  // one profile the domain names as its holder) while no other admin's claim
  // and no other live hosted account holds it. One at or below a PDS hostname
  // is never offered (atproto-did answers such a name only as
  // `<username>.<PDS host>`), unless the account already holds it.
  // A named domain must be one this server serves now (an `off` row is not),
  // or atproto-did could never answer for it; the actor's own is served.
  const own = getClaimableHost(actor)
  const named = (
    await database.getBareHandleDomainsForActor({ actorId: actor.id })
  ).filter(isServedDomain)
  const hosts = [...new Set([...(own ? [own] : []), ...named])]
  for (const host of hosts) {
    if (
      !isValidHandle(host) ||
      (host !== keepHandle && isAtOrBelowPdsHostname(host, config)) ||
      !(await database.canHoldInstanceHandle({ actorId: actor.id, host }))
    ) {
      continue
    }
    const holder = await database.getPdsRepoByHandle({ handle: host })
    const pending = await database.getPdsPendingAccountByHandle({
      handle: host
    })
    // Another's account being created with it holds it only while its
    // creator may still hold the domain, the rule a live holder follows.
    const pendingHolds =
      pending !== null &&
      pending.actorId !== actor.id &&
      (await database.isEligibleInstanceHandleHolder({
        actorId: pending.actorId,
        host
      }))
    // The actor's own repo, whichever of its actors owns it.
    if (
      (!holder ||
        holder.actorId ===
          (await database.getBlueskyOwnerActorId({ actorId: actor.id }))) &&
      !pendingHolds
    ) {
      choices.push({ handle: host, kind: 'instance' })
    }
  }
  // `<username>.<PDS host>`, unless the username makes it an invalid handle
  // (an `_` or `~`) or more than one label (atproto-did answers one label
  // only), another host owns that name or the name is reserved.
  const pdsHandle = pdsSubdomainHandle(actor, entry)
  if (
    isValidHandle(pdsHandle) &&
    !isReservedPdsSubdomainHandle(pdsHandle, isServedDomain, config) &&
    (pdsHandle === keepHandle ||
      (!actor.username.includes('.') &&
        !isReservedHostedHandle(pdsHandle, config)))
  ) {
    choices.push({ handle: pdsHandle, kind: 'pds' })
  }
  return choices
}

// The card's choices: while an account is being created, only its handle
// (still on offer), so Create resumes it.
const getStateHandleChoices = async (
  database: Database,
  actor: Actor,
  context: Pick<HostedAccountContext, 'entry' | 'config'>,
  repoHandle: string | null
): Promise<HostedBlueskyHandleChoice[]> => {
  const pending = await database.getPdsPendingAccount({ actorId: actor.id })
  // As the create path: a pending account keeps its handle on its own domain.
  const choices = await getHandleChoices(
    database,
    actor,
    context,
    pending && pending.domain === context.entry.domain
      ? pending.handle
      : repoHandle
  )
  const resumed = pending
    ? choices.filter((choice) => choice.handle === pending.handle)
    : []
  return resumed.length > 0 ? resumed : choices
}

export const requireHostedRepo = async (
  database: Database,
  actor: Actor
): Promise<PdsRepo> => {
  const repo = await database.getPdsRepo({ actorId: actor.id })
  if (!repo) throw new PdsHostedAccountNotFoundError()
  return repo
}

export const requireRotationKeypair = async (): Promise<Secp256k1Keypair> => {
  const hex = getPdsRotationKeyHex()
  if (!hex) throw new PdsRotationKeyMissingError()
  return Secp256k1Keypair.import(Buffer.from(hex, 'hex'))
}

// A stored move owns the account's identity until it finishes or is cancelled;
// turning it off, changing its handle or recovery key, or deleting it would
// race the switch.
const assertNoMoveInProgress = async (
  database: Database,
  did: string
): Promise<void> => {
  if (await readMoveOutSession(database, did)) {
    throw new PdsMoveOutPendingError()
  }
}

// Deleting is refused only while the move has not switched: after the switch
// (or once the stored operation points at the destination) the copy here is
// inert, and refusing would leave it undeletable.
const assertNoUnswitchedMove = async (
  database: Database,
  repo: PdsRepo
): Promise<void> => {
  const move = await readMoveOutSession(database, repo.did)
  if (move && move.switchedAt === null && getMovedToHost(repo) === null) {
    throw new PdsMoveOutPendingError()
  }
}

/**
 * The actor's hosted repo while its identity may still be changed here: not
 * deleted, not moved away and no move under way. A PLC update checks it before
 * waiting for `withPlcUpdateLock` and again inside.
 */
export const requireUpdatableRepo = async (
  database: Database,
  actor: Actor
): Promise<PdsRepo> => {
  const repo = await requireHostedRepo(database, actor)
  if (repo.status === 'deleted') throw new PdsHostedAccountNotFoundError()
  const movedTo = getMovedToHost(repo)
  if (movedTo) throw new PdsAccountMovedError(movedTo)
  await assertNoMoveInProgress(database, repo.did)
  return repo
}

// The Spaces key's publish, the longest update: three steps at the directory
// (its reads together, the submit, the two reads back together), each up to
// twice the timeout, and two waits of 30 seconds for the per-DID repo lock (to
// create the key and to store the operation): 150 seconds, plus 30 for the
// local work.
export const PLC_UPDATE_LOCK_MS =
  3 * 2 * PLC_DIRECTORY_TIMEOUT_MS + 2 * 30_000 + 30_000

/**
 * One PLC update of the actor's account at a time, from reading the
 * directory's last operation to storing the new one: the lock creating,
 * deleting and moving the account hold too. The per-DID repo lock is taken
 * inside it.
 */
export const withPlcUpdateLock = <T>(
  database: Database,
  actor: Actor,
  update: () => Promise<T>
): Promise<T> =>
  withPdsRepoLock(database, `actor:${actor.id}`, update, {
    ttlMs: PLC_UPDATE_LOCK_MS
  })

/**
 * Builds a server-signed update chained on the directory's last operation,
 * not the stored one: a submit whose local write failed, or an operation the
 * owner signed with their recovery key, would otherwise fork the chain. The
 * update copies the fetched operation's fields, so only `changes` differ, and
 * a published Spaces key is never dropped or changed (`buildUpdateOperation`).
 */
export const createChainedUpdate = async (
  did: string,
  rotationKeypair: Secp256k1Keypair,
  changes: PlcOperationChanges
): Promise<PlcSignedOperation> => {
  // Trusted as given: the configured directory over TLS verifies the chain.
  const last = await getLastPlcOperation(did)
  if (!last.rotationKeys.includes(rotationKeypair.did())) {
    throw new PdsIdentityMovedError()
  }
  return createUpdateOperation({
    previous: last,
    previousCid: await cidForOperation(last),
    changes,
    rotationKeypair
  })
}

// A live repo on any domain holding the handle, other than `ownDid`'s, or
// another actor's account still being created with it, refuses it before any
// PLC operation. The unique indexes on live and pending handles back this up
// against a race.
const assertHandleFree = async (
  database: Database,
  handle: string,
  ownDid: string | null,
  ownActorId: string
): Promise<void> => {
  const holder = await database.getPdsRepoByHandle({ handle })
  if (holder && holder.did !== ownDid) throw new PdsHandleTakenError()
  // Another actor's account being created holds it too, except a bare served
  // domain whose creator may no longer hold it: that one is dropped so the
  // name is free, the rule a live holder follows.
  const pending = await database.getPdsPendingAccountByHandle({ handle })
  if (!pending || pending.actorId === ownActorId) return
  const isServedDomain = await getLocalDomainMatcher(database)
  if (
    isServedDomain(handle) &&
    !(await database.isEligibleInstanceHandleHolder({
      actorId: pending.actorId,
      host: handle
    }))
  ) {
    await dropPendingAccount(database, pending, 'creator no longer eligible')
    return
  }
  throw new PdsHandleTakenError()
}

const isHandleTakenError = (error: unknown): boolean =>
  isUniqueConstraintError(error) &&
  /pds_repos_handle_live_unique|pds_repos\.handle/.test(
    `${(error as { constraint?: string }).constraint ?? ''} ${
      (error as { message?: string }).message ?? ''
    }`
  )

// Runs a repo write under the per-DID lock, re-reading the repo there: a
// delete that landed after the caller's read leaves a tombstone, which no
// write may touch. `write` answers whether it changed the row.
export const writeLiveRepo = (
  database: Database,
  did: string,
  write: (current: PdsRepo) => Promise<boolean>
): Promise<boolean> =>
  withPdsRepoLock(database, did, async () => {
    const current = await database.getPdsRepo({ did })
    if (!current || current.status === 'deleted') return false
    return write(current)
  })

// The `#sync` payload for a repo's current head: a CAR rooted at the commit
// CID holding the signed commit block, as the reference PDS emits on
// activation.
const buildPdsSyncEventForRepo = async (
  database: Database,
  repo: PdsRepo
): Promise<Uint8Array> => {
  if (!repo.rootCid || !repo.rev) {
    throw new PdsRepoNotFoundError(repo.did)
  }
  const rootCid = parseCid(repo.rootCid)
  const rows = await database.getPdsBlocks({
    did: repo.did,
    cids: [repo.rootCid]
  })
  const blocks = new BlockMap()
  for (const row of rows) {
    blocks.set(parseCid(row.cid), row.bytes)
  }
  return formatPdsSyncEvent({
    did: repo.did,
    rev: repo.rev,
    blocks: await blocksToCarFile(rootCid, blocks)
  })
}

const normalizeHandleInput = (handle: string): string => {
  const normalized = normalizeHandle(handle.trim())
  if (!isValidHandle(normalized)) {
    throw new PdsValidationError(
      'Enter a valid handle, like alice.example.com.'
    )
  }
  return normalized
}

// Resolves a handle to its DID through DNS `_atproto` TXT or HTTPS
// `/.well-known/atproto-did`, the same resolver Settings › Other networks uses.
const resolveHandleDid = async (handle: string): Promise<string | null> => {
  try {
    const identity = await createBlueskyIdentityResolver().resolve(handle)
    return identity.did
  } catch (error) {
    logger.info({
      message: 'Hosted Bluesky handle did not resolve',
      handle,
      err: toLoggableError(error)
    })
    return null
  }
}

/**
 * Keeps the hosted account's `bluesky_accounts` row (authType `hosted`), which
 * holds the app's Bluesky state for it (sync status, cross-post default), in
 * step with its repo: writes it when missing (an account created before
 * D2.3b, or a create whose row write failed), copies a changed handle, and
 * removes a hosted row left with no live repo (or, with no row, a merge left
 * behind with no live repo). A row for an outside account
 * is left alone; the guards keep the two apart.
 */
const reconcileHostedAccountRow = async (
  database: Database,
  actor: Actor
): Promise<void> => {
  // The row first: a row written after this read comes from a repo that is
  // already live, so the repo read below cannot see "no repo" for it.
  const row = await database.getBlueskyAccount({ actorId: actor.id })
  if (row && row.authType !== 'hosted') return
  const repo = await database.getPdsRepo({ actorId: actor.id })
  if (!repo || repo.status === 'deleted') {
    // An orphan: a read that raced a delete wrote it after the delete removed
    // the row. It would block linking and fail every sync.
    // Only that row: a link or a new hosted account written since stays.
    if (row) {
      await database.deleteBlueskyAccount({
        actorId: actor.id,
        hostedDid: row.did
      })
    } else {
      // A merge an interrupted delete left behind would refuse every link.
      await database.clearStaleHostedOwnership({ apActorId: actor.id })
    }
    return
  }
  // A moved account's hosted row is removed once the move finishes, and while
  // the switch is still finishing its `bluesky_sessions` row holds the move
  // tokens; never recreate or drop the row here.
  if (getMovedToHost(repo) !== null) return
  const pdsUrl = getHostedPdsUrl(repo)
  if (!repo.handle || !pdsUrl) return
  if (
    row?.did === repo.did &&
    row.handle === repo.handle &&
    row.pdsUrl === pdsUrl
  ) {
    return
  }
  // Written under the repo lock, after reading the repo again, so a delete
  // (which removes the row under the same lock) cannot be undone by it.
  await withPdsRepoLock(database, repo.did, async () => {
    const current = await database.getPdsRepo({ did: repo.did })
    if (
      !current ||
      current.status === 'deleted' ||
      // Still the actor's repo, held by its owner (owner.ts) as it is now.
      current.actorId !==
        (await database.getBlueskyOwnerActorId({ actorId: actor.id })) ||
      !current.handle ||
      getMovedToHost(current) !== null
    ) {
      return
    }
    const latest = await database.getBlueskyAccount({ actorId: actor.id })
    if (latest && latest.authType !== 'hosted') return
    if (latest?.did === current.did) {
      await database.updateBlueskyAccountIdentity({
        actorId: actor.id,
        handle: current.handle,
        pdsUrl,
        domainHandle: false
      })
      return
    }
    // No row, or a stale hosted row of a deleted account: replaced.
    await database.saveBlueskyAccount({
      actorId: actor.id,
      did: current.did,
      handle: current.handle,
      pdsUrl,
      authType: 'hosted',
      domainHandle: false,
      crosspostByDefault: false
    })
  })
}

/**
 * The Settings › Bluesky card state: whether it should show, the PDS hostname,
 * the hosted repo (if any), the handles a new account may take and whether a
 * rotation key is configured. Every hosted-account action answers with it, so
 * it also reconciles the account's `bluesky_accounts` row (above).
 */
export const getHostedBlueskyAccountState = async ({
  database,
  actor
}: {
  database: Database
  actor: Actor
}): Promise<HostedBlueskyAccountState> => {
  await reconcileHostedAccountRow(database, actor)
  const context = await resolveHostedAccountContext(database, actor)
  const repo = await database.getPdsRepo({ actorId: actor.id })
  const rotationKeyConfigured = getPdsRotationKeyHex() !== null
  const liveRepo = repo && repo.status !== 'deleted' ? repo : null
  const movedTo = liveRepo ? getMovedToHost(liveRepo) : null
  // The repo's own domain decides, read now (not the served-domain snapshot).
  const clientSignIn =
    liveRepo && !movedTo
      ? await isPdsClientSignInEnabled(database, liveRepo.domain)
      : false
  const oauth =
    liveRepo && !movedTo
      ? await isPdsOAuthEnabled(database, liveRepo.domain)
      : false
  const spacesKey =
    liveRepo &&
    !movedTo &&
    isPdsSpacesAllowedOnDomain(liveRepo.domain, liveRepo.did)
      ? {
          publishedAt:
            (await database.getPdsRepoKemKey({ did: liveRepo.did }))
              ?.kemPublishedAt ?? null
        }
      : null
  let moveOut: HostedBlueskyMoveOutSummary | null = null
  if (liveRepo) {
    const stored = await readStoredBlueskySession(database, liveRepo.did)
    if (stored?.type === 'move-out') {
      moveOut = {
        pdsUrl: stored.pdsUrl,
        handle: stored.handle,
        stage:
          stored.switchedAt !== null || getMovedToHost(liveRepo) !== null
            ? 'switched'
            : 'started'
      }
    }
  }

  if (!context) {
    return {
      available: false,
      pdsEnabled: false,
      pdsHostname: null,
      rotationKeyConfigured,
      repo: await summarizeRepo(database, repo),
      handleChoices: [],
      customHandleAllowed: false,
      movedTo,
      moveOut,
      clientSignIn,
      oauth,
      spacesKey
    }
  }

  return {
    available: context.available,
    pdsEnabled: context.pdsEnabled,
    pdsHostname: context.entry.hostname,
    rotationKeyConfigured,
    repo: await summarizeRepo(database, repo),
    handleChoices: await getStateHandleChoices(
      database,
      actor,
      context,
      liveRepo?.handle ?? null
    ),
    customHandleAllowed: Boolean(liveRepo && !movedTo),
    movedTo,
    moveOut,
    clientSignIn,
    oauth,
    spacesKey
  }
}

/**
 * Creates a hosted did:plc account: a signing key, a genesis operation naming
 * the PDS host, the signing key, the handle and the server rotation key,
 * submitted to the PLC directory, then the local repo with `#identity` and
 * `#account` active.
 *
 * Before the submit, the handle, DID, encrypted signing key and signed
 * operation are kept as a pending account (`pds_pending_accounts`), which also
 * reserves the handle. A directory timeout, or a local create that fails after
 * the directory accepted the operation, leaves it in place, and the next
 * create with that handle resumes it: it resubmits the same operation only if
 * the directory does not have the DID, so no second DID is registered. A
 * refusal the directory will repeat (a 4xx) drops it.
 */
export const createHostedBlueskyAccount = async ({
  database,
  actor,
  handle
}: {
  database: Database
  actor: Actor
  handle: string
}): Promise<HostedBlueskyAccountState> => {
  const context = await requireUsableHostedContext(database, actor)
  const rotationKeypair = await requireRotationKeypair()

  // One create per actor at a time: two that both passed the checks would
  // both register a DID at the directory, and the loser's would be orphaned.
  await withPdsRepoLock(
    database,
    `actor:${actor.id}`,
    () =>
      createHostedRepoLocked({
        database,
        actor,
        handle,
        context,
        rotationKeypair
      }),
    { ttlMs: CREATE_LOCK_MS, waitMs: CREATE_LOCK_MS }
  )

  // The account exists either way: a profile write that fails is logged and
  // retried by the Settings card backfill, never by failing the creation.
  try {
    await syncHostedBlueskyProfile(database, actor.id)
  } catch (error) {
    logger.error({
      message: 'Could not write the hosted Bluesky profile after creation',
      actorId: actor.id,
      err: toLoggableError(error)
    })
  }

  return getHostedBlueskyAccountState({ database, actor })
}

// Three sequential PLC calls on a resumed pending account (isRegistered,
// submitPlcOperation, and isRegistered again on a definite refusal), each up
// to twice its timeout, plus the local create.
export const CREATE_LOCK_MS = 6 * PLC_DIRECTORY_TIMEOUT_MS + 30_000

// A refusal the directory will repeat for the same operation (a 4xx): the
// pending account can never be registered, so it is dropped. A timeout, a
// network failure or a 5xx may have been accepted, or may be next time.
const isDefinitePlcRefusal = (error: unknown): boolean =>
  error instanceof PlcDirectoryError &&
  error.statusCode >= 400 &&
  error.statusCode < 500

// Whether the directory already holds `did` with exactly `operation` (its
// genesis): true when it does, false when it answers 404. Anything else, a
// failure or a different operation under the DID, is thrown and keeps the
// pending account; only this server's rotation key can sign for the DID, so
// an honest directory never answers with another operation here.
const isRegistered = async (
  did: string,
  operation: PlcSignedOperation
): Promise<boolean> => {
  let last: PlcSignedOperation
  try {
    last = await getLastPlcOperation(did)
  } catch (error) {
    if (error instanceof PlcDirectoryError && error.statusCode === 404) {
      return false
    }
    throw error
  }
  if (
    (await cidForOperation(last)).toString() !==
    (await cidForOperation(operation)).toString()
  ) {
    throw new PlcDirectoryError(
      `PLC directory holds a different operation for ${did}`,
      0
    )
  }
  return true
}

// Drops a pending account the actor can no longer finish. Its DID may
// already be registered at the directory; it is then left there unused.
const dropPendingAccount = async (
  database: Database,
  pending: PdsPendingAccount,
  reason: string
): Promise<void> => {
  await database.deletePdsPendingAccount({
    actorId: pending.actorId,
    did: pending.did
  })
  logger.info({
    message: 'Dropped a pending hosted Bluesky account',
    actorId: pending.actorId,
    did: pending.did,
    reason
  })
}

const createHostedRepoLocked = async ({
  database,
  actor,
  handle,
  context,
  rotationKeypair
}: {
  database: Database
  actor: Actor
  handle: string
  context: HostedAccountContext
  rotationKeypair: Secp256k1Keypair
}): Promise<void> => {
  const existing = await database.getPdsRepo({ actorId: actor.id })
  if (existing && existing.status !== 'deleted') {
    throw new PdsHostedAccountExistsError()
  }
  // Only an outside link refuses: a hosted row left by a deleted account is
  // this server's own, and the new account's row replaces it.
  const linked = await database.getBlueskyAccount({ actorId: actor.id })
  if (linked && linked.authType !== 'hosted') {
    throw new PdsHostedAccountLinkedError()
  }

  const normalizedHandle = normalizeHandleInput(handle)
  let pending = await database.getPdsPendingAccount({ actorId: actor.id })
  // A pending account keeps its handle (it may hold a DID the directory took).
  const choices = await getHandleChoices(
    database,
    actor,
    context,
    pending?.domain === context.domain ? pending.handle : null
  )
  const isOffered = (value: string) =>
    choices.some((choice) => choice.handle === value)

  // One started on a domain the actor has left, or with a handle no longer
  // on offer, can never be finished: drop it and start over.
  if (pending && pending.domain !== context.domain) {
    await dropPendingAccount(database, pending, 'domain changed')
    pending = null
  } else if (pending && !isOffered(pending.handle)) {
    await dropPendingAccount(database, pending, 'handle no longer offered')
    pending = null
  }
  // A started account finishes with the handle it was signed with.
  if (pending && pending.handle !== normalizedHandle) {
    throw new PdsHandleNotAllowedError(
      `Finish creating the account started as @${pending.handle} first.`
    )
  }
  if (!isOffered(normalizedHandle)) {
    throw new PdsHandleNotAllowedError(
      'Choose one of the offered handles for a new account.'
    )
  }
  await assertHandleFree(database, normalizedHandle, null, actor.id)

  let resumed: {
    did: string
    operation: PlcSignedOperation
    signingKey: Secp256k1Keypair
  } | null = null
  if (pending) {
    const operation = JSON.parse(pending.plcOperation) as PlcSignedOperation
    const signingKey = await loadPdsSigningKey(pending, { exportable: true })
    // The directory may have taken the operation before a timeout or a failed
    // local write: then only the local create is left.
    if (await isRegistered(pending.did, operation)) {
      resumed = { did: pending.did, operation, signingKey }
    } else if (
      !operation.rotationKeys.includes(rotationKeypair.did()) ||
      operation.services.atproto_pds?.endpoint !==
        `https://${context.entry.hostname}`
    ) {
      // Signed with a rotation key or PDS hostname the server no longer
      // uses, and never registered: start over with a fresh operation.
      await dropPendingAccount(database, pending, 'configuration changed')
      // Its keep rule ends with it: a fresh account needs a name on offer.
      const offered = await getHandleChoices(database, actor, context, null)
      if (!offered.some((choice) => choice.handle === normalizedHandle)) {
        throw new PdsHandleNotAllowedError(
          'Choose one of the offered handles for a new account.'
        )
      }
    } else {
      await submitPendingOperation(database, actor.id, pending.did, operation)
      resumed = { did: pending.did, operation, signingKey }
    }
  }

  let did: string
  let operation: PlcSignedOperation
  let signingKey: Secp256k1Keypair
  if (resumed) {
    ;({ did, operation, signingKey } = resumed)
  } else {
    await consumeHostedBlueskyRateLimit(database, actor.id, 'create')
    signingKey = await createPdsSigningKey()
    const genesis = await createGenesisOperation({
      rotationKeys: [rotationKeypair.did()],
      signingKeyDid: signingKey.did(),
      handle: normalizedHandle,
      pdsEndpoint: `https://${context.entry.hostname}`,
      rotationKeypair
    })
    did = genesis.did
    operation = genesis.operation
    // Reserve the handle and keep what a resume needs before the directory
    // sees the operation.
    const reserved = await database.createPdsPendingAccount({
      actorId: actor.id,
      did,
      domain: context.domain,
      handle: normalizedHandle,
      signingKey: await encryptPdsSigningKey(signingKey, did),
      plcOperation: JSON.stringify(operation)
    })
    if (reserved !== 'created') throw new PdsHandleTakenError()
    await submitPendingOperation(database, actor.id, did, operation)
  }

  // `initializePdsRepo` removes the pending account in the same transaction.
  try {
    await createPdsRepo(database, {
      did,
      actorId: actor.id,
      domain: context.domain,
      handle: normalizedHandle,
      plcOperation: JSON.stringify(operation),
      signingKey
    })
  } catch (error) {
    logger.error({
      message:
        'Hosted Bluesky account repo creation failed after the PLC submit; a retry resumes the same DID',
      actorId: actor.id,
      did,
      err: toLoggableError(error)
    })
    throw isHandleTakenError(error) ? new PdsHandleTakenError() : error
  }
}

// Submits a pending account's genesis operation. A refusal the directory
// will repeat drops the pending account (and frees its handle), unless the
// directory turns out to hold the DID after all (an earlier submit it took
// after timing out); any other failure keeps it for the next attempt.
const submitPendingOperation = async (
  database: Database,
  actorId: string,
  did: string,
  operation: PlcSignedOperation
): Promise<void> => {
  try {
    await submitPlcOperation(did, operation)
  } catch (error) {
    if (!isDefinitePlcRefusal(error)) throw error
    let registered: boolean
    try {
      registered = await isRegistered(did, operation)
    } catch {
      // Unknown either way: keep the pending account for the next attempt.
      throw error
    }
    if (registered) return
    await database.deletePdsPendingAccount({ actorId, did })
    throw error
  }
}

/** Turns the account off: status `deactivated` and `#account` active:false. */
export const deactivateHostedBlueskyAccount = async ({
  database,
  actor
}: {
  database: Database
  actor: Actor
}): Promise<HostedBlueskyAccountState> => {
  const repo = await requireHostedRepo(database, actor)
  if (repo.status === 'deleted') throw new PdsHostedAccountNotFoundError()
  const movedTo = getMovedToHost(repo)
  if (movedTo) throw new PdsAccountMovedError(movedTo)
  await assertNoMoveInProgress(database, repo.did)

  await writeLiveRepo(database, repo.did, async (current) => {
    const currentMovedTo = getMovedToHost(current)
    if (currentMovedTo) throw new PdsAccountMovedError(currentMovedTo)
    // Signed-in Bluesky apps are signed out; app passwords stay for turning
    // back on.
    const changed = await database.updatePdsRepoStatus({
      did: repo.did,
      status: 'deactivated',
      revokeCredentials: 'sessions'
    })
    if (!changed) return false
    // A repo moderation took down stays announced as taken down.
    const status = await getEffectivePdsRepoStatus(database, {
      did: repo.did,
      status: 'deactivated'
    })
    await database.appendPdsEvent({
      did: repo.did,
      type: 'account',
      payload: formatPdsAccountEvent({
        did: repo.did,
        active: false,
        status: status === 'takendown' ? 'takendown' : 'deactivated'
      })
    })
    return true
  })

  return getHostedBlueskyAccountState({ database, actor })
}

/**
 * Turns the account back on: status `active` and `#account` active:true. The
 * gates are re-checked, so a suspended or disabled actor cannot reactivate.
 */
export const reactivateHostedBlueskyAccount = async ({
  database,
  actor
}: {
  database: Database
  actor: Actor
}): Promise<HostedBlueskyAccountState> => {
  const repo = await requireHostedRepo(database, actor)
  if (repo.status === 'deleted') throw new PdsHostedAccountNotFoundError()
  const movedTo = getMovedToHost(repo)
  if (movedTo) throw new PdsAccountMovedError(movedTo)
  await requireRepoDomainContext(database, actor, repo)

  await writeLiveRepo(database, repo.did, async (current) => {
    const currentMovedTo = getMovedToHost(current)
    if (currentMovedTo) throw new PdsAccountMovedError(currentMovedTo)
    // Already on: nothing to announce again.
    if (current.status === 'active') return false
    // The reference sequences account, identity and sync on activation; they
    // go in the status change's transaction, so a failure leaves the account
    // off and a retry announces it.
    return database.updatePdsRepoStatus({
      did: repo.did,
      status: 'active',
      events: [
        {
          type: 'account',
          payload: formatPdsAccountEvent({ did: repo.did, active: true })
        },
        {
          type: 'identity',
          payload: formatPdsIdentityEvent({
            did: repo.did,
            handle: current.handle ?? undefined
          })
        },
        {
          type: 'sync',
          payload: await buildPdsSyncEventForRepo(database, current)
        }
      ]
    })
  })

  // Edits made while the account was off were skipped, so apply them now.
  await enqueueHostedBlueskyProfileSync({ actorId: actor.id })

  return getHostedBlueskyAccountState({ database, actor })
}

/**
 * The actor's repo when its account may take the handle now, and
 * whether the handle must first resolve to its DID: the PDS handle and the
 * bare served domain are answered by this server. Asks no other server.
 */
const requireHandleChange = async (
  database: Database,
  actor: Actor,
  handle: string
): Promise<{
  repo: PdsRepo
  normalizedHandle: string
  mustResolve: boolean
}> => {
  const repo = await requireUpdatableRepo(database, actor)
  if (repo.status !== 'active') throw new PdsHostedAccountInactiveError()
  const context = await requireRepoDomainContext(database, actor, repo)

  const normalizedHandle = normalizeHandleInput(handle)
  await assertHandleFree(database, normalizedHandle, repo.did, actor.id)
  const choices = await getHandleChoices(database, actor, context, repo.handle)
  const selfAnswered = choices.some(
    (choice) => choice.handle === normalizedHandle
  )
  if (selfAnswered) return { repo, normalizedHandle, mustResolve: false }

  const isServedDomain = await getLocalDomainMatcher(database)
  const ownedElsewhere = isReservedPdsSubdomainHandle(
    normalizedHandle,
    isServedDomain,
    context.config
  )
  // A reserved name on a PDS hostname is refused whatever owns it, but the
  // account that already holds it keeps it (one not among its choices, too).
  if (
    normalizedHandle !== repo.handle &&
    isReservedHostedHandle(normalizedHandle, context.config)
  ) {
    throw new PdsHandleNotAllowedError(
      'That name is reserved. Choose another handle.'
    )
  }
  // The actor's own PDS subdomain handle, when another host owns that name.
  if (
    ownedElsewhere &&
    normalizedHandle === pdsSubdomainHandle(actor, context.entry)
  ) {
    throw new PdsHandleNotAllowedError(
      'That handle belongs to another domain on this server. Choose another handle.'
    )
  }
  // Any other name at or below a PDS hostname can never be verified: this
  // server's atproto-did answers only a `<username>.<PDS host>` there.
  if (
    normalizedHandle !== repo.handle &&
    isAtOrBelowPdsHostname(normalizedHandle, context.config)
  ) {
    throw new PdsHandleNotAllowedError(
      'That handle is not available on this server. Choose another handle.'
    )
  }
  // A bare served domain is answered by this server, so DNS cannot prove
  // ownership: only the bare-domain holder check may grant it.
  if (isServedDomain(normalizedHandle)) {
    if (
      !(await database.canHoldInstanceHandle({
        actorId: actor.id,
        host: normalizedHandle
      }))
    ) {
      throw new PdsHandleNotAllowedError(
        'That handle is a domain this server serves. Choose another handle.'
      )
    }
    return { repo, normalizedHandle, mustResolve: false }
  }
  return { repo, normalizedHandle, mustResolve: true }
}

/**
 * Changes the handle: a server-signed PLC update (alsoKnownAs) chained on the
 * directory's last operation, then `#identity`. A custom domain handle must resolve to
 * this DID first; the PDS handle and the bare served domain are answered by
 * this server and skip the check.
 */
export const changeHostedBlueskyHandle = async ({
  database,
  actor,
  handle
}: {
  database: Database
  actor: Actor
  handle: string
}): Promise<HostedBlueskyAccountState> => {
  const checked = await requireHandleChange(database, actor, handle)
  const { normalizedHandle } = checked
  if (
    checked.mustResolve &&
    (await resolveHandleDid(normalizedHandle)) !== checked.repo.did
  ) {
    throw new PdsHandleNotResolvedError(normalizedHandle)
  }

  const rotationKeypair = await requireRotationKeypair()
  await withPlcUpdateLock(database, actor, async () => {
    // Again: anything may have changed while waiting.
    const { repo, mustResolve } = await requireHandleChange(
      database,
      actor,
      handle
    )
    if (repo.did !== checked.repo.did) throw new PdsHostedAccountReplacedError()
    // This server answered for the name before the wait, and no longer does.
    if (mustResolve && !checked.mustResolve) {
      throw new PdsHandleNotResolvedError(normalizedHandle)
    }
    await consumeHostedBlueskyRateLimit(database, actor.id, 'handle')
    const operation = await createChainedUpdate(repo.did, rotationKeypair, {
      alsoKnownAs: [`at://${normalizedHandle}`]
    })

    await submitPlcOperation(repo.did, operation)

    await writeLiveRepo(database, repo.did, async (current) => {
      const currentMovedTo = getMovedToHost(current)
      if (currentMovedTo) throw new PdsAccountMovedError(currentMovedTo)
      const changed = await database
        .updatePdsRepoIdentity({
          did: repo.did,
          handle: normalizedHandle,
          plcOperation: JSON.stringify(operation)
        })
        .catch((error: unknown) => {
          throw isHandleTakenError(error) ? new PdsHandleTakenError() : error
        })
      if (!changed) return false
      await database.appendPdsEvent({
        did: repo.did,
        type: 'identity',
        payload: formatPdsIdentityEvent({
          did: repo.did,
          handle: normalizedHandle
        })
      })
      return true
    })
  })

  return getHostedBlueskyAccountState({ database, actor })
}

/**
 * Adds a `did:key` recovery key first in `rotationKeys`, or removes it when
 * `recoveryKeyDid` is null, through a server-signed PLC update chained on the
 * directory's last operation. The caller has already checked the account's
 * current password.
 */
export const setHostedBlueskyRecoveryKey = async ({
  database,
  actor,
  recoveryKeyDid
}: {
  database: Database
  actor: Actor
  recoveryKeyDid: string | null
}): Promise<HostedBlueskyAccountState> => {
  const checked = await requireUpdatableRepo(database, actor)
  await requireRepoDomainContext(database, actor, checked)

  if (recoveryKeyDid !== null) {
    try {
      parseDidKey(recoveryKeyDid)
    } catch {
      throw new PdsRecoveryKeyInvalidError()
    }
  }

  const rotationKeypair = await requireRotationKeypair()
  const serverKeyDid = rotationKeypair.did()
  const rotationKeys =
    recoveryKeyDid && recoveryKeyDid !== serverKeyDid
      ? [recoveryKeyDid, serverKeyDid]
      : [serverKeyDid]

  await withPlcUpdateLock(database, actor, async () => {
    const repo = await requireUpdatableRepo(database, actor)
    if (repo.did !== checked.did) throw new PdsHostedAccountReplacedError()
    await requireRepoDomainContext(database, actor, repo)
    await consumeHostedBlueskyRateLimit(database, actor.id, 'recovery')
    const operation = await createChainedUpdate(repo.did, rotationKeypair, {
      rotationKeys
    })

    await submitPlcOperation(repo.did, operation)

    await writeLiveRepo(database, repo.did, async (current) => {
      const currentMovedTo = getMovedToHost(current)
      if (currentMovedTo) throw new PdsAccountMovedError(currentMovedTo)
      return database.updatePdsRepoIdentity({
        did: repo.did,
        recoveryKeyDid,
        plcOperation: JSON.stringify(operation)
      })
    })
  })

  return getHostedBlueskyAccountState({ database, actor })
}

/**
 * Deletes the account: `#account` active:false status `deleted`, status
 * `deleted`, the blob files and the repo's records, blocks and blobs. The
 * `pds_repos` row and its events stay as a tombstone that retention removes
 * after the event window.
 *
 * The DID stays registered at the PLC directory: a PLC tombstone is out of
 * scope for D2.3a.
 */
export const deleteHostedBlueskyAccount = async ({
  database,
  actor,
  confirmHandle
}: {
  database: Database
  actor: Actor
  confirmHandle: string
}): Promise<HostedBlueskyAccountState> => {
  let deletedMove: StoredBlueskyMoveOutSession | null = null
  await withPdsRepoLock(
    database,
    `actor:${actor.id}`,
    async () => {
      const repo = await requireHostedRepo(database, actor)
      if (repo.status === 'deleted') throw new PdsHostedAccountNotFoundError()
      await assertNoUnswitchedMove(database, repo)

      // A moved copy has no handle here (the switch cleared it), so there is
      // nothing to type back; a live account still confirms with its handle.
      if (getMovedToHost(repo) === null) {
        if (
          !repo.handle ||
          confirmHandle.trim().toLowerCase() !== repo.handle.toLowerCase()
        ) {
          throw new PdsConfirmHandleMismatchError()
        }
      }

      // The event goes first: if a later step fails, the repo is still live and
      // the owner can delete it again. Once the status flips, retention finishes
      // whatever content and blob files a failure left behind. For a moved copy,
      // the DID now lives on another PDS, so no `#account` event is emitted.
      await writeLiveRepo(database, repo.did, async (current) => {
        if (getMovedToHost(current) === null) {
          await database.appendPdsEvent({
            did: repo.did,
            type: 'account',
            payload: formatPdsAccountEvent({
              did: repo.did,
              active: false,
              status: 'deleted'
            })
          })
        }
        const changed = await database.updatePdsRepoStatus({
          did: repo.did,
          status: 'deleted'
        })
        if (!changed) return false
        // The app's state for the account (its `bluesky_accounts` row, follows
        // and interactions) goes only once the status has flipped, so a failed
        // flip leaves a live account whole. If this delete fails, the next state
        // read removes the hosted row that no longer has a live repo. An outside
        // link is not this account's.
        // The account delete removes the DID's session row too, so the move
        // goes first: the row it returns is the one whose tokens are revoked.
        deletedMove = await deleteMoveOutSession(database, repo.did)
        // Its posts stored here go with it, tombstoned, unless it moved out:
        // then they are live on the new PDS (and may be another profile's
        // link now).
        if (getMovedToHost(current) === null) {
          await database.deleteBlueskyNativeCopiesOfDid({ did: repo.did })
        }
        await database.deleteBlueskyAccount({
          actorId: actor.id,
          hostedDid: repo.did
        })
        const storageKeys = await database.listPdsBlobStorageKeys({
          did: repo.did
        })
        await deletePdsBlobFilesBestEffort(storageKeys, {
          context: { did: repo.did, reason: 'hosted_account_deleted' }
        })
        await database.deletePdsRepoContent({ did: repo.did })
        return true
      })
    },
    { ttlMs: MOVE_LOCK_MS, waitMs: MOVE_LOCK_WAIT_MS }
  )

  // The move's destination session goes with the copy here; best effort, since
  // the account is deleted either way.
  await revokeMoveOutTokens(deletedMove)

  return getHostedBlueskyAccountState({ database, actor })
}
