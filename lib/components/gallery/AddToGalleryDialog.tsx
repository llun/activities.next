'use client'

import { FC, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  addMediaToGallery,
  deleteUnpostedMedia,
  getGallerySettings,
  getMedia,
  getMediaAlbums,
  suggestMediaSubjects,
  uploadAttachment
} from '@/lib/client'
import { useInstanceLimits } from '@/lib/components/instance-limits'
import {
  MediaDetailsDialog,
  type MediaDetailsDialogItem
} from '@/lib/components/media-details/media-details-dialog'
import type { GallerySettingsEntity } from '@/lib/services/gallery/galleryEntities'
import { MAX_HEIGHT, MAX_WIDTH } from '@/lib/services/medias/constants'
import type { MediaDetailsEntity } from '@/lib/services/medias/types'
import { extractVideoPoster } from '@/lib/utils/extractVideoPoster'
import type { FocalPoint } from '@/lib/utils/focalPoint'
import { formatFileSize } from '@/lib/utils/formatFileSize'
import { resizeImage } from '@/lib/utils/resizeImage'

/** How many files go up at once. */
const UPLOAD_CONCURRENCY = 3
/** How many subject suggestions are asked for at once (the composer's limit). */
const SUGGESTION_CONCURRENCY = 2

interface Entry {
  /** A temporary id, until the upload gives the media's own. */
  key: string
  file: File
  /** A blob for the preview while the file goes up. */
  previewUrl: string
  previewPosterUrl?: string
  state: 'uploading' | 'done' | 'failed'
  error?: string
  /** Set when the upload finished. */
  media?: {
    id: string
    url: string
    posterUrl?: string
    mediaType: string
    width: number
    height: number
    pages?: number
    description: string
    /** The focal point the server chose; absent until the media is read. */
    focus?: FocalPoint | null
  }
  details: MediaDetailsEntity | null
}

interface Props {
  /** The files to add, already limited to what the page takes. */
  files: File[]
  /**
   * The signed-in owner's actor id: with it each uploaded photo has the
   * Albums section of the details dialog.
   */
  ownerId?: string
  /** The dialog is gone: photos added, or the upload cancelled. */
  onClose: () => void
  /** The photos are in the gallery now, newest first. */
  onAdded: (mediaIds: string[]) => void
}

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback

/**
 * Removes uploads that were never added. An upload whose albums were changed
 * here is removed only when the albums route says no album holds it, and kept
 * when it cannot tell: media an album (or a post) uses is never deleted from
 * here. The server refuses media a post uses on its own (422).
 */
const discardUploads = (mediaIds: string[], albumsChanged: Set<string>) => {
  for (const id of mediaIds) {
    if (!albumsChanged.has(id)) {
      deleteUnpostedMedia(id).catch(() => undefined)
      continue
    }
    getMediaAlbums(id)
      .then((albums) => {
        if (albums && albums.albumIds.length > 0) return
        return deleteUnpostedMedia(id)
      })
      .catch(() => undefined)
  }
}

/**
 * Add to gallery: the media details dialog over files that upload as soon as
 * it opens (the way the composer uploads on attach). Each file's date, camera
 * and place are read by the server when it arrives, and subject suggestions
 * follow as they do in the composer. Nothing is in the gallery until Add: then
 * every photo's details are saved and the photos are confirmed (only the owner
 * can see them until they post them). Cancelling deletes what was uploaded.
 */
