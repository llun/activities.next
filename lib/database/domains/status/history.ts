import type { Selectable } from 'kysely'

import type {
  GetStatusEditHistoriesForStatusesParams,
  GetStatusEditHistoryParams,
  StatusEditRevision
} from '@/lib/database/domains/status/types'
import type { Db } from '@/lib/database/kysely'
import type { StatusHistory } from '@/lib/database/kysely/db'
import { selectInChunks } from '@/lib/database/kysely/inList'
import { getCompatibleJSON } from '@/lib/database/utils/getCompatibleJSON'
import { getCompatibleTime } from '@/lib/database/utils/getCompatibleTime'
import { Attachment } from '@/lib/types/domain/attachment'
import { isRouteMapAttachment } from '@/lib/utils/routeMapAttachmentName'

const parseStatusEditRevision = (
  row: Selectable<StatusHistory>
): StatusEditRevision => {
  // `data` is jsonb on PostgreSQL and json on SQLite, so it arrives parsed
  // on both; getCompatibleJSON maps a NULL to an empty object.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const content = getCompatibleJSON<any>(row.data)
  const hasField = (field: string) =>
    content != null && Object.prototype.hasOwnProperty.call(content, field)
  // Rows written before per-revision snapshots only carry text/summary.
  // Keep availability separate from nullable values: explicit `null` is a
  // known empty value for summary or poll options, while a missing key is
  // unknown and must not be reported as a change or no change.
  const attachments = Attachment.array().safeParse(content?.attachments)
  const pollOptions = Array.isArray(content?.pollOptions)
    ? content.pollOptions.filter(
        (option: unknown): option is string => typeof option === 'string'
      )
    : null
  const pollOptionsAvailable =
    content?.pollOptions === null ||
    (Array.isArray(content?.pollOptions) &&
      content.pollOptions.every(
        (option: unknown) => typeof option === 'string'
      ))
  return {
    text: typeof content?.text === 'string' ? content.text : '',
    summary: typeof content?.summary === 'string' ? content.summary : null,
    sensitive:
      typeof content?.sensitive === 'boolean' ? content.sensitive : null,
    // A revision written before the writers left route maps out still has one,
    // and this history is as public as the post.
    attachments: attachments.success
      ? attachments.data.filter(
          (attachment) => !isRouteMapAttachment(attachment)
        )
      : null,
    pollOptions,
    // A NULL timestamp throws here (getCompatibleTime(null)).
    createdAt: getCompatibleTime(row.createdAt as number),
    available: {
      text: typeof content?.text === 'string',
      summary:
        hasField('summary') &&
        (content.summary === null || typeof content.summary === 'string'),
      sensitive: typeof content?.sensitive === 'boolean',
      attachments: attachments.success,
      pollOptions: pollOptionsAvailable
    },
    supersededAt: getCompatibleTime(row.updatedAt as number)
  }
}

// The superseded revisions of a status, oldest first. Status hydration reads
// them for each Note and Poll it builds. Deleting them (deleteStatusEditHistory)
// is in ./deletion.ts.
export const getStatusEditHistory = async (
  db: Db,
  { statusId }: GetStatusEditHistoryParams
): Promise<StatusEditRevision[]> => {
  // Each row holds the content of a prior version; `updatedAt` is when that
  // version was superseded. Order by the recorded transition time and then
  // row id so equal timestamps still produce a stable revision timeline.
  const rows = await db
    .selectFrom('status_history')
    .selectAll()
    .where('statusId', '=', statusId)
    .orderBy('updatedAt', 'asc')
    .orderBy('id', 'asc')
    .execute()
  return rows.map(parseStatusEditRevision)
}

export const getStatusEditHistoriesForStatuses = async (
  db: Db,
  { statusIds }: GetStatusEditHistoriesForStatusesParams
): Promise<Map<string, StatusEditRevision[]>> => {
  const uniqueStatusIds = [...new Set(statusIds)]
  const historiesByStatusId = new Map<string, StatusEditRevision[]>(
    uniqueStatusIds.map((statusId) => [statusId, []])
  )
  if (uniqueStatusIds.length === 0) return historiesByStatusId

  const rows = await selectInChunks(db, uniqueStatusIds, (chunk) =>
    db
      .selectFrom('status_history')
      .selectAll()
      .where('statusId', 'in', chunk)
      .orderBy('updatedAt', 'asc')
      .orderBy('id', 'asc')
      .execute()
  )
  for (const row of rows) {
    if (!row.statusId) continue
    historiesByStatusId.get(row.statusId)?.push(parseStatusEditRevision(row))
  }
  return historiesByStatusId
}
