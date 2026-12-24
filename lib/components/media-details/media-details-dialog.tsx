'use client'

import {
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Info,
  Loader2,
  Lock,
  MapPin,
  Play,
  Sparkles,
  Trash2,
  TriangleAlert,
  X
} from 'lucide-react'
import Link from 'next/link'
import {
  FC,
  ReactNode,
  RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from 'react'

import {
  SubjectSuggestionsEntity,
  createGalleryGear,
  describeMedia,
  getGalleryGears,
  getMedia,
  retryMediaLookups,
  suggestMediaSubjects,
  updateMediaDetails,
  updateNote
} from '@/lib/client'
import { StorageFullText } from '@/lib/components/billing/StorageFullText'
import { MediaAlbumsControl } from '@/lib/components/gallery/MediaAlbumsControl'
import { PhotoEditPreview } from '@/lib/components/photo-editor/PhotoEditPreview'
import type { EditedPosts } from '@/lib/components/photo-editor/PhotoEditorDialog'
import { postShowsEditedFile } from '@/lib/components/photo-editor/editedPosts'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { SegmentedControl } from '@/lib/components/surface/SegmentedControl'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { Checkbox } from '@/lib/components/ui/checkbox'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle
} from '@/lib/components/ui/dialog'
import { Input } from '@/lib/components/ui/input'
import { Label } from '@/lib/components/ui/label'
import { Select } from '@/lib/components/ui/select'
import { Switch } from '@/lib/components/ui/switch'
import { Textarea } from '@/lib/components/ui/textarea'
import { Toggle } from '@/lib/components/ui/toggle'
import type {
  GalleryGearEntity,
  GallerySettingsEntity
} from '@/lib/services/gallery/galleryEntities'
import { MAX_MEDIA_DESCRIPTION_LENGTH } from '@/lib/services/medias/constants'
import {
  STALE_PLACE_LOOKUP_MS,
  STALE_SUBJECT_LOOKUP_MS
} from '@/lib/services/medias/lookupStaleness'
import { isStorageFullMessage } from '@/lib/services/medias/storageFull'
import type {
  MediaDetailsEntity,
  MediaStorageSaveFileOutput
} from '@/lib/services/medias/types'
import {
  IucnCategory,
  MEDIA_PLACE_PRECISIONS,
  MEDIA_SUBJECT_CATEGORIES,
  MediaPlacePrecision,
  MediaSubjectCategory
} from '@/lib/types/database/gallery'
import { cn } from '@/lib/utils'
import type { FocalPoint } from '@/lib/utils/focalPoint'
import { formatDateTime } from '@/lib/utils/formatDate'

import { FocalPointPicker } from './focal-point-picker'
import {
  MediaDetailsDraft,
  PickedSubject,
  SharedSections,
  applySharedSections,
  diffDraft,
  draftFromDetails,
  effectiveDescription,
  subjectPatch
} from './mediaDetailsDraft'
import { SpeciesPickerDialog } from './species-picker-dialog'
import { SubjectSuggestions, TaxonPathLine } from './subject-suggestions'
import { capitalize } from './subjectChoices'

export interface MediaDetailsDialogItem {
  id: string
  mediaType: string
  url: string
  posterUrl?: string
  width: number
  height: number
  /** Frame count of an animated image; omitted for a still. */
  pages?: number
  /** The description (alt text) the composer holds for the item. */
  description: string
  decorative: boolean
  /** Owner details from `GET /api/v1/media/:id`; null when not loaded. */
  details: MediaDetailsEntity | null
  /**
   * The media's focal point (Mastodon `meta.focus`); null or absent is the
   * centre. Media details sets it with the focal point picker.
   */
  focus?: FocalPoint | null
  /**
   * The post the media is already published in. Its alt text is then saved as
   * an edit of that post (Mastodon's `media_attributes`), so it federates an
   * Update, instead of silently changing the media row behind it.
   */
  post?: {
    /** Client id of the status, as `PUT /api/v1/statuses/:id` takes it. */
    statusId: string
    /** The post's page, for the footer's "Open post" link; null when unknown. */
    href: string | null
    /**
     * The post still shows an earlier file of a photo edited "Gallery only".
     * A focal point is then measured on another image than the post's, so it
     * is saved on the media row only and never sent through the post.
     */
    showsEarlierFile?: boolean
  }
  /**
   * Why the focal point cannot be moved here, shown in place of the picker
   * (the composer editing a published post); absent when it can.
   */
  focusUnavailable?: string
  /**
   * Edit details for a photo added in Gallery and not posted yet: the footer
   * offers Post… and Delete (when the caller handles them) instead of a link to
   * a post.
   */
  unposted?: boolean
  /**
   * Add to gallery only: the file is still going up (or did not). The item has
   * no details to edit yet, and it is left out of "Add N to gallery".
   */
  upload?: {
    state: 'uploading' | 'failed'
    /** Why it failed. */
    error?: string
  }
}

export interface MediaDetailsSavedItem {
  id: string
  description: string
  decorative: boolean
  /** Fresh details from the server; absent when nothing was sent. */
  details?: MediaDetailsEntity
  /** The focal point now saved; absent when it was not changed. */
  focus?: FocalPoint | null
}

interface Props {
  items: MediaDetailsDialogItem[]
  initialId: string
  settings: GallerySettingsEntity | null
  onClose: () => void
  onSaved: (items: MediaDetailsSavedItem[]) => void
  /**
   * Owner details the dialog fetched without saving (subject suggestions, a
   * lookup retry), so the composer's tile and a reopened dialog agree. `patch`
   * holds only what this fetch is authoritative for, to be merged into the
   * composer's LATEST details (a slow suggestion must not put back the
   * statuses a retry replaced meanwhile); `details` is the whole entity, for
   * a composer that holds none for the item yet.
   */
  onDetailsRefreshed?: (
    id: string,
    patch: Partial<MediaDetailsEntity>,
    details: MediaDetailsEntity
  ) => void
  /** Ids whose suggestions the composer is still fetching. */
  suggestionsPending?: Record<string, true>
  /**
   * The signed-in owner's actor id. With it the dialog offers an Albums
   * section; without it there is none. Album changes are saved as they are
   * made, separately from Save details.
   */
  ownerId?: string
  /**
   * The photo editor saved (or reverted) an item: `media` is the fresh owner
   * entity, with the new url and size. The composer takes them over.
   */
  onMediaEdited?: (
    id: string,
    media: MediaStorageSaveFileOutput,
    posts: EditedPosts
  ) => void
  /**
   * Where the dialog is opened. `composer` (the default) is the post box's
   * upload flow. `gallery` is Edit details from the viewer or Select mode: the
   * title is "Edit details", a lone item has no "1 of 1" counter, and an item
   * with a `post` explains and routes its alt text through that post. `add` is
   * Add to gallery: the title is "Add to gallery" over the files being uploaded,
   * the strip shows each file's upload, an Apply to all row copies one photo's
   * subject, place or gear to the rest, and the primary action saves every
   * photo's details and then calls `onAdd`.
   */
  context?: 'composer' | 'gallery' | 'add'
  /**
   * Add to gallery: called with the ids of the uploaded photos once their
   * details are saved. The dialog closes when it resolves; when it rejects the
   * dialog stays open with the error so adding can be tried again.
   */
  onAdd?: (mediaIds: string[]) => Promise<void>
  /**
   * Add to gallery: true from the moment Add starts saving the details until
   * the photos are added, false again when saving or adding fails. While it is
   * true, leaving must not discard the uploads being added.
   */
  onAddPending?: (pending: boolean) => void
  /**
   * Add to gallery: the dialog was cancelled (after confirming, when anything
   * was edited). The caller removes what was uploaded; `onClose` is only for
   * after the photos were added.
   */
  onDiscard?: () => void
  /** Add to gallery: drops an upload that failed from the batch. */
  onRemoveItem?: (id: string) => void
  /**
   * The Albums section changed what an album holds for this item (saved on
   * the spot).
   */
  onAlbumsChange?: (mediaId: string) => void
  /** Edit details of an unposted photo: Post… (saves the details first). */
  onPostItem?: (id: string) => void
  /** Edit details of an unposted photo: Delete. */
  onDeleteItem?: (id: string) => void
}

const ADD_NEW_GEAR = '__add_new_gear__'

const NO_SUBJECT: PickedSubject = {
  name: '',
  scientificName: '',
  category: '',
  taxonKey: '',
  taxonPath: []
}

const PRECISION_LABELS: Record<MediaPlacePrecision, string> = {
  hidden: 'Hidden',
  country: 'Country',
  area: 'Area · 5 km',
  exact: 'Exact'
}

const isVideo = (item: Pick<MediaDetailsDialogItem, 'mediaType'>) =>
  item.mediaType.startsWith('video')

