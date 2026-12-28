/** Every stored notification a row stands for: a grouped row holds several. */
export const getNotificationIds = (notification: {
  id: string
  groupedIds?: string[]
}): string[] =>
  notification.groupedIds?.length ? notification.groupedIds : [notification.id]
