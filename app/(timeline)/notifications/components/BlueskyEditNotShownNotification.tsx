'use client'

import { FC } from 'react'

import type { BlueskyEditNotShown } from '@/app/(timeline)/notifications/blueskyEditNotShown'
import {
  type NotificationWithAccount,
  hasStatusActor
} from '@/app/(timeline)/notifications/types'
import { cleanClassName } from '@/lib/utils/text/cleanClassName'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'
import { getSafeSanitizedHtml } from '@/lib/utils/text/getSafeSanitizedHtml'

interface Props {
  host: string
  notification: NotificationWithAccount
  edit?: BlueskyEditNotShown
}

// The body of a `bluesky_edit_not_shown` row: why Bluesky kept the earlier
// version of the post's copy, the post as it reads here now, and a link to the
// copy that did not follow it. The row itself opens the post.
export const BlueskyEditNotShownNotification: FC<Props> = ({
  host,
  notification,
  edit
}) => {
  const actualStatus = hasStatusActor(notification)
    ? getActualStatus(notification.status)
    : null
  return (
    <div className="mt-2 space-y-2">
      {edit?.reason && (
        <p className="text-sm text-muted-foreground">{edit.reason}</p>
      )}
      {actualStatus ? (
        <blockquote className="line-clamp-6 break-words rounded-lg border bg-muted/40 p-2.5 text-sm leading-snug text-foreground [&_p]:m-0">
          {cleanClassName(
            getSafeSanitizedHtml(actualStatus.sanitizedHtml, actualStatus.text),
            {
              host,
              tags: actualStatus.tags
            }
          )}
        </blockquote>
      ) : (
        <p className="text-sm text-muted-foreground">
          The text of this post is no longer available.
        </p>
      )}
      {edit && (
        <a
          href={edit.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block text-sm font-medium text-primary-text hover:underline"
        >
          View on Bluesky
        </a>
      )}
    </div>
  )
}
