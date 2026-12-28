import { EXPECTED_ACTOR_HEADER } from '@/lib/services/statuses/expectedActor'
import type { Status } from '@/lib/types/domain/status'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'
import { normalizeActorId } from '@/lib/utils/activitypub'
import { idToUrl } from '@/lib/utils/urlToId'

import { throwApiError } from './http'

// Always with a domain: the server reads a bare mention as someone on the
// sender's own domain, and one server can have several. Never the host of the
// account's `uri`, which can differ from the handle's domain (localizeAccount).
const accountMention = (account: MastodonAccount, bareAcctHost: string) => {
  const handle = account.acct || account.username
  if (handle.includes('@')) return `@${handle}`
  // The configured host may carry a scheme.
  return `@${handle}@${bareAcctHost.replace(/^https?:\/\//, '')}`
}

const isAccountActor = (account: MastodonAccount, actorIds: string[]) => {
  const ids = new Set(actorIds.map((id) => normalizeActorId(id)))
  // `uri` is the actor id. `url` is a profile page (`/@name`) on some accounts
  // and `id` a public id that is no address at all, so both are only fallbacks
  // for entities built before the id flip.
  return [account.uri, account.url, idToUrl(account.id)].some((candidate) => {
    const actorId = candidate ? normalizeActorId(candidate) : null
    return Boolean(actorId) && ids.has(actorId)
  })
}

// The server sends a direct reply to the accounts its text mentions and to the
// parent's author, nobody else; only a reply to yourself that mentions nobody
// goes to the parent's own recipients (getDirectThreadRecipients). So everyone
// is mentioned, except where the one other person gets it without.
const getRecipientsToMention = (
  recipients: MastodonAccount[],
  message: string,
  currentActorId: string,
  replyStatus?: Status
) => {
  if (!replyStatus || recipients.length !== 1) return recipients
  const [recipient] = recipients
  const getsItAnyway =
    isAccountActor(recipient, [replyStatus.actorId]) ||
    (replyStatus.actorId === currentActorId &&
      // Any `@` counts: a needless mention is harmless, a missed one loses the
      // message.
      !message.includes('@') &&
      isAccountActor(recipient, [...replyStatus.to, ...replyStatus.cc]))
  return getsItAnyway ? [] : recipients
}

export interface CreateDirectMessageResult {
  uri: string
  [key: string]: unknown
}

export interface CreateDirectMessageParams {
  message: string
  /** Everyone it is for, without the sender. */
  recipients: MastodonAccount[]
  /**
   * The host a recipient whose `acct` has no domain is on: the configured one
   * for a conversation's accounts, the visited one for a search's.
   */
  bareAcctHost: string
  replyStatus?: Status
  /** The profile it is written as. */
  currentActorId: string
  /** One per draft, kept across retries: the server posts a key only once. */
  idempotencyKey: string
}

export const createDirectMessage = async ({
  message,
  recipients,
  bareAcctHost,
  replyStatus,
  currentActorId,
  idempotencyKey
}: CreateDirectMessageParams): Promise<CreateDirectMessageResult> => {
  const normalizedMessage = message.trim()
  if (!normalizedMessage) {
    throw new Error('Message must not be empty')
  }
  if (recipients.length === 0 && !replyStatus) {
    throw new Error('At least one recipient is required')
  }

  const recipientsToMention = getRecipientsToMention(
    recipients,
    normalizedMessage,
    currentActorId,
    replyStatus
  )
  const mentionPrefix = recipientsToMention
    .map((recipient) => accountMention(recipient, bareAcctHost))
    .join(' ')
  const status = [mentionPrefix, normalizedMessage].filter(Boolean).join(' ')
  const response = await fetch('/api/v1/statuses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Idempotency-Key': idempotencyKey,
      [EXPECTED_ACTOR_HEADER]: currentActorId
    },
    // `replyStatus.id` is the raw AP URI of the status being replied to; POST
    // /api/v1/statuses resolves `in_reply_to_id` through resolveStatusIdParam,
    // which passes a raw URI straight through, so send it unencoded.
    body: JSON.stringify({
      status,
      visibility: 'direct',
      ...(replyStatus ? { in_reply_to_id: replyStatus.id } : {})
    })
  })
  if (!response.ok) {
    return throwApiError(response, 'Failed to send message')
  }
  return (await response.json()) as CreateDirectMessageResult
}
