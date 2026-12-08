import type { StatusWithActor } from '@/app/(timeline)/notifications/types'
import { getMention } from '@/lib/types/domain/actorHelpers'
import { getStatusDetailPathSync } from '@/lib/utils/getStatusDetailPathSync'

export const getNotificationStatusPath = (status: StatusWithActor) =>
  getStatusDetailPathSync(status) ??
  `/${getMention(status.actor, true)}/${encodeURIComponent(status.id)}`
