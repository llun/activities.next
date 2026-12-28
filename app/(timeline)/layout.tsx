import { FC, ReactNode } from 'react'

import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { PausedAccount } from '@/app/(timeline)/PausedAccount'
import {
  PendingProfileNavigationProvider,
  PendingProfileOverlay
} from '@/app/(timeline)/PendingProfileNavigation'
import {
  ConnectionAnnouncer,
  ConnectionStatusBar
} from '@/lib/components/connection/ConnectionStatus'
import { DraftsProvider } from '@/lib/components/drafts/DraftsProvider'
import { InstanceLimitsProvider } from '@/lib/components/instance-limits'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'
import { MobileNav } from '@/lib/components/layout/mobile-nav'
import { MobileNavigationProvider } from '@/lib/components/layout/mobile-navigation-context'
import { NavPreferencesProvider } from '@/lib/components/layout/nav-preferences-context'
import { Sidebar } from '@/lib/components/layout/sidebar'
import { UnreadCountProvider } from '@/lib/components/layout/unread-count-context'
import { NewPostProvider } from '@/lib/components/new-post/NewPostProvider'
import { PlaybackPreferencesProvider } from '@/lib/components/preferences/PlaybackPreferencesContext'
import { PostModerationProvider } from '@/lib/components/preferences/PostModerationContext'
import { SessionKeepAlive } from '@/lib/components/session-keep-alive'
import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { isPausedAccess } from '@/lib/services/billing/access'
import { getAccountPlan } from '@/lib/services/billing/accountPlan'
import { PLAN_LIMITS } from '@/lib/services/billing/plans'
import { blueskyActorId } from '@/lib/services/bluesky/records'
import { countUnsentHeldPosts } from '@/lib/services/contentChecks/unsentHeldPosts'
import { getDomainOwnName } from '@/lib/services/domains/domainDisplayName'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedFeatures } from '@/lib/services/domains/visitedFeatures'
import { capToPlan } from '@/lib/services/medias/uploadSizeLimit'
import { MAX_UNREAD_COUNT } from '@/lib/services/notifications/unreadCountLimit'
import { notificationExcludeTypesFor } from '@/lib/services/notifications/viewerNotificationTypes'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import { getActorProfile } from '@/lib/types/domain/actor'
import { getMention } from '@/lib/types/domain/actorHelpers'
import { cn } from '@/lib/utils'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
import { isRealAvatar } from '@/lib/utils/isRealAvatar'

interface LayoutProps {
  children: ReactNode
}

