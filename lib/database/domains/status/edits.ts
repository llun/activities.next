import { toAttachmentMediaId } from '@/lib/database/domains/media/rows'
import { indexHashtagSearchDocuments } from '@/lib/database/domains/search/hashtags'
import { normalizeHashtagSearchName } from '@/lib/database/domains/search/rows'
import {
  type StatusSearchRow,
  indexStatusSearchDocument
} from '@/lib/database/domains/search/statuses'
import { selectHashtagTagsByStatusIds } from '@/lib/database/domains/status/hashtags'
import { isPubliclyAddressed } from '@/lib/database/domains/status/status'
import type {
  AppendStatusHistoryParams,
  StatusHydration,
  UpdateNoteParams,
  UpdateNoteVisibilityParams,
  UpdatePollParams,
  UpdateStatusQuoteApprovalPolicyParams
} from '@/lib/database/domains/status/types'
import { resolveParentStatusIdByReply } from '@/lib/database/domains/status/writes'
import { type Db, inTransaction } from '@/lib/database/kysely'
import {
  decreaseCounterValue,
  increaseCounterValue
} from '@/lib/database/kysely/counter'
import { forUpdate } from '@/lib/database/kysely/dialect'
import { CounterKey } from '@/lib/database/utils/counter'
import { getCompatibleJSON } from '@/lib/database/utils/getCompatibleJSON'
import { getCompatibleTime } from '@/lib/database/utils/getCompatibleTime'
import { MAX_FUTURE_SKEW_MS } from '@/lib/services/accountImport/mappers/timeSkew'
import { Attachment, isFitnessAttachment } from '@/lib/types/domain/attachment'
import { type Status, StatusType } from '@/lib/types/domain/status'
import { getAttachmentMediaPath } from '@/lib/utils/getAttachmentMediaPath'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'
import { isRouteMapAttachment } from '@/lib/utils/routeMapAttachmentName'
import { widensStatusAudience } from '@/lib/utils/widensStatusAudience'

// The status edits: a note's text and media, a note's audience, a poll's
// content, options and tallies, and a status's quote-approval policy. The edits
// that keep a revision write it to `status_history` in the same transaction as
// the change. updateNote and updateNoteVisibility read the status they edit
// through the injected hydration before their transactions, and each reads the
// raw row again inside its own transaction for what a concurrent write may
// change: updateNote always, since it rebuilds the content and takes the
// markers and the quote-approval policy from that row, and
// updateNoteVisibility — in setContentMarker, only when the status is marked
// and the audience changed — to clear the moved-time one as a compare-and-set
// on the content. updatePoll and updateStatusQuoteApprovalPolicy read its row
// here, and each edit returns it re-read through that hydration after.
// updateNote, updateNoteVisibility and updatePoll reindex search after their
// transactions; the policy and the marker setters change nothing it indexes.
//
// appendStatusHistory is the one edit that edits nothing: it only records what
// a status superseded. The archive import replays a status's old revisions
// through it, with the archived transition times instead of now, and
// recordAttachmentsEdit records a media change a job already made. It writes the
// rows updateNote/updatePoll would have written (the same previousData shape),
// and never federates, notifies or reindexes anything.

const isReplaceableMediaAttachment = (
  attachment: Attachment
): attachment is Attachment & { mediaId: string } =>
  !isFitnessAttachment(attachment) &&
  attachment.mediaId !== null &&
  attachment.mediaId !== undefined

