import { applyDomainBlock } from '@/lib/actions/applyDomainBlock'
import { applyMute } from '@/lib/actions/applyMute'
import { blockActor } from '@/lib/actions/blockActor'
import { followActor } from '@/lib/actions/followActor'
import { Database } from '@/lib/database/types'
import { fetchRemoteStatusJob } from '@/lib/jobs/fetchRemoteStatusJob'
import { FETCH_REMOTE_STATUS_JOB_NAME } from '@/lib/jobs/names'
import { resolveAccountTarget } from '@/lib/services/actors/resolveAccountTarget'
import { checkFollowingTotal } from '@/lib/services/billing/checkActionLimits'
import { isLocalFederationDomain } from '@/lib/services/federation/domainPolicy'
import { normalizeActorHost } from '@/lib/services/federation/domainRules'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import { Actor } from '@/lib/types/domain/actor'
import { actorIdsMatch } from '@/lib/utils/activitypub'

import {
  BULK_IMPORT_LIST_NAME_MAX_LENGTH,
  BulkImportRowData,
  BulkImportType
} from './types'

export type ImportRowResult = { imported: boolean; error?: string }

// Mastodon's `extract_rows_by_acct` strips the local domain so a file naming
// `me@this.server` matches the local actor; here every handle is compared as a
// lowercase `username@domain` (usernames are case-insensitive), and a bare
// username belongs to the importing actor's own domain.
export const toAcctKey = (acct: string, actor: Actor): string => {
  const handle = acct.trim().replace(/^@/, '').toLowerCase()
  return handle.includes('@')
    ? handle
    : `${handle}@${actor.domain}`.toLowerCase()
}

export const getActorAcctKey = (target: {
  username: string
  domain: string
}): string => `${target.username}@${target.domain}`.toLowerCase()

export const isValidListName = (name: string | undefined): name is string =>
  Boolean(name) && name!.length <= BULK_IMPORT_LIST_NAME_MAX_LENGTH

// Mastodon's FollowService#following_not_allowed?: a moved target, a blocked
// pair (either way) or a blocked domain. The blocked_domains.csv of Mastodon
// names the domain of the account's handle, which on a split-domain server is
// not the host of the actor, so both are checked.
const getFollowNotAllowedError = async (
  database: Database,
  actor: Actor,
  target: Actor,
  acct: string
): Promise<string | null> => {
  if (target.movedTo) return 'Account has moved'
  if (
    await database.isEitherBlocking({
      actorIdA: actor.id,
      actorIdB: target.id
    })
  ) {
    return 'Account is blocked'
  }
  const acctDomain = normalizeActorHost(
    toAcctKey(acct, actor).split('@')[1] ?? ''
  )
  const domains = new Set([target.domain, acctDomain].filter(Boolean))
  for (const domain of domains) {
    if (
      await database.isDomainBlockedByActor({
        actorId: actor.id,
        domain: domain as string
      })
    ) {
      return 'Account is blocked'
    }
  }
  return null
}

