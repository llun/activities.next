'use client'

import { Image as ImageIcon, Music, Trash2 } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ReactNode, useEffect, useState } from 'react'

import { deleteAccountMedia } from '@/lib/client'
import { FormattedTime } from '@/lib/components/formatted-time'
import { PageHeader } from '@/lib/components/page-header'
import {
  FileListPagination,
  ItemsPerPageDropdown,
  getFileStatusLink
} from '@/lib/components/settings/fileManagementShared'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Frame } from '@/lib/components/surface/Frame'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Section } from '@/lib/components/surface/Section'
import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'
import { Progress } from '@/lib/components/ui/progress'
import { formatFileSize } from '@/lib/utils/formatFileSize'

interface MediaItem {
  id: string
  actorId: string
  bytes: number
  mimeType: string
  width: number
  height: number
  description?: string
  url: string
  statusId?: string
  /** When it was uploaded (epoch ms), the row's caption. */
  uploadedAt?: number
}

interface Props {
  used: number
  limit: number
  medias: MediaItem[]
  currentPage: number
  itemsPerPage: number
  totalItems: number
  /** Media preferences shown between the page header and the storage card. */
  settings?: ReactNode
}

const mediaKind = (media: MediaItem | null) => {
  if (media?.mimeType.startsWith('video')) return 'video'
  if (media?.mimeType.startsWith('audio')) return 'audio file'
  if (media?.mimeType.startsWith('image')) return 'image'
  return 'media'
}