// The media of `attachments` that show one of the status's recorded route map
// files (its live fitness files' `mapImagePath`): as their url, as the media's
// live file, or as a file their photo edits keep (a re-rendered map), the
// files getMediaFilePaths and the isRouteMap backfill match too. So a map an
// edit dropped and a later edit puts back is the map again. The media's files
// are read in one statement, so a photo-editor save or revert committing
// meanwhile cannot hide the path.
const selectRouteMapMediaIds = async (
  trx: Db,
  statusId: string,
  attachments: Attachment[]
): Promise<Set<number>> => {
  const found = new Set<number>()
  if (attachments.length === 0) return found
  const mapPaths = new Set(
    (
      await trx
        .selectFrom('fitness_files')
        .select('mapImagePath')
        .where('statusId', '=', statusId)
        .where('deletedAt', 'is', null)
        .where('mapImagePath', 'is not', null)
        .execute()
    ).map((row) => row.mapImagePath as string)
  )
  if (mapPaths.size === 0) return found
  const mediaIds = attachments.flatMap((attachment) => {
    const id = toAttachmentMediaId(attachment.mediaId)
    return id === null ? [] : [id]
  })
  const mediaFiles =
    mediaIds.length > 0
      ? await trx
          .selectFrom('medias')
          .leftJoin('media_edit_files', 'media_edit_files.mediaId', 'medias.id')
          .select([
            'medias.id as mediaId',
            'medias.original',
            'media_edit_files.path'
          ])
          .where('medias.id', 'in', mediaIds)
          .execute()
      : []
  for (const attachment of attachments) {
    const id = toAttachmentMediaId(attachment.mediaId)
    if (id === null) continue
    if (
      mapPaths.has(getAttachmentMediaPath(attachment.url)) ||
      mediaFiles.some(
        (file) =>
          Number(file.mediaId) === id &&
          ((file.original !== null && mapPaths.has(file.original)) ||
            (file.path !== null && mapPaths.has(file.path)))
      )
    ) {
      found.add(id)
    }
  }
  return found
}