export const AddToGalleryDialog: FC<Props> = ({
  files,
  ownerId,
  onClose,
  onAdded
}) => {
  const { maxMediaFileSize } = useInstanceLimits()
  const [entries, setEntries] = useState<Entry[]>([])
  const [settings, setSettings] = useState<GallerySettingsEntity | null>(null)
  const [suggestionsPending, setSuggestionsPending] = useState<
    Record<string, true>
  >({})

  const cancelledRef = useRef(false)
  const startedRef = useRef(false)
  // Added or discarded: past that, leaving the page removes nothing.
  const settledRef = useRef(false)
  // Add is saving the details or adding the photos: leaving then removes
  // nothing either, so the request never races a delete of what it adds. At
  // worst an upload stays behind unposted, which nobody else can see.
  const addingRef = useRef(false)
  // Uploads whose albums were changed in the dialog.
  const albumsChangedRef = useRef(new Set<string>())
  const entriesRef = useRef<Entry[]>([])
  const settingsPromiseRef = useRef<Promise<GallerySettingsEntity | null>>(
    Promise.resolve(null)
  )
  const suggestionQueue = useRef<string[]>([])
  const suggestionsActive = useRef(0)

  const update = useCallback((key: string, patch: Partial<Entry>) => {
    setEntries((current) =>
      current.map((entry) =>
        entry.key === key ? { ...entry, ...patch } : entry
      )
    )
  }, [])

  const releasePreview = (
    entry: Pick<Entry, 'previewUrl' | 'previewPosterUrl'>
  ) => {
    URL.revokeObjectURL(entry.previewUrl)
    if (entry.previewPosterUrl) URL.revokeObjectURL(entry.previewPosterUrl)
  }

  const runSuggestion = useCallback(async (mediaId: string) => {
    try {
      const suggestions = await suggestMediaSubjects(mediaId)
      if (cancelledRef.current) return
      setEntries((current) =>
        current.map((entry) =>
          entry.media?.id === mediaId && entry.details
            ? {
                ...entry,
                details: { ...entry.details, subjectSuggestions: suggestions }
              }
            : entry
        )
      )
    } catch {
      // Suggestions are an aid: the dialog can ask again.
    } finally {
      setSuggestionsPending((current) => {
        const { [mediaId]: _done, ...rest } = current
        return rest
      })
    }
  }, [])

  const pumpSuggestions = useCallback(() => {
    while (
      suggestionsActive.current < SUGGESTION_CONCURRENCY &&
      suggestionQueue.current.length > 0
    ) {
      const mediaId = suggestionQueue.current.shift()
      if (!mediaId) break
      suggestionsActive.current += 1
      void runSuggestion(mediaId).finally(() => {
        suggestionsActive.current -= 1
        pumpSuggestions()
      })
    }
  }, [runSuggestion])

  const requestSuggestions = useCallback(
    async (mediaId: string) => {
      const loaded = await settingsPromiseRef.current
      if (
        cancelledRef.current ||
        !loaded?.subjectSuggestionsAvailable ||
        loaded.subjectSuggestionMode !== 'model'
      ) {
        return
      }
      setSuggestionsPending((current) => ({ ...current, [mediaId]: true }))
      suggestionQueue.current.push(mediaId)
      pumpSuggestions()
    },
    [pumpSuggestions]
  )

  const upload = useCallback(
    async (entry: Entry) => {
      try {
        let posterFile: File | undefined
        if (entry.file.type.startsWith('video')) {
          posterFile = (await extractVideoPoster(entry.file)) ?? undefined
          if (posterFile && !cancelledRef.current) {
            update(entry.key, {
              previewPosterUrl: URL.createObjectURL(posterFile)
            })
          }
        }
        const prepared = await resizeImage(entry.file, MAX_WIDTH, MAX_HEIGHT, {
          keepMetadata: true
        })
        if (prepared.size > maxMediaFileSize) {
          throw new Error(
            `Larger than the ${formatFileSize(maxMediaFileSize)} upload limit`
          )
        }
        if (cancelledRef.current) return
        const uploaded = posterFile
          ? await uploadAttachment(prepared, posterFile)
          : await uploadAttachment(prepared)
        if (!uploaded) throw new Error('The server rejected the upload')
        if (cancelledRef.current) {
          // Cancelled while it went up: the server copy is an orphan.
          deleteUnpostedMedia(uploaded.id).catch(() => undefined)
          return
        }
        update(entry.key, {
          state: 'done',
          media: {
            id: uploaded.id,
            url: uploaded.url,
            posterUrl: uploaded.posterUrl,
            mediaType: uploaded.mediaType,
            width: uploaded.width,
            height: uploaded.height,
            pages: uploaded.pages,
            description: uploaded.name ?? ''
          }
        })
        try {
          const media = await getMedia(uploaded.id)
          if (!cancelledRef.current) {
            const details = media.details ?? null
            const focus = media.meta?.focus ?? null
            setEntries((current) =>
              current.map((candidate) =>
                candidate.key === entry.key
                  ? {
                      ...candidate,
                      details: candidate.details ?? details,
                      media: candidate.media && {
                        ...candidate.media,
                        focus: candidate.media.focus ?? focus
                      }
                    }
                  : candidate
              )
            )
          }
        } catch {
          // The dialog still works; fields the file would have filled in stay
          // empty, and only what the owner changes is sent.
        }
        void requestSuggestions(uploaded.id)
      } catch (error) {
        if (cancelledRef.current) return
        update(entry.key, {
          state: 'failed',
          error: errorMessage(error, 'Upload failed')
        })
      }
    },
    [maxMediaFileSize, requestSuggestions, update]
  )

  useEffect(() => {
    cancelledRef.current = false
    if (startedRef.current) return
    startedRef.current = true
    settingsPromiseRef.current = getGallerySettings().then(
      (result) => {
        setSettings(result)
        return result
      },
      () => null
    )
    const initial: Entry[] = files.map((file) => ({
      key: crypto.randomUUID(),
      file,
      previewUrl: URL.createObjectURL(file),
      state: 'uploading',
      details: null
    }))
    entriesRef.current = initial
    setEntries(initial)
    // A few at a time: the rest wait their turn.
    let next = 0
    const worker = async () => {
      while (!cancelledRef.current && next < initial.length) {
        await upload(initial[next++])
      }
    }
    for (let i = 0; i < Math.min(UPLOAD_CONCURRENCY, initial.length); i += 1) {
      void worker()
    }
    // The previews are released when the dialog finishes (`finish`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    entriesRef.current = entries
  }, [entries])

  // Leaving without Add or Cancel (another page, a closed tab) abandons the
  // uploads the same way Cancel does. A remount (React's development double
  // mount) clears `cancelledRef` again in the effect above.
  useEffect(() => {
    const abandon = () => {
      if (settledRef.current || addingRef.current) return
      cancelledRef.current = true
      discardUploads(
        entriesRef.current.flatMap((entry) =>
          entry.media ? [entry.media.id] : []
        ),
        albumsChangedRef.current
      )
    }
    const onPageHide = (event: PageTransitionEvent) => {
      // A page kept in the back/forward cache comes back with the dialog.
      if (event.persisted || settledRef.current || addingRef.current) return
      settledRef.current = true
      cancelledRef.current = true
      for (const entry of entriesRef.current) {
        const id = entry.media?.id
        // Only what needs no question first: an upload put in an album is
        // checked before it is removed, which a closing page cannot wait for.
        if (!id || albumsChangedRef.current.has(id)) continue
        deleteUnpostedMedia(id, { keepalive: true }).catch(() => undefined)
      }
    }
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      abandon()
    }
  }, [])

  const finish = useCallback(() => {
    for (const entry of entriesRef.current) releasePreview(entry)
  }, [])

  const items = useMemo<MediaDetailsDialogItem[]>(
    () =>
      entries.map((entry): MediaDetailsDialogItem => {
        const done = entry.state === 'done' && entry.media
        return {
          id: done ? entry.media!.id : entry.key,
          mediaType: done ? entry.media!.mediaType : entry.file.type,
          url: done ? entry.media!.url : entry.previewUrl,
          posterUrl: done
            ? entry.media!.posterUrl
            : (entry.previewPosterUrl ?? undefined),
          width: done ? entry.media!.width : 0,
          height: done ? entry.media!.height : 0,
          pages: done ? entry.media!.pages : undefined,
          description: done ? entry.media!.description : '',
          decorative: false,
          // The focal point the server already chose for the upload.
          focus: done ? (entry.media!.focus ?? null) : null,
          details: entry.details,
          upload:
            entry.state === 'done'
              ? undefined
              : {
                  state: entry.state === 'failed' ? 'failed' : 'uploading',
                  error: entry.error
                }
        }
      }),
    [entries]
  )

  const handleDiscard = () => {
    settledRef.current = true
    cancelledRef.current = true
    const uploaded = entriesRef.current.flatMap((entry) =>
      entry.media ? [entry.media.id] : []
    )
    finish()
    // Best effort: what stays behind is an unposted upload nobody can see.
    discardUploads(uploaded, albumsChangedRef.current)
    onClose()
  }

  const handleAdd = async (mediaIds: string[]) => {
    const added = await addMediaToGallery(mediaIds)
    settledRef.current = true
    onAdded(added)
  }

  const handleDetailsRefreshed = useCallback(
    (
      id: string,
      patch: Partial<MediaDetailsEntity>,
      value: MediaDetailsEntity
    ) =>
      setEntries((current) =>
        current.map((entry) =>
          entry.media?.id === id
            ? {
                ...entry,
                details: entry.details ? { ...entry.details, ...patch } : value
              }
            : entry
        )
      ),
    []
  )

  const firstId = items[0]?.id
  if (!firstId) return null

  return (
    <MediaDetailsDialog
      context="add"
      items={items}
      initialId={firstId}
      settings={settings}
      suggestionsPending={suggestionsPending}
      onDetailsRefreshed={handleDetailsRefreshed}
      onSaved={() => undefined}
      onAdd={handleAdd}
      onAddPending={(pending) => {
        addingRef.current = pending
      }}
      onDiscard={handleDiscard}
      ownerId={ownerId}
      onAlbumsChange={(id) => albumsChangedRef.current.add(id)}
      onRemoveItem={(id) => {
        const gone = entriesRef.current.find((entry) => entry.key === id)
        if (gone) releasePreview(gone)
        setEntries((current) => current.filter((entry) => entry.key !== id))
      }}
      onClose={() => {
        // Only after Add: Cancel goes through `onDiscard`.
        settledRef.current = true
        finish()
        onClose()
      }}
    />
  )
}
