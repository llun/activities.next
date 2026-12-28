'use client'

import { Copy, Heart, MessageCircle, Repeat2, Video } from 'lucide-react'
import { FC, useEffect, useMemo, useRef, useState } from 'react'

import { getActorMedia } from '@/lib/client'
import { LoadMoreButton } from '@/lib/components/load-more-button/load-more-button'
import { MediasModal } from '@/lib/components/medias-modal/medias-modal'
import { Media } from '@/lib/components/posts/media'
import { MediaCoverTile } from '@/lib/components/posts/media-cover-tile'
import {
  useKeepListPlace,
  useRestoredListPlace
} from '@/lib/components/posts/useListPlace'
import { usePostModerationContext } from '@/lib/components/preferences/PostModerationContext'
import {
  attachmentModerationInput,
  mediaModerationFor
} from '@/lib/components/preferences/useAttachmentModeration'
import { Alert } from '@/lib/components/surface/Alert'
import { Frame } from '@/lib/components/surface/Frame'
import type { ProfileNetwork } from '@/lib/services/profiles/profileNetwork'
import type { Attachment } from '@/lib/types/domain/attachment'
import { isVisualAttachment } from '@/lib/types/domain/attachmentHelpers'
import type { Status, StatusNote } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import { cn } from '@/lib/utils'

const compactNumberFormatter = new Intl.NumberFormat('en', {
  notation: 'compact',
  maximumFractionDigits: 1
})

export const formatCount = (count: number): string =>
  compactNumberFormatter.format(count)

interface Props {
  actorId: string
  initialAttachments: Attachment[]
  statuses?: Status[]
  isPixelfed?: boolean
  isMediaOnly?: boolean
  className?: string
  /** A merged profile's network, which Load more pages through. */
  network?: ProfileNetwork
  /** The signed-in profile's id, when there is one. */
  viewerId?: string
  /** `getListPlaceGeneration()` from when the page opened. */
  placeGeneration?: number
}

