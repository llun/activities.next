import {
  ArrowRightLeft,
  ExternalLink,
  FileText,
  Info,
  type LucideIcon,
  UserCheck,
  Users
} from 'lucide-react'
import { Metadata } from 'next'
import { headers } from 'next/headers'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { FC } from 'react'

import { ActorRedirectCard } from '@/app/(timeline)/[actor]/ActorRedirectCard'
import { ActorTimelines } from '@/app/(timeline)/[actor]/ActorTimelines'
import { EditOwnedProfileButton } from '@/app/(timeline)/[actor]/EditOwnedProfileButton'
import { ProfileCover } from '@/app/(timeline)/[actor]/ProfileCover'
import { ProfileHeaderImage } from '@/app/(timeline)/[actor]/ProfileHeaderImage'
import { ProfileMovedBanner } from '@/app/(timeline)/[actor]/ProfileMovedBanner'
import { ProfileRelationshipActions } from '@/app/(timeline)/[actor]/ProfileRelationshipActions'
import { getActorFromUsernameCached } from '@/app/(timeline)/[actor]/[status]/resolveStatusFromPath'
import { getProfileData } from '@/app/(timeline)/[actor]/getProfileData'
import { getNonLocalActorRedirectTarget } from '@/app/(timeline)/[actor]/resolveActorRedirect'
import { getActorEmojiTags } from '@/lib/actions/utils'
import { getUrl } from '@/lib/activities/note'
import { ActorDisplayName } from '@/lib/components/actors/ActorDisplayName'
import { BlueskyMark } from '@/lib/components/bluesky-mark'
import { MobileNavigationTrigger } from '@/lib/components/layout/mobile-navigation-trigger'
import { FeaturedTagsBlock } from '@/lib/components/profile/FeaturedTagsBlock'
import {
  ProfileHeaderBlock,
  getInitials
} from '@/lib/components/profile/ProfileHeaderBlock'
import { RssLink } from '@/lib/components/rss-link'
import { StatCell } from '@/lib/components/surface/StatCell'
import { StatStrip } from '@/lib/components/surface/StatStrip'
import { Button } from '@/lib/components/ui/button'
import { getConfig } from '@/lib/config'
import { getPublicMapProvider } from '@/lib/config/mapProvider'
import { getDatabase } from '@/lib/database'
import { getRelationship } from '@/lib/services/accounts/relationship'
import { hasLinkedAccount } from '@/lib/services/bluesky/profiles'
import { getDomainDisplayName } from '@/lib/services/domains/domainDisplayName'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import {
  getNamedBaseURL,
  getVisitedNamedHost
} from '@/lib/services/domains/visitedHost'
import { getFediverseCreatorMetadata } from '@/lib/services/fediverseCreator/metadata'
import { headerHost } from '@/lib/services/guards/headerHost'
import { resolveOptionalSessionActor } from '@/lib/services/guards/sessionActor'
import { getMastodonFeaturedTag } from '@/lib/services/mastodon/getMastodonFeaturedTag'
import {
  parseProfileNetwork,
  profileNetworkQuery
} from '@/lib/services/profiles/profileNetwork'
import { prepareStatusesForWeb } from '@/lib/services/statuses/prepareWebStatuses'
import {
  buildLocalProfilePreviewMetadata,
  isPublicLocalPreviewActor
} from '@/lib/services/statuses/statusPreview'
import { getActorProfile } from '@/lib/types/domain/actor'
import { parseProfileTab } from '@/lib/types/domain/profileTabs'
import { cn } from '@/lib/utils'
import { isBlueskyId, isLocalAccountActor } from '@/lib/utils/blueskyId'
import { formatServerSoftwareName } from '@/lib/utils/formatServerSoftware'
import { sanitizeHtmlWithEmojis } from '@/lib/utils/text/processStatusText'

import { getLocalSignIn } from './localSignIn'
import { getProfileDialogName } from './profileDialogName'
import { getProfileFeedUrl, getProfileFitnessFeedUrl } from './profileFeed'

interface Props {
  params: Promise<{ actor: string }>
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}

interface CountCell {
  label: string
  icon: LucideIcon
  count: number
  /** The list behind the number; a cell without one is plain. */
  href?: string
}

const numberFormatter = new Intl.NumberFormat('en-US')
const formatNumber = (count: number): string => {
  if (typeof count !== 'number' || Number.isNaN(count)) return '0'
  return numberFormatter.format(Math.max(0, count))
}

