import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { MainPageTimeline } from '@/app/(timeline)/MainPageTimeline'
import { Landing } from '@/app/(timeline)/landing/Landing'
import {
  getLandingLine,
  getLandingLineFor,
  getWrittenDescription
} from '@/app/(timeline)/landing/landingLine'
import { buildLandingMetadata } from '@/app/(timeline)/landing/landingMetadata'
import { PlanLapsedNotice } from '@/lib/components/billing/PlanLapsedNotice'
import { OfflineCacheSeeder } from '@/lib/components/offline/OfflineCacheSeeder'
import { buildBaseURL, getConfig } from '@/lib/config'
import { getBillingConfig } from '@/lib/config/billing'
import { getDatabase } from '@/lib/database'
import type { Database } from '@/lib/database/types'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getAccountPlan } from '@/lib/services/billing/accountPlan'
import { getPlanIncluded } from '@/lib/services/billing/planIncluded'
import { BILLING_PATH } from '@/lib/services/billing/plans'
import { getPlanPrices } from '@/lib/services/billing/stripe/prices'
import { noteBlueskyHomeOpened } from '@/lib/services/bluesky/homeOpened'
import { blueskyActorId } from '@/lib/services/bluesky/records'
import {
  getDomainDisplayName,
  getDomainOwnName,
  getDomainShortName
} from '@/lib/services/domains/domainDisplayName'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedLocalDomainScope } from '@/lib/services/domains/localScope'
import { getVisitedFeatures } from '@/lib/services/domains/visitedFeatures'
import {
  getNamedHost,
  getVisitedBrandAssetSrc
} from '@/lib/services/domains/visitedHost'
import { getVisitedSignUpDomain } from '@/lib/services/domains/visitedSignUpDomain'
import {
  COMPOSER_MEDIA_QUERY_PARAM,
  getComposerPrefillAttachments,
  parseComposerMediaParam
} from '@/lib/services/gallery/composerMedia'
import { MAX_STORED_MEDIA_ATTACHMENTS } from '@/lib/services/mastodon/constants'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import { prepareStatusesForWeb } from '@/lib/services/statuses/prepareWebStatuses'
import {
  getFilteredStatusPage,
  getFilteredTimelinePage
} from '@/lib/services/timelines/getFilteredTimelinePage'
import { getTimelineContext } from '@/lib/services/timelines/getTimelineContext'
import {
  NO_HOME_EXCLUDES,
  getReadingExcludes
} from '@/lib/services/timelines/homeExcludeFilter'
import { getCachedLocalPublicStatusesCount } from '@/lib/services/timelines/localPublicCount'
import { Timeline, parseTimelineNetwork } from '@/lib/services/timelines/types'
import { getActorProfile } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'
import { cleanJson } from '@/lib/utils/cleanJson'
import {
  getActorFromSession,
  getPayingActorFromSession
} from '@/lib/utils/getActorFromSession'
import { logger } from '@/lib/utils/logger'

import { getGetStartedProgress } from './getStartedProgress'
import { showsOnlyOwnPosts } from './showsOnlyOwnPosts'

// Number of recent public posts previewed in the logged-out landing feed.
const LANDING_FEED_LIMIT = 20
// The landing only previews the public timeline once the server has at least
// this many public posts; below the threshold it shows the brand hero instead,
// so a sparse new server doesn't lead with a near-empty feed.
const LANDING_FEED_MIN_POSTS = 100

export const dynamic = 'force-dynamic'

// The server's switch, minus what the visited domain turned off.
const getHasFitness = async (database: Database | null) => {
  const { features } = await getResolvedServerSettings(database)
  return (await getVisitedFeatures(features)).fitness
}

/**
 * The domain's short name for a member, since a browser fills in a bookmark's
 * name from the title; the domain's card for everyone else.
 */
export const generateMetadata = async (): Promise<Metadata> => {
  const database = getDatabase()
  const actor =
    database &&
    (await getActorFromSession(database, await getServerAuthSession()))
  const identity = await getVisitedDomainIdentity()
  if (actor) return { title: { absolute: getDomainShortName(identity) } }

  const hasFitness = await getHasFitness(database)
  return buildLandingMetadata({
    name: getDomainDisplayName(identity),
    description:
      getWrittenDescription(identity.description) ||
      (getDomainOwnName(identity)
        ? getLandingLine({ hasFitness, isPaid: identity.isPaid })
        : getLandingLineFor(identity.domain, hasFitness)),
    baseUrl: buildBaseURL(identity.domain),
    iconSrc: await getVisitedBrandAssetSrc('/icon-512.png')
  })
}