export const updateNote = async (
  db: Db,
  hydration: StatusHydration,
  {
    statusId,
    text,
    summary,
    attachments,
    sensitive,
    language
  }: UpdateNoteParams
): Promise<Status | null> => {
  const status = await hydration.getStatus({ statusId })
  if (!status) return null

  if (status.type !== StatusType.enum.Note) return null

  const previousData = {
    text: status.text,
    summary: status.summary,
    // Snapshot the state each /statuses/:id/history revision needs; rows
    // without these keys (written before snapshotting) read back as null and
    // fall back to the status's current values in the serializer.
    sensitive: status.sensitive ?? false,
    // No route map: the history is as public as the post, and the owner may
    // hide that route later (recordAttachmentsEdit does the same).
    attachments: status.attachments.filter(
      (attachment) => !isRouteMapAttachment(attachment)
    ),
    pollOptions: null
  }
  const currentTime = new Date()
  const content: Record<string, unknown> = {
    url: status.url,
    text,
    summary,
    // Preserve the existing flags unless the caller explicitly overrides them.
    sensitive: sensitive === undefined ? status.sensitive : sensitive,
    language: language === undefined ? status.language : language
    // The markers and the quote policy are added under the row lock below.
  }
  const searchStatus: StatusSearchRow = {
    id: status.id,
    actorId: status.actorId,
    type: status.type,
    content: JSON.stringify(content),
    createdAt: status.createdAt
  }
  await inTransaction(db, async (trx) => {
    // The blob is rebuilt here, so the markers must be re-added or an edit
    // would strip them — and the fitness processing job itself edits the
    // caption right after creating the status. They come from this row, not
    // from the hydrated read above, which may predate a visibility change, a
    // delivery or a job that changed one. The read locks the row (a no-op on
    // SQLite), so on PostgreSQL it waits for a concurrent change to commit.
    const existingRow = await selectStatusRowForUpdate(trx, status.id)
    const existingContent = getCompatibleJSON<Record<string, unknown>>(
      existingRow?.content ?? {}
    )
    for (const marker of CONTENT_MARKERS) {
      if (existingContent?.[marker]) content[marker] = true
    }
    // An edit never changes who may quote the post.
    if (existingContent?.quoteApprovalPolicy) {
      content.quoteApprovalPolicy = existingContent.quoteApprovalPolicy
    }
    const statusContent = JSON.stringify(content)
    searchStatus.content = statusContent
    await trx
      .insertInto('status_history')
      .values({
        statusId: status.id,
        data: JSON.stringify(previousData),
        createdAt: new Date(status.createdAt),
        updatedAt: currentTime
      })
      .execute()
    await trx
      .updateTable('statuses')
      .set({
        url: status.url || null,
        urlHash: status.url ? getHashFromString(status.url) : null,
        content: statusContent,
        updatedAt: currentTime
      })
      .where('id', '=', status.id)
      .execute()

    if (attachments === undefined) return

    const incomingMediaIds = new Set(
      attachments.map((attachment) => attachment.id)
    )
    const existingReplaceableAttachments = status.attachments.filter(
      isReplaceableMediaAttachment
    )
    const replaceableAttachmentIds = status.attachments
      .filter(
        (attachment) =>
          isReplaceableMediaAttachment(attachment) &&
          !incomingMediaIds.has(attachment.mediaId)
      )
      .map((attachment) => attachment.id)
    if (replaceableAttachmentIds.length > 0) {
      await trx
        .deleteFrom('attachments')
        .where('statusId', '=', status.id)
        .where('actorId', '=', status.actorId)
        .where('id', 'in', replaceableAttachmentIds)
        .execute()
    }

    const existingMediaIds = new Set(
      existingReplaceableAttachments.map((attachment) => attachment.mediaId)
    )
    // Every new row is parsed before the first is written.
    const newAttachments = attachments
      .filter((attachment) => !existingMediaIds.has(attachment.id))
      .map((attachment, index) => {
        const attachmentCreatedAt = new Date(currentTime.getTime() + index)
        const data = Attachment.parse({
          id: crypto.randomUUID(),
          actorId: status.actorId,
          statusId: status.id,
          type: 'Document',
          mediaType: attachment.mediaType,
          url: attachment.url,
          width: attachment.width,
          height: attachment.height,
          name: attachment.name ?? '',
          mediaId: attachment.id,
          blurhash: attachment.blurhash,
          focus: attachment.focus,
          thumbnailUrl: attachment.thumbnailUrl,
          createdAt: attachmentCreatedAt.getTime(),
          updatedAt: attachmentCreatedAt.getTime()
        })
        return { data, attachmentCreatedAt }
      })

    const routeMapMediaIds = await selectRouteMapMediaIds(
      trx,
      status.id,
      newAttachments.map(({ data }) => data)
    )
    for (const { data, attachmentCreatedAt } of newAttachments) {
      // `focus` is one object on the parsed row and two columns in the
      // table, so the insert is written out column by column the way
      // `createAttachment` does it rather than spreading `data`.
      await trx
        .insertInto('attachments')
        .values({
          id: data.id,
          actorId: data.actorId,
          statusId: data.statusId,
          type: data.type,
          mediaType: data.mediaType,
          url: data.url,
          width: data.width,
          height: data.height,
          name: data.name,
          mediaId: toAttachmentMediaId(data.mediaId),
          blurhash: data.blurhash ?? null,
          focusX: data.focus?.x ?? null,
          focusY: data.focus?.y ?? null,
          thumbnailUrl: data.thumbnailUrl ?? null,
          isRouteMap: routeMapMediaIds.has(toAttachmentMediaId(data.mediaId)!),
          createdAt: attachmentCreatedAt,
          updatedAt: attachmentCreatedAt
        })
        .execute()
    }

    // Attachments kept across the edit refresh every field they copied
    // from the media row — alt text, BlurHash, focal point, thumbnail and
    // the file itself (url, size, type): the attachment row snapshots them
    // at attach time, so a media_attributes edit must re-copy them or the
    // status keeps serving the stale value. Focus is the one a client can
    // change on a posted status (Mastodon's focal-point editor); the file
    // changes when a photo edit is applied to the posts that use it. Only
    // rows that actually differ are rewritten, so an edit that leaves the
    // media untouched preserves the existing row (createdAt/updatedAt)
    // unchanged.
    const existingSnapshotByMediaId = new Map(
      existingReplaceableAttachments.map((attachment) => [
        attachment.mediaId,
        attachment
      ])
    )
    const isSameFocus = (
      left: { x: number; y: number } | null | undefined,
      right: { x: number; y: number } | null | undefined
    ) =>
      (left?.x ?? null) === (right?.x ?? null) &&
      (left?.y ?? null) === (right?.y ?? null)
    const keptAttachments = attachments.filter((attachment) => {
      if (!existingMediaIds.has(attachment.id)) return false
      const existing = existingSnapshotByMediaId.get(attachment.id)
      if (!existing) return false
      return (
        attachment.url !== existing.url ||
        attachment.mediaType !== existing.mediaType ||
        attachment.width !== (existing.width ?? null) ||
        attachment.height !== (existing.height ?? null) ||
        (attachment.name ?? '') !== (existing.name ?? '') ||
        (attachment.blurhash ?? null) !== (existing.blurhash ?? null) ||
        (attachment.thumbnailUrl ?? null) !== (existing.thumbnailUrl ?? null) ||
        !isSameFocus(attachment.focus, existing.focus)
      )
    })
    // `attachments.mediaId` is an `integer` column, so a malformed id here
    // would error rather than miss. It cannot be one: every `attachment.id` in
    // `keptAttachments` has already resolved through `getMediaByIdForAccount`,
    // which rejects anything that is not a real row id (see `toMediaRowId`).
    for (const attachment of keptAttachments) {
      await trx
        .updateTable('attachments')
        .set({
          url: attachment.url,
          mediaType: attachment.mediaType,
          width: attachment.width,
          height: attachment.height,
          name: attachment.name ?? '',
          blurhash: attachment.blurhash,
          focusX: attachment.focus?.x ?? null,
          focusY: attachment.focus?.y ?? null,
          thumbnailUrl: attachment.thumbnailUrl,
          updatedAt: currentTime
        })
        .where('statusId', '=', status.id)
        .where('mediaId', '=', toAttachmentMediaId(attachment.id))
        .execute()
    }
  })
  await indexStatusSearchDocument(db, { status: searchStatus })
  return hydration.getStatus({ statusId })
}

