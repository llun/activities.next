'use client'

import { Cloud, Share2 } from 'lucide-react'
import { FC, useId } from 'react'

import { ActorProfile, getMention } from '@/lib/types/domain/actor'
import { Status, StatusType, isBlueskyStatus } from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'
import {
  BLUESKY_CROSSPOST_CUT_MESSAGE,
  isOverBlueskyLimit
} from '@/lib/utils/blueskyText'
import { MastodonVisibility } from '@/lib/utils/getVisibility'

export const BLUESKY_CROSSPOST_LABEL = 'Also post to Bluesky'
export const BLUESKY_CROSSPOST_CHIP_LABEL = 'Also on Bluesky'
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
 * A purely visual switch indicator shared between menu items (`menuitemcheckbox`)
 * and inline switch controls (`role="switch"`).
 */
export const SwitchIndicator: FC<{ checked: boolean; className?: string }> = ({
  checked,
  className
}) => (
  <span
    aria-hidden="true"
    data-state={checked ? 'checked' : 'unchecked'}
    className={cn(
      'inline-flex h-[1.15rem] w-8 shrink-0 items-center rounded-sm border border-input bg-control-off transition-colors data-[state=checked]:bg-primary',
      className
    )}
  >
    <span
      className={cn(
        'block size-4 rounded-[1px] bg-background transition-transform dark:bg-foreground',
        checked
          ? 'translate-x-[calc(100%-2px)] dark:bg-primary-foreground'
          : 'translate-x-0'
      )}
    />
  </span>
)

/**
 * Inline "Also post to Bluesky" switch used in compact composers without a
 * Post options menu (`StatusReplyBox`), reusing `SwitchIndicator`.
 */
export const BlueskyCrosspostSwitch: FC<{
  checked: boolean
  disabled?: boolean
  disabledReason?: string
  onToggle: () => void
}> = ({ checked, disabled, disabledReason, onToggle }) => {
  const labelId = useId()
  const descriptionId = useId()
  const effectiveChecked = checked && !disabledReason
  const isDisabled = Boolean(disabled || disabledReason)

  return (
    <div className="inline-flex items-center gap-1.5">
      <button
        type="button"
        role="switch"
        aria-checked={effectiveChecked}
        aria-labelledby={labelId}
        aria-describedby={disabledReason ? descriptionId : undefined}
        disabled={isDisabled}
        title={disabledReason}
        onClick={onToggle}
        className="inline-flex items-center gap-1.5 rounded-sm px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:border-ring focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_var(--ring)] disabled:cursor-not-allowed"
      >
        <Share2
          aria-hidden="true"
          className={cn('size-3.5 shrink-0', isDisabled && 'opacity-50')}
        />
        <span id={labelId} className={cn(isDisabled && 'opacity-50')}>
          {BLUESKY_CROSSPOST_LABEL}
        </span>
        <SwitchIndicator
          checked={effectiveChecked}
          className={cn(isDisabled && 'opacity-50')}
        />
      </button>
      {disabledReason ? (
        <span id={descriptionId} className="text-xs text-muted-foreground">
          {disabledReason}
        </span>
      ) : null}
    </div>
  )
}

/**
 * Tinted chip beside Post while a public post will also go to Bluesky; pressing
 * it turns cross-posting off for this post. On a screen narrower than 25.5rem
 * (408px, a 376px footer) it is the cloud alone: three tool buttons, the
 * labelled chip, a five-digit count and Post need about 375px, and the footer
 * must not grow a second row on a phone. A screen width, not a container
 * query: the footer row also holds the emoji picker's `fixed` backdrop, and a
 * query container traps fixed descendants in browsers that still give it
 * layout containment.
 */
export const BlueskyCrosspostChip: FC<{
  onTurnOff: () => void
  disabled?: boolean
}> = ({ onTurnOff, disabled }) => (
  <button
    type="button"
    // An action, not a toggle: pressing it removes it, so it has no state to
    // announce, and its name says what the press does.
    aria-label={`${BLUESKY_CROSSPOST_CHIP_LABEL}. Turn off for this post`}
    title={`${BLUESKY_CROSSPOST_CHIP_LABEL}. Press to turn off for this post.`}
    disabled={disabled}
    onClick={onTurnOff}
    className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 px-2 text-xs font-medium text-primary-text transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:border-ring focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_var(--ring)] forced-colors:focus-visible:[outline-style:solid] forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-[CanvasText] disabled:cursor-not-allowed disabled:opacity-50 max-[25.5rem]:w-8 max-[25.5rem]:justify-center max-[25.5rem]:px-0"
  >
    <Cloud aria-hidden="true" className="size-3.5 shrink-0" />
    <span className="max-[25.5rem]:sr-only">
      {BLUESKY_CROSSPOST_CHIP_LABEL}
    </span>
  </button>
)

/** Non-blocking warning shown beside the counter when the Bluesky copy is cut. */
export const BlueskyCrosspostCutNotice: FC<{ show: boolean }> = ({ show }) =>
  show ? (
    <span role="status" className="text-xs text-warning-text">
      {BLUESKY_CROSSPOST_CUT_MESSAGE}
    </span>
  ) : null
