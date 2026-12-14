'use client'

import { Check } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { FC, useState } from 'react'

import { useReportNotificationFailure } from '@/app/(timeline)/notifications/NotificationFailures'
import { markNotificationsRead } from '@/lib/client'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'

interface Props {
  // Unread notification ids in the loaded feed (expanded to grouped ids), which
  // the button marks read in one request.
  unreadIds: string[]
  // Number of unread notifications in the loaded feed, shown as a badge. Kept in
  // step with unreadIds so the count, the label, and what the button clears all
  // describe the same set (the global unread total lives on the sidebar bell).
  unreadCount: number
}

export const MarkAllReadButton: FC<Props> = ({ unreadIds, unreadCount }) => {
  const router = useRouter()
  const [isLoading, setIsLoading] = useState(false)
  // A failure is said in the page's one Alert, above the list.
  const report = useReportNotificationFailure()

  const handleClick = async () => {
    if (unreadIds.length === 0) return
    setIsLoading(true)
    report('mark-all-read', null)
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
    report('mark-all-read', {
      message: "Couldn't mark all notifications read.",
      onRetry: () => void handleClick()
    })
  }

  return (
    <div className="flex items-center gap-2">
      {unreadCount > 0 && (
        <Badge tone="primary">
          {unreadCount > 99 ? '99+' : unreadCount}
          <span className="sr-only"> unread</span>
        </Badge>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="text-muted-foreground"
        onClick={handleClick}
        disabled={isLoading || unreadIds.length === 0}
      >
        <Check className="size-4" />
        Mark all read
      </Button>
    </div>
  )
}
