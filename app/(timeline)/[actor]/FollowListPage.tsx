import { ArrowLeft } from 'lucide-react'
import { Metadata } from 'next'
import { headers } from 'next/headers'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { FC, ReactNode } from 'react'

import { ActorRedirectCard } from '@/app/(timeline)/[actor]/ActorRedirectCard'
import { FollowList } from '@/app/(timeline)/[actor]/FollowList'
import { getFollowListBlockedActorIds } from '@/app/(timeline)/[actor]/getFollowListBlockedActorIds'
import {
  ProfileIdentity,
  getProfileIdentity
} from '@/app/(timeline)/[actor]/getProfileData'
import { getNonLocalActorRedirectTarget } from '@/app/(timeline)/[actor]/resolveActorRedirect'
import { HeaderNetworkMenu } from '@/lib/components/header-network-menu'
import {
  profileBack,
  profileName
} from '@/lib/components/navigation-history/backDestination'
import { PageHeader } from '@/lib/components/page-header'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import { getDatabase } from '@/lib/database'
import { areFollowListsHidden } from '@/lib/services/accounts/followListsHidden'
import {
  BLUESKY_GRAPH_PAGE_LIMIT,
  canReadBlueskyGraph,
  encodeBlueskyGraphCursor,
  getBlueskyGraphPage
} from '@/lib/services/bluesky/graph'
import { getVisitedNamedHost } from '@/lib/services/domains/visitedHost'
import { headerHost } from '@/lib/services/guards/headerHost'
import { resolveOptionalSessionActor } from '@/lib/services/guards/sessionActor'
import {
  getMergedBlueskyActor,
  getMergedProfileOfBlueskyActor
} from '@/lib/services/profiles/mergedProfile'
import {
  parseFollowListNetwork,
  profileNetworkQuery
} from '@/lib/services/profiles/profileNetwork'
import { Actor, ActorProfile } from '@/lib/types/domain/actor'
import { Follow } from '@/lib/types/domain/follow'
import { BLUESKY_PROFILE_PREFIX, isBlueskyId } from '@/lib/utils/blueskyId'
import { signInHref } from '@/lib/utils/signInHref'

export type FollowListDirection = 'followers' | 'following'

interface DirectionConfig {
  label: string
  subpath: '/followers' | '/following'
  emptyMessage: string
  emptyHint: string
  getCount: (
    profile: Pick<ProfileIdentity, 'followersCount' | 'followingCount'>
  ) => number | null | undefined
  getFollows: (
    database: NonNullable<ReturnType<typeof getDatabase>>,
    targetActorId: string
  ) => Promise<Follow[]>
  extractActorIds: (follows: Follow[]) => string[]
}

const DIRECTION_CONFIGS: Record<FollowListDirection, DirectionConfig> = {
  followers: {
    label: 'Followers',
    subpath: '/followers',
    emptyMessage: 'No followers yet',
    emptyHint: 'People who follow this account will show up here.',
    getCount: (profile) => profile.followersCount,
    getFollows: (database, targetActorId) =>
      database.getFollowers({ targetActorId, limit: 100 }),
    extractActorIds: (follows) => follows.map((f) => f.actorId)
  },
  following: {
    label: 'Following',
    subpath: '/following',
    emptyMessage: 'Not following anyone yet',
    emptyHint: 'Accounts this account follows will show up here.',
    getCount: (profile) => profile.followingCount,
    getFollows: (database, actorId) =>
      database.getFollowing({ actorId, limit: 100 }),
    extractActorIds: (follows) => follows.map((f) => f.targetActorId)
  }
}

export interface FollowListPageProps {
  params: Promise<{ actor: string }>
  searchParams?: Promise<Record<string, string | string[] | undefined>>
  direction: FollowListDirection
}

export const generateFollowListMetadata = async ({
  params,
  searchParams,
  direction
}: FollowListPageProps): Promise<Metadata> => {
  const config = DIRECTION_CONFIGS[direction]
  const { actor } = await params
  const decodedActorHandle = decodeURIComponent(actor)
  const parts = decodedActorHandle.split('@').slice(1)
  if (parts.length === 2) {
    const [username, domain] = parts
    const database = getDatabase()
    if (database) {
      const targetUrl = await getNonLocalActorRedirectTarget(
        database,
        username,
        domain,
        config.subpath
      )
      if (targetUrl) {
        return {
          title: `${decodedActorHandle} ${config.label}`,
          robots: { index: false, follow: false },
          alternates: {
            canonical: targetUrl
          }
        }
      }
    }
  }

  return {
    title: `${decodedActorHandle} ${config.label}`,
    // A merged profile's Bluesky list is the Bluesky account's, which must not
    // compete with the original (as the profile's Bluesky view).
    ...(parseFollowListNetwork((await searchParams)?.network) === 'bluesky'
      ? { robots: { index: false, follow: false } }
      : {})
  }
}