export const updateNoteVisibility = async (
  db: Db,
  hydration: StatusHydration,
  { statusId, to, cc }: UpdateNoteVisibilityParams
): Promise<Status | null> => {
  const status = await hydration.getStatus({ statusId })
  if (!status) return null
  if (status.type !== StatusType.enum.Note) return null

  // An explicit visibility choice turns a moved-time status into an ordinary
  // post: the owner has picked its audience, so the `createdWhileMoved`
  // marker that keeps the status isolated from fitness imports must go (a
  // text edit keeps it; see updateNote). Only an audience change counts,
  // though: a hidden status reads back as `direct`, so a client reusing its
  // draft settings on a text edit resends `to: [], cc: []` — the status's
  // current audience — and that must keep the marker like any other text
  // edit.
  const sameAudience =
    sameRecipients(status.to, to) && sameRecipients(status.cc, cc)

  let affectedHashtags: string[] = []
  const currentTime = new Date()
  const searchStatus: StatusSearchRow = {
    id: status.id,
    actorId: status.actorId,
    type: status.type,
    content: JSON.stringify({
      url: status.url,
      text: status.text,
      summary: status.summary
    }),
    createdAt: status.createdAt
  }
  // Prior revisions were written for the old audience; see
  // widensStatusAudience for why a widening change drops them.
  const widensAudience = widensStatusAudience(status, { to, cc })
  await inTransaction(db, async (trx) => {
    if (status.createdWhileMoved && !sameAudience) {
      const cleared = await setContentMarker(
        trx,
        status.id,
        'createdWhileMoved',
        false
      )
      if (!cleared) {
        logger.warn(
          { statusId: status.id },
          'updateNoteVisibility kept the createdWhileMoved marker: the status content changed concurrently'
        )
      }
    }
    if (widensAudience) {
      await trx
        .deleteFrom('status_history')
        .where('statusId', '=', status.id)
        .execute()
    }
    await trx
      .deleteFrom('recipients')
      .where('statusId', '=', status.id)
      .execute()
    await trx
      .deleteFrom('timelines')
      .where('statusId', '=', status.id)
      .execute()
    for (const [type, actorIds] of [
      ['to', to],
      ['cc', cc]
    ] as const) {
      for (const actorId of actorIds) {
        await trx
          .insertInto('recipients')
          .values({
            id: crypto.randomUUID(),
            statusId: status.id,
            actorId,
            type,
            createdAt: currentTime,
            updatedAt: currentTime
          })
          .execute()
      }
    }
    const hashtagTags = await selectHashtagTagsByStatusIds(trx, [status.id])
    affectedHashtags = hashtagTags.map((tag) => tag.name)

    // The reply and hashtag counters count only publicly addressed statuses,
    // so a visibility change that crosses that line moves them too —
    // otherwise a later delete would decrement a count this status never
    // contributed to, or leave behind one it no longer should.
    const wasPublic = isPubliclyAddressed(status)
    if (wasPublic !== isPubliclyAddressed({ to, cc })) {
      const adjust = wasPublic ? decreaseCounterValue : increaseCounterValue
      const parentStatusId = await resolveParentStatusIdByReply(
        trx,
        status.reply
      )
      if (parentStatusId) {
        await adjust(trx, CounterKey.totalReply(parentStatusId), 1, currentTime)
      }
      // Per tag row, exactly as the create and delete paths count them.
      for (const tag of hashtagTags) {
        const tagName = normalizeHashtagSearchName(tag.name)
        await adjust(trx, CounterKey.totalHashtag(tagName), 1, currentTime)
      }
    }
  })
  if (affectedHashtags.length > 0) {
    await indexHashtagSearchDocuments(db, { hashtags: affectedHashtags })
  }
  await indexStatusSearchDocument(db, { status: searchStatus })
  return hydration.getStatus({ statusId })
}