const formatTakenAt = (value: string): string => {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  // EXIF stores the camera's wall-clock time without a zone, so show it as
  // stored rather than shifting it into the viewer's zone.
  return formatDateTime(date, { timeZone: 'UTC' })
}

const EMPTY_DETAILS: MediaDetailsEntity = {
  subject: null,
  takenAt: null,
  camera: null,
  lens: null,
  exposure: null,
  place: null,
  inGallery: false,
  subjectSuggestions: null
}

type FetchedDetails = Record<
  string,
  { base: MediaDetailsEntity | null; value: MediaDetailsEntity }
>

/**
 * The details the dialog fetched itself (suggestions, a lookup retry) win over
 * the composer's, until the composer hands over newer ones.
 */
const resolveDetails = (
  entry: MediaDetailsDialogItem,
  fetched: FetchedDetails
): MediaDetailsEntity | null => {
  const own = fetched[entry.id]
  return own && own.base === entry.details ? own.value : entry.details
}

const mergeDetails = (
  base: MediaDetailsEntity | null,
  patch: Partial<MediaDetailsEntity>
): MediaDetailsEntity => ({ ...(base ?? EMPTY_DETAILS), ...patch })

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback

const IUCN_LABELS: Record<IucnCategory, string> = {
  CR: 'Critically Endangered',
  EN: 'Endangered',
  VU: 'Vulnerable',
  NT: 'Near Threatened',
  LC: 'Least Concern',
  DD: 'Data Deficient',
  NE: 'Not Evaluated',
  EW: 'Extinct in the Wild',
  EX: 'Extinct'
}

const Section: FC<{
  title: string
  aside?: ReactNode
  children: ReactNode
}> = ({ title, aside, children }) => (
  <section className="space-y-3 px-5 py-4">
    <div className="flex items-baseline justify-between gap-3">
      <h3 className="text-base font-semibold">{title}</h3>
      {aside}
    </div>
    {children}
  </section>
)

const Field: FC<{
  label: string
  htmlFor: string
  children: ReactNode
}> = ({ label, htmlFor, children }) => (
  <FormRow label={label} htmlFor={htmlFor} stacked className="p-0">
    {children}
  </FormRow>
)

const CheckRow: FC<{
  id: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
  children: ReactNode
}> = ({ id, checked, disabled, onChange, children }) => (
  <div className="flex items-center gap-2">
    <Checkbox
      id={id}
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
    />
    <Label htmlFor={id} className="text-sm font-normal">
      {children}
    </Label>
  </div>
)

const RetryLink: FC<{
  busy: boolean
  disabled?: boolean
  onRetry: () => void
}> = ({ busy, disabled = false, onRetry }) => (
  <Button
    type="button"
    variant="link"
    size="sm"
    disabled={busy || disabled}
    onClick={onRetry}
    className="h-auto p-0 text-xs"
  >
    {busy ? <Loader2 className="animate-spin" /> : null}
    Retry
  </Button>
)

/**
 * Owner-only state of the subject's IUCN check. The category itself is never
 * public; it only drives whether other people see the photo's place, so every
 * state that keeps the place hidden says so.
 */
const SubjectLookupStatus: FC<{
  subject: NonNullable<MediaDetailsEntity['subject']>
  hidePlaces: boolean
  /** Whether a retry can succeed: species lookups are on for this server. */
  canRetry: boolean
  retrying: boolean
  disabled: boolean
  error: string | null
  onRetry: () => void
  /** Opens the species picker; null when GBIF search is off. */
  onPick: (() => void) | null
}> = ({
  subject,
  hidePlaces,
  canRetry,
  retrying,
  disabled,
  error,
  onRetry,
  onPick
}) => {
  const retry = canRetry ? (
    <>
      {' · '}
      <RetryLink busy={retrying} disabled={disabled} onRetry={onRetry} />
    </>
  ) : null
  // Pending, failed, disabled or never checked: the fail-closed rule keeps
  // the place from everyone else meanwhile.
  const hiddenNote =
    hidePlaces && subject.threatStatus === 'unchecked' ? (
      <span className="block">
        The place stays hidden from other people until it’s checked.
      </span>
    ) : null

  let content: ReactNode = null
  if (subject.lookupStatus === 'pending') {
    content = (
      <>
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <span role="status">Checking IUCN status…</span>
          {subject.lookupStale ? retry : null}
        </span>
        {hiddenNote}
      </>
    )
  } else if (
    subject.lookupStatus === 'resolved' &&
    subject.iucnCategory !== null
  ) {
    content = (
      <>
        <span>
          {IUCN_LABELS[subject.iucnCategory]} ({subject.iucnCategory}) · IUCN
          Red List status via GBIF
        </span>
        {subject.threatStatus === 'threatened' && hidePlaces ? (
          <span className="block">
            Threatened: the place is hidden from other people.
          </span>
        ) : null}
      </>
    )
  } else if (
    subject.threatStatus === 'unchecked' &&
    (subject.lookupStatus === 'failed' ||
      subject.lookupStatus === 'no-match' ||
      subject.lookupStatus === 'resolved')
  ) {
    // GBIF answered, but not with one species it could vouch for: a common
    // name it cannot place, several species that share it, a genus or a
    // family, or an answer it could not read. The owner fixes it by picking
    // the species.
    const pick = onPick ? (
      <>
        {' '}
        <Button
          type="button"
          variant="link"
          size="sm"
          disabled={disabled}
          onClick={onPick}
          className="h-auto p-0 text-xs"
        >
          Pick the species
        </Button>{' '}
        to show it.
      </>
    ) : null
    content = (
      <span>
        {hidePlaces
          ? 'We couldn’t confirm the species, so the place stays hidden.'
          : 'We couldn’t confirm the species, so it has no IUCN status.'}
        {hidePlaces ? pick : null}
        {subject.lookupStatus === 'failed' ? retry : null}
      </span>
    )
  } else if (subject.threatStatus === 'unchecked') {
    // `disabled`, or a species-like subject that was never checked (null).
    content = (
      <>
        <span className="inline-flex flex-wrap items-center gap-1.5">
          Couldn’t check IUCN status
          {retry}
        </span>
        {hiddenNote}
      </>
    )
  }
  if (!content && !error) return null
  return (
    <div className="text-xs text-muted-foreground">
      {content}
      {error ? <Alert title={error} className="text-foreground mt-2" /> : null}
    </div>
  )
}

const PlaceLookupStatus: FC<{
  place: NonNullable<MediaDetailsEntity['place']> | null
  /** Whether a retry can succeed: place lookups are on for this server. */
  canRetry: boolean
  retrying: boolean
  disabled: boolean
  error: string | null
  onRetry: () => void
}> = ({ place, canRetry, retrying, disabled, error, onRetry }) => {
  const retry = canRetry ? (
    <>
      {' · '}
      <RetryLink busy={retrying} disabled={disabled} onRetry={onRetry} />
    </>
  ) : null
  const hasCoordinates =
    place !== null && place.latitude !== null && place.longitude !== null

  let content: ReactNode = null
  if (place?.lookupStatus === 'pending') {
    // Queued or running. Retry only once it has taken too long: a job lost to
    // a queue outage would otherwise leave this up for good.
    content = (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <span role="status">Looking up the place name…</span>
        {place.lookupStale ? retry : null}
      </span>
    )
  } else if (
    canRetry &&
    (place?.lookupStatus === 'failed' ||
      (hasCoordinates && place?.lookupStatus === 'disabled'))
  ) {
    content = (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        Couldn’t look up the place name{retry}
      </span>
    )
  } else if (canRetry && hasCoordinates && place?.lookupStatus === null) {
    // Coordinates whose lookup was never queued: saved before lookups
    // existed. (A point set or moved since is `pending` until its job runs.)
    content = (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        The place name hasn’t been looked up{retry}
      </span>
    )
  }
  if (!content && !error) return null
  return (
    <div className="text-xs text-muted-foreground">
      {content}
      {error ? <Alert title={error} className="text-foreground mt-2" /> : null}
    </div>
  )
}

// While a lookup is under way the dialog reads the media again, a few times
// and a few seconds apart: the composer's copy is the one the upload or save
// answered with, from before the job ran. Each pending state (a new upload, a
// Retry: each stamps a new lookup time) gets its own budget of reads.
const LOOKUP_REFRESH_ATTEMPTS = 4
const LOOKUP_REFRESH_DELAY_MS = 3_000

const isLookupUnderWay = (details: MediaDetailsEntity | null) =>
  (details?.place?.lookupStatus === 'pending' && !details.place.lookupStale) ||
  (details?.subject?.lookupStatus === 'pending' && !details.subject.lookupStale)

type LookupKind = 'subject' | 'place'
const STALE_LOOKUP_MS: Record<LookupKind, number> = {
  subject: STALE_SUBJECT_LOOKUP_MS,
  place: STALE_PLACE_LOOKUP_MS
}