export function MediaManagement({
  used,
  limit,
  medias: initialMedias,
  currentPage,
  itemsPerPage,
  totalItems,
  settings
}: Props) {
  const router = useRouter()
  const [medias, setMedias] = useState(initialMedias)
  const [currentUsed, setCurrentUsed] = useState(used)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [mediaToDelete, setMediaToDelete] = useState<MediaItem | null>(null)
  // Deleted here since the page loaded, so "of N" in the delete buttons'
  // names stays true.
  const [deletedCount, setDeletedCount] = useState(0)
  const listTotal = Math.max(0, totalItems - deletedCount)

  useEffect(() => {
    setMedias(initialMedias)
    setCurrentUsed(used)
    setDeletedCount(0)
  }, [initialMedias, used])

  const handleDeleteClick = (media: MediaItem) => {
    setMediaToDelete(media)
    setDeleteDialogOpen(true)
  }

  // Runs from the ConfirmDialog: a failure throws and shows inside it.
  const handleDeleteConfirm = async () => {
    if (!mediaToDelete) return
    await deleteAccountMedia({ mediaId: mediaToDelete.id })
    setMedias((current) =>
      current.filter((media) => media.id !== mediaToDelete.id)
    )
    setCurrentUsed((current) => current - mediaToDelete.bytes)
    setDeletedCount((count) => count + 1)
    setDeleteDialogOpen(false)
  }

  const percentUsed = (currentUsed / limit) * 100

  const handleItemsPerPageChange = (value: number) => {
    router.push(`/settings/media?limit=${value}&page=1`)
  }

  const goToPage = (page: number) => {
    router.push(`/settings/media?limit=${itemsPerPage}&page=${page}`)
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Media & AI"
        description="Describe and tag new media, and manage your uploads and storage quota."
      />

      {settings}

      <Section
        title="Storage usage"
        description="Your current storage usage across all media."
      >
        <Frame className="space-y-1.5 px-4 py-4">
          <Progress value={percentUsed} aria-label="Storage quota used" />
          {/* Mono caption under the bar: what is used of the quota on the
              left, the share of it on the right. */}
          <div className="text-muted-foreground flex justify-between font-mono text-xs">
            <span>
              {formatFileSize(currentUsed)} / {formatFileSize(limit)}
            </span>
            <span>{percentUsed.toFixed(1)}%</span>
          </div>
        </Frame>
      </Section>

      <Section
        title="Your media"
        description="All media files you have uploaded."
        actions={
          <ItemsPerPageDropdown
            itemsPerPage={itemsPerPage}
            onChange={handleItemsPerPageChange}
          />
        }
      >
        {medias.length === 0 ? (
          <EmptyState icon={ImageIcon} title="No media uploaded yet">
            Photos and videos you attach to posts appear here, with the space
            they use.
          </EmptyState>
        ) : (
          <FramedList
            aria-label="Your media"
            footer={
              <FileListPagination
                className="mt-0 border-t-0 pt-0"
                currentPage={currentPage}
                itemsPerPage={itemsPerPage}
                totalItems={totalItems}
                onPageChange={goToPage}
              />
            }
          >
            {medias.map((media, index) => {
              // Its place in the whole list: the one part of the delete
              // button's name no two rows share.
              const position = (currentPage - 1) * itemsPerPage + index + 1
              const isVideo = media.mimeType.startsWith('video')
              const isAudio = media.mimeType.startsWith('audio')
              const postLink = media.statusId
                ? getFileStatusLink(media.actorId, media.statusId)
                : null

              return (
                <FramedListItem
                  key={media.id}
                  className="flex items-center gap-4"
                >
                  {/* Square-edged preview, like every media tile. */}
                  <div className="bg-muted size-20 flex-shrink-0 overflow-hidden rounded-none border">
                    {isVideo ? (
                      <video
                        src={media.url}
                        className="h-full w-full object-cover"
                        muted
                      />
                    ) : isAudio ? (
                      <div className="bg-muted flex h-full w-full items-center justify-center">
                        <Music
                          aria-hidden="true"
                          className="text-muted-foreground size-8"
                        />
                      </div>
                    ) : (
                      <img
                        src={media.url}
                        alt={media.description || ''}
                        className="h-full w-full object-cover"
                      />
                    )}
                  </div>

                  {/* Media Info: what it is, then when it was uploaded and
                      the post it belongs to. */}
                  <div
                    id={`media-info-${media.id}`}
                    className="min-w-0 flex-1 space-y-1"
                  >
                    {media.description ? (
                      <div className="line-clamp-2 text-sm">
                        {media.description}
                      </div>
                    ) : null}
                    <div className="text-muted-foreground font-mono text-xs tabular-nums">
                      {media.width} × {media.height} ·{' '}
                      {formatFileSize(media.bytes)}
                    </div>
                    <div className="text-muted-foreground text-xs">
                      {media.uploadedAt ? (
                        <>
                          Uploaded <FormattedTime value={media.uploadedAt} />
                          {' · '}
                        </>
                      ) : null}
                      {postLink ? (
                        <Link
                          href={postLink}
                          className="text-primary-text hover:underline"
                        >
                          View post
                        </Link>
                      ) : (
                        'Not used in a post'
                      )}
                    </div>
                  </div>

                  {/* A quiet row action: the destructive fill is the
                      dialog's confirm button only. */}
                  <Button
                    variant="ghost"
                    size="icon"
                    // Unique per row by its place in the list, then its
                    // description; the row's size, upload date and post come
                    // as its description.
                    aria-label={`Delete ${mediaKind(media)} ${position} of ${listTotal}${media.description ? `: ${media.description}` : ''}`}
                    aria-describedby={`media-info-${media.id}`}
                    className="text-muted-foreground hover:text-destructive-text"
                    onClick={() => handleDeleteClick(media)}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </FramedListItem>
              )
            })}
          </FramedList>
        )}
      </Section>

      <ConfirmDialog
        open={deleteDialogOpen}
        title={`Delete this ${mediaKind(mediaToDelete)}?`}
        description="This can’t be undone. Posts that use it show a placeholder instead."
        confirmLabel="Delete"
        errorTitle="Couldn’t delete the media"
        destructive
        onCancel={() => setDeleteDialogOpen(false)}
        onConfirm={handleDeleteConfirm}
      >
        {mediaToDelete && (
          <div className="rounded-lg border p-4 text-sm">
            {mediaToDelete.description ? (
              <div className="font-medium">{mediaToDelete.description}</div>
            ) : null}
            <div className="text-muted-foreground font-mono text-xs tabular-nums">
              {mediaToDelete.width} × {mediaToDelete.height} ·{' '}
              {formatFileSize(mediaToDelete.bytes)}
            </div>
          </div>
        )}
      </ConfirmDialog>
    </div>
  )
}
