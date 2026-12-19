import { isActorActiveAdmin } from '@/lib/services/guards/accountState'
import { NotificationType } from '@/lib/types/database/operations'
import { Actor } from '@/lib/types/domain/actor'

/**
 * The `excludeTypes` a notification read for `viewer` must use. An
 * `admin_report` row names a report and its details, so a viewer who is not an
 * active admin now (demoted, disabled, unconfirmed or moderation-blocked since
 * the row was written) never sees one: the type is left out of the query
 * itself, so pages, cursors and unread counts stay right.
 */
export const notificationExcludeTypesFor = (
  viewer: Actor,
  excludeTypes?: NotificationType[]
): NotificationType[] | undefined =>
  isActorActiveAdmin(viewer)
    ? excludeTypes
    : [...(excludeTypes ?? []), NotificationType.enum.admin_report]