const importAccountRow = async ({
  database,
  actor,
  type,
  data
}: {
  database: Database
  actor: Actor
  type: 'following' | 'blocking' | 'muting' | 'lists'
  data: BulkImportRowData
}): Promise<ImportRowResult> => {
  if (type === 'lists' && !isValidListName(data.list_name)) {
    return { imported: false, error: 'Invalid list name' }
  }
  if (!data.acct) return { imported: false, error: 'Account not found' }

  // The overwrite pre-pass may have resolved the handle already.
  let target = data.resolvedActorId
    ? await database.getActorFromId({ id: data.resolvedActorId })
    : undefined
  if (!target) {
    const resolved = await resolveAccountTarget({
      database,
      input: toAcctKey(data.acct, actor),
      currentActor: actor
    })
    if (resolved.type === 'forbidden') {
      return { imported: false, error: 'Domain not allowed' }
    }
    if (resolved.type !== 'resolved') {
      return { imported: false, error: 'Account not found' }
    }
    target = resolved.actor
  }
  const isSelf = actorIdsMatch(target.id, actor.id)

  if (type === 'following') {
    if (isSelf) return { imported: false, error: 'Cannot follow yourself' }
    const notAllowed = await getFollowNotAllowedError(
      database,
      actor,
      target,
      data.acct
    )
    if (notAllowed) return { imported: false, error: notAllowed }
    const planLimit = await checkFollowingTotal(database, actor, target.id)
    if (planLimit) return { imported: false, error: planLimit.error }
    const result = await followActor({
      database,
      currentActor: actor,
      requestedActorId: target.id,
      // A missing or blank cell is undefined: an existing follow keeps its
      // stored preference and only a new follow gets the defaults.
      reblogs: data.show_reblogs ?? undefined,
      notify: data.notify ?? undefined,
      languages: data.languages ?? undefined
    })
    if (result.type === 'forbidden') {
      return { imported: false, error: 'Domain not allowed' }
    }
    if (result.type === 'moved') {
      return { imported: false, error: 'Account has moved' }
    }
    if (result.type === 'not-found') {
      return { imported: false, error: 'Account not found' }
    }
    return { imported: true }
  }

  if (type === 'blocking') {
    if (isSelf) return { imported: false, error: 'Cannot block yourself' }
    // An existing block is left as it is: applyBlock keeps it, and a second
    // Block would only be federated again.
    if (
      await database.isBlocking({ actorId: actor.id, targetActorId: target.id })
    ) {
      return { imported: true }
    }
    const result = await blockActor({
      database,
      currentActor: actor,
      requestedActorId: target.id
    })
    if (result.type === 'forbidden') {
      return { imported: false, error: 'Domain not allowed' }
    }
    if (result.type === 'not-found') {
      return { imported: false, error: 'Account not found' }
    }
    return { imported: true }
  }

  if (type === 'muting') {
    if (isSelf) return { imported: false, error: 'Cannot mute yourself' }
    // Our `notifications` flag is Mastodon's `hide_notifications`
    // (the mute route's `notifications` param, default true).
    const notifications = data.hide_notifications ?? true
    const existing = await database.getMute({
      actorId: actor.id,
      targetActorId: target.id
    })
    // A mute that stays as it is is not applied again, which would send a
    // Bluesky account's mute to Bluesky again.
    if (existing?.endsAt === null && existing.notifications === notifications) {
      return { imported: true }
    }
    await applyMute({
      database,
      actorId: actor.id,
      targetActorId: target.id,
      notifications,
      endsAt: null
    })
    return { imported: true }
  }

  // lists
  const list = (await database.getLists({ actorId: actor.id })).find(
    (item) => item.title === data.list_name
  )
  if (!list) return { imported: false, error: 'List not found' }

  if (!isSelf) {
    const notAllowed = await getFollowNotAllowedError(
      database,
      actor,
      target,
      data.acct
    )
    if (notAllowed) return { imported: false, error: notAllowed }
    const planLimit = await checkFollowingTotal(database, actor, target.id)
    if (planLimit) return { imported: false, error: planLimit.error }
    // Plain follow with default options; an existing follow is left alone.
    const result = await followActor({
      database,
      currentActor: actor,
      requestedActorId: target.id
    })
    if (result.type === 'forbidden') {
      return { imported: false, error: 'Domain not allowed' }
    }
    if (result.type === 'moved') {
      return { imported: false, error: 'Account has moved' }
    }
    if (result.type === 'not-found') {
      return { imported: false, error: 'Account not found' }
    }
  }

  const added = await database.addListAccounts({
    listId: list.id,
    actorId: actor.id,
    targetActorIds: [target.id],
    requireFollowOrRequest: true
  })
  if (added.unrelatedActorIds.length > 0) {
    return { imported: false, error: 'Account is not followed' }
  }
  return { imported: true }
}

const importBookmarkRow = async ({
  database,
  actor,
  data
}: {
  database: Database
  actor: Actor
  data: BulkImportRowData
}): Promise<ImportRowResult> => {
  const uri = data.uri
  if (!uri) return { imported: false, error: 'Status not found' }

  let status = await database.getStatus({ statusId: uri })
  if (!status) {
    if (!URL.canParse(uri)) {
      return { imported: false, error: 'Invalid status URI' }
    }
    // A status that claims to live here but is not stored is gone.
    if (await isLocalFederationDomain(database, uri)) {
      return { imported: false, error: 'Status not found' }
    }
    // Same fetch the status page queues for an unknown remote status; the job
    // stores a public note (and its replies' first page) or nothing.
    await fetchRemoteStatusJob(database, {
      id: `fetch-remote-status-${uri}`,
      name: FETCH_REMOTE_STATUS_JOB_NAME,
      signingDomain: actor.domain,
      data: { statusId: uri, firstPageOnly: true }
    })
    status = await database.getStatus({ statusId: uri })
    if (!status) return { imported: false, error: 'Status not found' }
  }

  if (!(await canActorReadStatus({ database, status, currentActor: actor }))) {
    return { imported: false, error: 'Status not found' }
  }

  await database.createBookmark({ actorId: actor.id, statusId: status.id })
  return { imported: true }
}

/**
 * Mastodon's BulkImportRowService for one row. Every branch is idempotent: a
 * re-delivered job may run a row again before it is marked processed.
 */
export const importRow = async ({
  database,
  actor,
  type,
  data
}: {
  database: Database
  actor: Actor
  type: BulkImportType
  data: BulkImportRowData
}): Promise<ImportRowResult> => {
  switch (type) {
    case 'following':
    case 'blocking':
    case 'muting':
    case 'lists':
      return importAccountRow({ database, actor, type, data })
    case 'domain_blocking': {
      const domain = data.domain ? normalizeActorHost(data.domain) : null
      // The domain block route rejects these the same way (422).
      if (!domain || domain.includes('*')) {
        return { imported: false, error: 'Invalid domain' }
      }
      await applyDomainBlock({ database, actorId: actor.id, domain })
      return { imported: true }
    }
    case 'bookmarks':
      return importBookmarkRow({ database, actor, data })
  }
}
