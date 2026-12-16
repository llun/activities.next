'use client'

import { FC, useEffect, useId, useState } from 'react'

import { BlueskyIcon } from '@/lib/components/bluesky-mark'
import { Button } from '@/lib/components/ui/button'
import type { ActorProfile } from '@/lib/types/domain/actor'
import { getMention } from '@/lib/types/domain/actorHelpers'
import type { Status, StatusNote } from '@/lib/types/domain/status'
import { StatusType, isBlueskyStatus } from '@/lib/types/domain/statusHelpers'
import { cn } from '@/lib/utils'
import {
  BLUESKY_EDIT_WINDOW_MS,
  type BlueskyEditSnapshot,
  formatBlueskyEditTimeLeft,
  getBlueskyEditEligibility
} from '@/lib/utils/blueskyEditEligibility'
import {
  BLUESKY_CROSSPOST_CUT_MESSAGE,
  isOverBlueskyLimit
} from '@/lib/utils/blueskyText'
import { MastodonVisibility } from '@/lib/utils/getVisibility'

const BLUESKY_CROSSPOST_LABEL = 'Also post to Bluesky'
export const BLUESKY_CROSSPOST_PUBLIC_ONLY_REASON =
  'Only public posts go to Bluesky.'

// The post's own id is minted at submit, so a 36-character UUIDv7 placeholder
// stands in for it (only its length matters for the cut check).
const PLACEHOLDER_STATUS_ID = '0'.repeat(36)

const getPlaceholderPostUrl = (profile: ActorProfile): string =>
  `https://${profile.domain}/${getMention(profile)}/${PLACEHOLDER_STATUS_ID}`

/**
 * Whether the Bluesky copy of a cross-posted status will be cut.
 *
 * Mirrors `buildRecord` / `buildCrosspostText`:
 * - When a content warning is on and non-empty, Bluesky gets only the warning
 *   text plus the post's link (never the body, poll link, or quoted link).
 * - Otherwise Bluesky gets the body, plus `Vote here: <url>` for a poll or the
 *   quoted status URL for a fediverse quote.
 */
export const isBlueskyCrosspostCut = ({
  enabled,
  visibility,
  text,
  contentWarningVisible,
  contentWarning,
  profile,
  isPoll = false,
  quotedStatus
}: {
  enabled: boolean
  visibility: MastodonVisibility
  text: string
  contentWarningVisible: boolean
  contentWarning: string
  profile: ActorProfile
  isPoll?: boolean
  quotedStatus?: Status
}): boolean => {
  if (!enabled || visibility !== 'public') return false

  const trimmedContentWarning = contentWarningVisible
    ? contentWarning.trim()
    : ''
  if (trimmedContentWarning) {
    return isOverBlueskyLimit(
      trimmedContentWarning,
      getPlaceholderPostUrl(profile)
    )
  }

  const appendedLink = isPoll
    ? `Vote here: ${getPlaceholderPostUrl(profile)}`
    : quotedStatus &&
        !isBlueskyStatus(quotedStatus) &&
        quotedStatus.type !== StatusType.enum.Announce
      ? quotedStatus.url
      : null

  return isOverBlueskyLimit(text, appendedLink)
}

/**
 * The composers' "Also post to Bluesky" tool button: an outlined butterfly
 * when off, filled on the orange tint when on. A post that cannot go to
 * Bluesky (`disabledReason`) keeps the button in place, dimmed and focusable
 * (`aria-disabled`), so hover and focus still reach the reason: its tooltip
 * and its description.
 */
export const BlueskyCrosspostToggle: FC<{
  checked: boolean
  /** Nothing may change, e.g. while the post is being sent. */
  disabled?: boolean
  /** Why this post cannot be cross-posted (e.g. it is not public). */
  disabledReason?: string
  onToggle: () => void
}> = ({ checked, disabled, disabledReason, onToggle }) => {
  const reasonId = useId()
  const on = checked && !disabledReason

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={BLUESKY_CROSSPOST_LABEL}
        aria-pressed={on}
        aria-disabled={disabledReason ? true : undefined}
        aria-describedby={disabledReason ? reasonId : undefined}
        title={disabledReason ?? BLUESKY_CROSSPOST_LABEL}
        disabled={disabled}
        onClick={disabledReason ? undefined : onToggle}
        className={cn(
          'size-10 md:size-8',
          on
            ? 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary'
            : 'text-muted-foreground hover:text-foreground',
          disabledReason &&
            'cursor-not-allowed opacity-50 hover:bg-transparent hover:text-muted-foreground dark:hover:bg-transparent'
        )}
      >
        <BlueskyIcon className={cn('size-4', on && 'fill-current')} />
      </Button>
      {disabledReason ? (
        <span id={reasonId} className="sr-only">
          {disabledReason}
        </span>
      ) : null}
    </>
  )
}

/** Non-blocking warning shown beside the counter when the Bluesky copy is cut. */
export const BlueskyCrosspostCutNotice: FC<{ show: boolean }> = ({ show }) =>
  show ? (
    <span role="status" className="text-xs text-warning-text">
      {BLUESKY_CROSSPOST_CUT_MESSAGE}
    </span>
  ) : null

export const BLUESKY_EDITS_OFF_MESSAGE = 'Edits are not sent to Bluesky.'

/** The viewer's own Bluesky post, as the composer's edit note reads it. */
export type BlueskyOwnEditNote = NonNullable<StatusNote['blueskyOwnEdit']> & {
  /** Edited here since it was posted: Bluesky keeps the version it has. */
  editedHere?: boolean
}

/**
 * Beside the counter while editing a post with a Bluesky copy: whether the
 * edit also updates the copy, counting down Bluesky's five minutes, or why it
 * stays here. `before` is the post being edited, `after` the composer's.
 *
 * An `ownEdit` is that same note for the post itself, which Bluesky edits
 * directly rather than through a copy.
 */
export const BlueskyEditNote: FC<{
  crosspost?: NonNullable<StatusNote['blueskyCrosspost']>
  ownEdit?: BlueskyOwnEditNote
  before: BlueskyEditSnapshot
  after: BlueskyEditSnapshot
}> = ({ crosspost, ownEdit, before, after }) => {
  const windowStart = ownEdit
    ? ownEdit.editWindowStart
    : (crosspost?.editWindowStart ?? null)
  const [now, setNow] = useState(() => Date.now())
  // Ticks only while the countdown can still move.
  const counting =
    windowStart !== null && now < windowStart + BLUESKY_EDIT_WINDOW_MS
  useEffect(() => {
    if (!counting) return
    const id = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(id)
  }, [counting])

  if (!ownEdit && crosspost?.state !== 'posted') return null
  if (windowStart === null) {
    return (
      <span className="text-xs text-muted-foreground">
        {BLUESKY_EDITS_OFF_MESSAGE}
      </span>
    )
  }
  const eligibility = getBlueskyEditEligibility({
    windowStart,
    edited: ownEdit
      ? Boolean(ownEdit.editState) || Boolean(ownEdit.editedHere)
      : Boolean(crosspost?.editState),
    editReason: ownEdit ? ownEdit.editReason : crosspost?.editReason,
    before,
    after,
    now
  })
  if (!eligibility.ok) {
    return (
      <span className="text-xs text-warning-text">
        Stays here: {eligibility.reason}
      </span>
    )
  }
  const timeLeft = formatBlueskyEditTimeLeft(eligibility.remainingMs)
  return (
    <span className="text-xs text-muted-foreground">
      {ownEdit
        ? `${timeLeft} left to edit on Bluesky`
        : `Also updates Bluesky · ${timeLeft} left`}
    </span>
  )
}
