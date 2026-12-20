'use client'

import Link from 'next/link'
import { FC, useEffect } from 'react'

import {
  loadLinkedBlueskyAccount,
  useLinkedBlueskyAccount
} from '@/lib/components/bluesky/blueskyAccountStore'
import type { BlueskyLinkedAccount } from '@/lib/utils/blueskyAccount'
import { isBlueskyId } from '@/lib/utils/blueskyId'

export type BlueskyModerationReach = 'sent' | 'sign-in' | 'none'

/**
 * Whether a block, mute or report of a Bluesky account reaches Bluesky from
 * the viewer's linked account ('sent'), would once the link signs in again
 * ('sign-in'), or stays here ('none': not a Bluesky account, no link, or not
 * loaded yet). Loads the viewer's link the first time it is asked.
 */
export const useBlueskyModerationReach = (
  targetActorId: string,
  viewerActorId: string | undefined,
  active = true
): {
  reach: BlueskyModerationReach
  account: BlueskyLinkedAccount | null
} => {
  const bluesky = isBlueskyId(targetActorId)
  const account = useLinkedBlueskyAccount(
    bluesky && active ? viewerActorId : undefined
  )
  useEffect(() => {
    if (bluesky && active && viewerActorId) {
      void loadLinkedBlueskyAccount(viewerActorId)
    }
  }, [bluesky, active, viewerActorId])
  if (!bluesky || !account) return { reach: 'none', account: null }
  return {
    reach:
      account.sessionActive && account.moderationAllowed ? 'sent' : 'sign-in',
    account
  }
}

const SIGN_IN_LINK = (
  <Link
    href="/settings/networks"
    prefetch={false}
    className="text-primary-text hover:underline"
  >
    Sign in to Bluesky again
  </Link>
)

interface Props {
  action: 'block' | 'mute'
  reach: BlueskyModerationReach
  /** The Bluesky account's handle, with or without its @. */
  targetHandle?: string
}

/**
 * The line a Block or Mute dialog adds for a Bluesky account: what also
 * happens on Bluesky, or how to make it happen there.
 */
export const BlueskyModerationNote: FC<Props> = ({
  action,
  reach,
  targetHandle
}) => {
  if (reach === 'none') return null
  const who = targetHandle ? `@${targetHandle.replace(/^@/, '')}` : 'them'
  if (reach === 'sign-in') {
    return (
      <p className="text-sm text-muted-foreground">
        {SIGN_IN_LINK} to {action} {who} there too; until then this {action}{' '}
        stays here only.
      </p>
    )
  }
  return (
    <p className="text-sm text-muted-foreground">
      {action === 'block'
        ? `This also blocks ${who} on Bluesky from your linked account. Blocks are public on Bluesky.`
        : `This also mutes ${who} on Bluesky from your linked account. Mutes are private on Bluesky.`}
    </p>
  )
}

export const BlueskySignInAgainLink = () => SIGN_IN_LINK