const Layout: FC<LayoutProps> = async ({ children }) => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Failed to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)

  // The admin-configurable limits the browser needs, so the composer's
  // character counter, the poll editor, and the image pickers size themselves
  // to the same values the create/upload endpoints enforce — without threading
  // a prop through each page (the composer renders inline under posts across
  // the whole group). Both branches provide it so no descendant can end up
  // outside the provider.
  const {
    posts,
    polls,
    media,
    features: serverFeatures
  } = await getResolvedServerSettings(database)
  // The server's switches, minus what the visited domain turned off.
  const features = await getVisitedFeatures(serverFeatures)
  const plan = actor?.account
    ? await getAccountPlan(database, actor.account.id)
    : null
  const planLimits = plan && PLAN_LIMITS[plan.plan]
  const instanceLimits = {
    maxStatusCharacters: posts.maxCharacters,
    // The video cap: the larger one of an account whose plan sets its own.
    maxMediaFileSize: capToPlan(media.maxFileSize, planLimits, 'video/*'),
    maxMediaAttachments: posts.maxMediaAttachments,
    maxPollOptions: polls.maxOptions,
    maxPollOptionCharacters: polls.maxCharactersPerOption,
    minPollExpirationSeconds: polls.minExpirationSeconds,
    maxPollExpirationSeconds: polls.maxExpirationSeconds,
    maxProfiles: planLimits && planLimits.maxProfiles
  }

  // Logged-out visitors render without the nav sidebar. The home route renders
  // a full-bleed landing (see app/(timeline)/(home)/page.tsx), so this branch stays
  // chrome-less; the federated reading surfaces that still need the public top
  // bar + footer (single status, profiles, hashtags, terms of service and privacy policy)
  // wrap themselves in `PublicShell` via their own sub-layouts
  // (`[actor]/layout.tsx`, `tags/layout.tsx`, `(policies)/layout.tsx`).
  if (!actor) {
    return (
      <InstanceLimitsProvider {...instanceLimits}>
        <PlaybackPreferencesProvider actorId={null} initialAutoplayGifs={false}>
          <PostModerationProvider actorId={null}>
            <PendingProfileNavigationProvider>
              {children}
            </PendingProfileNavigationProvider>
          </PostModerationProvider>
        </PlaybackPreferencesProvider>
      </InstanceLimitsProvider>
    )
  }

  // A plan nobody paid for in a long time: only paying, exporting, moving and
  // signing out are left, on pages without the navigation.
  if (plan && plan.lapsedAt !== null && isPausedAccess(plan.access)) {
    return (
      <InstanceLimitsProvider {...instanceLimits}>
        <PlaybackPreferencesProvider
          actorId={actor.id}
          initialAutoplayGifs={false}
        >
          <PostModerationProvider actorId={actor.id}>
            <PendingProfileNavigationProvider>
              <DraftsProvider
                accountId={actor.account?.id ?? ''}
                actorId={actor.id}
              >
                <PausedAccount
                  logoSrc={await getAuthLogoSrc()}
                  access={plan.access}
                  lapsedAt={plan.lapsedAt}
                  interval={plan.billingInterval ?? 'year'}
                >
                  {children}
                </PausedAccount>
              </DraftsProvider>
            </PendingProfileNavigationProvider>
          </PostModerationProvider>
        </PlaybackPreferencesProvider>
      </InstanceLimitsProvider>
    )
  }

  // From here on the visitor is signed in (the logged-out branch returned
  // above), so the nav chrome always renders.
  const user = {
    name: actor.name || actor.username,
    username: actor.username,
    handle: getMention(getActorProfile(actor), true),
    avatarUrl: isRealAvatar(actor.iconUrl) ? actor.iconUrl : undefined
  }

  // Get all actors for the account
  const actors = actor.account?.id
    ? await database.getActorsForAccount({ accountId: actor.account.id })
    : []

  const currentActor = {
    id: actor.id,
    username: actor.username,
    domain: actor.domain,
    name: actor.name,
    iconUrl: isRealAvatar(actor.iconUrl) ? actor.iconUrl : null
  }

  // Fitness is a first-class section for every signed-in local account (like
  // Bookmarks/Messages), so new users can discover the import/Strava setup even
  // before they have any activity. The Overview itself handles the empty state.
  // An admin can drop it from navigation instance-wide; the section keeps
  // working for anyone who follows a link straight to it.
  const fitnessUrl = actor.account && features.fitness ? '/fitness' : undefined
  // Gallery needs a local account too, but is not an admin-switchable feature.
  const galleryUrl = actor.account ? '/gallery' : undefined
  const isAdmin = actor.account?.role === 'admin'
  // Admins see the unresolved report count on the sidebar's Admin item, as the
  // Notifications item carries the unread count. Capped at 100 (the badge shows
  // 99+); the Admin section's own menu row counts the same way
  // (app/(timeline)/admin/layout.tsx). Only admins are queried.
  //
  // The reads are independent, so they run together: the unread count, the
  // report count, the lists that drive the expandable Lists group in the
  // sidebar, and the navigation the user customized (their order, and the items
  // they tucked under "More"), which every nav surface — and the settings
  // manager that edits them — starts from.
  // The posts a check keeps back are part of the Drafts badge; only an account
  // on a plan has any, so only it is queried.
  //
  // The linked Bluesky account decides whose label preferences apply, and its
  // posts are the viewer's own (never covered).
  const [
    unreadCount,
    openReportCount,
    lists,
    actorSettings,
    blueskyAccount,
    heldPostCount
  ] = await Promise.all([
    database.getNotificationsCount({
      actorId: actor.id,
      onlyUnread: true,
      excludeTypes: notificationExcludeTypesFor(actor),
      limit: MAX_UNREAD_COUNT
    }),
    isAdmin ? database.countOpenReports({ limit: 100 }) : 0,
    database.getLists({ actorId: actor.id }),
    database.getActorSettings({ actorId: actor.id }),
    database.getBlueskyAccount({ actorId: actor.id }),
    countUnsentHeldPosts(database, actor.id, plan)
  ])

  const formattedActors = actors.map((a) => ({
    id: a.id,
    username: a.username,
    domain: a.domain,
    name: a.name,
    iconUrl: isRealAvatar(a.iconUrl) ? a.iconUrl : null,
    deletionStatus: a.deletionStatus ?? null,
    deletionScheduledAt: a.deletionScheduledAt ?? null
  }))

  // The New post composer opens from every page, so it needs what Timeline's
  // top composer gets from the home page.
  const { host, mediaStorage } = getConfig()
  const domainName = getDomainOwnName(await getVisitedDomainIdentity())

  const formattedLists = lists.map((list) => ({
    id: list.id,
    title: list.title
  }))

  return (
    <InstanceLimitsProvider {...instanceLimits}>
      {/* Wraps the children too: on wide screens the Settings → Sidebar
          manager edits the very sidebar rendered beside it, and a soft
          navigation never re-runs this layout to re-seed them separately. */}
      <PlaybackPreferencesProvider
        actorId={actor.id}
        initialAutoplayGifs={actorSettings?.readingAutoplayGifs ?? false}
        initialShowCounts={actorSettings?.readingShowCounts ?? true}
      >
        <PostModerationProvider
          actorId={actor.id}
          blueskyActorId={
            blueskyAccount ? blueskyActorId(blueskyAccount.did) : null
          }
          initialMediaDisplay={actorSettings?.readingExpandMedia ?? 'default'}
        >
          <NavPreferencesProvider
            initialOrder={actorSettings?.navOrder}
            initialHidden={actorSettings?.navHidden}
          >
            <MobileNavigationProvider>
              <PendingProfileNavigationProvider>
                <DraftsProvider
                  accountId={actor.account?.id ?? ''}
                  actorId={actor.id}
                  heldPostCount={heldPostCount}
                >
                  <NewPostProvider
                    host={host}
                    profile={getActorProfile(actor)}
                    isMediaUploadEnabled={Boolean(mediaStorage)}
                  >
                    <div className="min-h-dvh">
                      <UnreadCountProvider
                        actorId={actor.id}
                        count={unreadCount}
                        renderedAt={Date.now()}
                      >
                        <Sidebar
                          user={user}
                          currentActor={currentActor}
                          actors={formattedActors}
                          unreadCount={unreadCount}
                          openReportCount={openReportCount}
                          fitnessUrl={fitnessUrl}
                          galleryUrl={galleryUrl}
                          isAdmin={isAdmin}
                          lists={formattedLists}
                          features={features}
                          domainName={domainName}
                        />
                        <MobileNav
                          user={user}
                          currentActor={currentActor}
                          actors={formattedActors}
                          unreadCount={unreadCount}
                          openReportCount={openReportCount}
                          fitnessUrl={fitnessUrl}
                          galleryUrl={galleryUrl}
                          isAdmin={isAdmin}
                          lists={formattedLists}
                          features={features}
                          domainName={domainName}
                        />
                      </UnreadCountProvider>
                      <main
                        id={MAIN_CONTENT_ID}
                        data-app-shell=""
                        className={cn(
                          'flex min-h-dvh flex-col overflow-x-clip pb-[calc(1.5rem+var(--new-post-fab-clearance,0px))] outline-none',
                          'md:pl-[72px] md:[--sidebar-w:72px] xl:pl-[280px] xl:[--sidebar-w:280px]'
                        )}
                      >
                        <div
                          data-page-slot=""
                          className="mx-auto flex w-full max-w-content flex-1 flex-col px-4 pb-6"
                        >
                          <ConnectionStatusBar />
                          {children}
                        </div>
                        <PendingProfileOverlay variant="signed-in" />
                      </main>
                      <SessionKeepAlive />
                      <ConnectionAnnouncer />
                    </div>
                  </NewPostProvider>
                </DraftsProvider>
              </PendingProfileNavigationProvider>
            </MobileNavigationProvider>
          </NavPreferencesProvider>
        </PostModerationProvider>
      </PlaybackPreferencesProvider>
    </InstanceLimitsProvider>
  )
}

export default Layout
