import { FC } from 'react'

import { NOTIFICATION_TYPE_CONFIG } from '@/app/(timeline)/notifications/notificationConfig'
import { Badge } from '@/lib/components/ui/badge'
import type { NotificationType } from '@/lib/types/database/operations'
import { cn } from '@/lib/utils'

interface Props {
  type: NotificationType
  /** Sizing and placement, as on the corner of the row's avatar. */
  className?: string
}

// The per-type glyph badge that leads every notification row. Decorative — the
// row text already names the notification — so it is hidden from assistive tech.
export const NotificationTypeBadge: FC<Props> = ({ type, className }) => {
  const cfg = NOTIFICATION_TYPE_CONFIG[type] as
    (typeof NOTIFICATION_TYPE_CONFIG)[NotificationType] | undefined
  // Defensive: render nothing for an unrecognized type rather than throwing,
  // even though callers only mount this for configured types.
  if (!cfg) return null
  const Icon = cfg.icon

  return (
    <Badge
      aria-hidden="true"
      tone={cfg.badgeTone}
      className={cn('size-7 shrink-0 justify-center p-0', className)}
    >
      <Icon size={15} {...(cfg.iconFilled ? { fill: 'currentColor' } : {})} />
    </Badge>
  )
}
