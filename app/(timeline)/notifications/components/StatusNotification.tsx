'use client'

import { FC } from 'react'

import type { NotificationWithStatus } from '@/app/(timeline)/notifications/types'
import { ContentWarning } from '@/lib/components/posts/content-warning'
import { usePostModeration } from '@/lib/components/preferences/usePostModeration'
import { cn } from '@/lib/utils'
import { cleanClassName } from '@/lib/utils/text/cleanClassName'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'
import { getSafeSanitizedHtml } from '@/lib/utils/text/getSafeSanitizedHtml'

interface Props {
  host: string
  notification: NotificationWithStatus
  // mention/reply quote the subject post in full-contrast text; like/reblog mute
  // it so the quoted post reads as context rather than a new post.
  emphasizePreview: boolean
}

// The body of a post-linking (status) notification: the subject post's
// preview. The avatar, the "<Name> liked your post" line and the whole-row
// link to the post live in NotificationItem.
export const StatusNotification: FC<Props> = ({
  host,
  notification,
  emphasizePreview
}) => {
  const { status } = notification
  const actualStatus = getActualStatus(status)
  const { warning } = usePostModeration(actualStatus)
  const snippet = (
    <div
      className={cn(
        'mt-1 line-clamp-2 text-sm leading-relaxed [&_br]:hidden [&_p]:inline',
        emphasizePreview ? 'text-foreground' : 'text-muted-foreground'
      )}
    >
      {cleanClassName(
        getSafeSanitizedHtml(actualStatus.sanitizedHtml, actualStatus.text),
        {
          host,
          tags: actualStatus.tags
        }
      )}
    </div>
  )

  return (
    <>
      {warning ? (
        <ContentWarning summary={warning.label} labeledBy={warning.labeledBy}>
          {snippet}
        </ContentWarning>
      ) : (
        snippet
      )}
    </>
  )
}