// The `statuses` row of `statusId`, or undefined, locked for the surrounding
// transaction on PostgreSQL (a no-op on SQLite): a concurrent writer's commit
// is waited for and its committed content is read.
const selectStatusRowForUpdate = (db: Db, statusId: string) =>
  forUpdate(
    db,
    db.selectFrom('statuses').selectAll().where('id', '=', statusId).limit(1)
  ).executeTakeFirst()

// Whether two recipient lists address the same actors, as sets: duplicates
// (a private note's cc keeps the mention hrefs as written) are one member.
const sameRecipients = (left: string[], right: string[]) => {
  const leftSet = new Set(left)
  const rightSet = new Set(right)
  return (
    leftSet.size === rightSet.size &&
    [...leftSet].every((actorId) => rightSet.has(actorId))
  )
}

// Flags in the content blob that a rebuild of it must keep.
const CONTENT_MARKERS = [
  'createdWhileMoved',
  'createdUnsent',
  'routeMapUpdateOwed'
] as const

// Sets or drops one marker in the content blob, keeping every other field, as
// a compare-and-set: the write lands only while the content is still the one
// that was read inside this transaction, so a concurrent edit that rebuilt the
// blob (updateNote) is never overwritten with a stale copy. The row lock
// (PostgreSQL) and the serialized transactions (SQLite) mean no other writer
// can commit between that read and this write, so the compare-and-set always
// matches on the first attempt; the conditional update and the one retry are
// kept only as a second guard. A miss keeps the content. For
// `createdWhileMoved` that has no effect: by then the status has recipients,
// so it is not isolated, and the next audience change — including a change to
// direct — clears it.
const setContentMarker = async (
  trx: Db,
  statusId: string,
  marker: (typeof CONTENT_MARKERS)[number],
  value: boolean
) => {
  for (let attempt = 0; attempt < 2; attempt++) {
    const existingRow = await selectStatusRowForUpdate(trx, statusId)
    if (!existingRow) return true
    const existingContent = getCompatibleJSON<Record<string, unknown>>(
      existingRow.content ?? {}
    )
    if (existingContent === null || marker in existingContent === value) {
      return true
    }
    const content = { ...existingContent }
    if (value) content[marker] = true
    else delete content[marker]
    const result = await trx
      .updateTable('statuses')
      .set({ content: JSON.stringify(content) })
      .where('id', '=', statusId)
      .where('content', '=', existingRow.content)
      .executeTakeFirst()
    if (Number(result?.numUpdatedRows ?? 0n) > 0) return true
  }
  return false
}

