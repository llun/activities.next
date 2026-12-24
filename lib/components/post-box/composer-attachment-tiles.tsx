import { Camera, MapPin, RotateCw, X } from 'lucide-react'
import { FC, useEffect, useId, useRef } from 'react'

import { StorageFullText } from '@/lib/components/billing/StorageFullText'
import { getSubjectChoices } from '@/lib/components/media-details/subjectChoices'
import { MediaStripEdges } from '@/lib/components/posts/MediaStripEdges'
import { useMediaStripScroll } from '@/lib/components/posts/useMediaStripScroll'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { isStorageFullMessage } from '@/lib/services/medias/storageFull'
import type { MediaDetailsEntity } from '@/lib/services/medias/types'
import type { PostBoxAttachment } from '@/lib/types/domain/attachment'
import { cn } from '@/lib/utils'

interface Props {
  attachments: PostBoxAttachment[]
  /** Original file names by attachment id, for labels once the file is gone. */
  fileNames: Record<string, string>
  detailsById: Record<string, MediaDetailsEntity>
  decorativeIds: Record<string, true>
  /**
   * Stable React keys by attachment id. An upload swaps the temporary id for
   * the server's, so the key must outlive that swap or the tile remounts and
   * focus leaves its buttons. Falls back to the id.
   */
  clientKeys?: Record<string, string>
  uploadErrors: Record<string, string>
  /** Ids whose owner details are still being read after the upload. */
  detailsPending: Record<string, true>
  /** Ids whose subject suggestions are being asked for; the tile stays usable. */
  suggestionsPending?: Record<string, true>
  /** The author's confidence floor, in percent, for which name is suggested. */
  confidenceThreshold?: number
  /**
   * Whether suggestions may be shown at all: the server has a model and the
   * author's setting asks for one. Off, stored suggestions are ignored, as the
   * dialog ignores them.
   */
  suggestionsEnabled?: boolean
  /** True while a submit is in flight: every tile control renders disabled. */
  disabled?: boolean
  onOpen: (id: string) => void
  onRemove: (id: string) => void
  onRetry: (id: string) => void
}

export const getAttachmentLabel = (
  attachment: PostBoxAttachment,
  fileNames: Record<string, string>,
  index: number
) =>
  attachment.file?.name ||
  fileNames[attachment.id] ||
  attachment.name ||
  `${index + 1}`

/**
 * The subject line of a tile: the confirmed name once the author saved one
 * (the scientific name, in italics, when that is all they saved), else the
 * model's best guess ("Suggested: Warbling White-eye", or the kind of subject
 * when no species is confident enough). A saved subject of any kind (a
 * category or a taxon key alone included) is the author's answer, so it is
 * never contradicted by a suggestion. Null when there is neither.
 */
const getSubjectLine = (
  details: MediaDetailsEntity | undefined,
  threshold: number,
  suggestionsEnabled: boolean
): { confirmed: boolean; text: string; scientific?: boolean } | null => {
  const subject = details?.subject
  const name = subject?.name?.trim()
  if (name) return { confirmed: true, text: name }
  const scientificName = subject?.scientificName?.trim()
  if (scientificName) {
    return { confirmed: true, text: scientificName, scientific: true }
  }
  if (subject?.category || subject?.taxonKey) return null
  if (!suggestionsEnabled) return null
  const choices = getSubjectChoices(
    details?.subjectSuggestions ?? null,
    threshold
  )
  if (choices.species[0]) {
    return { confirmed: false, text: choices.species[0].name }
  }
  if (choices.group) {
    return { confirmed: false, text: `${choices.group.label}?` }
  }
  return null
}

const TileSubject: FC<{
  line: ReturnType<typeof getSubjectLine>
}> = ({ line }) => {
  if (!line) return null
  return line.confirmed ? (
    <span className="block text-[13px] leading-[17px] font-semibold">
      {line.scientific ? <i>{line.text}</i> : line.text}
    </span>
  ) : (
    <span className="block text-[13px] leading-[17px]">
      <span className="text-muted-foreground">Suggested:</span>{' '}
      <strong>{line.text}</strong>
    </span>
  )
}

const TileStatus: FC<{
  attachment: PostBoxAttachment
  details?: MediaDetailsEntity
  decorative: boolean
  error?: string
  reading: boolean
  needsReview: boolean
  /** The missing description is what needs review: say so, not "Review". */
  needsAlt: boolean
}> = ({
  attachment,
  details,
  decorative,
  error,
  reading,
  needsReview,
  needsAlt
}) => {
  // The failure text lives outside the (disabled) tile button; see below.
  if (error) return null
  if (attachment.isLoading || reading) {
    return (
      // Not a status of its own: the composer's one live region below says it.
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        {attachment.isLoading ? 'Uploading…' : 'Reading details…'}
      </span>
    )
  }
  const hasGear = Boolean(details?.camera || details?.lens || details?.exposure)
  const hasPlace = Boolean(details?.place)
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
      {attachment.name && !decorative ? (
        <span className="rounded-sm bg-muted px-1 font-mono text-[10px] font-semibold tabular-nums">
          ALT
        </span>
      ) : null}
      {hasGear ? <Camera className="size-3" aria-label="Has gear" /> : null}
      {hasPlace ? <MapPin className="size-3" aria-label="Has place" /> : null}
      {needsReview ? (
        <span className="ml-auto font-medium text-primary-text">
          {needsAlt ? 'Add alt text' : 'Review'}
        </span>
      ) : (
        <span className="ml-auto text-foreground">Edit</span>
      )}
    </span>
  )
}