export const FollowListPage: FC<FollowListPageProps> = async ({
  params,
  searchParams,
  direction
}) => {
  const config = DIRECTION_CONFIGS[direction]
  const database = getDatabase()
  if (!database) throw new Error('Database is not available')

  // A suspended actor or a disabled/unconfirmed account is treated exactly like
  // an anonymous visitor: `isLoggedIn` gates the signed remote-profile fetch and
  // the actor save inside getProfileIdentity, and a credential must never let a
  // blocked session drive them.
  const currentActor = await resolveOptionalSessionActor(database)
  const isLoggedIn = Boolean(currentActor)
  const { actor } = await params
  const decodedActorHandle = decodeURIComponent(actor)
  const parts = decodedActorHandle.split('@').slice(1)
  if (parts.length !== 2) {
    return notFound()
  }
  const [actorUsername, actorDomain] = parts

  // A Bluesky account merged with a profile here: its lists are that
  // profile's Bluesky lists (as its profile page is the profile's Bluesky view).
  // Signed out, only an active hosted account's merge is shown (decision 3).
  if (actorDomain.toLowerCase() === 'bsky.app') {
    const known = await database.getActorFromUsername({
      username: actorUsername,
      domain: 'bsky.app'
    })
    // A taken-down account's merge is not shown: it keeps the card below.
    const profile =
      known && isBlueskyId(known.id)
        ? await getMergedProfileOfBlueskyActor(database, known.id, currentActor)
        : null
    if (profile) {
      redirect(
        `/@${profile.username}@${profile.domain}${config.subpath}?network=bluesky`
      )
    }
  }

  const targetUrl = await getNonLocalActorRedirectTarget(
    database,
    actorUsername,
    actorDomain,
    config.subpath
  )
  if (targetUrl) {
    const namedHost = await getVisitedNamedHost()
    const bareHost = namedHost.includes('://')
      ? new URL(namedHost).host
      : namedHost
    return (
      <ActorRedirectCard
        host={bareHost}
        targetUrl={targetUrl}
        domain={actorDomain}
        username={actorUsername}
        pageTitle={config.label}
      />
    )
  }

  const actorProfile = await getProfileIdentity(
    database,
    decodedActorHandle,
    isLoggedIn,
    { currentActor, visitedDomain: headerHost(await headers()) }
  )
  if (!actorProfile) {
    return notFound()
  }

  // A merged profile has a list per network (Fediverse by default).
  const blueskyActor = actorProfile.isInternalAccount
    ? await getMergedBlueskyActor(
        database,
        actorProfile.person.id,
        currentActor
      )
    : null
  const network = blueskyActor
    ? parseFollowListNetwork((await searchParams)?.network)
    : 'activitypub'
  const listActor = network === 'bluesky' && blueskyActor ? blueskyActor : null
  // Signed out, a Bluesky list shows its count and a way to sign in or open
  // it on Bluesky, and reads nothing from Bluesky.
  const signInForList = Boolean(listActor) && !currentActor

  const listsHidden =
    !listActor &&
    (await areFollowListsHidden(
      database,
      actorProfile.person.id,
      currentActor?.id
    ))

  let actorIds: string[] = []
  let blueskyNextMaxId: string | null = null
  let blueskyUnavailable = false
  if (listActor && currentActor) {
    const page = (await canReadBlueskyGraph(database, currentActor, listActor))
      ? await getBlueskyGraphPage(database, currentActor, {
          target: listActor,
          direction,
          limit: BLUESKY_GRAPH_PAGE_LIMIT
        })
      : null
    if (page?.status === 'ok') {
      actorIds = page.actorIds
      blueskyNextMaxId = page.cursor
        ? encodeBlueskyGraphCursor({
            did: listActor.id.slice(BLUESKY_PROFILE_PREFIX.length),
            direction,
            cursor: page.cursor
          })
        : null
    } else {
      blueskyUnavailable = true
    }
  } else if (!listActor && !listsHidden) {
    const follows = await config.getFollows(database, actorProfile.person.id)
    actorIds = config.extractActorIds(follows)
  }
  const rawActors = await database.getActorsFromIds({ ids: actorIds })
  const actorById = new Map(rawActors.map((a) => [a.id, a]))
  const users = actorIds
    .map((id) => actorById.get(id))
    .filter((item): item is Actor => Boolean(item))
    .map((item) => ActorProfile.parse(item))

  const blockedActorIds = await getFollowListBlockedActorIds(
    database,
    currentActor?.id,
    users
  )

  const profileHref = `/@${actorProfile.person.preferredUsername}@${actorDomain}`
  const listHref = `${profileHref}${config.subpath}`
  const count = config.getCount(listActor ?? actorProfile)
  const countDescription =
    typeof count === 'number'
      ? `${count.toLocaleString()} ${count === 1 ? 'account' : 'accounts'}`
      : undefined

  const content: ReactNode = signInForList ? (
    <Alert
      tone="info"
      title={`Sign in to see this account's ${config.label.toLowerCase()} on Bluesky`}
      action={
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href={signInHref(listHref)} prefetch={false}>
              Sign in
            </Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link
              href={`https://bsky.app/profile/${encodeURIComponent(listActor?.username ?? '')}/${direction === 'followers' ? 'followers' : 'follows'}`}
              prefetch={false}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open on Bluesky
              <span className="sr-only"> (opens in a new tab)</span>
            </Link>
          </Button>
        </div>
      }
    >
      The {config.label.toLowerCase()} list comes from Bluesky.
    </Alert>
  ) : blueskyUnavailable ? (
    // Never "No followers yet": the list is unknown, not empty.
    <Alert
      title="Bluesky isn't answering right now"
      action={
        <Button asChild variant="outline" size="sm">
          <Link
            href={`${listHref}${profileNetworkQuery('bluesky', 'activitypub')}`}
            prefetch={false}
          >
            Try again
          </Link>
        </Button>
      }
    >
      The {config.label.toLowerCase()} list comes from Bluesky.
    </Alert>
  ) : (
    <FollowList
      // Each network is its own list: remount, so a loaded page never carries over.
      key={`${actorProfile.person.id}:${network}`}
      users={users}
      isLoggedIn={isLoggedIn}
      currentActorId={currentActor?.id}
      blockedActorIds={blockedActorIds}
      emptyMessage={listsHidden ? 'This list is hidden' : config.emptyMessage}
      emptyHint={
        listsHidden
          ? 'This account keeps its followers and following private.'
          : config.emptyHint
      }
      loadMore={
        listActor
          ? {
              accountId: listActor.id,
              direction,
              nextMaxId: blueskyNextMaxId
            }
          : undefined
      }
    />
  )

  // A merged profile's lists: Fediverse (the default) · Bluesky, no merged one.
  const networkMenu = blueskyActor ? (
    <HeaderNetworkMenu
      label="Show this profile on"
      active={network}
      links={(['activitypub', 'bluesky'] as const).map((id) => ({
        id,
        href: `${listHref}${profileNetworkQuery(id, 'activitypub')}`
      }))}
    />
  ) : undefined

  return (
    <div className="space-y-6">
      {isLoggedIn ? (
        <PageHeader
          title={config.label}
          back={{
            href: profileHref,
            ...profileBack(
              profileName({
                name: actorProfile.person.name,
                username: actorProfile.person.preferredUsername,
                domain: actorDomain
              })
            ),
            prefetch: false
          }}
          description={countDescription}
          // The compact bar below `md`, the title row's end from `md` up.
          mobileBarActions={networkMenu}
        />
      ) : (
        <div className="flex items-start gap-2">
          <Link
            href={profileHref}
            prefetch={false}
            aria-label="Back to profile"
            className="mt-0.5 text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-semibold tracking-tight">
              {config.label}
            </h1>
            {countDescription && (
              <p className="text-sm text-muted-foreground">
                {countDescription}
              </p>
            )}
          </div>
          {/* Signed out, the menu ends this title row as it does the
              signed-in header's. */}
          {networkMenu}
        </div>
      )}

      {content}
    </div>
  )
}
