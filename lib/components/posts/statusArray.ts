import type { Attachment, PlaybackType } from '@/lib/types/domain/attachment'
import type {
  Status,
  StatusLinkPreview,
  StatusNote,
  StatusPoll
} from '@/lib/types/domain/status'
import { StatusType, getOriginalStatus } from '@/lib/types/domain/statusHelpers'

export type StatusTarget = string | { id: string }

/**
 * A status after the viewer's `onBookmarkChanged`: unbookmarking drops its
 * folder, and a filing from the ⋯ menu (a `folderId`, null for unfiled) sets
 * it. A plain bookmark leaves the folder as it was.
 */
export const withBookmarkChange = (
  target: StatusNote | StatusPoll,
  isBookmarked: boolean,
  folderId?: string | null
): StatusNote | StatusPoll => ({
  ...target,
  isActorBookmarked: isBookmarked,
  ...(!isBookmarked
    ? { bookmarkFolderId: null }
    : folderId !== undefined
      ? { bookmarkFolderId: folderId }
      : {})
})

/**
 * Apply an update patch to matching statuses by original status id, reaching
 * inside Announce wrappers to update the wrapped original status as well.
 * Untouched rows and untouched arrays preserve their exact references.
 */
export const updateMatchingStatus = (
  statuses: Status[],
  targetId: string,
  patch: (target: StatusNote | StatusPoll) => StatusNote | StatusPoll
): Status[] => {
  let hasChanges = false
  const updated = statuses.map((item) => {
    if (item.type === StatusType.enum.Announce) {
      const original = item.originalStatus
      // Boosts wrap a Note/Poll; nested boosts aren't an interactive target.
      if (
        original.type !== StatusType.enum.Announce &&
        original.id === targetId
      ) {
        hasChanges = true
        return { ...item, originalStatus: patch(original) }
      }
      return item
    }
    if (item.id === targetId) {
      hasChanges = true
      return patch(item)
    }
    return item
  })
  return hasChanges ? updated : statuses
}

/**
 * Remove matching statuses by original status identity (either by direct status
 * id or by original status id wrapped in an Announce).
 * Untouched rows and untouched arrays preserve their exact references.
 */
export const removeOriginalStatus = (
  statuses: Status[],
  target: StatusTarget
): Status[] => {
  const targetId = typeof target === 'string' ? target : target.id
  let hasRemoval = false
  const updated = statuses.filter((item) => {
    const originalStatus = getOriginalStatus(item)
    if (
      item.id === targetId ||
      originalStatus.id === targetId ||
      (item.type === StatusType.enum.Announce &&
        item.originalStatus.id === targetId)
    ) {
      hasRemoval = true
      return false
    }
    return true
  })
  return hasRemoval ? updated : statuses
}

/**
 * Non-destructively reconcile attachment metadata (such as resolved playbackType
 * and thumbnailUrl) from incoming statuses into current feed statuses.
 *
 * Preserves:
 * - Appended pages and feed length
 * - Feed order and status identity
 * - Interactive state (likes, bookmarks, reactions)
 * - Object references for untouched statuses and arrays
 */
