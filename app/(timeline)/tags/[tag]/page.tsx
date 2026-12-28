import { Metadata } from 'next'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'

import { buildBaseURL, getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getVisitedLocalDomainScope } from '@/lib/services/domains/localScope'
import { headerHost } from '@/lib/services/guards/headerHost'
import { prepareStatusesForWeb } from '@/lib/services/statuses/prepareWebStatuses'
import { getFilteredStatusPage } from '@/lib/services/timelines/getFilteredTimelinePage'
import { getActorProfile } from '@/lib/types/domain/actor'
import { cleanJson } from '@/lib/utils/cleanJson'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
import { getTagRssPath } from '@/lib/utils/rssFeedPaths'
import { getHashtagPageName } from '@/lib/utils/text/mastodonHashtag'

import { HashtagTimeline } from './HashtagTimeline'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ tag: string }>
}

// The tag's feed (local public posts), on the domain the page was asked on.
const getTagFeedUrl = async (tag: string): Promise<string> =>
  `${buildBaseURL(headerHost(await headers()))}${getTagRssPath(tag)}`

export const generateMetadata = async ({
  params
}: PageProps): Promise<Metadata> => {
  const tag = getHashtagPageName((await params).tag)
  if (!tag) return { title: 'Not found' }
  const feedUrl = await getTagFeedUrl(tag)
  return {
    title: `#${tag}`,
    alternates: {
      types: {
        'application/rss+xml': [{ url: feedUrl, title: `#${tag} (RSS)` }]
      }
    }
  }
}

const Page = async ({ params }: PageProps) => {
  const tag = getHashtagPageName((await params).tag)
  if (!tag) return notFound()
  const { host, mediaStorage } = getConfig()
  const database = getDatabase()
  if (!database) {
    throw new Error('Failed to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)

  const scope = await getVisitedLocalDomainScope(database)
  const { statuses, nextMaxStatusId } = await getFilteredStatusPage({
    database,
    actorId: actor?.id,
    // Public surface: hide silenced authors (and suspended, always).
    surface: 'public',
    fetchBatch: ({ maxStatusId, limit }) =>
      database.getStatusesByHashtag({
        hashtag: tag,
        scope,
        // Hydration only — this timeline is public either way. The load-more
        // endpoint (app/api/v1/tags/[tag]/route.ts) passes the same viewer, so
        // page 1 and the pages appended after it agree about the viewer's own
        // like, bookmark and reaction state.
        currentActorId: actor?.id,
        limit,
        maxStatusId: maxStatusId ?? undefined
      })
  })

  const postCount = await database.getHashtagCounter({ hashtag: tag, scope })

  const [settings, isFollowing] = actor
    ? await Promise.all([
        database.getActorSettings({ actorId: actor.id }),
        database.isFollowingTag({ actorId: actor.id, name: tag })
      ])
    : [null, false]

  return (
    <HashtagTimeline
      tag={tag}
      feedUrl={await getTagFeedUrl(tag)}
      host={host}
      statuses={prepareStatusesForWeb(statuses, host).map((item) =>
        cleanJson(item)
      )}
      nextMaxStatusId={nextMaxStatusId}
      postCount={postCount}
      currentTime={Date.now()}
      currentActor={actor ? getActorProfile(actor) : undefined}
      isMediaUploadEnabled={Boolean(mediaStorage)}
      postLineLimit={settings?.postLineLimit}
      isFollowing={isFollowing}
    />
  )
}

export default Page
