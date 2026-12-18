import { ACTIVITIES_HOST, FORWARDED_HOST } from '@/lib/constants'
import { RSS_CONTENT_TYPE } from '@/lib/utils/rssFeedPaths'

// A feed carries nothing viewer-dependent (it never reads a session), so a
// shared cache may keep it for a minute, as Mastodon's feeds do; a post that
// is deleted or made private stops being served within that minute. It IS
// host-dependent: the actor or tag links resolve on the requested domain,
// which comes from these headers on a multi-domain instance, so a shared cache
// must key on them (as the outbox root does).
export const RSS_CACHE_CONTROL = 'public, max-age=60, s-maxage=60'

export const rssResponse = (body: string): Response =>
  new Response(body, {
    headers: {
      'Content-Type': RSS_CONTENT_TYPE,
      'Cache-Control': RSS_CACHE_CONTROL,
      Vary: `${ACTIVITIES_HOST}, ${FORWARDED_HOST}, Host`
    }
  })
