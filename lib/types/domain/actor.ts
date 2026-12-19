import { z } from 'zod'

import { Account } from '@/lib/types/domain/account'

export const ACTOR_TYPES = [
  'Person',
  'Service',
  'Application',
  'Group',
  'Organization'
] as const

export const ActorType = z.enum(ACTOR_TYPES)
export type ActorType = z.infer<typeof ActorType>

export const ActorEmojiTag = z.object({
  type: z.literal('emoji'),
  name: z.string(),
  value: z.string()
})
export type ActorEmojiTag = z.infer<typeof ActorEmojiTag>

// One profile metadata field ("link"): the label and the raw value the owner
// typed. Federation and the Mastodon API turn the value into HTML.
// `verifiedAt` (epoch ms) is when the link's page was seen linking back with
// rel="me"; it is local state and never federated.
export const ActorProfileField = z.object({
  name: z.string(),
  value: z.string(),
  verifiedAt: z.number().nullable().optional()
})
export type ActorProfileField = z.infer<typeof ActorProfileField>

export const ActorProfile = z.object({
  id: z.string(),
  publicId: z.string().nullable().optional(),
  type: ActorType.optional(),
  username: z.string(),
  domain: z.string(),
  name: z.string().optional(),
  summary: z.string().optional(),
  iconUrl: z.string().optional(),
  headerImageUrl: z.string().optional(),
  manuallyApprovesFollowers: z.boolean().optional(),
  tags: ActorEmojiTag.array().optional(),
  // Mastodon `discoverable`/`indexable` opt-ins, only when the owner set them.
  discoverable: z.boolean().optional(),
  indexable: z.boolean().optional(),
  // Remote actors: the account they moved to and their claimed aliases.
  movedTo: z.string().optional(),
  alsoKnownAs: z.string().array().optional(),
  // Mastodon 4.4+ author attribution: domains allowed to credit this actor.
  attributionDomains: z.string().array().optional(),

  followersUrl: z.string(),
  inboxUrl: z.string(),
  sharedInboxUrl: z.string(),

  followingCount: z.number(),
  followersCount: z.number(),

  statusCount: z.number(),
  lastStatusAt: z.number().nullable(),

  createdAt: z.number()
})

export type ActorProfile = z.infer<typeof ActorProfile>

export const Actor = ActorProfile.extend({
  fields: ActorProfileField.array().optional(),
  // Epoch ms of the last profile link check (internal, never serialized).
  linksCheckedAt: z.number().optional(),
  // FEP-8fcf backoff for a remote sender (internal, never serialized).
  followersSyncBackoff: z
    .object({ digest: z.string(), until: z.number() })
    .optional(),
  privateKey: z.string().optional(),
  publicKey: z.string(),
  account: Account.optional(),
  // Mastodon `reading:*` preferences. Private per-user settings: kept on Actor
  // (not ActorProfile) so they never leak into public profile shapes.
  readingExpandMedia: z.enum(['default', 'show_all', 'hide_all']).optional(),
  readingExpandSpoilers: z.boolean().optional(),
  readingAutoplayGifs: z.boolean().optional(),
  readingShowOwnPosts: z.boolean().optional(),
  readingShowOwnBoosts: z.boolean().optional(),
  readingShowCounts: z.boolean().optional(),
  // Profile tab visibility (a tab is shown unless the owner set its flag to
  // false). Presentation only; kept on Actor so it stays out of ActorProfile.
  showReplies: z.boolean().optional(),
  showMedia: z.boolean().optional(),
  showGallery: z.boolean().optional(),
  showFitness: z.boolean().optional(),
  updatedAt: z.number(),
  deletionStatus: z.enum(['scheduled', 'deleting']).nullable().optional(),
  deletionScheduledAt: z.number().nullable().optional(),
  // Moderation state (Admin moderation API). Optional so the many existing
  // Actor.parse call sites stay valid; nullable timestamps in epoch ms.
  suspendedAt: z.number().nullable().optional(),
  silencedAt: z.number().nullable().optional(),
  sensitizedAt: z.number().nullable().optional()
})
export type Actor = z.infer<typeof Actor>

export const getActorProfile = (actor: Actor) => ActorProfile.parse(actor)

export {
  getActorURL,
  getMention,
  getMentionDomainFromActorID,
  getMentionFromActorID
} from './actorHelpers'