// When a pending, not yet stale lookup of `kind` turns stale (epoch ms), or
// null. No lookup time means the server already decided.
const staleTimeOf = (
  details: MediaDetailsEntity | null,
  kind: LookupKind
): number | null => {
  const lookup = details?.[kind]
  if (lookup?.lookupStatus !== 'pending' || lookup.lookupStale) return null
  const at = lookup.lookupAt ? Date.parse(lookup.lookupAt) : NaN
  return Number.isNaN(at) ? null : at + STALE_LOOKUP_MS[kind]
}

// The pending state the budget of reads belongs to.
const pendingStateKey = (details: MediaDetailsEntity | null) =>
  (['subject', 'place'] as const)
    .map((kind) =>
      details?.[kind]?.lookupStatus === 'pending'
        ? `${kind}@${details[kind]?.lookupAt ?? ''}`
        : ''
    )
    .join('|')

/**
 * The lookups that have been pending for longer than they should, marked
 * stale as the server would mark them on its next read, so Retry shows in a
 * dialog that has stopped reading. Unchanged when none are.
 */
const withClientStaleness = (
  details: MediaDetailsEntity,
  now: number
): MediaDetailsEntity => {
  let next = details
  for (const kind of ['subject', 'place'] as const) {
    const staleAt = staleTimeOf(next, kind)
    const lookup = next[kind]
    if (staleAt === null || staleAt > now || !lookup) continue
    next = { ...next, [kind]: { ...lookup, lookupStale: true } }
  }
  return next
}

/** "3 photos", "2 videos" or "5 items" for the files of Add to gallery. */
const describeCount = (items: Pick<MediaDetailsDialogItem, 'mediaType'>[]) => {
  const videos = items.filter(isVideo).length
  const noun =
    videos === 0 ? 'photo' : videos === items.length ? 'video' : 'item'
  return `${items.length} ${noun}${items.length === 1 ? '' : 's'}`
}

function withoutKey<T>(record: Record<string, T>, key: string) {
  const { [key]: _removed, ...rest } = record
  return rest
}