export const reconcileStatusesMetadata = (
  currentStatuses: Status[],
  incomingStatuses: Status[]
): Status[] => {
  if (
    !incomingStatuses ||
    incomingStatuses.length === 0 ||
    !currentStatuses ||
    currentStatuses.length === 0
  ) {
    return currentStatuses
  }

  const byId = new Map<
    string,
    { playbackType?: PlaybackType | null; thumbnailUrl?: string | null }
  >()
  const byUrl = new Map<
    string,
    { playbackType?: PlaybackType | null; thumbnailUrl?: string | null }
  >()
  const linkPreviewById = new Map<
    string,
    { linkPreview: StatusLinkPreview; text: string; updatedAt: number }
  >()

  for (const status of incomingStatuses) {
    const original = getOriginalStatus(status)
    if (original.linkPreview && typeof original.text === 'string') {
      linkPreviewById.set(original.id, {
        linkPreview: original.linkPreview,
        text: original.text,
        updatedAt: original.updatedAt
      })
    }
    if (!('attachments' in original) || !Array.isArray(original.attachments)) {
      continue
    }
    for (const att of original.attachments) {
      if (att.playbackType || att.thumbnailUrl) {
        const patch = {
          playbackType: att.playbackType,
          thumbnailUrl: att.thumbnailUrl
        }
        if (att.id) byId.set(att.id, patch)
        if (att.url) byUrl.set(att.url, patch)
      }
    }
  }

  if (byId.size === 0 && byUrl.size === 0 && linkPreviewById.size === 0) {
    return currentStatuses
  }

  const reconcileAttachmentList = (attachments: Attachment[]) => {
    let hasAttChanges = false
    const reconciledAtts = attachments.map((att) => {
      const patch =
        (att.id ? byId.get(att.id) : undefined) ||
        (att.url ? byUrl.get(att.url) : undefined)

      if (!patch) return att

      let needsPlayback = false
      if (patch.playbackType) {
        if (!att.playbackType) {
          needsPlayback = true
        } else if (
          att.playbackType === 'unknown' &&
          patch.playbackType !== 'unknown'
        ) {
          needsPlayback = true
        }
      }

      let needsThumb = false
      if (patch.thumbnailUrl && !att.thumbnailUrl) {
        needsThumb = true
      }

      if (!needsPlayback && !needsThumb) {
        return att
      }

      hasAttChanges = true
      return {
        ...att,
        ...(needsPlayback ? { playbackType: patch.playbackType } : {}),
        ...(needsThumb ? { thumbnailUrl: patch.thumbnailUrl } : {})
      }
    })

    return hasAttChanges ? reconciledAtts : attachments
  }

  const reconcileTarget = (
    target: StatusNote | StatusPoll
  ): StatusNote | StatusPoll => {
    let nextTarget = target
    if (Array.isArray(target.attachments) && target.attachments.length > 0) {
      const nextAttachments = reconcileAttachmentList(target.attachments)
      if (nextAttachments !== target.attachments) {
        nextTarget = { ...nextTarget, attachments: nextAttachments }
      }
    }
    if (!target.linkPreview) {
      const candidate = linkPreviewById.get(target.id)
      if (
        candidate &&
        candidate.text === target.text &&
        candidate.updatedAt >= target.updatedAt
      ) {
        nextTarget = { ...nextTarget, linkPreview: candidate.linkPreview }
      }
    }
    return nextTarget
  }

  let hasChanges = false
  const updated = currentStatuses.map((item) => {
    if (item.type === StatusType.enum.Announce) {
      const original = item.originalStatus
      if (original.type !== StatusType.enum.Announce) {
        const reconciledOriginal = reconcileTarget(original)
        if (reconciledOriginal !== original) {
          hasChanges = true
          return {
            ...item,
            originalStatus: reconciledOriginal
          }
        }
      }
      return item
    }

    const reconciled = reconcileTarget(item)
    if (reconciled !== item) {
      hasChanges = true
      return reconciled
    }

    return item
  })

  return hasChanges ? updated : currentStatuses
}

/**
 * Take a re-read status's body (text, sanitized HTML, summary, media, fitness,
 * quote, link preview, edits) while keeping the feed copy's interaction state
 * (like/bookmark/reaction, counts, announce wrapper). A boost is left as it is:
 * the caller applies this to the status the card renders as its original. A
 * refreshed copy older than the feed's own (`updatedAt` below it) is ignored,
 * so an edit that landed after the re-read is not reverted.
 */
export const withRefreshedStatusBody = (
  current: Status,
  refreshed: Status
): Status => {
  if (
    current.type === StatusType.enum.Announce ||
    refreshed.type === StatusType.enum.Announce ||
    refreshed.updatedAt < current.updatedAt
  ) {
    return current
  }
  return {
    ...current,
    text: refreshed.text,
    sanitizedHtml: refreshed.sanitizedHtml,
    summary: refreshed.summary,
    sensitive: refreshed.sensitive,
    language: refreshed.language,
    detectedLanguage: refreshed.detectedLanguage,
    attachments: refreshed.attachments,
    tags: refreshed.tags,
    fitness: refreshed.fitness,
    quote: refreshed.quote,
    linkPreview: refreshed.linkPreview,
    edits: refreshed.edits,
    updatedAt: refreshed.updatedAt
  }
}