export const clearStatusCreatedUnsent = (
  db: Db,
  { statusId }: { statusId: string }
): Promise<void> =>
  inTransaction(db, async (trx) => {
    await setContentMarker(trx, statusId, 'createdUnsent', false)
  })

export const setStatusRouteMapUpdateOwed = (
  db: Db,
  {
    statusId,
    owed,
    onlyWhileUnsent
  }: { statusId: string; owed: boolean; onlyWhileUnsent?: boolean }
): Promise<void> =>
  inTransaction(db, async (trx) => {
    if (onlyWhileUnsent) {
      const row = await selectStatusRowForUpdate(trx, statusId)
      const content = getCompatibleJSON<Record<string, unknown>>(
        row?.content ?? {}
      )
      if (!content?.createdUnsent) return
    }
    await setContentMarker(trx, statusId, 'routeMapUpdateOwed', owed)
  })

export const updatePoll = async (
  db: Db,
  hydration: StatusHydration,
  {
    statusId,
    text,
    summary,
    choices,
    sensitive,
    language,
    endAt,
    pollType,
    hideTotals,
    remoteUpdatedAt,
    expectedRemoteUpdatedAt,
    resetVotes = false
  }: UpdatePollParams
): Promise<Status | null> => {
  const currentTime = new Date()
  // The row is read, locked (PostgreSQL) and written in one transaction, so
  // the content is rebuilt from what is committed, not a copy another writer
  // has since replaced.
  const searchStatus = await inTransaction(db, async (trx) => {
    const existingStatus = await selectStatusRowForUpdate(trx, statusId)
    if (!existingStatus) return null
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = getCompatibleJSON<any>(existingStatus.content)
    // A caller that decided from an earlier read of the origin's `updated`
    // passes it; when another write has changed it since, nothing is written:
    // even the tallies may predate an option change that reset them.
    if (
      expectedRemoteUpdatedAt !== undefined &&
      (data.remoteUpdatedAt ?? null) !== expectedRemoteUpdatedAt
    ) {
      return 'superseded' as const
    }
    const nextText = text ?? data.text
    // undefined = keep the existing summary; a provided value (including an
    // empty/whitespace string) normalizes to null when blank, matching
    // createPoll's `summary?.trim() || null` so a cleared CW never persists as
    // '' (which would flip contentChanged and record a spurious edit revision).
    const nextSummary =
      summary === undefined ? data.summary : summary?.trim() || null
    const content = {
      url: data.url,
      text: nextText,
      summary: nextSummary,
      sensitive:
        sensitive === undefined ? (data.sensitive ?? false) : sensitive,
      language: language === undefined ? (data.language ?? null) : language,
      endAt: endAt ?? data.endAt,
      pollType: pollType ?? data.pollType,
      hideTotals:
        hideTotals === undefined ? (data.hideTotals ?? false) : hideTotals,
      remoteUpdatedAt: remoteUpdatedAt ?? data.remoteUpdatedAt,
      // The blob is rebuilt here: neither an edit nor a new tally changes who
      // may quote the poll.
      ...(data.quoteApprovalPolicy
        ? { quoteApprovalPolicy: data.quoteApprovalPolicy }
        : {})
    }
    const statusContent = JSON.stringify(content)
    const searchStatus: StatusSearchRow = {
      id: existingStatus.id,
      actorId: existingStatus.actorId as string,
      type: existingStatus.type as string,
      content: statusContent,
      // A NULL createdAt is indexed as epoch 0.
      createdAt: existingStatus.createdAt ?? 0
    }

    // Any user-visible change records an edit revision; a tally-only refresh
    // (federated vote sync) must not.
    const contentChanged =
      nextText !== data.text ||
      // Treat an empty-string summary the same as null: a poll created with the
      // createPoll default ('') edited with a blank spoiler normalizes to null,
      // which is not a user-visible change and must not record a revision.
      (nextSummary || null) !== (data.summary || null) ||
      content.sensitive !== (data.sensitive ?? false) ||
      content.language !== (data.language ?? null) ||
      content.endAt !== data.endAt ||
      content.pollType !== data.pollType ||
      content.hideTotals !== (data.hideTotals ?? false) ||
      resetVotes
    // The origin's last applied `updated` is bookkeeping, not an edit: it is
    // written to the content without a revision or an updatedAt bump.
    const remoteUpdatedAtChanged =
      content.remoteUpdatedAt !== data.remoteUpdatedAt

    const previousChoices = await trx
      .selectFrom('poll_choices')
      .select(['choiceId', 'title'])
      .where('statusId', '=', statusId)
      .orderBy('choiceId', 'asc')
      .execute()
    if (contentChanged) {
      const previousData = {
        text: data.text,
        summary: data.summary,
        sensitive: data.sensitive ?? false,
        attachments: [],
        pollOptions: previousChoices.map((choice) => choice.title)
      }
      await trx
        .insertInto('status_history')
        .values({
          statusId,
          data: JSON.stringify(previousData),
          createdAt: new Date(existingStatus.createdAt ?? 0),
          updatedAt: currentTime
        })
        .execute()
    }
    if (contentChanged || remoteUpdatedAtChanged) {
      await trx
        .updateTable('statuses')
        .set({
          url: data.url || null,
          urlHash: data.url ? getHashFromString(data.url) : null,
          content: statusContent,
          ...(contentChanged ? { updatedAt: currentTime } : {})
        })
        .where('id', '=', statusId)
        .execute()
    }
    if (resetVotes) {
      // Mastodon resets a poll whose options changed: all recorded votes are
      // removed and the replacement options start from the tallies given (a
      // local edit passes 0; an inbound Update passes the origin's counts).
      // Sequential inserts keep choiceId order deterministic for hydration.
      await trx
        .deleteFrom('poll_answers')
        .where('statusId', '=', statusId)
        .execute()
      await trx
        .deleteFrom('poll_voters')
        .where('statusId', '=', statusId)
        .execute()
      await trx
        .deleteFrom('poll_choices')
        .where('statusId', '=', statusId)
        .execute()
      for (const choice of choices) {
        await trx
          .insertInto('poll_choices')
          .values({
            statusId,
            title: choice.title,
            totalVotes: choice.totalVotes,
            createdAt: currentTime,
            updatedAt: currentTime
          })
          .execute()
      }
      return searchStatus
    }
    // Tallies are keyed by position (the stored rows in choiceId order), so
    // duplicate titles each keep their own count; the title must still match,
    // so an option list that is not the stored one in order writes nothing.
    for (const [index, choice] of choices.entries()) {
      const stored = previousChoices[index]
      if (!stored) continue
      await trx
        .updateTable('poll_choices')
        .set({ totalVotes: choice.totalVotes, updatedAt: currentTime })
        .where('choiceId', '=', stored.choiceId)
        .where('title', '=', choice.title)
        .execute()
    }
    return searchStatus
  })
  if (!searchStatus) return null
  if (searchStatus !== 'superseded') {
    await indexStatusSearchDocument(db, { status: searchStatus })
  }
  return hydration.getStatus({ statusId })
}

