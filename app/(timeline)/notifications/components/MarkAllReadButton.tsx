'use client'

import { Check } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { FC, useState } from 'react'

import { useReportNotificationFailure } from '@/app/(timeline)/notifications/NotificationFailures'
import { useUnreadMarks } from '@/app/(timeline)/notifications/UnreadMarks'
import { markNotificationsRead } from '@/lib/client'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'

interface Props {
  // The ids of each loaded row (a grouped row holds several). The rows still
  // marked unread are the count beside the button, and what it clears.
  rowIds: string[][]
  // The loaded ids the server still has unread, which the button marks read in
  // one request. Empty once every row has been seen, while the rows keep their
  // marks: the button then only clears those.
  unreadIds: string[]
}

export const MarkAllReadButton: FC<Props> = ({ rowIds, unreadIds }) => {
  const router = useRouter()
  const { isMarked, setMarked } = useUnreadMarks()
  const [isLoading, setIsLoading] = useState(false)
  // A failure is said in the page's one Alert, above the list.
  const report = useReportNotificationFailure()
  const markedCount = rowIds.filter(isMarked).length

  const handleClick = async () => {
    report('mark-all-read', null)
    setMarked(rowIds.flat(), false)
    if (unreadIds.length === 0) return
    setIsLoading(true)
    const ok = await (async () => {
      try {
        return await markNotificationsRead({ notificationIds: unreadIds })
      } catch {
        return false
      }
    })()
    setIsLoading(false)
    if (ok) {
      router.refresh()
      return
    }
    // Still unread on the server, so they look it again.
    setMarked(unreadIds, true)
    report('mark-all-read', {
      message: "Couldn't mark all notifications read.",
      onRetry: () => void handleClick()
    })
  }

  return (
    <div className="flex items-center gap-2">
      {markedCount > 0 && (
        <Badge tone="primary">
          {markedCount > 99 ? '99+' : markedCount}
          <span className="sr-only"> unread</span>
        </Badge>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="text-muted-foreground"
        onClick={handleClick}
        disabled={isLoading || (unreadIds.length === 0 && markedCount === 0)}
      >
        <Check className="size-4" />
        Mark all read
      </Button>
    </div>
  )
}