export const generateMetadata = async ({
  params,
  searchParams
}: Props): Promise<Metadata> => {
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
        ''
      )
      // page.tsx-only gate: a signed-in visitor still gets a chance to
      // resolve the actor locally (see getNonLocalActorRedirectTarget). Local
      // profiles skip the session read completely so tags never depend on who
      // is asking.
      if (targetUrl) {
        // A blocked session is anonymous here, exactly as it is in the page:
        // a suspended/disabled/unconfirmed session must not take the signed-in
        // path.
        const isLoggedIn = Boolean(await resolveOptionalSessionActor(database))
        if (!isLoggedIn) {
          return {
            title: decodedActorHandle,
            robots: { index: false, follow: false },
            alternates: {
              canonical: targetUrl
            }
          }
        }
      }
    }
    // A Bluesky profile is never indexed.
    if (domain.toLowerCase() === 'bsky.app') {
      return {
        title: decodedActorHandle,
        robots: { index: false, follow: false }
      }
    }
  }

  // A merged profile's Bluesky view is a copy of the Bluesky account, which
  // must not compete with the original; any other profile ignores the switch,
  // so the address is a duplicate there anyway.
  if (parseProfileNetwork((await searchParams)?.network) === 'bluesky') {
    return {
      title: decodedActorHandle,
      robots: { index: false, follow: false }
    }
  }

  // A local profile with a public feed announces it, the way Mastodon's
  // profile pages do, so a reader given the page finds the feed.
  const [feedUrl, fitnessFeedUrl] =
    parts.length === 2
      ? await Promise.all([
          getProfileFeedUrl(parts[0], parts[1]),
          getProfileFitnessFeedUrl(parts[0], parts[1])
        ])
      : [null, null]
  const localProfileMetadata = await getLocalProfileMetadata(parts)
  return {
    title: decodedActorHandle,
    ...localProfileMetadata,
    ...(feedUrl
      ? {
          alternates: {
            types: {
              'application/rss+xml': [
                { url: feedUrl, title: `${decodedActorHandle} (RSS)` },
                ...(fitnessFeedUrl
                  ? [
                      {
                        url: fitnessFeedUrl,
                        title: `${decodedActorHandle} fitness (RSS)`
                      }
                    ]
                  : [])
              ]
            }
          }
        }
      : null)
  }
}

// Link preview card + `fediverse:creator` for a local profile anyone may be
// shown (`isPublicLocalPreviewActor`). The same for every viewer: it never
// reads the session. Best-effort on DB errors.
const getLocalProfileMetadata = async (parts: string[]): Promise<Metadata> => {
  if (parts.length !== 2) return {}
  const database = getDatabase()
  if (!database) return {}
  const [username, domain] = parts
  try {
    const actor = await getActorFromUsernameCached(
      database,
      username,
      domain.toLowerCase()
    )
    if (!isPublicLocalPreviewActor(actor)) {
      return {}
    }

    const identity = await getVisitedDomainIdentity()
    const baseUrl = getNamedBaseURL(identity)
    const siteName = getDomainDisplayName(identity)
    let avatarDescription: string | null = null
    if (actor.iconUrl) {
      try {
        avatarDescription =
          (await database.getActorSettings({ actorId: actor.id }))
            ?.avatarDescription ?? null
      } catch {
        // Best-effort avatar alt text only
      }
    }

    return {
      ...buildLocalProfilePreviewMetadata({
        actor,
        siteName,
        baseUrl,
        avatarDescription
      }),
      ...getFediverseCreatorMetadata(actor)
    }
  } catch {
    return {}
  }
}