export const ActorMediaGallery: FC<Props> = ({
  actorId,
  initialAttachments,
  statuses,
  isPixelfed = false,
  isMediaOnly = false,
  className,
  network,
  viewerId,
  placeGeneration
}) => {
  const isMediaGrid = isPixelfed || isMediaOnly
  const moderationContext = usePostModerationContext()
  const [modalAttachmentId, setModalAttachmentId] = useState<string | null>(
    null
  )
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set())
  const place = {
    listKey: `media:${actorId}:${network ?? ''}`,
    viewerId: viewerId ?? null
  }
  const restored = useRestoredListPlace<{ hasMore: boolean }>(
    place.listKey,
    place.viewerId
  )
  const [attachments, setAttachments] = useState<Attachment[]>(
    restored?.attachments ?? initialAttachments
  )
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(
    restored?.state.hasMore ?? initialAttachments.length >= 25
  )
  useKeepListPlace({
    ...place,
    generation: placeGeneration,
    getContent: () => ({ feeds: {}, attachments, state: { hasMore } })
  })
  // What came back already starts from the page's own first attachments.
  const appliedInitialRef = useRef(restored ? initialAttachments : null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (isMediaGrid && statuses && statuses.length > 0) {
      const derived = statuses
        .flatMap((s) => (s.type === StatusType.enum.Note ? s.attachments : []))
        .filter(isVisualAttachment)
      if (derived.length > 0) {
        setAttachments(derived)
      }
    } else if (
      initialAttachments.length > 0 &&
      appliedInitialRef.current !== initialAttachments
    ) {
      appliedInitialRef.current = initialAttachments
      setAttachments(initialAttachments)
    }
  }, [isMediaGrid, statuses, initialAttachments])

  const statusMap = useMemo(() => {
    const map = new Map<string, StatusNote>()
    if (statuses) {
      for (const status of statuses) {
        if (status.type === StatusType.enum.Note) {
          map.set(status.id, status)
          if (status.url) {
            map.set(status.url, status)
          }
        }
      }
    }
    return map
  }, [statuses])

  const entries = useMemo(
    () =>
      attachments.flatMap((attachment) => {
        const parentStatus = statusMap.get(attachment.statusId)
        const moderation = mediaModerationFor(
          parentStatus ?? attachmentModerationInput(attachment),
          moderationContext
        )
        if (moderation.hidden) return []
        const activeCover =
          moderation.mediaCover && !revealed.has(attachment.id)
            ? moderation.mediaCover
            : null
        return [{ attachment, parentStatus, activeCover }]
      }),
    [attachments, statusMap, moderationContext, revealed]
  )

  const visibleAttachments = useMemo(
    () =>
      entries
        .filter((entry) => entry.activeCover === null)
        .map((entry) => entry.attachment),
    [entries]
  )

  const visibleIndexById = useMemo(
    () =>
      new Map(
        visibleAttachments.map((attachment, index) => [attachment.id, index])
      ),
    [visibleAttachments]
  )

  const modalIndex =
    modalAttachmentId === null
      ? null
      : (visibleIndexById.get(modalAttachmentId) ?? null)

  const handleLoadMore = async () => {
    setIsLoadingMore(true)
    setError(null)
    try {
      const maxCreatedAt = attachments[attachments.length - 1]?.createdAt
      const newAttachments = await getActorMedia({
        actorId,
        maxCreatedAt,
        limit: 25,
        network
      })
      setAttachments([...attachments, ...newAttachments])
      setHasMore(newAttachments.length >= 25)
    } catch {
      setError('Failed to load more media')
    } finally {
      setIsLoadingMore(false)
    }
  }

  return (
    <>
      <Frame className={cn('p-1 sm:p-2', className)}>
        <div className="grid grid-cols-3 gap-1 sm:gap-2">
          {entries.map(({ attachment, parentStatus, activeCover }, index) => {
            if (activeCover) {
              return (
                <button
                  key={attachment.id}
                  type="button"
                  className="group relative isolate aspect-square overflow-hidden bg-muted/20 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
                  onClick={() => {
                    // A viewer that a new cover closed leaves its id behind:
                    // clear it so this tap only uncovers.
                    setModalAttachmentId(null)
                    setRevealed((current) => {
                      const next = new Set(current)
                      next.add(attachment.id)
                      return next
                    })
                  }}
                  aria-label={`Show media: ${activeCover.label}`}
                  title={`${activeCover.label} · ${activeCover.detail}`}
                >
                  <MediaCoverTile
                    attachment={attachment}
                    label={activeCover.label}
                  />
                </button>
              )
            }

            const totalLikes = parentStatus?.totalLikes ?? 0
            const totalShares = parentStatus?.totalShares ?? 0
            const totalReplies =
              parentStatus?.totalReplies ?? parentStatus?.replies.length ?? 0
            const attachmentCount = parentStatus?.attachments.length ?? 1
            const isVideo =
              attachment.mediaType.startsWith('video') ||
              /\.(mp4|webm|m3u8)(?:[?#]|$)/i.test(attachment.url)

            return (
              <button
                key={attachment.id}
                type="button"
                className="group relative isolate aspect-square overflow-hidden bg-muted/20 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
                onClick={() => setModalAttachmentId(attachment.id)}
                aria-label={
                  attachment.name
                    ? `Open media: ${attachment.name}`
                    : `Open media ${index + 1}`
                }
              >
                <Media
                  attachment={
                    attachment.thumbnailUrl
                      ? {
                          ...attachment,
                          mediaType: 'image/jpeg',
                          url: attachment.thumbnailUrl
                        }
                      : attachment
                  }
                  loading="lazy"
                  className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                />

                {/* Multiple attachments badge */}
                {attachmentCount > 1 ? (
                  <span
                    className="pointer-events-none absolute top-1.5 right-1.5 z-10 flex items-center rounded-sm bg-black/60 p-1 text-white backdrop-blur-xs"
                    aria-label="Multiple items"
                    data-testid="album-indicator"
                  >
                    <Copy className="size-3.5 sm:size-4" aria-hidden="true" />
                  </span>
                ) : isVideo ? (
                  <span
                    className="pointer-events-none absolute top-1.5 right-1.5 z-10 flex items-center rounded-sm bg-black/60 p-1 text-white backdrop-blur-xs"
                    aria-label="Video"
                    data-testid="video-indicator"
                  >
                    <Video className="size-3.5 sm:size-4" aria-hidden="true" />
                  </span>
                ) : null}

                {/* Alt text badge */}
                {attachment.name?.trim() ? (
                  <span
                    className="pointer-events-none absolute bottom-1.5 left-1.5 z-10 flex items-center rounded-sm bg-black/60 px-1 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-white backdrop-blur-xs"
                    aria-hidden="true"
                  >
                    ALT
                  </span>
                ) : null}

                {/* Engagement counts overlay on hover/focus. Its z-20 stays
                    inside the tile (`isolate`), under the pinned status strip. */}
                <div
                  className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/40 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100"
                  data-testid={`media-overlay-${attachment.id}`}
                >
                  <div className="flex flex-wrap items-center justify-center gap-3 px-2 text-white font-semibold text-sm sm:gap-4 sm:text-base">
                    <span
                      className="flex items-center gap-1.5"
                      title={`${totalLikes} ${totalLikes === 1 ? 'like' : 'likes'}`}
                    >
                      <Heart
                        className="size-4 sm:size-5 fill-white text-white"
                        aria-hidden="true"
                      />
                      <span className="font-mono tabular-nums">
                        {formatCount(totalLikes)}
                      </span>
                    </span>
                    <span
                      className="flex items-center gap-1.5"
                      title={`${totalReplies} ${totalReplies === 1 ? 'comment' : 'comments'}`}
                    >
                      <MessageCircle
                        className="size-4 sm:size-5 fill-white text-white"
                        aria-hidden="true"
                      />
                      <span className="font-mono tabular-nums">
                        {formatCount(totalReplies)}
                      </span>
                    </span>
                    <span
                      className="flex items-center gap-1.5"
                      title={`${totalShares} ${totalShares === 1 ? 'repost' : 'reposts'}`}
                    >
                      <Repeat2
                        className="size-4 sm:size-5 text-white"
                        aria-hidden="true"
                      />
                      <span className="font-mono tabular-nums">
                        {formatCount(totalShares)}
                      </span>
                    </span>
                  </div>
                </div>
              </button>
            )
          })}
        </div>
      </Frame>

      {error && (
        <Alert title={error} className="mt-4">
          Please try again.
        </Alert>
      )}

      {!isMediaGrid && hasMore && (
        <LoadMoreButton
          containerClassName="mt-4 text-center"
          isLoading={isLoadingMore}
          onClick={handleLoadMore}
        />
      )}

      <MediasModal
        medias={modalIndex === null ? null : visibleAttachments}
        initialSelection={modalIndex ?? 0}
        onClosed={() => setModalAttachmentId(null)}
      />
    </>
  )
}
