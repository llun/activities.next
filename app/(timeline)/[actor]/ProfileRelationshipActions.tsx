'use client'

import { Lock } from 'lucide-react'
import dynamic from 'next/dynamic'
import { FC, ReactNode, useCallback, useEffect, useState } from 'react'

import { getRelationship } from '@/lib/client'
import { BlockAction } from '@/lib/components/block-action/block-action'
import { FollowAction } from '@/lib/components/follow-action/follow-action'
import { OFFLINE_MESSAGE } from '@/lib/components/posts/actions/actionButtonShared'
import type { LocalSignIn } from '@/lib/components/remote-follow/remote-follow-dialog'
import { RssLink } from '@/lib/components/rss-link'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'
import { cn } from '@/lib/utils'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { isBlockedRelationship } from '@/lib/utils/isBlockedRelationship'

import { ProfileMoreMenu } from './ProfileMoreMenu'
import { ProfilePostAlertsButton } from './ProfilePostAlertsButton'

// Only a signed-out visitor sees it, so it stays out of the profile's
// first-load bundle (still server-rendered for that visitor).
const RemoteFollowDialog = dynamic(() =>
  import('@/lib/components/remote-follow/remote-follow-dialog').then(
    (module) => module.RemoteFollowDialog
  )
)

interface ProfileRelationshipActionsProps {
  className?: string
  targetActorId: string
  targetHandle: string
  /** The profile's name, for the bell, the ⋯ menu and its dialogs. */
  targetName?: string
  isLoggedIn: boolean
  /**
   * Signed out: this server's name and whether it takes sign-ups, so the
   * Follow dialog can offer signing in here as well as following from
   * another server.
   */
  localSignIn?: LocalSignIn
  relationship: MastodonRelationship | null
  /** The profile has moved: it no longer takes new followers. */
  targetMoved?: boolean
  /**
   * Why this viewer cannot follow the target from here (a Bluesky account
   * without a linked one): Follow is disabled with this line under it. It
   * may hold a link to the settings page that fixes it.
   */
  followDisabledReason?: ReactNode
  /**
   * The account's own server, for an account on another fediverse server:
   * the report dialog offers to send that server a copy.
   */
  reportForwardDomain?: string
  /**
   * The profile's RSS feed. A signed-out visitor gets it as an icon button
   * ending the row; a signed-in one finds it in the ⋯ menu.
   */
  feedUrl?: string | null
  /** The profile's fitness feed, in the ⋯ menu under the RSS feed. */
  fitnessFeedUrl?: string | null
  /**
   * The signed-in actor: Mute, Block and Report of a Bluesky account say
   * whether they reach Bluesky from the actor's linked account.
   */
  viewerActorId?: string
}

export { isBlockedRelationship }

// A moved profile no longer accepts followers: anyone not already following
// gets a disabled explanation in place of every way to follow.
const FollowTurnedOff: FC = () => (
  <Button type="button" variant="outline" disabled className="flex-shrink-0">
    <Lock aria-hidden="true" />
    Follow turned off
  </Button>
)

const FOLLOW_UNAVAILABLE_REASON_ID = 'follow-unavailable-reason'

// The controls on someone else's profile: Follow (or Following), the post
// alerts bell while following, and a ⋯ menu with Hide reposts, Add to custom
// feed, the RSS feeds, Mute, Block and Report. One line at every width, so a phone never wraps it.
export const ProfileRelationshipActions: FC<
  ProfileRelationshipActionsProps
