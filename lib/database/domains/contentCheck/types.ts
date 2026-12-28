// Parameter and result types of the content check domain: what the checks found
// in uploaded files, and the posts kept back because of a check.
import { z } from 'zod'

import type { ContentCheckResult } from '@/lib/services/contentChecks/verdict'
import { QuoteApprovalPolicy } from '@/lib/types/domain/status'

/**
 * Everything needed to make a post later: the arguments of the status create,
 * with ids for what has to be read again then.
 */
export const PostDraft = z.object({
  text: z.string(),
  summary: z.string().nullable(),
  visibility: z.enum(['public', 'unlisted', 'private', 'direct']).optional(),
  // Stored status ids, not the ids clients use.
  replyStatusId: z.string().optional(),
  quotedStatusId: z.string().optional(),
  quoteApprovalPolicy: QuoteApprovalPolicy.optional(),
  mediaIds: z.string().array(),
  fitnessFileId: z.string().optional(),
  poll: z
    .object({
      options: z.string().array(),
      // Seconds from when the post is made.
      expiresIn: z.number(),
      multiple: z.boolean(),
      hideTotals: z.boolean()
    })
    .nullable(),
  sensitive: z.boolean(),
  language: z.string().nullable(),
  applicationId: z.string().nullable(),
  createdAt: z.number().optional(),
  blueskyCrosspost: z.boolean().optional(),
  idempotency: z.object({ key: z.string(), contentHash: z.string() }).optional()
})
export type PostDraft = z.infer<typeof PostDraft>

// - 'waiting': the checks could not be made yet and are tried again;
// - 'held': a moderator has to decide;
// - 'released': may go out, and is being published;
// - 'published': went out as `statusId`;
// - 'failed': was released, but could not be made any more (the post it replies
//   to is gone, say);
// - 'upheld': a moderator decided it stays back.
export const HeldPostState = z.enum([
  'waiting',
  'held',
  'released',
  'published',
  'failed',
  'upheld'
])
export type HeldPostState = z.infer<typeof HeldPostState>

export type HeldPost = {
  id: string
  actorId: string
  draft: PostDraft
  state: HeldPostState
  // What the checks found; empty while waiting for them.
  reasons: string[]
  statusId: string | null
  appealText: string | null
  appealedAt: number | null
  decidedAt: number | null
  decidedByActorId: string | null
  createdAt: number
  updatedAt: number
}

// By the path the file is stored at.
export type MediaCheck = { path: string } & ContentCheckResult
export type SaveMediaCheckParams = MediaCheck & { mediaId: string | null }
export type GetMediaChecksParams = { paths: string[] }

export type CreateHeldPostParams = {
  // Tells the caller whether its call stored the post, or an earlier one did.
  id?: string
  actorId: string
  draft: PostDraft
  state: 'waiting' | 'held'
  reasons: string[]
}
export type GetHeldPostParams = { id: string }
export type GetHeldPostByIdempotencyKeyParams = { actorId: string; key: string }
export type GetHeldPostsParams = {
  // The author's own; all authors' without it.
  actorId?: string
  states?: HeldPostState[]
  limit: number
  // Only posts older than this one.
  maxId?: string
}
export type GetHeldPostIdsParams = {
  actorId: string
  states: HeldPostState[]
  limit: number
}
export type UpdateHeldPostParams = {
  id: string
  // The update happens only while the post is in one of these states.
  from: HeldPostState[]
  state: HeldPostState
  draft?: PostDraft
  reasons?: string[]
  statusId?: string
  // The moderator who decided, and when; both null to take a decision back.
  decision?: { actorId: string | null; at: number | null }
}
export type IsMediaInOpenHeldPostParams = { mediaId: string; accountId: string }
export type AppealHeldPostParams = { id: string; actorId: string; text: string }
export type DeleteHeldPostParams = { id: string; actorId: string }

export interface ContentCheckDatabase {
  getMediaChecks(params: GetMediaChecksParams): Promise<MediaCheck[]>
  /** Records what a check of the file found, unless one is recorded already. */
  saveMediaCheck(params: SaveMediaCheckParams): Promise<MediaCheck>
  /** A moderator found nothing wrong with files a check would keep back. */
  releaseMedia(params: GetMediaChecksParams): Promise<void>
  /**
   * Whether a post that may still go out carries the file. A refused one does
   * not count: its author may free the space, even if a moderator could still
   * change their mind.
   */
  isMediaInOpenHeldPost(params: IsMediaInOpenHeldPostParams): Promise<boolean>
  /**
   * Keeps a post back. A second call with the same idempotency key returns the
   * post the first one stored.
   */
  createHeldPost(params: CreateHeldPostParams): Promise<HeldPost>
  getHeldPost(params: GetHeldPostParams): Promise<HeldPost | null>
  getHeldPostByIdempotencyKey(
    params: GetHeldPostByIdempotencyKeyParams
  ): Promise<HeldPost | null>
  // Newest first.
  getHeldPosts(params: GetHeldPostsParams): Promise<HeldPost[]>
  // Newest first.
  getHeldPostIds(params: GetHeldPostIdsParams): Promise<string[]>
  /** Moves the post on; null when it was not in one of the `from` states. */
  updateHeldPost(params: UpdateHeldPostParams): Promise<HeldPost | null>
  /**
   * The author's one appeal: a post a moderator kept back is up for a decision
   * again. Null when the post cannot be appealed (again).
   */
  appealHeldPost(params: AppealHeldPostParams): Promise<HeldPost | null>
  /** The author gives the post up. False once a moderator decided on it. */
  deleteHeldPost(params: DeleteHeldPostParams): Promise<boolean>
}