interface PageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}

const Page = async ({ searchParams }: PageProps = {}) => {
  const { host, mediaStorage, email } = getConfig()
  const database = getDatabase()
  if (!database) {
    throw new Error('Fail to load database')
  }
  // The sign-ups of the domain this page is visited on (the primary's are the
  // server settings; another domain has its own, see resolveSignUpDomain).
  const signUpDomain = await getVisitedSignUpDomain(database)

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor) {
    // Signed in, but the plan is not paid yet: every sign-in page sends people
    // here, and this is as far as they get.
    const payer = await getPayingActorFromSession(database, session)
    if (payer?.account && (await getAccountPlan(database, payer.account.id))) {
      return redirect(BILLING_PATH)
    }
    // Logged-out visitors get the landing. The landing only previews the public
    // timeline once the server has a healthy number of public posts
    // (LANDING_FEED_MIN_POSTS); below that it shows the brand hero so a sparse
    // server doesn't lead with a near-empty feed. The right-hand auth card
    // reflects whether sign-up is open. A failure to load the preview degrades
    // to the hero rather than 500-ing the public front door — but it's logged
    // so an outage isn't silently hidden as "no posts".
    let publicStatuses: Status[] = []
    try {
      // Bounded check: only need to know whether the threshold is reached, so
      // the count stops at LANDING_FEED_MIN_POSTS rather than scanning every
      // public post on each anonymous request. Cached on top of that, because
      // this is the unauthenticated front door and the answer barely moves.
      const scope = await getVisitedLocalDomainScope(database)
      const publicCount = await getCachedLocalPublicStatusesCount(
        database,
        LANDING_FEED_MIN_POSTS,
        scope
      )
      if (publicCount >= LANDING_FEED_MIN_POSTS) {
        const { statuses } = await getFilteredStatusPage({
          database,
          limit: LANDING_FEED_LIMIT,
          // Public landing feed: hide silenced authors (and suspended, always).
          surface: 'public',
          fetchBatch: ({ maxStatusId, limit }) =>
            database.getTimeline({
              timeline: Timeline.LOCAL_PUBLIC,
              scope,
              maxStatusId,
              limit
            })
        })
        publicStatuses = statuses
      }
    } catch (error) {
      logger.error({
        err: error,
        message: 'Failed to load public posts for the landing page'
      })
    }
    // The visited domain's name, the same one the page title uses.
    const identity = await getVisitedDomainIdentity()
    const serviceName = getDomainDisplayName(identity)
    const prices =
      signUpDomain.open && signUpDomain.plan
        ? await getPlanPrices(signUpDomain.plan)
        : null
    const hasFitness = await getHasFitness(database)
    return (
      <Landing
        host={getNamedHost(identity)}
        heroLogoSrc={await getVisitedBrandAssetSrc('/logo.png')}
        feedLogoSrc={await getVisitedBrandAssetSrc('/logo-nav.png')}
        currentTime={Date.now()}
        statuses={prepareStatusesForWeb(publicStatuses, host).map((item) =>
          cleanJson(item)
        )}
        serviceName={serviceName}
        signupOpen={
          // Nobody could pay while Stripe does not say what the plan costs.
          signUpDomain.open && (!signUpDomain.plan || prices !== null)
        }
        signupFull={signUpDomain.full}
        prices={prices}
        included={
          signUpDomain.plan
            ? getPlanIncluded({
                plan: signUpDomain.plan,
                storageBytes: getBillingConfig().storageBytes[signUpDomain.plan]
              })
            : []
        }
        agreement={{
          terms: Boolean(identity.termsOfService),
          privacy: Boolean(identity.privacyPolicy)
        }}
        hasFitness={hasFitness}
        paidDomain={
          identity.isPaid ? { description: identity.description } : null
        }
        domain={signUpDomain.domain}
      />
    )
  }

  const [settings, blueskyAccount, plan] = await Promise.all([
    database.getActorSettings({ actorId: actor.id }),
    database.getBlueskyAccount({ actorId: actor.id }),
    actor.account ? getAccountPlan(database, actor.account.id) : null
  ])
  // Opening Home keeps its Bluesky Home syncing, and catches up when it had
  // stopped (lib/services/bluesky/homeOpened.ts).
  if (blueskyAccount) await noteBlueskyHomeOpened(database, actor)
  const params = await searchParams
  // The network menu exists only with a linked Bluesky account; without one
  // `?network=` is ignored and Home stays mixed.
  const network = blueskyAccount
    ? parseTimelineNetwork(params?.network)
    : undefined
  // `/?media=12,13` opens the composer with those photos (a "Post" action in
  // Gallery). Only the actor's own media no post uses is taken; the composer
  // trims the list to the instance's attachment limit.
  const prefillIds = parseComposerMediaParam(
    params?.[COMPOSER_MEDIA_QUERY_PARAM],
    MAX_STORED_MEDIA_ATTACHMENTS
  )
  const initialMedia = await getComposerPrefillAttachments({
    database,
    actorId: actor.id,
    mediaIds: prefillIds
  })
  // The first page follows the Reading switches like every later page the
  // timeline API serves (and the offline cache seeded from it).
  const { statuses, nextMaxStatusId } = await getFilteredTimelinePage({
    database,
    timeline: Timeline.MAIN,
    actorId: actor.id,
    network,
    homeExcludes: { ...NO_HOME_EXCLUDES, ...getReadingExcludes(actor) }
  })
  const timelineContext = await getTimelineContext({
    database,
    currentActor: actor,
    statuses
  })
  const preparedStatuses = prepareStatusesForWeb(statuses, host).map((item) =>
    cleanJson(item)
  )
  const ownBlueskyActorId = blueskyAccount
    ? blueskyActorId(blueskyAccount.did)
    : undefined
  // A Timeline with nobody else's post in it, not one a filter narrowed.
  const mayGetStarted =
    !settings?.getStartedHidden &&
    !nextMaxStatusId &&
    !network &&
    showsOnlyOwnPosts(statuses, [actor.id, ownBlueskyActorId])
  // Only for such a member who follows nobody yet: a follow still waiting for
  // an answer, or one on Bluesky, is a follow too.
  const hasOtherFollow =
    mayGetStarted &&
    actor.followingCount === 0 &&
    ((await database.countSentFollowRequests({ actorId: actor.id })) > 0 ||
      (blueskyAccount !== null &&
        (await database.getBlueskyFollowTargetIds({ actorId: actor.id }))
          .length > 0))
  const getStarted = mayGetStarted
    ? getGetStartedProgress({
        actor,
        hasOtherFollow,
        isEmailConfirmationOn: Boolean(email)
      })
    : null
  return (
    <>
      {/* The seeder writes the mixed Home's offline cache; a filtered page
          must not overwrite it. */}
      {network ? null : (
        <OfflineCacheSeeder
          actorId={actor.id}
          accountId={actor.account?.id}
          initialStatuses={preparedStatuses}
          initialTimelineContext={cleanJson(timelineContext)}
          initialNextMaxStatusId={nextMaxStatusId}
        />
      )}
      {/* The page's root stays outside the key, so a new filter does not
          settle the page in again (see `[data-page-slot]` in globals.css). */}
      <div className="space-y-6">
        <MainPageTimeline
          // A new filter is a new feed: remount instead of merging into the old.
          key={`${actor.id}:${network ?? 'all'}`}
          network={network}
          hasNetworkMenu={Boolean(blueskyAccount)}
          host={host}
          currentTime={Date.now()}
          statuses={preparedStatuses}
          timelineContext={cleanJson(timelineContext)}
          initialNextMaxStatusId={nextMaxStatusId}
          profile={getActorProfile(actor)}
          isMediaUploadEnabled={Boolean(mediaStorage)}
          initialMedia={initialMedia}
          composerNotice={
            plan && plan.lapsedAt !== null ? (
              <PlanLapsedNotice access={plan.access} lapsedAt={plan.lapsedAt} />
            ) : null
          }
          postLineLimit={settings?.postLineLimit}
          getStarted={getStarted}
          ownBlueskyActorId={ownBlueskyActorId}
        />
      </div>
    </>
  )
}

export default Page
