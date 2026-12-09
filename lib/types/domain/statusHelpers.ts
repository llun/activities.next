import type {
  QuoteApprovalPolicy,
  QuoteState,
  Status,
  StatusNote,
  StatusPoll
} from '@/lib/types/domain/status'

const QUOTE_STATES = new Set<string>([
  'pending',
  'accepted',
  'rejected',
  'revoked',
  'deleted'
])

const QUOTE_APPROVAL_POLICIES = new Set<string>([
  'public',
  'followers',
  'nobody'
])

export const isQuoteState = (value: unknown): value is QuoteState =>
  typeof value === 'string' && QUOTE_STATES.has(value)

export const isQuoteApprovalPolicy = (
  value: unknown
): value is QuoteApprovalPolicy =>
  typeof value === 'string' && QUOTE_APPROVAL_POLICIES.has(value)

// Schema-free mirror of the Zod `StatusType` enum in `./status` so client
// components can compare `status.type === StatusType.enum.Note` (etc.) without
// pulling `zod` or `lodash/identity` into browser bundles.
export const StatusType = {
  enum: {
    Note: 'Note',
    Announce: 'Announce',
    Poll: 'Poll'
  }
} as const

export type StatusTypeValue =
  (typeof StatusType.enum)[keyof typeof StatusType.enum]

export const getOriginalStatus = (status: Status): StatusNote | StatusPoll => {
  if (status.type === StatusType.enum.Announce) {
    return getOriginalStatus(status.originalStatus)
  }

  return status
}

// A Bluesky post, or a boost of one. Likes, reposts, and replies go through
// the viewer's linked Bluesky account (never ActivityPub); signed-out viewers
// see only a hosted account's own posts (`blueskyHosted`, decision 3).
export const isBlueskyStatus = (status: Status): boolean =>
  getOriginalStatus(status).network === 'bluesky'

export const hasStatusBeenEdited = (status: Status): boolean => {
  const originalStatus = getOriginalStatus(status)
  return originalStatus.edits.length > 0
}
