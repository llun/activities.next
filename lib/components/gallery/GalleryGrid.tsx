'use client'

import { Check, EyeOff, Lock, Video } from 'lucide-react'
import dynamic from 'next/dynamic'
import { FC, ReactNode, useCallback, useMemo, useRef, useState } from 'react'

import { formatGalleryDate } from '@/lib/components/gallery/galleryCategories'
import {
  GALLERY_GRID_CLASSES,
  GALLERY_GRID_CONTAINER
} from '@/lib/components/gallery/galleryGridClasses'
import { useRovingGridFocus } from '@/lib/components/gallery/useRovingGridFocus'
import { MediasModal } from '@/lib/components/medias-modal/medias-modal'
import { Media } from '@/lib/components/posts/media'
import { MediaCoverTile } from '@/lib/components/posts/media-cover-tile'
import { useAttachmentModeration } from '@/lib/components/preferences/useAttachmentModeration'
import type { GalleryItemEntity } from '@/lib/services/gallery/galleryEntities'
import { cn } from '@/lib/utils'

/** Select mode: a tile toggles instead of opening the viewer. */
export interface GalleryGridSelection {
  selected: ReadonlySet<string>
  onToggle: (item: GalleryItemEntity, modifiers?: { shiftKey: boolean }) => void
  /** The range anchor: drawn with a dark ring. */
  anchorId?: string | null
}

/** One day's slice of a grouped grid: its sticky header and its tiles. */
export interface GalleryGridGroup {
  key: string
  header: ReactNode
  items: GalleryItemEntity[]
}

interface Props {
  items: GalleryItemEntity[]
  /** Show the subject and capture date under each tile. */
  showCaption?: boolean
  /**
   * Whether the caption names the subject. A subject's own page turns it off:
   * every tile there is the same subject, so the caption gives the date and
   * the place instead.
   */
  captionSubject?: boolean
  /** Select mode; absent when tiles open the viewer. */
  selection?: GalleryGridSelection
  /**
   * The signed-in viewer's actor id when every photo is theirs: the viewer
   * then offers each photo's albums menu and an Edit button that opens Edit
   * details over it. The tiles show what the owner's edit changed.
   */
  albumsOwnerId?: string | null
  /**
   * Told the tile as it is after an owner's edit saved, so the page holding the
   * list can keep it (the grid shows the edit itself until `items` changes).
   */
  onItemEdited?: (item: GalleryItemEntity) => void
  /**
   * Owner views: Post… on a photo added in Gallery and not posted yet, from
   * Edit details over the viewer. Without it Edit details offers no Post….
   */
  onPostItems?: (mediaIds: string[]) => void
  /**
   * Owner views: told the photos Edit details deleted (unposted ones only), so
   * the page holding the list can drop them. The viewer closes with them.
   */
  onItemsDeleted?: (mediaIds: string[]) => void
  /** Called once the viewer has closed. */
  onViewerClosed?: () => void
  /**
   * Called once the viewer closes, with the ids of the albums whose photos
   * its albums pill changed, so a page that shows one of them can refresh.
   */
  onAlbumsChanged?: (albumIds: string[]) => void
  /**
   * Day groups: one section per group, each with its header and its tiles.
   * When given, `items` must be the groups' items flattened in order.
   */
  groups?: GalleryGridGroup[]
  /**
   * The grid is the page's primary content: its first tile is revealed
   * without the hydration fade (eager only where it would otherwise be lazy)
   * and the rest stay lazy.
   */
  prioritizeFirst?: boolean
  /**
   * The hidden badge on each tile: on by default. A host whose filter already
   * screens for hidden photos — All media's Show filter on `hidden` — turns
   * it off; the tile's accessible name still says "hidden from your gallery".
   */
  showHiddenBadge?: boolean
  className?: string
}