export const ComposerAttachmentTiles: FC<Props> = ({
  attachments,
  fileNames,
  detailsById,
  decorativeIds,
  clientKeys = {},
  uploadErrors,
  detailsPending,
  suggestionsPending = {},
  confidenceThreshold = 70,
  suggestionsEnabled = false,
  disabled = false,
  onOpen,
  onRemove,
  onRetry
}) => {
  const errorId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  // Where focus goes once a removed tile has left the DOM.
  const focusAfterRemoveRef = useRef<string | 'add' | null>(null)
  // Tiles are a fixed width (`w-36`, `sm:w-40`), so how many there are is
  // all that decides how wide the row's content is. The status strip keys on
  // item widths because its cards differ; do the same if these ever do.
  const strip = useMediaStripScroll(String(attachments.length))
  const { canScrollLeft, canScrollRight } = strip
  const previousCount = useRef(attachments.length)

  // A new upload lands at the end of the row, which can be off-screen; bring
  // it into view without moving focus (its "Uploading…" or "Upload failed"
  // text and Retry button would otherwise be invisible to a sighted user).
  // Only a fresh upload counts (still uploading, uploaded with a client key,
  // or failed): an edit's media arrive after the first render with none of
  // those, and that row should open at its first tile.
  useEffect(() => {
    const grew = attachments.length > previousCount.current
    previousCount.current = attachments.length
    const last = attachments[attachments.length - 1]
    const freshUpload =
      last &&
      (last.isLoading ||
        last.id in clientKeys ||
        Boolean(uploadErrors[last.id]))
    if (!grew || !freshUpload) return
    const row = rootRef.current?.querySelector('ul')
    if (!row || typeof row.scrollTo !== 'function') return
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    row.scrollTo({
      left: row.scrollWidth,
      behavior: reducedMotion ? 'auto' : 'smooth'
    })
  }, [attachments, clientKeys, uploadErrors])

  // Said once under the row: it holds for every file that comes after.
  const storageFull = attachments
    .map(({ id }) => uploadErrors[id] ?? '')
    .find(isStorageFullMessage)

  useEffect(() => {
    const target = focusAfterRemoveRef.current
    if (!target) return
    focusAfterRemoveRef.current = null
    if (target === 'add') {
      document
        .querySelector<HTMLElement>('button[aria-label^="Add media"]')
        ?.focus()
      return
    }
    const root = rootRef.current
    if (!root) return
    const tile = Array.from(
      root.querySelectorAll<HTMLButtonElement>('button[data-attachment-tile]')
    ).find((node) => node.dataset.attachmentTile === target)
    if (tile && !tile.disabled) {
      tile.focus()
      return
    }
    // A busy or failed tile has a disabled main button; use its Remove button.
    Array.from(
      root.querySelectorAll<HTMLButtonElement>('button[data-attachment-remove]')
    )
      .find((node) => node.dataset.attachmentRemove === target)
      ?.focus()
  }, [attachments])

  if (attachments.length === 0) return null

  const handleRemove = (id: string, index: number) => {
    const neighbour = attachments[index + 1] ?? attachments[index - 1]
    focusAfterRemoveRef.current = neighbour ? neighbour.id : 'add'
    onRemove(id)
  }

  const handleRetry = (id: string) => {
    // The Retry button disappears and the tile button is disabled while the
    // upload runs, so park focus on the tile's Remove button.
    Array.from(
      rootRef.current?.querySelectorAll<HTMLButtonElement>(
        'button[data-attachment-remove]'
      ) ?? []
    )
      .find((node) => node.dataset.attachmentRemove === id)
      ?.focus()
    onRetry(id)
  }

  const announcements = attachments.flatMap((item, index) => {
    const label = getAttachmentLabel(item, fileNames, index)
    if (uploadErrors[item.id]) {
      return [`Upload of ${label} failed: ${uploadErrors[item.id]}`]
    }
    if (item.isLoading) return [`Uploading ${label}`]
    if (detailsPending[item.id] || suggestionsPending[item.id]) {
      return [`Reading details of ${label}`]
    }
    return []
  })

  return (
    <div ref={rootRef}>
      <p role="status" aria-live="polite" className="sr-only">
        {announcements.join('. ')}
      </p>
      {/* One row that scrolls sideways, like a status's media strip, with the
          same fades and arrows (the native scrollbar is hidden because of
          them). The scroller clips on both axes, so it pads its top and right
          by 12px: the Remove button sits 8px outside its tile's top-right
          corner and its focus outline needs the rest. That padding is also the
          12px gap above the row, so there is no margin. The tile's focus
          indicator is an inset outline for the same reason. */}
      <div className="relative">
        <ul
          ref={strip.ref}
          role="list"
          aria-label="Attached media"
          onScroll={strip.measure}
          className="no-scrollbar flex snap-x snap-proximity gap-3 overflow-x-auto scroll-pr-3 scroll-pl-16 pt-3 pr-3"
        >
          {attachments.map((item, index) => {
            const label = getAttachmentLabel(item, fileNames, index)
            const error = uploadErrors[item.id]
            const decorative = Boolean(decorativeIds[item.id])
            const readingDetails = Boolean(detailsPending[item.id])
            // Suggestions arrive after the details; the tile can be opened
            // meanwhile, so only the details read disables it.
            const suggesting = Boolean(suggestionsPending[item.id])
            const busy = Boolean(item.isLoading) || readingDetails
            const details = detailsById[item.id]
            const subjectLine = getSubjectLine(
              details,
              confidenceThreshold,
              suggestionsEnabled
            )
            const needsAlt =
              !error &&
              !busy &&
              !decorative &&
              (item.name ?? '').trim().length === 0
            const needsReview =
              needsAlt ||
              (!error &&
                !busy &&
                // A suggestion waits for the author's say.
                subjectLine !== null &&
                !subjectLine.confirmed)
            return (
              <li
                key={clientKeys[item.id] ?? item.id}
                className="relative w-36 flex-none snap-start sm:w-40"
              >
                <button
                  type="button"
                  data-attachment-tile={item.id}
                  disabled={disabled || busy || Boolean(error)}
                  onClick={() => onOpen(item.id)}
                  className={cn(
                    'block w-full space-y-1.5 rounded-lg border p-1.5 text-left transition-colors',
                    'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring enabled:cursor-pointer enabled:hover:bg-accent/50',
                    needsReview && 'border-primary',
                    error && 'border-destructive/60'
                  )}
                >
                  <span
                    className="relative block aspect-square w-full overflow-hidden rounded-none bg-border bg-cover bg-center"
                    style={{
                      backgroundImage: `url("${item.posterUrl || item.url}")`
                    }}
                  >
                    {busy ? (
                      <span
                        aria-hidden="true"
                        className="absolute inset-0 opacity-70"
                      >
                        <SkeletonBar className="h-full rounded-none" />
                      </span>
                    ) : null}
                  </span>
                  {error || busy ? null : <TileSubject line={subjectLine} />}
                  <TileStatus
                    attachment={item}
                    details={details}
                    decorative={decorative}
                    error={error}
                    reading={readingDetails || (suggesting && !subjectLine)}
                    needsReview={needsReview}
                    needsAlt={needsAlt}
                  />
                  {/* The accessible name is the visible status text followed by
                    this (WCAG 2.5.3 Label in Name), e.g. "Edit details of a.png". */}
                  {error ? null : ' '}
                  <span className="sr-only">
                    {error
                      ? label
                      : needsAlt
                        ? `for ${label}`
                        : `details of ${label}`}
                  </span>
                </button>
                {error ? (
                  <div className="flex items-center justify-between gap-2 px-1.5 pt-1.5">
                    <span
                      id={`${errorId}-${item.id}`}
                      className="text-xs text-destructive-text"
                      title={error}
                    >
                      Upload failed
                      <span className="sr-only">: {error}</span>
                    </span>
                    <button
                      type="button"
                      aria-label={`Retry upload of ${label}`}
                      aria-describedby={`${errorId}-${item.id}`}
                      disabled={disabled}
                      onClick={() => handleRetry(item.id)}
                      className="flex items-center gap-1 rounded-sm border border-input bg-background px-1.5 py-0.5 text-xs font-medium shadow-[inset_0_-2px_0_var(--control-edge)]"
                    >
                      <RotateCw className="size-3" />
                      Retry
                    </button>
                  </div>
                ) : null}
                <button
                  type="button"
                  aria-label={`Remove media ${label}`}
                  data-attachment-remove={item.id}
                  disabled={disabled}
                  onClick={() => handleRemove(item.id, index)}
                  className="absolute top-0 right-0 flex size-6 translate-x-1/3 -translate-y-1/3 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-xs hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              </li>
            )
          })}
        </ul>
        {canScrollLeft || canScrollRight ? (
          <MediaStripEdges
            canScrollLeft={canScrollLeft}
            canScrollRight={canScrollRight}
            onScrollByPage={strip.scrollByPage}
          />
        ) : null}
      </div>
      {storageFull ? (
        <p role="alert" className="mt-2 text-xs text-destructive-text">
          <StorageFullText>{storageFull}</StorageFullText>
        </p>
      ) : null}
      <p className="mt-2 text-xs text-muted-foreground">
        Select an item to review its details.
      </p>
    </div>
  )
}
