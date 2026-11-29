import { ArrowLeft } from 'lucide-react'
import { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { FC, ReactNode } from 'react'

import { ActorRedirectCard } from '@/app/(timeline)/[actor]/ActorRedirectCard'
import { FollowList } from '@/app/(timeline)/[actor]/FollowList'
import { ProfileNetworkSwitch } from '@/app/(timeline)/[actor]/ProfileNetworkSwitch'
import { getFollowListBlockedActorIds } from '@/app/(timeline)/[actor]/getFollowListBlockedActorIds'
import {
  ProfileIdentity,
  getProfileIdentity
} from '@/app/(timeline)/[actor]/getProfileData'
import { getNonLocalActorRedirectTarget } from '@/app/(timeline)/[actor]/resolveActorRedirect'
import {
  profileBack,
  profileName
} from '@/lib/components/navigation-history/backDestination'
import { PageHeader, PageSubnavProvider } from '@/lib/components/page-header'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import {
  BLUESKY_GRAPH_PAGE_LIMIT,
  canReadBlueskyGraph,
  encodeBlueskyGraphCursor,
  getBlueskyGraphPage
} from '@/lib/services/bluesky/graph'
import { resolveOptionalSessionActor } from '@/lib/services/guards/sessionActor'
import { getMergedBlueskyActor } from '@/lib/services/profiles/mergedProfile'
import {
  parseFollowListNetwork,
  profileNetworkQuery
} from '@/lib/services/profiles/profileNetwork'
import { Actor, ActorProfile } from '@/lib/types/domain/actor'
import { Follow } from '@/lib/types/domain/follow'
import {
  BLUESKY_PROFILE_PREFIX,
  isBlueskyId,
  isLocalAccountActor
} from '@/lib/utils/blueskyId'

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
    title: `${decodedActorHandle} ${config.label}`
  }
}

export const FollowListPage: FC<FollowListPageProps> = async ({
  params,
  searchParams,
  direction
}) => {
  const config = DIRECTION_CONFIGS[direction]
  const { host } = getConfig()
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
  if (currentActor && actorDomain.toLowerCase() === 'bsky.app') {
    const known = await database.getActorFromUsername({
      username: actorUsername,
      domain: 'bsky.app'
    })
    const profileId =
      known && isBlueskyId(known.id)
        ? await database.getBlueskyHostingProfileId({ actorId: known.id })
        : null
    const profile =
      known && profileId && profileId !== known.id
        ? await database.getActorFromId({ id: profileId })
        : null
    if (profile && isLocalAccountActor(profile)) {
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
    const bareHost = host.includes('://') ? new URL(host).host : host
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
    { currentActor }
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
  } else {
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
    typeof count === 'number' ? `${count.toLocaleString()} accounts` : undefined

  const content: ReactNode = blueskyUnavailable ? (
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
      blockedActorIds={blockedActorIds}
      emptyMessage={config.emptyMessage}
      emptyHint={config.emptyHint}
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

  return (
    <PageSubnavProvider
      subnav={
        blueskyActor ? (
          <ProfileNetworkSwitch
            path={listHref}
            active={network}
            withAll={false}
          />
        ) : undefined
      }
    >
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
            <div>
              <h1 className="text-xl font-semibold tracking-tight">
                {config.label}
              </h1>
              {countDescription && (
                <p className="text-sm text-muted-foreground">
                  {countDescription}
                </p>
              )}
            </div>
          </div>
        )}

        {content}
      </div>
    </PageSubnavProvider>
  )
}