export const MediaDetailsDialog: FC<Props> = ({
  items,
  initialId,
  settings,
  onClose,
  onSaved,
  onDetailsRefreshed,
  suggestionsPending = {},
  ownerId,
  onMediaEdited,
  context = 'composer',
  onAdd,
  onAddPending,
  onDiscard,
  onAlbumsChange,
  onRemoveItem,
  onPostItem,
  onDeleteItem
}) => {
  const uid = useId()
  // Details the dialog fetched itself; each is only used while the details the
  // composer holds for the item are still the ones it was fetched against.
  const [fetched, setFetched] = useState<FetchedDetails>({})
  // `items` is recomputed by the parent while the dialog is open (uploads
  // finish, attachments are removed), so items we have not edited yet fall back
  // to a seed derived from the current `items` instead of a one-time snapshot.
  // Photos saved from the editor show their new file at once, even before the
  // parent hands over updated items, with the focal point the server chose
  // for that file.
  const [editedFiles, setEditedFiles] = useState<
    Record<
      string,
      Pick<MediaDetailsDialogItem, 'url' | 'width' | 'height' | 'focus'>
    >
  >({})
  // A posted photo edited here: whether its post now shows an earlier file
  // (the edit was kept out of it, "Gallery only") or the new one.
  const [postFileAfterEdit, setPostFileAfterEdit] = useState<
    Record<string, 'earlier' | 'live'>
  >({})
  const showsEarlierFileOf = (entry: MediaDetailsDialogItem) =>
    entry.post
      ? postFileAfterEdit[entry.id]
        ? postFileAfterEdit[entry.id] === 'earlier'
        : Boolean(entry.post.showsEarlierFile)
      : false
  const seeds = useMemo<Record<string, MediaDetailsDraft>>(
    () =>
      Object.fromEntries(
        items.map((entry) => [
          entry.id,
          draftFromDetails(
            entry.description,
            entry.decorative,
            resolveDetails(entry, fetched),
            (editedFiles[entry.id]
              ? editedFiles[entry.id].focus
              : entry.focus) ?? null
          )
        ])
      ),
    [items, fetched, editedFiles]
  )
  const [savedOriginals, setOriginals] = useState<
    Record<string, MediaDetailsDraft>
  >({})
  // Only the fields the user changed, per item. Everything else keeps following
  // the seed, so details that arrive late (EXIF read) are neither shown as
  // blanks nor sent back as nulls on Save.
  const [editedDrafts, setDrafts] = useState<
    Record<string, Partial<MediaDetailsDraft>>
  >({})
  const originals = useMemo(
    () => ({ ...seeds, ...savedOriginals }),
    [seeds, savedOriginals]
  )
  const drafts = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(originals).map(([id, original]) => [
          id,
          { ...original, ...editedDrafts[id] }
        ])
      ) as Record<string, MediaDetailsDraft>,
    [originals, editedDrafts]
  )
  const [selectedId, setSelectedId] = useState(initialId)
  const [shared, setShared] = useState<SharedSections>({
    gallery: false,
    gear: false,
    place: false,
    subject: false
  })
  const isAdd = context === 'add'
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)
  // Add to gallery: an album was changed from here, so cancelling asks first
  // (the uploads leave those albums too).
  const [albumsChanged, setAlbumsChanged] = useState(false)
  const [gears, setGears] = useState<GalleryGearEntity[]>([])
  const [gearError, setGearError] = useState<string | null>(null)
  const [addingGear, setAddingGear] = useState<'camera' | 'lens' | null>(null)
  const [newGearName, setNewGearName] = useState('')
  const [gearSaving, setGearSaving] = useState(false)
  const [describing, setDescribing] = useState(false)
  const [describeError, setDescribeError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [suggesting, setSuggesting] = useState<Record<string, true>>({})
  // Keyed by item id: a request that settles after the owner moved on must
  // not show its error on the photo now open.
  const [suggestErrors, setSuggestErrors] = useState<Record<string, string>>({})
  const [pickerOpen, setPickerOpen] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  // Per item, which Retry is running: one item's retry is not another's.
  const [retrying, setRetrying] = useState<Record<string, 'subject' | 'place'>>(
    {}
  )
  // Shown beside the Retry that failed, not the other one.
  const [retryErrors, setRetryErrors] = useState<
    Record<string, { kind: 'subject' | 'place'; message: string }>
  >({})
  // The items as of the latest render, for requests that finish later than
  // the render that started them.
  const itemsRef = useRef(items)
  useEffect(() => {
    itemsRef.current = items
  }, [items])

  // The selected item can disappear (removed or failed upload); clamp.
  const foundIndex = items.findIndex((entry) => entry.id === selectedId)
  const index = Math.max(0, foundIndex)
  const listedItem: MediaDetailsDialogItem | undefined = items[index]
  const item = useMemo(
    () =>
      listedItem && editedFiles[listedItem.id]
        ? { ...listedItem, ...editedFiles[listedItem.id] }
        : listedItem,
    [listedItem, editedFiles]
  )
  const total = items.length
  // Add to gallery: a file's id changes when its upload finishes (a temporary
  // id gives way to the media id). The dialog stays on the same position.
  const lastIndexRef = useRef(0)
  useEffect(() => {
    if (!isAdd) return
    if (foundIndex === -1 && items.length > 0) {
      setSelectedId(items[Math.min(lastIndexRef.current, items.length - 1)].id)
    } else if (foundIndex >= 0) {
      lastIndexRef.current = foundIndex
    }
  }, [isAdd, foundIndex, items])
  const suggestError = item ? (suggestErrors[item.id] ?? null) : null
  const retryError = item ? (retryErrors[item.id] ?? null) : null

  useEffect(() => {
    let active = true
    getGalleryGears()
      .then((result) => {
        if (active) setGears(result)
      })
      .catch((error) => {
        if (active) setGearError(errorMessage(error, 'Failed to load gear.'))
      })
    return () => {
      active = false
    }
  }, [])

  const handleMediaEdited = (
    id: string,
    media: MediaStorageSaveFileOutput,
    posts: EditedPosts
  ) => {
    setEditedFiles((current) => ({
      ...current,
      [id]: {
        url: media.url,
        width: media.meta.original.width,
        height: media.meta.original.height,
        focus: media.meta.focus ?? null
      }
    }))
    // The new file comes with its own focal point (a crop or turn moves it on
    // the server): a point picked or saved on the frame it replaced is
    // dropped, so the picker shows the new file's point and Save never sends
    // one measured on another frame.
    const fileFocus = media.meta.focus ?? null
    setDrafts((current) => {
      if (!current[id] || !('focus' in current[id])) return current
      const { focus: _staleFocus, ...rest } = current[id]
      return { ...current, [id]: rest }
    })
    setOriginals((current) =>
      current[id]
        ? { ...current, [id]: { ...current[id], focus: fileFocus } }
        : current
    )
    if (itemsRef.current.find((entry) => entry.id === id)?.post) {
      setPostFileAfterEdit((current) => ({
        ...current,
        [id]: postShowsEditedFile(posts) ? 'live' : 'earlier'
      }))
    }
    if (media.details) {
      const fresh = media.details
      const base = itemsRef.current.find((entry) => entry.id === id)
      setFetched((current) => ({
        ...current,
        [id]: { base: base?.details ?? null, value: fresh }
      }))
    }
    onMediaEdited?.(id, media, posts)
  }

  const patchDraft = useCallback(
    (patch: Partial<MediaDetailsDraft>) => {
      if (!item) return
      const id = item.id
      setDrafts((current) => ({
        ...current,
        [id]: { ...current[id], ...patch }
      }))
    },
    [item]
  )

  const previousButtonRef = useRef<HTMLButtonElement>(null)
  const nextButtonRef = useRef<HTMLButtonElement>(null)
  const focusAfterNavRef = useRef<RefObject<HTMLButtonElement | null> | null>(
    null
  )
  useEffect(() => {
    focusAfterNavRef.current?.current?.focus()
    focusAfterNavRef.current = null
  }, [selectedId])

  const goTo = (next: number) => {
    const target = items[next]
    if (!target) return
    // The button that was just used is about to be disabled at the end of the
    // list; hand focus to its sibling so it does not fall back to the body.
    // Applied after the render, once the sibling is enabled.
    if (next === 0) focusAfterNavRef.current = nextButtonRef
    else if (next === items.length - 1) {
      focusAfterNavRef.current = previousButtonRef
    }
    setDescribeError(null)
    setAddingGear(null)
    setSelectedId(target.id)
  }

  // Reads the selected media again while one of its lookups is under way, so
  // a name or IUCN status the job wrote since shows up without a Retry. The
  // budget is per item and pending state; a failed read still counts and the
  // next one follows.
  const refreshAttempts = useRef<Record<string, number>>({})
  const [refreshTick, setRefreshTick] = useState(0)
  // A ref, so a parent that passes a new callback each render does not
  // restart the wait.
  const onDetailsRefreshedRef = useRef(onDetailsRefreshed)
  useEffect(() => {
    onDetailsRefreshedRef.current = onDetailsRefreshed
  }, [onDetailsRefreshed])
  const itemId = item?.id
  const shownDetails = item ? resolveDetails(item, fetched) : null
  const underWay = isLookupUnderWay(shownDetails)
  const budgetKey =
    itemId && underWay ? `${itemId}#${pendingStateKey(shownDetails)}` : null
  useEffect(() => {
    if (!itemId || !budgetKey) return
    const id = itemId
    const attempts = refreshAttempts.current[budgetKey] ?? 0
    if (attempts >= LOOKUP_REFRESH_ATTEMPTS) return
    let active = true
    const timer = setTimeout(
      async () => {
        refreshAttempts.current[budgetKey] = attempts + 1
        try {
          const media = await getMedia(id)
          if (!active || !media.details) return
          const value = withClientStaleness(media.details, Date.now())
          const latest = itemsRef.current.find((entry) => entry.id === id)
          if (!latest) return
          setFetched((existing) => ({
            ...existing,
            [id]: { base: latest.details, value }
          }))
          // Only the lookups' results: suggestions fetched meanwhile stay.
          onDetailsRefreshedRef.current?.(
            id,
            { subject: value.subject, place: value.place },
            value
          )
        } catch {
          // Best effort: the next read (or Retry) may do better.
        } finally {
          if (active) setRefreshTick((tick) => tick + 1)
        }
      },
      attempts === 0 ? 0 : LOOKUP_REFRESH_DELAY_MS
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [itemId, budgetKey, refreshTick])

  // Once a pending lookup is older than the stale limit, it is marked stale
  // here, so Retry shows without reopening the dialog even after the reads
  // above have run out.
  const subjectStaleAt = staleTimeOf(shownDetails, 'subject')
  const placeStaleAt = staleTimeOf(shownDetails, 'place')
  const staleAt =
    subjectStaleAt === null
      ? placeStaleAt
      : placeStaleAt === null
        ? subjectStaleAt
        : Math.min(subjectStaleAt, placeStaleAt)
  useEffect(() => {
    if (!itemId || staleAt === null) return
    const id = itemId
    const timer = setTimeout(
      () => {
        const latest = itemsRef.current.find((entry) => entry.id === id)
        if (!latest) return
        setFetched((existing) => {
          const details = resolveDetails(latest, existing)
          if (!details) return existing
          const value = withClientStaleness(details, Date.now())
          if (value === details) return existing
          return { ...existing, [id]: { base: latest.details, value } }
        })
      },
      Math.max(0, staleAt - Date.now())
    )
    return () => clearTimeout(timer)
  }, [itemId, staleAt])

  if (!item) return null
  const draft = drafts[item.id]
  const video = isVideo(item)
  // What Add to gallery would lose by cancelling: anything the owner typed or
  // chose, or already saved to the uploads (photo edits included).
  const hasEdits =
    Object.values(editedDrafts).some(
      (edited) => Object.keys(edited).length > 0
    ) ||
    Object.keys(savedOriginals).length > 0 ||
    Object.keys(editedFiles).length > 0 ||
    albumsChanged ||
    Boolean(shared.subject || shared.gear || shared.place)
  const requestClose = () => {
    if (!isAdd) {
      onClose()
      return
    }
    if (saving) return
    if (hasEdits) setConfirmingDiscard(true)
    else (onDiscard ?? onClose)()
  }
  // The photos Add N to gallery adds: the ones that finished uploading.
  const addable = items.filter((entry) => !entry.upload)
  const uploadingCount = items.filter(
    (entry) => entry.upload?.state === 'uploading'
  ).length
  const failedCount = items.filter(
    (entry) => entry.upload?.state === 'failed'
  ).length

  const onRegenerate = async () => {
    const targetId = item.id
    setDescribing(true)
    setDescribeError(null)
    try {
      const text = await describeMedia(targetId)
      setDrafts((current) => ({
        ...current,
        [targetId]: {
          ...current[targetId],
          description: text.slice(0, MAX_MEDIA_DESCRIPTION_LENGTH),
          decorative: false
        }
      }))
    } catch (error) {
      setDescribeError(errorMessage(error, 'Failed to generate a description.'))
    } finally {
      setDescribing(false)
    }
  }

  const onSuggest = async () => {
    const target = item
    setSuggesting((current) => ({ ...current, [target.id]: true }))
    setSuggestErrors((current) => withoutKey(current, target.id))
    try {
      const suggestions = await suggestMediaSubjects(target.id)
      // The model can take seconds; a Retry may have refreshed the item
      // meanwhile. Merge only the suggestions into the details as they are
      // NOW, never into the ones captured when Suggest was clicked.
      const patch = { subjectSuggestions: suggestions }
      const latest =
        itemsRef.current.find((entry) => entry.id === target.id) ?? target
      setFetched((current) => ({
        ...current,
        [target.id]: {
          base: latest.details,
          value: mergeDetails(resolveDetails(latest, current), patch)
        }
      }))
      onDetailsRefreshed?.(
        target.id,
        patch,
        mergeDetails(latest.details, patch)
      )
    } catch (error) {
      setSuggestErrors((current) => ({
        ...current,
        [target.id]: errorMessage(error, 'Subjects could not be suggested.')
      }))
    } finally {
      setSuggesting((current) => {
        const { [target.id]: _done, ...rest } = current
        return rest
      })
    }
  }

  const onRetryLookups = async (kind: 'subject' | 'place') => {
    const target = item
    setRetrying((current) => ({ ...current, [target.id]: kind }))
    setRetryErrors((current) => withoutKey(current, target.id))
    // A Retry starts the reads afresh, whatever the last pending state used.
    for (const key of Object.keys(refreshAttempts.current)) {
      if (key.startsWith(`${target.id}#`)) delete refreshAttempts.current[key]
    }
    try {
      // The server's answer is the whole, current entity.
      const value = await retryMediaLookups(target.id, { kind })
      const latest =
        itemsRef.current.find((entry) => entry.id === target.id) ?? target
      setFetched((current) => ({
        ...current,
        [target.id]: { base: latest.details, value }
      }))
      onDetailsRefreshed?.(target.id, value, value)
      setRefreshTick((tick) => tick + 1)
    } catch (error) {
      setRetryErrors((current) => ({
        ...current,
        [target.id]: {
          kind,
          message: errorMessage(error, 'Failed to retry the check.')
        }
      }))
    } finally {
      setRetrying((current) => {
        const { [target.id]: _done, ...rest } = current
        return rest
      })
    }
  }

  const applySubjectTo = (picked: PickedSubject, everyItem: boolean) => {
    const patch = subjectPatch(picked)
    setDrafts((current) => {
      const next = { ...current }
      const targets = everyItem ? items.map((entry) => entry.id) : [item.id]
      for (const id of targets) next[id] = { ...next[id], ...patch }
      return next
    })
  }

  const onAddGear = async () => {
    const name = newGearName.trim()
    if (!addingGear || !name) return
    setGearSaving(true)
    setGearError(null)
    try {
      const gear = await createGalleryGear({ kind: addingGear, name })
      setGears((current) => [...current, gear])
      patchDraft(
        addingGear === 'camera'
          ? { cameraGearId: gear.id }
          : { lensGearId: gear.id }
      )
      setAddingGear(null)
      setNewGearName('')
    } catch (error) {
      setGearError(errorMessage(error, 'Failed to save gear.'))
    } finally {
      setGearSaving(false)
    }
  }

  const onSave = async (afterSave?: () => void) => {
    setSaving(true)
    setSaveError(null)
    if (isAdd) onAddPending?.(true)
    const savedById = new Map<string, MediaDetailsSavedItem>()
    const savedNow: Record<string, MediaDetailsDraft> = {}
    const failures: string[] = []
    const labelOf = (target: MediaDetailsDialogItem) =>
      target.id === item.id ? 'this item' : `item ${items.indexOf(target) + 1}`
    // A posted item's alt text is part of its post: it is saved as an edit of
    // that post (Mastodon's `media_attributes`), which also federates an
    // Update, and never through the media row alone. Everything else on the
    // item stays local to the media row. Edits are sent once per post, after
    // the media rows, so several photos of one post are one edit and one
    // Update for followers, as in the composer.
    // A focal point is the post's attachment as much as its alt text is: a
    // posted item's new one goes to the media row (gallery tiles and album
    // covers read it there) and through the same post edit, so the post's own
    // crops follow.
    interface PostEdit {
      target: MediaDetailsDialogItem
      effective: MediaDetailsDraft
      original: MediaDetailsDraft
      /** Absent when the alt text did not change. */
      description?: string
      /** Absent when the focal point is not sent through the post. */
      focus?: string
      /** The focal point changed (the media row took it in any case). */
      focusChanged: boolean
      updated: Awaited<ReturnType<typeof updateMediaDetails>> | null
    }
    const postEdits = new Map<string, PostEdit[]>()
    // Add to gallery saves the photos that went up; a failed upload has nothing
    // to save.
    const targets = isAdd ? addable : items
    for (const target of targets) {
      const effective = applySharedSections(drafts[target.id], draft, shared)
      const original = originals[target.id]
      const fields = diffDraft(original, effective)
      const decorativeChanged = original.decorative !== effective.decorative
      if (Object.keys(fields).length === 0 && !decorativeChanged) continue
      // A focal point goes through the post only when the post shows the file
      // it was measured on.
      const focusViaPost =
        fields.focus !== undefined && !showsEarlierFileOf(target)
      const postStatusId =
        fields.description !== undefined || focusViaPost
          ? target.post?.statusId
          : undefined
      // The post edit carries what goes through the post. A focal point sent
      // there reaches the media row too when the post shows the live file
      // (the status route writes it), and must not when the post shows an
      // earlier file (the point was measured on that file, not the row's).
      const {
        description: postedDescription,
        focus: postedFocus,
        ...localFields
      } = fields
      const mediaFields =
        postStatusId === undefined
          ? fields
          : {
              ...localFields,
              ...(focusViaPost || postedFocus === undefined
                ? {}
                : { focus: postedFocus })
            }
      let updated: Awaited<ReturnType<typeof updateMediaDetails>> | null = null
      try {
        if (Object.keys(mediaFields).length > 0) {
          updated = await updateMediaDetails(target.id, mediaFields)
        }
      } catch (error) {
        failures.push(
          `Could not save ${labelOf(target)}: ${errorMessage(error, 'Failed to save media details.')}`
        )
        break
      }
      if (postStatusId !== undefined) {
        const group = postEdits.get(postStatusId) ?? []
        group.push({
          target,
          effective,
          original,
          ...(fields.description !== undefined
            ? { description: postedDescription ?? '' }
            : {}),
          ...(focusViaPost ? { focus: fields.focus } : {}),
          focusChanged: fields.focus !== undefined,
          updated
        })
        postEdits.set(postStatusId, group)
        continue
      }
      savedById.set(target.id, {
        id: target.id,
        // The row's description is only authoritative when this save sent
        // one to it; otherwise keep what the composer already shows.
        description:
          updated && fields.description !== undefined
            ? (updated.description ?? '')
            : (effectiveDescription(effective) ?? ''),
        decorative: effective.decorative,
        details: updated?.details,
        ...(fields.focus !== undefined ? { focus: effective.focus } : {})
      })
      savedNow[target.id] = effective
    }
    for (const [statusId, group] of postEdits) {
      try {
        await updateNote({
          statusId,
          mediaAttributes: group.map((edit) => ({
            id: edit.target.id,
            ...(edit.description !== undefined
              ? { description: edit.description }
              : {}),
            ...(edit.focus !== undefined ? { focus: edit.focus } : {})
          }))
        })
        for (const edit of group) {
          savedById.set(edit.target.id, {
            id: edit.target.id,
            description: effectiveDescription(edit.effective) ?? '',
            decorative: edit.effective.decorative,
            details: edit.updated?.details,
            ...(edit.focusChanged ? { focus: edit.effective.focus } : {})
          })
          savedNow[edit.target.id] = edit.effective
        }
      } catch (error) {
        // The details went through but the post edit did not: the caller still
        // learns of the details, with the alt text it had.
        for (const edit of group) {
          if (!edit.updated) continue
          savedById.set(edit.target.id, {
            id: edit.target.id,
            description: effectiveDescription(edit.original) ?? '',
            decorative: edit.original.decorative,
            details: edit.updated.details,
            // Only a focal point that went to the media row is saved; one
            // sent through the failed post edit reached nothing.
            ...(edit.focusChanged && edit.focus === undefined
              ? { focus: edit.effective.focus }
              : {})
          })
        }
        failures.push(
          `Could not save ${group.map((edit) => labelOf(edit.target)).join(', ')}: ${errorMessage(error, 'Failed to save media details.')}`
        )
      }
    }
    const saved = targets.flatMap((target) => {
      const entry = savedById.get(target.id)
      return entry ? [entry] : []
    })
    const failure = failures.length > 0 ? failures.join(' ') : null
    if (saved.length > 0) onSaved(saved)
    if (!failure && isAdd) {
      try {
        await onAdd?.(targets.map((target) => target.id))
      } catch (error) {
        // The details are saved; only adding failed, so Add can be pressed
        // again without sending them twice.
        setOriginals((current) => ({ ...current, ...savedNow }))
        setDrafts((current) => {
          const next = { ...current }
          for (const id of Object.keys(savedNow)) delete next[id]
          return next
        })
        setSaving(false)
        setSaveError(errorMessage(error, 'Could not add to your gallery.'))
        onAddPending?.(false)
        return
      }
    }
    setSaving(false)
    if (failure) {
      // Only the saved items get a new baseline; the failed item and the ones
      // after it keep the user's unsaved drafts so Save can simply be retried.
      setOriginals((current) => ({ ...current, ...savedNow }))
      setDrafts((current) => {
        const next = { ...current }
        for (const id of Object.keys(savedNow)) delete next[id]
        return next
      })
      setSaveError(failure)
      if (isAdd) onAddPending?.(false)
      return
    }
    if (afterSave) afterSave()
    else onClose()
  }

  // Retired gear is out of the pickers, except the one this media already
  // carries: hiding it would make the select read as "none" and a save would
  // silently clear it.
  const cameras = gears.filter(
    (g) => g.kind === 'camera' && (!g.retiredAt || g.id === draft.cameraGearId)
  )
  const lenses = gears.filter(
    (g) => g.kind === 'lens' && (!g.retiredAt || g.id === draft.lensGearId)
  )
  const withCurrent = (
    list: GalleryGearEntity[],
    currentId: string,
    currentName: string | undefined
  ) =>
    currentId && currentName && !list.some((g) => g.id === currentId)
      ? [
          ...list,
          { id: currentId, name: currentName } as Pick<
            GalleryGearEntity,
            'id' | 'name'
          >
        ]
      : list

  const details = resolveDetails(item, fetched)
  const exposure = details?.exposure
  const exposureChips = [
    exposure?.focalLengthMm ? `${exposure.focalLengthMm} mm` : null,
    exposure?.aperture ? `f/${exposure.aperture}` : null,
    exposure?.exposureTime ? `${exposure.exposureTime} s` : null,
    exposure?.iso ? `ISO ${exposure.iso}` : null
  ].filter((chip): chip is string => chip !== null)
  const hasFilePlace =
    details?.place?.latitude != null && details?.place?.longitude != null
  const precision: MediaPlacePrecision =
    draft.placePrecision || settings?.defaultPlacePrecision || 'hidden'

  // Smart subjects: the model's candidates, when the server and the author's
  // setting allow them, and GBIF search when species lookups are on.
  const canSuggest =
    Boolean(settings?.subjectSuggestionsAvailable) &&
    settings?.subjectSuggestionMode === 'model'
  const canSearch = settings?.speciesLookupsAvailable === true
  const suggestions: SubjectSuggestionsEntity | null = canSuggest
    ? (details?.subjectSuggestions ?? null)
    : null
  const isSuggesting = Boolean(
    suggesting[item.id] || suggestionsPending[item.id]
  )
  const hasAssist = canSuggest || canSearch
  const showManual = !hasAssist || manualOpen
  const subjectPath = draft.subjectTaxonPath
  const showPathLine =
    subjectPath.length > 0 || (hasAssist && draft.subjectScientificName !== '')

  // The lookup status belongs to the subject as saved, so it is only shown
  // while the draft still holds that subject.
  const savedSubject = originals[item.id]
  const subjectUnchanged =
    draft.subjectName === savedSubject.subjectName &&
    draft.subjectScientificName === savedSubject.subjectScientificName &&
    draft.subjectTaxonKey === savedSubject.subjectTaxonKey &&
    // The category too: the server resets the lookup when it changes.
    draft.subjectCategory === savedSubject.subjectCategory
  const subjectStatus = subjectUnchanged ? (details?.subject ?? null) : null
  const placeStatus = details?.place ?? null

  const idFor = (name: string) => `${uid}-${name}`
  const descriptionLength = draft.description.length

  const gearSelect = (
    kind: 'camera' | 'lens',
    label: string,
    value: string,
    list: Pick<GalleryGearEntity, 'id' | 'name'>[]
  ) => (
    <Field label={label} htmlFor={idFor(kind)}>
      <Select
        id={idFor(kind)}
        value={value}
        onChange={(event) => {
          if (event.target.value === ADD_NEW_GEAR) {
            setAddingGear(kind)
            setNewGearName('')
            return
          }
          setAddingGear(null)
          patchDraft(
            kind === 'camera'
              ? { cameraGearId: event.target.value }
              : { lensGearId: event.target.value }
          )
        }}
      >
        <option value="">None</option>
        {list.map((gear) => (
          <option key={gear.id} value={gear.id}>
            {gear.name}
          </option>
        ))}
        <option value={ADD_NEW_GEAR}>Add new…</option>
      </Select>
      {addingGear === kind ? (
        <div className="flex items-center gap-2 pt-1">
          <Input
            aria-label={`New ${kind} name`}
            placeholder={kind === 'camera' ? 'Camera name' : 'Lens name'}
            value={newGearName}
            onChange={(event) => setNewGearName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              void onAddGear()
            }}
          />
          <Button
            type="button"
            size="sm"
            disabled={gearSaving || !newGearName.trim()}
            onClick={() => void onAddGear()}
          >
            {gearSaving ? <Loader2 className="animate-spin" /> : null}
            Add
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setAddingGear(null)}
          >
            Cancel
          </Button>
        </div>
      ) : null}
    </Field>
  )

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) requestClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className={cn(
          'flex max-h-[92dvh] flex-col gap-0 overflow-hidden p-0 rounded-none border-overlay-border',
          // Below md: a bottom sheet, which moves like one. From md: a centred
          // two-column dialog.
          'top-auto bottom-0 left-0 max-w-full translate-x-0 translate-y-0 sm:max-w-full',
          'max-md:data-[state=open]:slide-in-from-bottom-4 max-md:data-[state=open]:animation-duration-(--motion-slow)',
          'md:top-[50%] md:bottom-auto md:left-[50%] md:max-w-[1040px] md:translate-x-[-50%] md:translate-y-[-50%] md:max-h-[88dvh] md:sm:max-w-[1040px]'
        )}
      >
        <DialogDescription className="sr-only">
          {isAdd
            ? 'Add the files you chose to your gallery. Review the description, subject, gear and place of each one. Only you can see them until you post them.'
            : 'Review the description, subject, gear and place of each media item.'}
        </DialogDescription>
        <header className="flex items-center gap-3 border-b px-5 py-3">
          <DialogTitle className="text-base">
            {isAdd
              ? 'Add to gallery'
              : context === 'gallery'
                ? 'Edit details'
                : video
                  ? 'Video details'
                  : 'Media details'}
          </DialogTitle>
          {isAdd ? (
            <span className="text-sm text-muted-foreground">
              {describeCount(items)}
            </span>
          ) : context === 'gallery' && total === 1 ? null : (
            <span className="text-sm text-muted-foreground">
              {index + 1} of {total}
            </span>
          )}
          <div className="ml-auto flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              ref={previousButtonRef}
              aria-label="Previous item"
              disabled={index === 0}
              onClick={() => goTo(index - 1)}
            >
              <ChevronLeft />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              ref={nextButtonRef}
              aria-label="Next item"
              disabled={index === total - 1}
              onClick={() => goTo(index + 1)}
            >
              <ChevronRight />
            </Button>
            <DialogClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Close"
                disabled={saving}
              >
                <X />
              </Button>
            </DialogClose>
          </div>
        </header>

        <div className="grid min-h-0 flex-1 overflow-y-auto md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] md:overflow-hidden">
          <div className="min-w-0 space-y-3 bg-muted/40 p-5 md:overflow-y-auto">
            <div className="relative flex items-center justify-center overflow-hidden rounded-none bg-muted">
              {item.upload ? (
                <div
                  data-testid="upload-overlay"
                  className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/45 px-4 text-center text-sm font-medium text-white"
                >
                  {item.upload.state === 'uploading' ? (
                    <>
                      <Loader2
                        className="size-6 animate-spin"
                        aria-hidden="true"
                      />
                      <span role="status">Uploading…</span>
                    </>
                  ) : (
                    <>
                      <TriangleAlert className="size-6" aria-hidden="true" />
                      <span>Upload failed</span>
                      {isStorageFullMessage(item.upload.error ?? '') ? (
                        <span>
                          <StorageFullText>
                            {item.upload.error ?? ''}
                          </StorageFullText>
                        </span>
                      ) : null}
                    </>
                  )}
                </div>
              ) : null}
              {video ? (
                <video
                  key={item.id}
                  controls
                  src={item.url}
                  poster={item.posterUrl}
                  className="max-h-[50dvh] w-full object-contain"
                />
              ) : item.upload ? (
                // Still uploading (or failed): there is no media to edit yet.
                <img
                  src={item.url}
                  alt={
                    effectiveDescription(draft) ??
                    `Preview of item ${index + 1}`
                  }
                  className="max-h-[50dvh] w-full object-contain"
                />
              ) : (
                <PhotoEditPreview
                  key={item.id}
                  item={{ ...item, details }}
                  onEdited={handleMediaEdited}
                >
                  <img
                    src={item.url}
                    alt={
                      effectiveDescription(draft) ??
                      `Preview of item ${index + 1}`
                    }
                    className="max-h-[50dvh] w-full object-contain"
                  />
                </PhotoEditPreview>
              )}
            </div>
            {total > 1 ? (
              <ul className="flex gap-2 overflow-x-auto p-1" aria-label="Items">
                {items.map((thumb, thumbIndex) => (
                  <li key={thumb.id} className="shrink-0">
                    <button
                      type="button"
                      aria-label={`Item ${thumbIndex + 1}${
                        thumb.upload?.state === 'uploading'
                          ? ', uploading'
                          : thumb.upload?.state === 'failed'
                            ? ', upload failed'
                            : ''
                      }`}
                      aria-current={thumbIndex === index ? 'true' : undefined}
                      onClick={() => goTo(thumbIndex)}
                      className={cn(
                        'relative block size-14 rounded-none bg-muted bg-cover bg-center',
                        thumbIndex === index
                          ? 'outline-2 outline-offset-2 outline-primary'
                          : 'opacity-80 hover:opacity-100'
                      )}
                      style={{
                        backgroundImage: `url("${editedFiles[thumb.id]?.url || thumb.posterUrl || thumb.url}")`
                      }}
                    >
                      {isVideo(thumb) ? (
                        <span className="absolute right-1 bottom-1 flex size-4 items-center justify-center rounded-full bg-black/60 text-white">
                          <Play className="size-2.5 fill-current" />
                        </span>
                      ) : null}
                      {thumb.upload ? (
                        <span
                          data-testid={`upload-${thumb.upload.state}`}
                          aria-hidden="true"
                          className="absolute inset-0 flex items-center justify-center rounded-none bg-black/50 text-white"
                        >
                          {thumb.upload.state === 'uploading' ? (
                            <Loader2 className="size-5 animate-spin" />
                          ) : (
                            <TriangleAlert className="size-5" />
                          )}
                        </span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
              {details?.takenAt ? (
                <>
                  <dt className="text-muted-foreground">Taken</dt>
                  <dd>{formatTakenAt(details.takenAt)}</dd>
                </>
              ) : null}
              {item.width > 0 && item.height > 0 ? (
                <>
                  <dt className="text-muted-foreground">Size</dt>
                  <dd>
                    {item.width} × {item.height}
                  </dd>
                </>
              ) : null}
            </dl>
          </div>

          <div className="min-w-0 md:overflow-y-auto">
            {item.upload ? (
              <div className="flex flex-col items-start gap-3 px-5 py-6 text-sm">
                {item.upload.state === 'uploading' ? (
                  <p className="text-muted-foreground flex items-center gap-2">
                    <Loader2
                      className="size-4 animate-spin"
                      aria-hidden="true"
                    />
                    Uploading this file. Its date, camera and place are read
                    from it when it arrives.
                  </p>
                ) : (
                  <>
                    <Alert
                      title={`This file could not be uploaded${
                        item.upload.error ? `: ${item.upload.error}` : '.'
                      }`}
                    />
                    <p className="text-muted-foreground text-xs">
                      It is left out when you add the rest.
                    </p>
                    {onRemoveItem ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => onRemoveItem(item.id)}
                      >
                        Remove this file
                      </Button>
                    ) : null}
                  </>
                )}
              </div>
            ) : (
              <>
                {/* The description first: every photo needs it, and it is
                    what people who cannot see the photo get. */}
                <Section title="Description (alt text)">
                  <Textarea
                    aria-label="Description (alt text)"
                    value={draft.description}
                    maxLength={MAX_MEDIA_DESCRIPTION_LENGTH}
                    disabled={draft.decorative || describing}
                    rows={4}
                    onChange={(event) =>
                      patchDraft({ description: event.target.value })
                    }
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="font-mono text-xs tabular-nums text-muted-foreground"
                      aria-live="off"
                    >
                      {descriptionLength}/{MAX_MEDIA_DESCRIPTION_LENGTH}
                    </span>
                    {settings?.altTextAvailable ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={describing}
                        onClick={() => void onRegenerate()}
                      >
                        {describing ? (
                          <Loader2 className="animate-spin" />
                        ) : (
                          <Sparkles />
                        )}
                        Regenerate
                      </Button>
                    ) : null}
                  </div>
                  {describeError ? <Alert title={describeError} /> : null}
                  <CheckRow
                    id={idFor('decorative')}
                    checked={draft.decorative}
                    onChange={(checked) => patchDraft({ decorative: checked })}
                  >
                    {context !== 'composer'
                      ? 'Decorative image, no description'
                      : 'Post without a description (decorative image)'}
                  </CheckRow>
                  {item.post ? (
                    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                      <Info
                        className="mt-0.5 size-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      Changing alt text edits the post, like Mastodon. Followers
                      see it as edited.
                    </p>
                  ) : null}
                </Section>

                {isAdd && addable.length > 1 ? (
                  <section
                    aria-label="Apply to all"
                    className="space-y-2 px-5 py-4"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <h3 className="text-base font-semibold">Apply to all</h3>
                      <span className="text-muted-foreground text-xs">
                        Copy this photo’s choices to all {addable.length}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          ['subject', 'Subject'],
                          ['place', 'Place'],
                          ['gear', 'Gear']
                        ] as const
                      ).map(([key, label]) => (
                        <Toggle
                          key={key}
                          variant="outline"
                          size="sm"
                          className="rounded-sm px-3 font-mono text-xs tabular-nums data-[state=on]:border-primary data-[state=on]:bg-primary/10 data-[state=on]:text-primary-text pointer-coarse:h-10"
                          pressed={Boolean(shared[key])}
                          onPressedChange={(pressed) =>
                            setShared((current) => ({
                              ...current,
                              [key]: pressed
                            }))
                          }
                        >
                          {shared[key] ? (
                            <Check className="size-3" aria-hidden="true" />
                          ) : null}
                          {label}
                        </Toggle>
                      ))}
                    </div>
                  </section>
                ) : null}
                {isAdd ? null : (
                  <div className="space-y-3 px-5 py-4">
                    <FormRow
                      label="Show in my gallery"
                      htmlFor={idFor('gallery')}
                      hint="Adds it to Subjects, Map and Gear. The post is the same either way."
                      inline
                      className="p-0"
                    >
                      {({ describedBy }) => (
                        <Switch
                          id={idFor('gallery')}
                          aria-describedby={describedBy}
                          checked={draft.inGallery}
                          onCheckedChange={(checked) => {
                            patchDraft({ inGallery: checked })
                            if (!checked && shared.gallery) {
                              setShared((s) => ({ ...s, gallery: false }))
                            }
                          }}
                        />
                      )}
                    </FormRow>
                    {total > 1 ? (
                      <CheckRow
                        id={idFor('gallery-all')}
                        checked={shared.gallery}
                        onChange={(checked) => {
                          setShared((s) => ({ ...s, gallery: checked }))
                          if (checked) {
                            setDrafts((current) => {
                              const next = { ...current }
                              for (const entry of items) {
                                next[entry.id] = {
                                  ...next[entry.id],
                                  inGallery: true
                                }
                              }
                              return next
                            })
                          }
                        }}
                      >
                        Show all {total} items in my gallery
                      </CheckRow>
                    ) : null}
                  </div>
                )}

                {ownerId ? (
                  // Out of sight until the albums route says the photo is the
                  // caller's, and no part of the draft: a toggle is saved on the
                  // spot, never by Save details. A fresh menu for each photo.
                  <MediaAlbumsControl
                    key={item.id}
                    mediaId={item.id}
                    ownerId={ownerId}
                    variant="row"
                    pendingHint={
                      isAdd
                        ? 'Albums apply when you add the photos.'
                        : undefined
                    }
                    onChange={() => {
                      setAlbumsChanged(true)
                      onAlbumsChange?.(item.id)
                    }}
                    renderFrame={(content) => (
                      <Section title="Albums">{content}</Section>
                    )}
                  />
                ) : null}

                {/* A still image's focal point; a video's crops come from its
                    poster frame, which has none of its own, and audio has
                    none at all. */}
                {item.mediaType.startsWith('image/') ? (
                  <Section title="Focal point">
                    {item.focusUnavailable ? (
                      <p className="text-sm text-muted-foreground">
                        {item.focusUnavailable}
                      </p>
                    ) : (
                      <FocalPointPicker
                        key={item.id}
                        src={item.url}
                        value={draft.focus}
                        onChange={(focus) => patchDraft({ focus })}
                        disabled={saving}
                      />
                    )}
                    {item.post && !item.focusUnavailable ? (
                      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                        <Info
                          className="mt-0.5 size-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        {showsEarlierFileOf(item)
                          ? 'It changes the gallery only. The post still shows the photo as it was posted, with its own focal point.'
                          : 'Moving it also updates the post, like alt text, so followers see the post as edited.'}
                      </p>
                    ) : null}
                  </Section>
                ) : null}

                {video ? (
                  <Section title="Cover and description frame">
                    <div
                      className="h-20 w-32 rounded-none bg-muted bg-cover bg-center"
                      role="img"
                      aria-label="Cover frame"
                      style={{
                        backgroundImage: item.posterUrl
                          ? `url("${item.posterUrl}")`
                          : undefined
                      }}
                    />
                    <p className="text-xs text-muted-foreground">
                      The subject and description are suggested from this frame.
                    </p>
                  </Section>
                ) : null}

                <Section title="Subject">
                  <SubjectSuggestions
                    suggestions={suggestions}
                    threshold={settings?.subjectConfidenceThreshold ?? 70}
                    draft={draft}
                    canSuggest={canSuggest}
                    suggesting={isSuggesting}
                    error={suggestError}
                    canSearch={canSearch}
                    showChosen={!showManual}
                    onPick={(picked) => applySubjectTo(picked, false)}
                    onClear={() => applySubjectTo(NO_SUBJECT, false)}
                    onSuggest={() => void onSuggest()}
                    onSearch={() => setPickerOpen(true)}
                  />
                  {showPathLine ? (
                    <TaxonPathLine
                      scientificName={draft.subjectScientificName}
                      path={subjectPath}
                    />
                  ) : null}
                  {subjectStatus ? (
                    <SubjectLookupStatus
                      subject={subjectStatus}
                      hidePlaces={settings?.hideThreatenedPlaces ?? true}
                      canRetry={canSearch}
                      retrying={retrying[item.id] === 'subject'}
                      disabled={Boolean(retrying[item.id])}
                      error={
                        retryError?.kind === 'subject'
                          ? retryError.message
                          : null
                      }
                      onRetry={() => void onRetryLookups('subject')}
                      onPick={canSearch ? () => setPickerOpen(true) : null}
                    />
                  ) : null}
                  {hasAssist ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-expanded={showManual}
                      aria-controls={idFor('subject-manual')}
                      className="-ml-2"
                      onClick={() => setManualOpen((open) => !open)}
                    >
                      Edit manually
                    </Button>
                  ) : null}
                  <div
                    id={idFor('subject-manual')}
                    hidden={!showManual}
                    className="space-y-3"
                  >
                    <Field label="Name" htmlFor={idFor('subject-name')}>
                      <Input
                        id={idFor('subject-name')}
                        value={draft.subjectName}
                        onChange={(event) =>
                          patchDraft({ subjectName: event.target.value })
                        }
                      />
                    </Field>
                    <Field
                      label="Scientific name"
                      htmlFor={idFor('subject-scientific')}
                    >
                      <Input
                        id={idFor('subject-scientific')}
                        value={draft.subjectScientificName}
                        onChange={(event) =>
                          // A different scientific name is a different taxon, so the
                          // matched one no longer applies; the server clears it too.
                          patchDraft({
                            subjectScientificName: event.target.value,
                            subjectTaxonKey: '',
                            subjectTaxonPath: []
                          })
                        }
                      />
                    </Field>
                    <Field label="Category" htmlFor={idFor('subject-category')}>
                      <Select
                        id={idFor('subject-category')}
                        value={draft.subjectCategory}
                        onChange={(event) =>
                          patchDraft({
                            subjectCategory: event.target.value as
                              MediaSubjectCategory | ''
                          })
                        }
                      >
                        <option value="">No category</option>
                        {MEDIA_SUBJECT_CATEGORIES.map((category) => (
                          <option key={category} value={category}>
                            {capitalize(category)}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                </Section>

                <Section title="Gear">
                  {gearSelect(
                    'camera',
                    'Camera',
                    draft.cameraGearId,
                    withCurrent(
                      cameras,
                      draft.cameraGearId,
                      details?.camera?.name
                    )
                  )}
                  {gearSelect(
                    'lens',
                    'Lens',
                    draft.lensGearId,
                    withCurrent(lenses, draft.lensGearId, details?.lens?.name)
                  )}
                  {gearError ? <Alert title={gearError} /> : null}
                  {/* A new tab: the dialog also opens from the composer's upload
                  flow, and navigating here would unmount the composer and lose
                  its unposted text and attachments. */}
                  <Link
                    href="/gallery/gear"
                    target="_blank"
                    rel="noopener"
                    prefetch={false}
                    className="text-xs font-medium text-primary-text hover:underline"
                  >
                    Manage gear{' '}
                    <span className="sr-only">(opens in a new tab)</span>
                  </Link>
                  {exposureChips.length > 0 ? (
                    <ul
                      className="flex flex-wrap gap-1.5"
                      aria-label="Exposure from file"
                    >
                      {exposureChips.map((chip) => (
                        <li key={chip}>
                          <Badge>{chip}</Badge>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {total > 1 && !isAdd ? (
                    <CheckRow
                      id={idFor('gear-all')}
                      checked={shared.gear}
                      onChange={(checked) =>
                        setShared((s) => ({ ...s, gear: checked }))
                      }
                    >
                      Use this gear for all {total} items
                    </CheckRow>
                  ) : null}
                </Section>

                <Section
                  title="Place"
                  aside={
                    hasFilePlace && settings?.placeLookupsAvailable ? (
                      <span className="text-xs text-muted-foreground">
                        Place names © OpenStreetMap contributors
                      </span>
                    ) : undefined
                  }
                >
                  <Field label="Place name" htmlFor={idFor('place-name')}>
                    <div className="flex items-center gap-2">
                      <Input
                        id={idFor('place-name')}
                        value={draft.placeName}
                        onChange={(event) =>
                          patchDraft({ placeName: event.target.value })
                        }
                      />
                      {hasFilePlace ? (
                        <Badge className="shrink-0 gap-1">
                          <MapPin className="size-3" />
                          From file
                        </Badge>
                      ) : null}
                    </div>
                  </Field>
                  <PlaceLookupStatus
                    place={placeStatus}
                    canRetry={settings?.placeLookupsAvailable !== false}
                    retrying={retrying[item.id] === 'place'}
                    disabled={Boolean(retrying[item.id])}
                    error={
                      retryError?.kind === 'place' ? retryError.message : null
                    }
                    onRetry={() => void onRetryLookups('place')}
                  />
                  <FormRow label="Place precision" stacked className="p-0">
                    {({ labelledBy }) => (
                      <SegmentedControl
                        aria-labelledby={labelledBy}
                        size="sm"
                        items={MEDIA_PLACE_PRECISIONS.map((option) => ({
                          value: option,
                          label: PRECISION_LABELS[option]
                        }))}
                        value={precision}
                        onValueChange={(value) =>
                          patchDraft({
                            placePrecision: value as MediaPlacePrecision
                          })
                        }
                      />
                    )}
                  </FormRow>
                  {total > 1 && !isAdd ? (
                    <CheckRow
                      id={idFor('place-all')}
                      checked={shared.place}
                      onChange={(checked) =>
                        setShared((s) => ({ ...s, place: checked }))
                      }
                    >
                      Use this place for all {total} items
                    </CheckRow>
                  ) : null}
                </Section>
              </>
            )}
          </div>
        </div>

        <DialogFooter
          separated
          className="mx-0 mb-0 flex-row flex-wrap items-center justify-end gap-x-2 gap-y-2 px-5 py-3"
        >
          {isAdd && confirmingDiscard ? (
            <div
              role="group"
              aria-label="Discard photos"
              className="flex w-full flex-wrap items-center gap-x-3 gap-y-2"
            >
              <p className="min-w-0 flex-1 text-sm">
                Discard {addable.length === 1 ? 'this photo' : 'these photos'}?
                {albumsChanged
                  ? ' What you changed is lost and the uploads are removed, also from the albums you put them in.'
                  : ' What you changed is lost and the uploads are removed.'}
              </p>
              <Button
                type="button"
                variant="outline"
                autoFocus
                onClick={() => setConfirmingDiscard(false)}
              >
                Keep editing
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => (onDiscard ?? onClose)()}
              >
                Discard
              </Button>
            </div>
          ) : (
            <>
              {isAdd ? (
                <p className="text-muted-foreground mr-auto flex items-center gap-1.5 text-xs">
                  <Lock className="size-3.5 shrink-0" aria-hidden="true" />
                  Only you can see these until you post them
                </p>
              ) : null}
              {context === 'gallery' && item.unposted ? (
                <div className="mr-auto flex items-center gap-1">
                  {onPostItem ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={saving}
                      onClick={() => void onSave(() => onPostItem(item.id))}
                    >
                      Post…
                    </Button>
                  ) : null}
                  {onDeleteItem ? (
                    <Button
                      type="button"
                      variant="ghost"
                      className="text-destructive-text hover:text-destructive-text"
                      disabled={saving}
                      onClick={() => onDeleteItem(item.id)}
                    >
                      <Trash2 aria-hidden="true" />
                      Delete
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {item.post?.href ? (
                // A new tab: leaving would unmount the viewer this dialog sits on.
                <Link
                  href={item.post.href}
                  target="_blank"
                  rel="noopener"
                  prefetch={false}
                  className="mr-auto inline-flex items-center gap-1 text-sm font-medium text-primary-text hover:underline"
                >
                  Open post
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  <span className="sr-only">(opens in a new tab)</span>
                </Link>
              ) : null}
              {saveError ? (
                <Alert title={saveError} className="mr-auto flex-1 py-2" />
              ) : null}
              {isAdd && failedCount > 0 ? (
                <p className="text-muted-foreground text-xs">
                  {failedCount === 1
                    ? '1 file failed and is left out.'
                    : `${failedCount} files failed and are left out.`}
                </p>
              ) : null}
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={requestClose}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={
                  saving ||
                  (isAdd && (uploadingCount > 0 || addable.length === 0))
                }
                onClick={() => void onSave()}
              >
                {saving ? <Loader2 className="animate-spin" /> : null}
                {isAdd
                  ? `Add ${items.length - failedCount} to gallery`
                  : 'Save details'}
              </Button>
            </>
          )}
        </DialogFooter>
        {pickerOpen ? (
          <SpeciesPickerDialog
            photo={{
              url: item.posterUrl || item.url,
              alt: effectiveDescription(draft) ?? `Preview of item ${index + 1}`
            }}
            position={{ index, total }}
            suggestions={suggestions}
            onCancel={() => setPickerOpen(false)}
            onUse={(picked, everyItem) => {
              applySubjectTo(picked, everyItem)
              setPickerOpen(false)
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