const isVideo = (item: GalleryItemEntity) =>
  item.attachment.mediaType.startsWith('video') ||
  /\.(mp4|webm|m3u8)(?:[?#]|$)/i.test(item.attachment.url)

// Rendered only while the owner is editing a photo, so keep it (and the album
// dialogs behind it) out of every page that shows a grid to visitors too.
const GalleryEditDetailsDialog = dynamic(
  () =>
    import('@/lib/components/gallery/GalleryEditDetailsDialog').then(
      (module) => module.GalleryEditDetailsDialog
    ),
  { ssr: false }
)

// The media type is part of the button's own name: a badge inside a labelled
// button is never announced. A grouped tile also names its date, since the
// caption under it drops it.
const itemLabel = (
  item: GalleryItemEntity,
  index: number,
  verb = 'Open',
  withDate = false
) => {
  const noun = isVideo(item) ? 'video' : 'media'
  const alt = item.attachment.name?.trim()
  // Only the owner is told (`inGallery` is omitted for everyone else). Spoken
  // here, in the name, because the visible icon badge is only decoration.
  const state = [
    item.posted === false ? 'only you can see it, not posted' : '',
    item.inGallery === false ? 'hidden from your gallery' : ''
  ]
  const taken = withDate ? formatGalleryDate(item.takenAt) : ''
  const uploaded = withDate ? formatGalleryDate(item.uploadedAt) : ''
  const date = taken ? `taken ${taken}` : uploaded ? `uploaded ${uploaded}` : ''
  const extras = [...state, date]
    .filter(Boolean)
    .map((part) => `, ${part}`)
    .join('')
  if (alt) return `${verb} ${noun}: ${alt}${extras}`
  if (item.subject?.name)
    return `${verb} ${noun}: ${item.subject.name}${extras}`
  return `${verb} ${noun} ${index + 1}${extras}`
}

const EMPTY_EDITS: Record<string, GalleryItemEntity> = {}

/**
 * A square grid of gallery photos and videos. A tile opens `MediasModal` over
 * the whole list, which lazily fetches each photo's public details by media id.
 */
export const GalleryGrid: FC<Props> = ({
  items,
  showCaption = false,
  captionSubject = true,
  selection,
  albumsOwnerId,
  onItemEdited,
  onPostItems,
  onItemsDeleted,
  onViewerClosed,
  onAlbumsChanged,
  groups,
  prioritizeFirst = false,
  showHiddenBadge = true,
  className
}) => {
  const getAttachmentModeration = useAttachmentModeration()
  const [modalMediaId, setModalMediaId] = useState<string | null>(null)
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set())
  // The photo Edit details is open on, by media id.
  const [editingId, setEditingId] = useState<string | null>(null)
  // Tiles as the owner's edits left them. Tied to the `items` they were made
  // against: a new list (a reload, a page appended) brings its own copies.
  const [edits, setEdits] = useState<{
    base: GalleryItemEntity[]
    byId: Record<string, GalleryItemEntity>
  }>({ base: items, byId: EMPTY_EDITS })
  const editedById = edits.base === items ? edits.byId : EMPTY_EDITS
  const shownItems = useMemo(
    () =>
      (Object.keys(editedById).length === 0
        ? items
        : items.map((item) => editedById[item.mediaId] ?? item)
      ).filter((item) => !getAttachmentModeration(item.attachment).hidden),
    [items, editedById, getAttachmentModeration]
  )
  const editingItems = useMemo(
    () =>
      editingId === null
        ? []
        : shownItems.filter((item) => item.mediaId === editingId),
    [shownItems, editingId]
  )
  const onItemEditedRef = useRef(onItemEdited)
  onItemEditedRef.current = onItemEdited
  const handleEdited = useCallback(
    (saved: GalleryItemEntity[]) => {
      setEdits((current) => ({
        base: items,
        byId: {
          ...(current.base === items ? current.byId : EMPTY_EDITS),
          ...Object.fromEntries(saved.map((item) => [item.mediaId, item]))
        }
      }))
      for (const item of saved) onItemEditedRef.current?.(item)
    },
    [items]
  )
  // A new array resets the viewer's open overlay and details cache, so it only
  // changes when the visible items do.
  const visibleItems = useMemo(
    () =>
      shownItems.filter(
        (item) =>
          !getAttachmentModeration(item.attachment).mediaCover ||
          revealed.has(item.mediaId)
      ),
    [shownItems, getAttachmentModeration, revealed]
  )
  const attachments = useMemo(
    () => visibleItems.map((item) => item.attachment),
    [visibleItems]
  )
  const visibleIndexById = useMemo(
    () => new Map(visibleItems.map((item, idx) => [item.mediaId, idx])),
    [visibleItems]
  )
  const modalIndex =
    modalMediaId === null ? null : (visibleIndexById.get(modalMediaId) ?? null)

  const changedAlbums = useRef(new Set<string>())
  // Read when a write settles, which can be after the viewer closed (and so
  // after the render this callback was made in).
  const viewerOpen = useRef(false)
  viewerOpen.current = modalIndex !== null
  const albumsChangedRef = useRef(onAlbumsChanged)
  albumsChangedRef.current = onAlbumsChanged

  const shownGroups = useMemo(
    () =>
      groups
        ?.map((group) => ({
          ...group,
          items: group.items
            .map((item) => editedById[item.mediaId] ?? item)
            .filter((item) => !getAttachmentModeration(item.attachment).hidden)
        }))
        // A group whose every item is hidden leaves no empty section behind.
        .filter((group) => group.items.length > 0),
    [groups, editedById, getAttachmentModeration]
  )
  const groupSizes = useMemo(
    () => shownGroups?.map((group) => group.items.length),
    [shownGroups]
  )
  // One roving tab stop for the grid while tiles toggle (Select mode).
  const roving = useRovingGridFocus({
    enabled: Boolean(selection),
    count: shownItems.length,
    groupSizes
  })
  // The flat tile index across groups: the position in `shownItems`, which a
  // grouped host passes as the groups' items flattened in order.
  const indexById = useMemo(
    () => new Map(shownItems.map((item, index) => [item.mediaId, index])),
    [shownItems]
  )

  const renderTile = (item: GalleryItemEntity, index: number) => {
    // A grouped tile drops the date from its caption (the day header carries
    // it) but keeps it in its accessible name.
    const caption = [
      captionSubject ? item.subject?.name : '',
      groups ? '' : formatGalleryDate(item.takenAt),
      captionSubject ? '' : item.place?.name
    ]
      .filter(Boolean)
      .join(' · ')
    const isSelected = selection?.selected.has(item.mediaId) ?? false
    const isAnchor = selection?.anchorId === item.mediaId
    const isPriorityTile = prioritizeFirst && index === 0 && !isVideo(item)
    const mediaCover = getAttachmentModeration(item.attachment).mediaCover
    const activeCover =
      mediaCover && !revealed.has(item.mediaId) ? mediaCover : null
    return (
      <li key={item.mediaId} className="min-w-0">
        <button
          type="button"
          className={cn(
            'group bg-muted/20 relative block aspect-square w-full cursor-pointer overflow-hidden rounded-none',
            // Select mode draws a dashed focus outline outside the tile in
            // the foreground colour, further out than the anchor's solid
            // offset ring, so focus never looks like the anchor. Viewer
            // tiles keep the inset primary outline. A focused tile is
            // raised so the next tile can't paint over its outline.
            selection
              ? 'focus-visible:outline-foreground focus-visible:outline-dashed focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:z-1'
              : 'focus-visible:outline-primary focus-visible:outline-2 focus-visible:-outline-offset-2',
            isSelected && 'inset-ring-primary inset-ring-3',
            isAnchor &&
              'ring-2 ring-foreground ring-offset-2 ring-offset-background',
            groups &&
              'max-md:scroll-mt-[calc(56px+env(safe-area-inset-top,0px)+var(--status-strip-h,0px)+3rem)] max-sm:scroll-mt-[calc(56px+env(safe-area-inset-top,0px)+var(--status-strip-h,0px)+5rem)] md:scroll-mt-[calc(79px+var(--status-strip-h,0px)+3rem)]'
          )}
          onClick={(event) => {
            if (selection) {
              selection.onToggle(item, { shiftKey: event.shiftKey })
              return
            }
            if (activeCover) {
              // A viewer that a new cover closed leaves its id behind: clear
              // it so this tap only uncovers.
              setModalMediaId(null)
              setRevealed((current) => {
                const next = new Set(current)
                next.add(item.mediaId)
                return next
              })
              return
            }
            setModalMediaId(item.mediaId)
          }}
          onKeyDown={
            selection
              ? (event) => {
                  // A native button fires its click on Space keyup in some
                  // browsers and not at all under jsdom: handle the key here
                  // and suppress the later native click for the full key press.
                  if (event.key === ' ' || event.key === 'Spacebar') {
                    event.preventDefault()
                    if (event.repeat) return
                    selection.onToggle(item, { shiftKey: event.shiftKey })
                  }
                }
              : undefined
          }
          onKeyUp={
            selection
              ? (event) => {
                  if (event.key === ' ' || event.key === 'Spacebar') {
                    event.preventDefault()
                  }
                }
              : undefined
          }
          tabIndex={roving.getTabIndex(index)}
          data-grid-index={selection ? index : undefined}
          onFocus={selection ? () => roving.onFocusTile(index) : undefined}
          aria-label={
            !selection && activeCover
              ? `Show media: ${activeCover.label}`
              : itemLabel(
                  item,
                  index,
                  selection ? 'Select' : 'Open',
                  Boolean(groups)
                )
          }
          title={
            !selection && activeCover
              ? `${activeCover.label} · ${activeCover.detail}`
              : undefined
          }
          aria-pressed={selection ? isSelected : undefined}
        >
          {activeCover ? (
            <MediaCoverTile
              attachment={item.attachment}
              label={activeCover.label}
            />
          ) : (
            <Media
              attachment={
                item.attachment.thumbnailUrl
                  ? {
                      ...item.attachment,
                      mediaType: 'image/jpeg',
                      url: item.attachment.thumbnailUrl
                    }
                  : item.attachment
              }
              loading={isPriorityTile ? 'eager' : 'lazy'}
              revealImmediately={isPriorityTile}
              className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
            />
          )}
          {/* Quiet round icon badges, top-right, side by side. The titles are
              decoration: the tile's accessible name speaks the state. The
              wrapper (a span: buttons take phrasing content only) renders
              only when a badge shows. */}
          {!activeCover &&
          ((showHiddenBadge && item.inGallery === false) ||
            item.posted === false) ? (
            <span
              aria-hidden="true"
              className="absolute top-1.5 right-1.5 flex gap-1"
            >
              {showHiddenBadge && item.inGallery === false ? (
                <span
                  data-testid="hidden-badge"
                  title="Hidden"
                  className="grid size-5 place-items-center rounded-full bg-black/55 text-white"
                >
                  <EyeOff className="size-3" aria-hidden="true" />
                </span>
              ) : null}
              {item.posted === false ? (
                <span
                  data-testid="only-you-badge"
                  title="Only you can see this"
                  className="grid size-5 place-items-center rounded-full bg-black/55 text-white"
                >
                  <Lock className="size-3" aria-hidden="true" />
                </span>
              ) : null}
            </span>
          ) : null}
          {selection ? (
            <span
              aria-hidden="true"
              data-testid="select-mark"
              className={cn(
                'pointer-events-none absolute top-1.5 left-1.5 flex size-6 items-center justify-center rounded-full border-2 border-white text-white shadow-sm',
                isSelected ? 'bg-primary' : 'bg-black/30'
              )}
            >
              {isSelected ? <Check className="size-3.5" /> : null}
            </span>
          ) : null}
          {!activeCover && isVideo(item) ? (
            <span
              data-testid="video-marker"
              className="pointer-events-none absolute right-1.5 bottom-1.5 flex items-center rounded-sm bg-black/60 p-1 text-white"
              aria-hidden="true"
            >
              <Video className="size-3.5" aria-hidden="true" />
            </span>
          ) : null}
        </button>
        {showCaption && caption ? (
          <p className="text-muted-foreground mt-1 line-clamp-2 text-xs break-words">
            {caption}
          </p>
        ) : null}
      </li>
    )
  }

  return (
    <>
      {shownGroups ? (
        <div className={GALLERY_GRID_CONTAINER} onKeyDown={roving.onKeyDown}>
          {shownGroups.map((group) => (
            <section key={group.key}>
              {group.header}
              <ul className={cn(GALLERY_GRID_CLASSES, className)} data-grid>
                {group.items.map((item) =>
                  renderTile(item, indexById.get(item.mediaId) ?? 0)
                )}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <div className={GALLERY_GRID_CONTAINER}>
          <ul
            className={cn(GALLERY_GRID_CLASSES, className)}
            data-grid={selection ? true : undefined}
            onKeyDown={selection ? roving.onKeyDown : undefined}
          >
            {shownItems.map((item, index) => renderTile(item, index))}
          </ul>
        </div>
      )}

      <MediasModal
        medias={modalIndex === null ? null : attachments}
        initialSelection={modalIndex ?? 0}
        albumsOwnerId={albumsOwnerId}
        onEdit={
          albumsOwnerId
            ? (index) => setEditingId(visibleItems[index]?.mediaId ?? null)
            : undefined
        }
        onAlbumsChange={(albumId) => {
          // Open: collected, and reported when the viewer closes (refreshing
          // under it would swap the photo being viewed). Already closed: the
          // write settled late, so nothing else will report it.
          if (viewerOpen.current) changedAlbums.current.add(albumId)
          else albumsChangedRef.current?.([albumId])
        }}
        onClosed={() => {
          viewerOpen.current = false
          setModalMediaId(null)
          onViewerClosed?.()
          if (changedAlbums.current.size === 0) return
          const changed = [...changedAlbums.current]
          changedAlbums.current.clear()
          onAlbumsChanged?.(changed)
        }}
      />
      {albumsOwnerId && editingId !== null ? (
        <GalleryEditDetailsDialog
          // Over the viewer, for the photo on screen only: the viewer's own
          // arrows and strip stay where they were.
          items={editingItems}
          initialMediaId={editingId}
          ownerId={albumsOwnerId}
          onClose={() => setEditingId(null)}
          onSaved={handleEdited}
          onPost={onPostItems}
          onDeleted={
            onItemsDeleted
              ? (ids) => {
                  setModalMediaId(null)
                  onItemsDeleted(ids)
                }
              : undefined
          }
        />
      ) : null}
    </>
  )
}