> = ({
  className,
  targetActorId,
  targetHandle,
  targetName,
  isLoggedIn,
  localSignIn,
  relationship: initialRelationship,
  targetMoved,
  followDisabledReason,
  reportForwardDomain,
  feedUrl,
  fitnessFeedUrl,
  viewerActorId
}) => {
  // The row's own copy of the relationship, so the bell, the menu and Follow
  // agree after any of them changes it. A new one from the server (a refresh)
  // replaces it.
  const [relationship, setRelationship] = useState(initialRelationship)
  const [serverRelationship, setServerRelationship] =
    useState(initialRelationship)
  if (serverRelationship !== initialRelationship) {
    setServerRelationship(initialRelationship)
    setRelationship(initialRelationship)
  }

  // A refused action, and a sent report: one Alert under the whole row, so
  // the row of buttons never breaks around a message.
  // The latest one replaces the one before.
  const [notice, setNotice] = useState<{
    tone: 'error' | 'success'
    title: string
  } | null>(null)
  const showError = useCallback(
    (message: string | null) =>
      setNotice(message ? { tone: 'error', title: message } : null),
    []
  )
  // Back online: the offline message goes, but not a refusal that replaced it.
  const clearOfflineNotice = useCallback(
    () =>
      setNotice((current) =>
        current?.title === OFFLINE_MESSAGE ? null : current
      ),
    []
  )
  // A refusal about following means nothing once Follow has left the row
  // (blocked either way).
  const blocked = isBlockedRelationship(relationship)
  useEffect(() => {
    if (blocked)
      setNotice((current) => (current?.tone === 'error' ? null : current))
  }, [blocked])

  // Following or unfollowing changes what the bell and the menu offer, so the
  // row reads the relationship again (a remote follow may still be pending).
  const onFollowChange = useCallback(() => {
    void getRelationship({ targetActorId })
      .then((next) => {
        if (next) setRelationship(next)
      })
      .catch(() => {})
  }, [targetActorId])

  const bluesky = isBlueskyId(targetActorId)
  // A Bluesky account's handle: its follow handle is `<handle>@bsky.app` (the
  // dialogs name no DID or unresolved handle).
  const blueskyHandle = bluesky
    ? targetHandle.replace(/@bsky\.app$/, '')
    : undefined

  // Every action below renders nothing without a session. A logged-out visitor
  // gets the remote-follow dialog instead, so they can follow from their own
  // server the way Mastodon offers — unless the profile moved.
  if (!isLoggedIn) {
    // A Bluesky account is followed from Bluesky, not from a fediverse server.
    if (bluesky && !feedUrl) return null
    return (
      <div className={cn('flex shrink-0 flex-nowrap gap-2', className)}>
        {bluesky ? null : targetMoved ? (
          <FollowTurnedOff />
        ) : (
          <RemoteFollowDialog
            targetHandle={targetHandle}
            localSignIn={localSignIn}
          />
        )}
        {feedUrl ? <RssLink href={feedUrl} /> : null}
      </div>
    )
  }

  const name = targetName || targetHandle

  // Someone already following (or with a pending request) keeps their
  // Unfollow; only the ways IN are turned off.
  const followTurnedOff =
    Boolean(targetMoved) &&
    !(relationship?.following || relationship?.requested)
  const followUnavailable =
    Boolean(followDisabledReason) &&
    !blocked &&
    !(relationship?.following || relationship?.requested)

  const row = (
    <div className="flex shrink-0 flex-nowrap gap-2">
      {blocked ? (
        <BlockAction
          key={`block-${targetActorId}`}
          targetActorId={targetActorId}
          isLoggedIn={isLoggedIn}
          initialRelationship={relationship}
          actorName={name}
          onError={showError}
          viewerActorId={viewerActorId}
          blueskyHandle={blueskyHandle}
        />
      ) : followTurnedOff ? (
        <FollowTurnedOff />
      ) : followUnavailable ? (
        <Button
          type="button"
          disabled
          aria-describedby={FOLLOW_UNAVAILABLE_REASON_ID}
          className="flex-shrink-0"
        >
          Follow
        </Button>
      ) : (
        <FollowAction
          key={`follow-${targetActorId}`}
          targetActorId={targetActorId}
          isLoggedIn={isLoggedIn}
          initialRelationship={relationship}
          onError={showError}
          onOfflineCleared={clearOfflineNotice}
          onChange={onFollowChange}
        />
      )}
      {/* Post alerts belong to a follow this server keeps; a Bluesky follow
          has none. */}
      {relationship?.following && !blocked && !bluesky ? (
        <ProfilePostAlertsButton
          targetActorId={targetActorId}
          targetName={name}
          notifying={relationship.notifying}
          onChange={setRelationship}
          onError={showError}
        />
      ) : null}
      {relationship ? (
        <ProfileMoreMenu
          targetActorId={targetActorId}
          targetName={name}
          relationship={relationship}
          feedUrl={feedUrl}
          fitnessFeedUrl={fitnessFeedUrl}
          canHideReposts={!bluesky}
          // A Bluesky account's posts are synced into Timeline alone.
          canAddToFeed={!bluesky}
          reportForwardDomain={reportForwardDomain}
          viewerActorId={viewerActorId}
          blueskyHandle={blueskyHandle}
          onChange={setRelationship}
          onError={showError}
          onFeedsSaved={() =>
            setNotice({ tone: 'success', title: 'Custom feeds saved.' })
          }
          onReported={({ forwarded, toBluesky }) =>
            setNotice({
              tone: 'success',
              title: [
                'Report sent. The moderators of your server will review it.',
                forwarded && reportForwardDomain
                  ? `An anonymous copy is on its way to ${reportForwardDomain}.`
                  : null,
                toBluesky
                  ? 'A copy is on its way to Bluesky’s moderators.'
                  : null
              ]
                .filter(Boolean)
                .join(' ')
            })
          }
        />
      ) : null}
    </div>
  )
  // The reason or the message sits under the whole row, ending where the row
  // ends. The row keeps its place in the tree whether or not one shows, so a
  // message coming or going never remounts the buttons (a busy Follow, the
  // focused trigger and each action's own state stay).
  return (
    <div
      className={cn(
        'flex shrink-0 flex-col items-start gap-2 sm:items-end',
        className
      )}
    >
      {row}
      {followUnavailable ? (
        <p
          id={FOLLOW_UNAVAILABLE_REASON_ID}
          className="text-xs text-muted-foreground sm:text-right"
        >
          {followDisabledReason}
        </p>
      ) : null}
      {notice ? <Alert tone={notice.tone} title={notice.title} /> : null}
    </div>
  )
}
