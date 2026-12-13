import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'

/**
 * A block either way: the viewer blocks them, or they block the viewer. No
 * way to follow is offered then, wherever the account is listed.
 */
export const isBlockedRelationship = (
  relationship: MastodonRelationship | null | undefined
) => Boolean(relationship?.blocking || relationship?.blocked_by)