const Page: FC<Props> = async ({ params, searchParams }) => {
  const { host, mediaStorage } = getConfig()
  const database = getDatabase()
  if (!database) throw new Error('Database is not available')

  // A suspended actor or a disabled/unconfirmed account is treated exactly like
  // an anonymous visitor. `isLoggedIn` gates the signed remote-profile fetch and
  // the actor save inside getProfileData, and a credential must never let a
  // blocked session drive them (the OptionalOAuthGuard `unconfirmedAccount:
  // 'anonymous'` disposition).
  const currentActor = await resolveOptionalSessionActor(database)
  const isLoggedIn = Boolean(currentActor)
  const { actor } = await params
  const decodedActorHandle = decodeURIComponent(actor)
  const parts = decodedActorHandle.split('@').slice(1)
  if (parts.length !== 2) {
    return notFound()
  }
  const [actorUsername, actorDomain] = parts

  // Resolve the viewer's actor for relationship/ownership checks, settings, and
  // timeline rendering. Remote-fetch signing is handled inside getProfileData
  // via the headless instance actor, not the viewer.
  const actorSettings = currentActor
    ? await database.getActorSettings({ actorId: currentActor.id })
    : undefined

  const search = await searchParams
  const actorProfile = await getProfileData(
    database,
    decodedActorHandle,
    isLoggedIn,
    {
      currentActor,
      visitedDomain: headerHost(await headers()),
      network: parseProfileNetwork(search?.network)
    }
  )
  if (!actorProfile) {
    const targetUrl = await getNonLocalActorRedirectTarget(
      database,
      actorUsername,
      actorDomain,
      ''
    )
    // page.tsx-only gate: only redirect a logged-out visitor (see
    // getNonLocalActorRedirectTarget).
    if (!isLoggedIn && targetUrl) {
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
          pageTitle="Profile"
        />
      )
    }

    return notFound()
  }

  const {
    person,
    profileFields,
    statuses,
    pinnedStatuses,
    repliesTabStatusIds,
    timelineContext,
    attachments,
    statusesCount,
    statusPagination,
    followingCount,
    followersCount,
    hasFitnessData,
    gallerySubviews,
    tabVisibility,
    isPixelfed,
    isMediaService,
    isInternalAccount,
    isMediaOnly,
    serverSoftware,
    mergedBluesky
  } = actorProfile
  // A merged profile's view (see getProfileData); any other profile has one.
  const network = mergedBluesky ? (actorProfile.network ?? 'all') : 'all'
  const onBluesky = Boolean(mergedBluesky) && network === 'bluesky'

  const isCurrentUser = currentActor?.id === person.id
  // Follow acts on the network on screen: the Bluesky account under Bluesky.
  const followTarget =
    onBluesky && mergedBluesky
      ? {
          id: mergedBluesky.actorId,
          handle: `${mergedBluesky.handle}@bsky.app`
        }
      : { id: person.id, handle: `${person.preferredUsername}@${actorDomain}` }
  const relationship =
    currentActor && !isCurrentUser
      ? await getRelationship({
          database,
          currentActor,
          targetActorId: followTarget.id
        })
      : null
  // Following on Bluesky goes through the viewer's own linked account.
  const needsBlueskyLink =
    onBluesky &&
    currentActor &&
    !isCurrentUser &&
    !(await hasLinkedAccount(database, currentActor))
      ? true
      : false

  // Signed out, the Follow dialog also offers signing in on this server.
  // Only the remote-follow dialog reads it, and that never shows on a Bluesky
  // or moved profile.
  const localSignIn =
    currentActor || onBluesky || person.movedTo
      ? undefined
      : await getLocalSignIn(database)

  // A profile that moved points at its new account. The target is resolved
  // from the stored actor row only — never fetched — and the migration row
  // for that target tells a cancellable redirect from a performed move.
  // The kind is decided from the pointer, not the target row, so a redirect
  // whose target actor row is gone still reads as a redirect, exactly as
  // Settings › Moving reads the same pointer; only the owner's copy uses it,
  // so the migrations are read only for the owner. A pointer whose actor
  // row is missing still moved: the banner draws without the link, and
  // Follow stays off (the server refuses new follows of a moved account
  // whether or not the target is stored).
  const movedTarget = person.movedTo
    ? await database.getActorFromId({ id: person.movedTo })
    : null
  const movedKind =
    person.movedTo && isCurrentUser
      ? ((await database.getActorMigrations({ actorId: person.id })).find(
          (migration) => migration.targetActorId === person.movedTo
        )?.kind ?? 'move')
      : null

  // A local profile of the signed-in account that is not the active actor gets
  // "Edit profile" in place of the relationship actions: the button switches to
  // it first. Remote profiles and the active actor never read the account's
  // actors, and a profile whose deletion is scheduled or running is left out.
  const accountId = currentActor?.account?.id
  const isOwnedInactiveProfile =
    isInternalAccount &&
    !isCurrentUser &&
    Boolean(accountId) &&
    (await database.getActorsForAccount({ accountId: accountId! })).some(
      (accountActor) =>
        accountActor.id === person.id && !accountActor.deletionStatus
    )

  // The avatar's saved description is the image's alt text. Only a local
  // profile has one; it is the active actor's own settings when that is the
  // profile shown (already read above).
  const avatarDescription = isInternalAccount
    ? (isCurrentUser
        ? actorSettings
        : await database.getActorSettings({ actorId: person.id })
      )?.avatarDescription?.trim()
    : undefined

  const initials = getInitials(person.name || '', person.preferredUsername)
  // The full `@user@domain`, qualified with the domain this profile was
  // resolved under — the one in the URL, which is the actor's own domain on a
  // multi-domain instance — and spelled the way the follower and following
  // links below and the relationship actions' `targetHandle` already are.
  const profileHandle = `@${person.preferredUsername}@${actorDomain}`
  // A Bluesky profile's own header shows the short handle: the mark before it
  // names the network the `@bsky.app` suffix would repeat.
  const isBlueskyProfile = isBlueskyId(person.id)
  const headerHandle = isBlueskyProfile
    ? `@${person.preferredUsername}`
    : profileHandle

  // Surface the account's featured hashtags inside the profile card. Only local
  // actors have stored featured tags; remote profiles resolve to an empty list,
  // so the block hides itself.
  const bareHost = host.includes('://') ? new URL(host).host : host
  const featuredTagRows = await database.getFeaturedTags({
    actorId: person.id
  })
  const featuredTags = featuredTagRows.map((tag) =>
    getMastodonFeaturedTag({
      host: bareHost,
      actor: { username: person.preferredUsername, domain: actorDomain },
      tag
    })
  )

  const getHeaderImage = () => {
    if (!person.image) return null
    if (typeof person.image === 'string') {
      return { url: person.image, mediaType: null }
    }
    const imgObj = Array.isArray(person.image) ? person.image[0] : person.image
    if (!imgObj) return null
    if (typeof imgObj === 'string') {
      return { url: imgObj, mediaType: null }
    }
    if (typeof imgObj === 'object') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const image = imgObj as any
      const url =
        typeof image.url === 'string'
          ? image.url
          : typeof image.href === 'string'
            ? image.href
            : null
      if (url) {
        return {
          url,
          mediaType:
            typeof image.mediaType === 'string' ? image.mediaType : null
        }
      }
    }
    return null
  }

  const getIconImage = () => {
    if (!person.icon) return null
    if (typeof person.icon === 'string') return person.icon
    const iconObj = Array.isArray(person.icon) ? person.icon[0] : person.icon
    if (!iconObj) return null
    if (typeof iconObj === 'string') return iconObj
    if (typeof iconObj === 'object') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const image = iconObj as any
      const url =
        typeof image.url === 'string'
          ? image.url
          : typeof image.href === 'string'
            ? image.href
            : null
      if (url) return url
    }
    return null
  }

  const headerImage = getHeaderImage()
  const headerImageUrl = headerImage?.url ?? null
  const headerImageMediaType = headerImage?.mediaType ?? null
  const iconImageUrl = getIconImage()
  const rawUrl = person.url ? getUrl(person.url) : null
  const profileUrl =
    (rawUrl && /^https?:\/\//i.test(rawUrl) ? rawUrl : null) ||
    (/^https?:\/\//i.test(person.id) ? person.id : null) ||
    `https://${actorDomain}/@${actorUsername}`

  // A count the server does not know is left out rather than shown as zero;
  // Following and Followers open their lists.
  const profilePath = `/@${person.preferredUsername}@${actorDomain}`
  // Following and Followers open the list of the network on screen.
  const listQuery = profileNetworkQuery(
    onBluesky ? 'bluesky' : 'activitypub',
    'activitypub'
  )
  const isAllNetworks = Boolean(mergedBluesky) && network === 'all'
  const countCells: CountCell[] = [
    statusesCount !== null
      ? {
          // All networks shows both accounts' posts, but the count is the
          // fediverse account's (a cross-posted pair would count twice in a
          // sum), so it says which network it counts.
          label: isAllNetworks
            ? `Fediverse ${statusesCount === 1 ? 'post' : 'posts'}`
            : statusesCount === 1
              ? 'Post'
              : 'Posts',
          icon: FileText,
          count: statusesCount
        }
      : null,
    followingCount !== null
      ? {
          label: 'Following',
          icon: UserCheck,
          count: followingCount,
          href: `${profilePath}/following${listQuery}`
        }
      : null,
    followersCount !== null
      ? {
          label: followersCount === 1 ? 'Follower' : 'Followers',
          icon: Users,
          count: followersCount,
          href: `${profilePath}/followers${listQuery}`
        }
      : null
  ].filter((cell): cell is CountCell => cell !== null)

  // Where a remote account lives, as a reader would say it ("On Mastodon"):
  // the name only, never the raw NodeInfo string or its version, and nothing
  // for an account hosted here.
  const softwareName =
    serverSoftware && !isInternalAccount
      ? formatServerSoftwareName(serverSoftware)
      : ''
  const formattedSoftware = softwareName ? `On ${softwareName}` : null

  // The fediverse account's feed, offered to every visitor; a merged profile's
  // Bluesky view is not that account, so it has none.
  const feedUrl =
    isInternalAccount && !onBluesky
      ? await getProfileFeedUrl(actorUsername, actorDomain)
      : null
  const fitnessFeedUrl =
    feedUrl && hasFitnessData
      ? await getProfileFitnessFeedUrl(actorUsername, actorDomain)
      : null

  // On your own profile the feed link ends the button row. On someone else's
  // it is in the ⋯ menu for a signed-in viewer and ends the row for a
  // signed-out one (ProfileRelationshipActions).
  const rssLink = feedUrl ? <RssLink href={feedUrl} /> : null

  const relationshipActions = isCurrentUser ? (
    <div className="flex shrink-0 gap-2">
      <Button variant="outline" asChild className="shrink-0">
        <Link href="/settings/profile">Edit profile</Link>
      </Button>
      {rssLink}
    </div>
  ) : isOwnedInactiveProfile ? (
    <EditOwnedProfileButton
      actorId={person.id}
      handle={profileHandle}
      trailingAction={rssLink}
    />
  ) : (
    <ProfileRelationshipActions
      // A new target is new follow state, not an update of the old.
      key={followTarget.id}
      targetActorId={followTarget.id}
      targetHandle={followTarget.handle}
      isLoggedIn={isLoggedIn}
      relationship={relationship}
      targetMoved={!onBluesky && Boolean(person.movedTo)}
      reportForwardDomain={
        isInternalAccount || isBlueskyId(followTarget.id)
          ? undefined
          : actorDomain
      }
      targetName={getProfileDialogName(
        person.name,
        getActorEmojiTags(person),
        person.preferredUsername
      )}
      localSignIn={localSignIn}
      followDisabledReason={
        needsBlueskyLink ? (
          <>
            Link a Bluesky account in{' '}
            <Link
              href="/settings/networks"
              prefetch={false}
              className="text-primary-text hover:underline"
            >
              Settings › Other networks
            </Link>{' '}
            to follow here
          </>
        ) : undefined
      }
      feedUrl={feedUrl}
      fitnessFeedUrl={fitnessFeedUrl}
      viewerActorId={currentActor?.id}
    />
  )

  return (
    // Signed in, below `md` the profile has no page bar at all: the cover runs
    // flush to the top of the viewport and full-bleed, and the menu button
    // floats over its top-left corner (fixed, so it stays put while the page
    // scrolls). Logged out, `PublicShell` keeps its top bar and the framed
    // card at every width; the trigger and full-bleed frame need the signed-in
    // layout's mobile navigation and render nothing there.
    <div className={cn('flex flex-col gap-6', isLoggedIn && 'md:pt-8')}>
      <MobileNavigationTrigger variant="floating" />
      {person.movedTo ? (
        // Below `md` the floating menu button sits fixed over the top-left
        // 16px of whatever is first, so the banner is pushed down past it
        // (the button is `size-11` at the same inset); from `md` the button
        // is gone and the wrapper adds nothing. Logged out there is a page
        // bar instead, so no clearance is needed there.
        <div
          data-testid="moved-banner-slot"
          className={
            isLoggedIn
              ? 'pt-[calc(env(safe-area-inset-top,0px)+64px)] md:pt-0'
              : undefined
          }
        >
          <ProfileMovedBanner
            acct={
              movedTarget
                ? `${movedTarget.username}@${movedTarget.domain}`
                : null
            }
            href={
              movedTarget
                ? isLocalAccountActor(movedTarget)
                  ? `/@${movedTarget.username}@${movedTarget.domain}`
                  : movedTarget.id
                : null
            }
            external={Boolean(movedTarget && !isLocalAccountActor(movedTarget))}
            isOwner={isCurrentUser}
            isRedirect={movedKind === 'redirect'}
          />
        </div>
      ) : null}
      {/* The profile header is not a card: the cover, then the avatar, name,
          handle and bio on the page itself, then the counts as a stat strip
          whose cells open the lists. */}
      <section aria-label="Profile" className="flex flex-col gap-4">
        <ProfileHeaderBlock
          cover={
            <ProfileCover>
              <ProfileHeaderImage
                actorId={person.id}
                imageUrl={headerImageUrl}
                mediaType={headerImageMediaType}
              />
            </ProfileCover>
          }
          avatarUrl={iconImageUrl}
          avatarAlt={avatarDescription || ''}
          initials={initials}
          name={
            <>
              <ActorDisplayName
                name={person.name || person.preferredUsername}
                tags={getActorEmojiTags(person)}
              />
              {person.movedTo ? (
                <span className="text-info-text bg-info-surface ml-2 inline-flex items-center gap-1 rounded-sm border border-info/30 px-2 py-0.5 align-middle text-xs font-medium font-mono tabular-nums">
                  <ArrowRightLeft className="size-3" aria-hidden="true" />
                  moved
                </span>
              ) : null}
            </>
          }
          handle={
            <>
              {/* `max-w-full` + a truncating, shrinkable handle: a handle
                  longer than the column ellipsizes and the icon stays in view,
                  where a plain `truncate` on the paragraph clips the whole
                  inline-flex link (icon included). */}
              <a
                href={profileUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex max-w-full items-center gap-1 hover:underline hover:text-foreground"
                title="Open profile page"
              >
                {isBlueskyProfile ? <BlueskyMark /> : null}
                <span className="min-w-0 truncate">{headerHandle}</span>
                <ExternalLink className="size-3.5 shrink-0" />
              </a>
              {mergedBluesky ? (
                <Link
                  href={`${profilePath}?network=bluesky`}
                  prefetch={false}
                  aria-current={onBluesky ? 'page' : undefined}
                  className="mt-0.5 flex max-w-full items-center gap-1 hover:underline hover:text-foreground"
                >
                  <span className="shrink-0">Bluesky ·</span>{' '}
                  <span className="min-w-0 truncate">
                    @{mergedBluesky.handle}
                  </span>
                </Link>
              ) : null}
            </>
          }
          actions={relationshipActions}
          summary={sanitizeHtmlWithEmojis(
            person.summary || '',
            getActorEmojiTags(person)
          )}
          fields={profileFields.map((field) => ({
            ...field,
            value: sanitizeHtmlWithEmojis(
              field.value,
              getActorEmojiTags(person)
            )
          }))}
          tags={getActorEmojiTags(person)}
        >
          {formattedSoftware && (
            <div className="mt-3 flex items-center gap-1.5 text-sm text-muted-foreground break-words">
              <Info className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{formattedSoftware}</span>
            </div>
          )}

          <FeaturedTagsBlock tags={featuredTags} />
        </ProfileHeaderBlock>

        {countCells.length > 0 && (
          <StatStrip variant="counts" columns={countCells.length as 1 | 2 | 3}>
            {countCells.map((cell) => (
              <StatCell
                key={cell.label}
                label={cell.label}
                icon={cell.icon}
                value={formatNumber(cell.count)}
                href={cell.href}
                prefetch={false}
              />
            ))}
          </StatStrip>
        )}
      </section>

      <ActorTimelines
        // Each network is its own feed: remount instead of merging into the old.
        key={`${person.id}:${network}`}
        host={host}
        actorId={person.id}
        network={mergedBluesky ? network : undefined}
        profilePath={profilePath}
        initialTab={parseProfileTab(search?.tab)}
        mediaActorId={onBluesky ? mergedBluesky?.actorId : undefined}
        hasHeaderImage={Boolean(headerImageUrl)}
        currentTime={Date.now()}
        statuses={prepareStatusesForWeb(statuses, host)}
        pinnedStatuses={
          pinnedStatuses
            ? prepareStatusesForWeb(pinnedStatuses, host)
            : undefined
        }
        repliesTabStatusIds={repliesTabStatusIds}
        timelineContext={timelineContext}
        attachments={attachments}
        statusPagination={statusPagination}
        postLineLimit={actorSettings?.postLineLimit}
        currentActor={currentActor ? getActorProfile(currentActor) : undefined}
        isCurrentUser={isCurrentUser}
        isPixelfed={Boolean(isPixelfed)}
        isMediaService={Boolean(isMediaService ?? isMediaOnly)}
        isMediaOnly={Boolean(isMediaOnly ?? isMediaService)}
        hasFitnessData={hasFitnessData}
        fitnessFeedUrl={fitnessFeedUrl}
        gallerySubviews={gallerySubviews}
        tabVisibility={tabVisibility}
        handle={profileHandle}
        mapProvider={getPublicMapProvider()}
        isMediaUploadEnabled={Boolean(mediaStorage)}
        isInternalAccount={isInternalAccount}
      />
    </div>
  )
}

export default Page