// Appends a status's superseded revisions to status_history with their own
// transition times, then bumps statuses.updatedAt to the newest one so the
// Mastodon API reports it as edited_at. One transaction, no content rewrite, no
// search reindex: the caller wrote the status with its final content, and this
// only records what it superseded. See AppendStatusHistoryParams for `editKey`.
export const appendStatusHistory = async (
  db: Db,
  { statusId, revisions, editKey }: AppendStatusHistoryParams
): Promise<void> => {
  if (revisions.length === 0) return
  // Defensive: the archive mapper is the real filter (it drops an edit whose
  // supersede time is non-finite, past now plus the skew, or before the
  // status's published time), but this is the last stop before the value
  // reaches statuses.updatedAt — the API's edited_at — so an out-of-range
  // supersede time must never be written, from any caller.
  const nowMs = Date.now()
  for (const revision of revisions) {
    if (
      !Number.isFinite(revision.supersededAt) ||
      revision.supersededAt > nowMs + MAX_FUTURE_SKEW_MS
    ) {
      throw new Error('appendStatusHistory: supersededAt is out of range')
    }
  }
  const ordered = [...revisions].sort(
    (left, right) => left.supersededAt - right.supersededAt
  )
  let newestSupersededAt = ordered[ordered.length - 1].supersededAt
  await inTransaction(db, async (trx) => {
    let notBefore = -Infinity
    if (editKey !== undefined) {
      // Locks the row, so two runs of one job cannot both miss the other's
      // revision, and a concurrent edit's updatedAt is the one compared.
      const row = await selectStatusRowForUpdate(trx, statusId)
      if (!row) return
      const recorded = await trx
        .selectFrom('status_history')
        .select('data')
        .where('statusId', '=', statusId)
        .execute()
      if (
        recorded.some(
          ({ data }) =>
            getCompatibleJSON<{ editKey?: string } | null>(data as string)
              ?.editKey === editKey
        )
      ) {
        return
      }
      notBefore = getCompatibleTime(row.updatedAt as number) + 1
      newestSupersededAt = Math.max(newestSupersededAt, notBefore)
    }
    for (const revision of ordered) {
      // The archived supersede time is the row's own timestamp on both
      // columns: updatedAt is what the history reader reports as the
      // revision's supersededAt (the edit timeline and the export derive
      // every later version's creation time from it), and createdAt keeps
      // the row self-describing when no other time is known for it.
      const supersededAt = new Date(Math.max(revision.supersededAt, notBefore))
      await trx
        .insertInto('status_history')
        .values({
          statusId,
          // The exact previousData shape updateNote writes: the five keys,
          // attachments as the hydrated Attachment rows they were. The history
          // reader ignores `editKey`.
          data: JSON.stringify({
            text: revision.text,
            summary: revision.summary,
            sensitive: revision.sensitive,
            attachments: revision.attachments,
            pollOptions: revision.pollOptions,
            ...(editKey === undefined ? {} : { editKey })
          }),
          createdAt: supersededAt,
          updatedAt: supersededAt
        })
        .execute()
    }
    await trx
      .updateTable('statuses')
      .set({ updatedAt: new Date(newestSupersededAt) })
      .where('id', '=', statusId)
      .execute()
  })
}

export const updateStatusQuoteApprovalPolicy = async (
  db: Db,
  hydration: StatusHydration,
  { statusId, quoteApprovalPolicy }: UpdateStatusQuoteApprovalPolicyParams
): Promise<Status | null> => {
  // Read under the row lock, so a marker another writer clears meanwhile is not
  // written back.
  const found = await inTransaction(db, async (trx) => {
    const existingStatus = await selectStatusRowForUpdate(trx, statusId)
    if (!existingStatus) return false

    // Rewrite only the quote-approval policy inside the content blob, preserving
    // every other key. Deliberately NOT a status edit: no status_history row and
    // no updatedAt bump, so `edited_at` never flips (Mastodon treats an
    // interaction-policy change as a non-edit).
    const data = getCompatibleJSON<Record<string, unknown> | null>(
      existingStatus.content
    )
    const content = { ...data, quoteApprovalPolicy }
    await trx
      .updateTable('statuses')
      .set({ content: JSON.stringify(content) })
      .where('id', '=', statusId)
      .execute()
    return true
  })
  if (!found) return null

  return hydration.getStatus({ statusId })
}
