// Parameter types of the timeline domain (the home, direct, local public and
// federated feeds). lib/types/database/operations.ts re-exports them, so
// existing imports keep working.
import type { LocalDomainScope } from '@/lib/database/kysely/visibility/domainScope'
import type { Timeline, TimelineNetwork } from '@/lib/services/timelines/types'
import type { Status } from '@/lib/types/domain/status'

export type GetTimelineParams = {
  timeline: Timeline
  actorId?: string
  minStatusId?: string | null
  sinceStatusId?: string | null
  maxStatusId?: string | null
  limit?: number
  // Attachments-only filter (Mastodon `only_media`). Honored by the
  // LOCAL_PUBLIC and FEDERATED_PUBLIC timelines; other timelines ignore it.
  onlyMedia?: boolean
  // Only posts from one network. Honored by the MAIN/HOME/DIRECT timelines;
  // absent means no filter.
  network?: TimelineNetwork
  // Whose local profiles LOCAL_PUBLIC lists on the asking domain; absent or
  // null: everyone's. Other timelines ignore it.
  scope?: LocalDomainScope | null
}
export type CreateTimelineStatusParams = {
  timeline: Timeline
  actorId: string
  status: Status
  // When the status entered this timeline, if not when it was posted (a
  // Bluesky repost is dated at the repost).
  createdAt?: number
}
export type GetHomeTimelineStatusIdsParams = {
  actorId: string
  statusIds: string[]
}
export type AddStatusToFederatedTimelineParams = {
  statusId: string
  statusActorId: string
}

export interface TimelineDatabase {
  getTimeline({
    timeline,
    actorId,
    minStatusId,
    maxStatusId,
    limit
  }: GetTimelineParams): Promise<Status[]>
  createTimelineStatus(params: CreateTimelineStatusParams): Promise<void>
  /**
   * Which of `statusIds` the actor's home feed holds (exclusive lists
   * applied, as getTimeline reads it), regardless of any page window.
   */
  getHomeTimelineStatusIds(
    params: GetHomeTimelineStatusIdsParams
  ): Promise<string[]>
  /**
   * Appends a remote, relay-ingested status to the materialized
   * `federated_timeline` (the Federated / "whole known network" feed). Idempotent
   * — a status already present is left untouched. The timeline read for
   * `Timeline.FEDERATED_PUBLIC` joins these rows back to `statuses`.
   */
  addStatusToFederatedTimeline(
    params: AddStatusToFederatedTimelineParams
  ): Promise<void>
  /**
   * Number of statuses visible on the local public timeline (the same set
   * `getTimeline({ timeline: LOCAL_PUBLIC })` pages over). Used to decide
   * whether the logged-out landing previews the public feed or shows the brand
   * hero. Pass `limit` to stop counting once that many are found (a bounded,
   * cheaper check when the caller only needs a threshold, not the exact total).
   */
  getLocalPublicStatusesCount(
    limit?: number,
    scope?: LocalDomainScope | null
  ): Promise<number>
}
