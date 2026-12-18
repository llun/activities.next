import { decodePathParam } from '@/app/(timeline)/[actor]/[status]/resolveStatusFromPath'
import type { Database } from '@/lib/database/types'
import { isPublicLocalProfile } from '@/lib/services/fediverseCreator/metadata'
import { isStatusPubliclyReadable } from '@/lib/services/statusAccess'
import { prepareStatusForWeb } from '@/lib/services/statuses/prepareWebStatuses'
import { type ActorProfile, getActorProfile } from '@/lib/types/domain/actor'
import type { StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { isPublicId } from '@/lib/utils/publicId'
import {
  type StatusEmbedLinks,
  buildStatusEmbedLinks
} from '@/lib/utils/statusEmbed'

export interface StatusEmbed {
  status: StatusNote | StatusPoll
  author: ActorProfile
  links: StatusEmbedLinks
  counts: { replies: number; reposts: number; likes: number }
}

interface EmbedPathActor {
  username: string
  /** Only when the segment names one (`@user@domain`). */
  domain: string | null
}

/**
 * The actor segment of `/embed/@user/<id>`: `@user`, or `@user@domain`. Null
 * for anything else. The bare form is NOT qualified with the request's host:
 * that host comes from headers a caller controls (X-Forwarded-Host), and the
 * card must answer the same for a path whoever asks.
 */
export const parseEmbedActorParam = (
  actorParam: string
): EmbedPathActor | null => {
  const parts = decodePathParam(actorParam).split('@')
  if (parts[0] !== '' || parts.length < 2 || parts.length > 3) return null
  const [, username, domain] = parts
  if (!username) return null
  if (parts.length === 3 && !domain) return null
  return { username, domain: domain ?? null }
}

// The post a card segment names: its publicId, or the url hash the canonical
// status path uses for a post without one (see buildStatusDetailPath). Both
// lookups are unscoped, so the caller checks the author against the path.
const getStatusFromEmbedSegment = async (
  database: Pick<Database, 'getStatusFromPublicId' | 'getStatusFromUrlHash'>,
  statusParam: string
) => {
  const segment = decodePathParam(statusParam)
  if (isPublicId(segment)) {
    return database.getStatusFromPublicId({ publicId: segment })
  }
  if (/^[a-f0-9]{64}$/i.test(segment)) {
    return database.getStatusFromUrlHash({ urlHash: segment.toLowerCase() })
  }
  return null
}

/**
 * The post `/embed/@user/<id>` frames, or null for a 404. Only a LOCAL post
 * anyone may read is embedded: public or unlisted (`isStatusPubliclyReadable`,
 * the rule the status page and oEmbed use, which also refuses Bluesky posts),
 * written by the actor the path names (username, and domain when given, both
 * case-insensitive), by a profile anyone may be shown (`isPublicLocalProfile`:
 * not suspended, disabled, unconfirmed, deleting or moved). A boost is never
 * embedded: the menu embeds the boosted post itself. Nothing about the request
 * but its path is read, and nothing is fetched from another server.
 */
export const loadStatusEmbed = async ({
  database,
  actorParam,
  statusParam
}: {
  database: Database
  actorParam: string
  statusParam: string
}): Promise<StatusEmbed | null> => {
  const pathActor = parseEmbedActorParam(actorParam)
  if (!pathActor) return null

  const status = await getStatusFromEmbedSegment(database, statusParam)
  if (!status) return null
  if (status.type === StatusType.enum.Announce) return null
  if (!status.isLocalActor || !status.actor) return null
  if (!isStatusPubliclyReadable(status)) return null

  // The author's own stored row, not the handle hydrated onto the status.
  const author = await database.getActorFromId({ id: status.actorId })
  if (!author || !isPublicLocalProfile(author)) return null
  if (author.username.toLowerCase() !== pathActor.username.toLowerCase()) {
    return null
  }
  if (
    pathActor.domain &&
    author.domain.toLowerCase() !== pathActor.domain.toLowerCase()
  ) {
    return null
  }

  const prepared = prepareStatusForWeb(status, author.domain)
  const links = buildStatusEmbedLinks(prepared, getHashFromString)
  if (!links) return null

  // Read on every request, so an embedded card shows today's numbers; the
  // same counters the Mastodon API serves as replies_count and reblogs_count.
  const [replies, reposts] = await Promise.all([
    database.getStatusRepliesCount({ statusId: status.id }),
    database.getStatusReblogsCount({ statusId: status.id })
  ])

  return {
    status: prepared,
    author: getActorProfile(author),
    links,
    counts: { replies, reposts, likes: prepared.totalLikes ?? 0 }
  }
}
