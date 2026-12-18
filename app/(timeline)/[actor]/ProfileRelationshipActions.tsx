'use client'

import { Lock } from 'lucide-react'
import dynamic from 'next/dynamic'
import { FC, ReactNode, useCallback, useEffect, useState } from 'react'

import { BlockAction } from '@/lib/components/block-action/block-action'
import { FollowAction } from '@/lib/components/follow-action/follow-action'
import { MuteAction } from '@/lib/components/mute-action/mute-action'
import { OFFLINE_MESSAGE } from '@/lib/components/posts/actions/actionButtonShared'
import type { LocalSignIn } from '@/lib/components/remote-follow/remote-follow-dialog'
import { ReportAction } from '@/lib/components/report-action/report-action'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'
import { cn } from '@/lib/utils'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { isBlockedRelationship } from '@/lib/utils/isBlockedRelationship'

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
  /** The profile's name, for the Mute, Block and Report dialog titles. */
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
   * A control that ends the button row for every visitor, signed in or not
   * (the profile's RSS link). Inside the row, so the reason and notice column
   * below still spans the whole row.
   */
  trailingAction?: ReactNode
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

export const ProfileRelationshipActions: FC<
  ProfileRelationshipActionsProps
> = ({
  className,
  targetActorId,
  targetHandle,
  targetName,
  isLoggedIn,
  localSignIn,
  relationship,
  targetMoved,
  followDisabledReason,
  reportForwardDomain,
  trailingAction
}) => {
  // A refused follow, and a sent report: one Alert under the whole row, so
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

  // Every action below renders nothing without a session. A logged-out visitor
  // gets the remote-follow dialog instead, so they can follow from their own
  // server the way Mastodon offers — unless the profile moved.
  if (!isLoggedIn) {
    // A Bluesky account is followed from Bluesky, not from a fediverse server.
    const bluesky = isBlueskyId(targetActorId)
    if (bluesky && !trailingAction) return null
    return (
      <div
        className={cn(
          'flex shrink-0 flex-wrap gap-2 sm:flex-nowrap',
          className
        )}
      >
        {bluesky ? null : targetMoved ? (
          <FollowTurnedOff />
        ) : (
          <RemoteFollowDialog
            targetHandle={targetHandle}
            localSignIn={localSignIn}
          />
        )}
        {trailingAction}
      </div>
    )
  }

  // Someone already following (or with a pending request) keeps their
  // Unfollow; only the ways IN are turned off.
  const followTurnedOff =
    Boolean(targetMoved) &&
    !(relationship?.following || relationship?.requested)
  const followUnavailable =
    Boolean(followDisabledReason) &&
    !isBlockedRelationship(relationship) &&
    !(relationship?.following || relationship?.requested)

  const row = (
    <div className="flex shrink-0 flex-wrap gap-2 sm:flex-nowrap">
      {!isBlockedRelationship(relationship) ? (
        <>
          {followTurnedOff ? (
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
            />
          )}
          <MuteAction
            key={`mute-${targetActorId}`}
            targetActorId={targetActorId}
            isLoggedIn={isLoggedIn}
            initialRelationship={relationship}
            actorName={targetName}
            onError={showError}
          />
        </>
      ) : null}
      <BlockAction
        key={`block-${targetActorId}`}
        targetActorId={targetActorId}
        isLoggedIn={isLoggedIn}
        initialRelationship={relationship}
        actorName={targetName}
        onError={showError}
      />
      {/* A Bluesky account is reported on Bluesky, not to this server. */}
      {!isBlueskyId(targetActorId) ? (
        <ReportAction
          key={`report-${targetActorId}`}
          targetActorId={targetActorId}
          isLoggedIn={isLoggedIn}
          actorName={targetName}
          forwardDomain={reportForwardDomain}
          onReported={() =>
            setNotice({
              tone: 'success',
              title:
                'Report sent. The moderators of your server will review it.'
            })
          }
        />
      ) : null}
      {trailingAction}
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
