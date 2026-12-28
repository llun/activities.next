import { Activity, Eye, X } from 'lucide-react'
import dynamic from 'next/dynamic'
import {
  FC,
  FormEvent,
  KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState
} from 'react'
import { flushSync } from 'react-dom'

import {
  type PostingDefaults,
  createNote,
  createPoll,
  deleteUnpostedFitnessFile,
  deleteUnpostedMedia,
  getCustomEmojis,
  getGallerySettings,
  getMedia,
  getPostingDefaults,
  getStatusForWeb,
  previewStatusHtml,
  suggestMediaSubjects,
  updateNote,
  uploadAttachment,
  uploadFitnessFile
} from '@/lib/client'
import {
  getConnectionSnapshot,
  onConnectionRestored,
  reportRequestFailure
} from '@/lib/client/connection'
import type { DraftRecord } from '@/lib/client/drafts'
import {
  postBoxNoteFingerprint,
  postBoxPollFingerprint
} from '@/lib/client/drafts/submitRequest'
import {
  ApiRequestError,
  DRAFT_LOCKED_NOTICE,
  classifyFailedPost,
  getHeldPost,
  isPostKeptByServer
} from '@/lib/client/http'
import { updateListPlaces } from '@/lib/client/listPlaceChanges'
import { syncPendingLinkPreviewForStatus } from '@/lib/client/pendingLinkPreviews'
import { onPostingDefaultsChanged } from '@/lib/client/postingDefaultsEvents'
import { getMediaAttachmentCap } from '@/lib/client/share-target/classify'
import { stageShareFiles } from '@/lib/client/share-target/shareTargetDb'
import { StorageFullText } from '@/lib/components/billing/StorageFullText'
import {
  loadLinkedBlueskyAccount,
  useLinkedBlueskyAccount
} from '@/lib/components/bluesky/blueskyAccountStore'
import { DraftsLink } from '@/lib/components/drafts/DraftsLink'
import { useDrafts } from '@/lib/components/drafts/DraftsProvider'
import { useInstanceLimits } from '@/lib/components/instance-limits'
import type {
  MediaDetailsDialogItem,
  MediaDetailsSavedItem
} from '@/lib/components/media-details/media-details-dialog'
import { LazyMentionSuggestions } from '@/lib/components/mention-suggestions/LazyMentionSuggestions'
import { ContentWarning } from '@/lib/components/posts/content-warning'
import { LazyChunkBoundary } from '@/lib/components/posts/lazy-chunk-boundary'
import { withRefreshedStatusBody } from '@/lib/components/posts/statusArray'
import { Alert } from '@/lib/components/surface/Alert'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import { Button } from '@/lib/components/ui/button'
import { Input } from '@/lib/components/ui/input'
import { Label } from '@/lib/components/ui/label'
import { Textarea } from '@/lib/components/ui/textarea'
import { useAutoResizeTextarea } from '@/lib/hooks/useAutoResizeTextarea'
import { useConnectionStatus } from '@/lib/hooks/useConnectionStatus'
import type { GallerySettingsEntity } from '@/lib/services/gallery/galleryEntities'
import { MAX_MEDIA_DESCRIPTION_LENGTH } from '@/lib/services/medias/constants'
import type {
  MediaDetailsEntity,
  MediaStorageSaveFileOutput
} from '@/lib/services/medias/types'
import { getEffectiveQuoteApprovalPolicy } from '@/lib/services/quotes/quotePolicy'
import { Duration } from '@/lib/services/statuses/pollDurations'
import type { ActorProfile } from '@/lib/types/domain/actor'
import {
  getMention,
  getMentionFromActorID
} from '@/lib/types/domain/actorHelpers'
import type {
  Attachment,
  PostBoxAttachment
} from '@/lib/types/domain/attachment'
import type {
  EditableStatus,
  Status,
  StatusNote
} from '@/lib/types/domain/status'
import {
  StatusType,
  getOriginalStatus,
  isBlueskyStatus
} from '@/lib/types/domain/statusHelpers'
import type { Tag } from '@/lib/types/domain/tag'
import type { CustomEmoji } from '@/lib/types/mastodon/customEmoji'
import { cn } from '@/lib/utils'
import {
  BLUESKY_EDIT_REASONS,
  BLUESKY_EDIT_WINDOW_MS
} from '@/lib/utils/blueskyEditEligibility'
import {
  BLUESKY_MAX_POST_IMAGES,
  BLUESKY_QUOTE_TOO_LONG_MESSAGE,
  BLUESKY_REPLY_ATTACHMENTS_BLOCKED_MESSAGE,
  BLUESKY_REPLY_LOCKING_MESSAGES,
  BLUESKY_TOO_LONG_MESSAGE,
  getBlueskyReplyLengthState,
  isBlueskyReplyAttachment
} from '@/lib/utils/blueskyText'
import { formatFileSize } from '@/lib/utils/formatFileSize'
import { getStatusVisibility } from '@/lib/utils/getVisibility'
import { getPostingLanguage } from '@/lib/utils/postingLanguage'
import { generatePublicId } from '@/lib/utils/publicId'
import { scrollBehavior } from '@/lib/utils/scrollBehavior'
import { cleanClassName } from '@/lib/utils/text/cleanClassName'
import { escapeHtml } from '@/lib/utils/text/escapeHtml'
import { getEmojiTags } from '@/lib/utils/text/getEmojiTags'

import { DraftSaveStatus } from './DraftSaveStatus'
import {
  OfflineSubmitButtons,
  OfflineSubmitCaption,
  getQueueDisabledReason
} from './OfflineSubmitButtons'
import {
  BLUESKY_CROSSPOST_PUBLIC_ONLY_REASON,
  BlueskyCrosspostCutNotice,
  BlueskyCrosspostToggle,
  BlueskyEditNote,
  isBlueskyCrosspostCut
} from './bluesky-crosspost'
import {
  ComposerAttachmentTiles,
  getAttachmentLabel
} from './composer-attachment-tiles'
import {
  areAttachmentIdsEqualInOrder,
  getAttachmentIds,
  getChangedAttachmentDescriptions,
  getEditableStatusAttachments,
  getStatusAttachmentsFromUpdateResponse,
  getTimestamp,
  shouldTakeEditedMedia
} from './composerAttachments'
import {
  isEditSubmittable as checkIsEditSubmittable,
  getEditableStatusText,
  hasNewPostContent,
  isWithinLengthLimit
} from './composerValidation'
import { EmojiPickerButton } from './emoji-picker-button'
import {
  FitnessFileInput,
  FitnessFileInputHandle,
  isFitnessFile
} from './fitness-file-input'
import { PollChoices } from './poll-choices'
import { PostOptionsMenu } from './post-options-menu'
import { prepareComposerMediaFiles } from './prepareComposerMediaFiles'
import { QuotedPreview } from './quoted-preview'
import {
  type StatusExtension,
  addAttachment,
  addPollChoice,
  createChoices,
  createDefaultState,
  followDefaults,
  getPostVisibility,
  loadExtension,
  removeFitnessFile,
  removePollChoice,
  resetExtension,
  setAttachments,
  setAudience,
  setBlueskyCrosspost,
  setContentWarning,
  setContentWarningVisibility,
  setFitnessFile,
  setFitnessFileUploaded,
  setFitnessFileUploading,
  setLanguage,
  setPollDurationInSeconds,
  setPollType,
  setPollVisibility,
  setQuoteApprovalPolicy,
  setSensitive,
  setVisibility,
  statusExtensionReducer,
  updateAttachment
} from './reducers'
import { ReplyPreview } from './reply-preview'
import {
  UploadMediaButton,
  type UploadMediaButtonHandle
} from './upload-media-button'
import {
  DRAFT_CONFLICT_SEND_NOTICE,
  DRAFT_NOT_SAVED_SEND_NOTICE,
  type DraftContent,
  fromDraftAttachment,
  loadDraftFiles,
  toDraftAttachment,
  useComposerDraft
} from './useComposerDraft'
import { ComposerDropOverlay, useComposerFiles } from './useComposerFiles'
import { useSendAfterMedia } from './useSendAfterMedia'
import { VisibilitySelector } from './visibility-selector'

// Only shown once a media's details are opened, so keep it (and its gallery
// dependencies) out of the initial bundle.
const MediaDetailsDialog = dynamic(
  () =>
    import('@/lib/components/media-details/media-details-dialog').then(
      (module) => module.MediaDetailsDialog
    ),
  { ssr: false }
)

// Subject suggestions are model calls: at most this many run at once per
// composer, the rest wait their turn.
const MAX_CONCURRENT_SUGGESTIONS = 2
const POSTING_DEFAULTS_MAX_AGE_MS = 60_000
const getUnknownPostingDefaults = (): PostingDefaults => ({
  language: getPostingLanguage(null),
  sensitive: false
})

interface Props {
  host: string
  profile: ActorProfile
  replyStatus?: Status
  editStatus?: EditableStatus
  quotedStatus?: Status
  isMediaUploadEnabled?: boolean
  /**
   * Photos to open the composer with: the owner's media added in Gallery that
   * no post uses yet ("Post" in Gallery). Taken once, by a new post's composer
   * (not a reply, quote or edit), up to the instance's attachment limit. They
   * are the owner's gallery photos, so abandoning the composer never deletes
   * them.
   */
  initialMedia?: PostBoxAttachment[]
  /**
   * Files a Web Share Target handed over. They seed the composer once, through
   * the same media path as the picker (resize, limits, types, drafts).
   */
  initialFiles?: File[]
  /** A workout file a Web Share Target handed over; seeded once. */
  initialFitnessFile?: File
  /**
   * Text or a link a Web Share Target handed over; seeded once, after what
   * the author already typed, within the instance's character limit.
   */
  initialText?: string
  onDiscardReply: () => void
  onDiscardQuote?: () => void
  onPostCreated: (status: Status, attachments: Attachment[]) => void
  onPostUpdated: (status: Status) => void
  onDiscardEdit: () => void
  /** A saved draft to reopen: seeds the composer on its first run. */
  draft?: DraftRecord
  /** Drafts page only: an emptied draft stays saved until the editor closes. */
  keepWhenEmpty?: boolean
  /**
   * When set, the form is wrapped in a `<section>` with these classes and the
   * submit Alert renders after it, outside the framed card.
   */
  frameClassName?: string
  /** The home composer only: shows the "N drafts · Open" link. */
  showDraftsLink?: boolean
  /**
   * The post was kept as a draft or queued to send when online. The composer
   * has already cleared itself; a host that closes it does so here.
   */
  onHandedOff?: () => void
  /**
   * For a host that keeps the composer mounted while it is out of sight: false
   * then. Coming back into sight reads the posting defaults again.
   */
  isVisible?: boolean
}

export const PostBox: FC<Props> = ({
  host,
  profile,
  replyStatus,
  editStatus,
  quotedStatus,
  isMediaUploadEnabled,
  initialMedia,
  initialFiles,
  initialFitnessFile,
  initialText,
  onPostCreated,
  onPostUpdated,
  onDiscardReply,
  onDiscardQuote,
  onDiscardEdit,
  draft,
  keepWhenEmpty,
  frameClassName,
  showDraftsLink,
  onHandedOff,
  isVisible = true
}) => {
  // The instance's configured status length (admin setting `posts.maxCharacters`,
  // published by the (timeline) layout). Client-side UX only — the create/edit
  // routes enforce the same resolved limit server-side.
  const {
    maxStatusCharacters,
    maxPollOptions,
    maxMediaAttachments,
    maxMediaFileSize
  } = useInstanceLimits()
  const replyTarget = replyStatus ? getOriginalStatus(replyStatus) : null
  const isBlueskyReply = Boolean(
    replyTarget && !editStatus && isBlueskyStatus(replyTarget)
  )
  // A quote of a Bluesky post goes to Bluesky only, like a reply to one (a
  // reply to a fediverse post cannot quote one).
  const quoteTarget = quotedStatus ? getOriginalStatus(quotedStatus) : null
  const isBlueskyQuote = Boolean(
    quoteTarget &&
    !editStatus &&
    isBlueskyStatus(quoteTarget) &&
    (!replyTarget || isBlueskyReply)
  )
  // Posted to Bluesky only, with Bluesky's limits: a reply to or a quote of a
  // Bluesky post.
  const isBlueskyOnly = isBlueskyReply || isBlueskyQuote
  // Editing the viewer's own Bluesky post: Bluesky takes one edit of its text
  // and its images' alt text, in the post's first five minutes. Everything
  // else about the post is fixed, so the composer hides those controls.
  const isBlueskyOwnEdit = Boolean(editStatus && isBlueskyStatus(editStatus))
  // What Bluesky counts and cuts: a reply, or that same post being edited.
  const isBlueskyLength = isBlueskyOnly || isBlueskyOwnEdit
  const isWithinPostLengthLimit = useCallback(
    (value: string) =>
      isBlueskyLength
        ? getBlueskyReplyLengthState(value, maxStatusCharacters).withinLimits
        : isWithinLengthLimit(value, maxStatusCharacters),
    [isBlueskyLength, maxStatusCharacters]
  )
  const canSubmitNewPost = useCallback(
    (
      value: string,
      extension: {
        attachments: Pick<PostBoxAttachment, 'id'>[]
        fitnessFile?: unknown
      }
    ) =>
      isBlueskyLength
        ? value.trim().length > 0 &&
          getBlueskyReplyLengthState(value, maxStatusCharacters).withinLimits
        : hasNewPostContent(value, extension, maxStatusCharacters),
    [isBlueskyLength, maxStatusCharacters]
  )
  // A new post, or a reply to one's own post, may also go to Bluesky, but a
  // reply only when the server would continue the thread: the parent must have
  // a cross-post row that is posted or still on its way. A parent with no row
  // (null) or a failed one is not cross-posted, so the toggle would promise
  // nothing. `undefined` means this caller did not hydrate the parent's row;
  // keep offering it. Hydration reports an active 'posting' attempt as
  // 'pending'.
  const parentCrosspost = replyTarget?.blueskyCrosspost
  const parentCrosspostContinues =
    parentCrosspost === undefined ||
    parentCrosspost?.state === 'posted' ||
    parentCrosspost?.state === 'pending'
  const canCrosspost =
    !editStatus &&
    !isBlueskyOnly &&
    (!replyTarget ||
      (replyTarget.actorId === profile.id && parentCrosspostContinues))
  const needsBlueskyAccount = isBlueskyOnly || canCrosspost
  const linkedBlueskyAccount = useLinkedBlueskyAccount(
    needsBlueskyAccount ? profile.id : undefined
  )
  useEffect(() => {
    if (needsBlueskyAccount && profile.id) {
      void loadLinkedBlueskyAccount(profile.id)
    }
  }, [needsBlueskyAccount, profile.id])
  const crosspostAccount = canCrosspost ? linkedBlueskyAccount : null
  // The page's copy of a post being edited may predate its cross-post landing
  // or an edit already sent: the edit note reads the post as it is now.
  const blueskyEditStatusId =
    editStatus && (editStatus.blueskyCrosspost || isBlueskyOwnEdit)
      ? editStatus.id
      : null
  const [blueskyEditCrosspost, setBlueskyEditCrosspost] = useState<
    EditableStatus['blueskyCrosspost'] | null
  >(null)
  const [blueskyOwnEdit, setBlueskyOwnEdit] = useState<NonNullable<
    EditableStatus['blueskyOwnEdit']
  > | null>(null)
  useEffect(() => {
    setBlueskyEditCrosspost(null)
    setBlueskyOwnEdit(null)
    if (!blueskyEditStatusId) return
    let cancelled = false
    getStatusForWeb(blueskyEditStatusId).then(
      (status) => {
        if (cancelled) return
        setBlueskyEditCrosspost(
          status && 'blueskyCrosspost' in status
            ? (status.blueskyCrosspost ?? null)
            : null
        )
        setBlueskyOwnEdit(
          status && 'blueskyOwnEdit' in status
            ? (status.blueskyOwnEdit ?? null)
            : null
        )
      },
      // No note rather than a stale one.
      () => undefined
    )
    return () => {
      cancelled = true
    }
  }, [blueskyEditStatusId])
  // What the edit note says about the post itself: the server's word once read,
  // the page's until then.
  const ownBlueskyEdit = blueskyOwnEdit ?? editStatus?.blueskyOwnEdit ?? null
  // The alt text of the Bluesky post's images, by attachment id: the only
  // part of them its edit may change. They have no media row here, so they
  // are edited inline rather than in the media details dialog.
  const ownBlueskyImages = useMemo(
    () =>
      isBlueskyOwnEdit && editStatus
        ? editStatus.attachments.filter((attachment) =>
            attachment.mediaType.startsWith('image/')
          )
        : [],
    [isBlueskyOwnEdit, editStatus]
  )
  const [ownAltTexts, setOwnAltTexts] = useState<Record<string, string>>({})
  const ownAltTextsRef = useRef(ownAltTexts)
  // Seeded again only when the post's images or their stored alt text change,
  // not on every new copy of the same post.
  const ownBlueskyImagesKey = JSON.stringify(
    ownBlueskyImages.map((image) => [image.id, image.name ?? ''])
  )
  useEffect(() => {
    const seeded: Record<string, string> = Object.fromEntries(
      JSON.parse(ownBlueskyImagesKey)
    )
    ownAltTextsRef.current = seeded
    setOwnAltTexts(seeded)
  }, [ownBlueskyImagesKey])
  const getChangedOwnAltTexts = () =>
    getChangedAttachmentDescriptions(
      ownBlueskyImages.map((image) => ({
        id: image.id,
        name: ownAltTextsRef.current[image.id] ?? image.name
      })),
      ownBlueskyImages
    )
  // What the toggle shows: the account's default until the user presses it.
  // What `bluesky_crosspost` SENDS is the explicit toggle alone
  // (`postExtension.blueskyCrosspost`), so the server applies the default and
  // the Idempotency-Key fingerprint never depends on the account having
  // loaded. The draft stores the same explicit value, so a queued send
  // fingerprints like the composer.
  const [allowPost, setAllowPost] = useState<boolean>(false)
  const [isPosting, setIsPosting] = useState<boolean>(false)
  const [showPreview, setShowPreview] = useState<boolean>(false)
  const [serverPreview, setServerPreview] = useState<{
    html: string
  } | null>(null)
  const [text, setText] = useState<string>('')
  const [warningMsg, setWarningMsg] = useState<string | null>(null)
  // A failed submit, shown as an Alert after the composer card.
  const [submitError, setSubmitError] = useState<{
    title: string
    message: string
    // False for a conflict: trying again can only block again.
    retryable: boolean
    // Set by a failed hand-off: Retry hands off again instead of posting.
    handOff?: 'save' | 'queue'
  } | null>(null)
  // Set once the server kept a create (503/409): the draft is locked so Post
  // retries the same payload under the same Idempotency-Key. Any edit would
  // mint a new key and strand the kept post (or duplicate it).
  const [lockedMessage, setLockedMessageState] = useState<string | null>(null)
  const draftLocked = lockedMessage !== null
  // Written with the lock, not after render: a media batch that settles
  // between the two must already see it.
  const draftLockedRef = useRef(draftLocked)
  const setLockedMessage = (message: string | null) => {
    draftLockedRef.current = message !== null
    setLockedMessageState(message)
  }
  // A new target that arrived while a send was in flight: applied once it
  // settles, so the send and its draft always stay this composer's own.
  const retargetPendingRef = useRef(false)
  const [retargetAfterSend, setRetargetAfterSend] = useState(0)
  // Bumped when a send ends, for what waited for it.
  const [settledSends, setSettledSends] = useState(0)
  // Attachments picked while offline: uploaded once the connection is back.
  const deferredUploadsRef = useRef(new Set<string>())
  const connectionState = useConnectionStatus().state
  const reasonId = useId()
  const contentWarningId = useId()
  const messageId = useId()
  const postBoxRef = useRef<HTMLTextAreaElement>(null)
  useAutoResizeTextarea(postBoxRef, text)
  const formRef = useRef<HTMLFormElement>(null)
  const textRef = useRef(text)
  const submitInFlightRef = useRef(false)
  const submitIdempotencyRef = useRef<{
    fingerprint: string
    key: string
  } | null>(null)
  // Ids of media that a create/update has already accepted. A parent may
  // unmount the composer from inside `onPostCreated`/`onPostUpdated` (after
  // which `submitInFlightRef` is already false again), so every discard path
  // skips these: media that was posted must never be deleted.
  const postedMediaIdsRef = useRef(new Set<string>())
  // Fitness files a saved-but-unsent post (503/409) still uses: clearing them
  // from the composer must not delete them on the server.
  const keptFitnessFileIdsRef = useRef(new Set<string>())
  const fitnessCleanupInFlightRef = useRef<{
    uploadedId: string
    promise: Promise<boolean>
  } | null>(null)

  const [postExtension, dispatch] = useReducer(
    statusExtensionReducer,
    undefined,
    createDefaultState
  )
  const postExtensionRef = useRef(postExtension)

  const previewContentWarning = postExtension.contentWarningVisible
    ? postExtension.contentWarning
    : undefined

  useEffect(() => {
    if (!showPreview || !text) {
      setServerPreview(null)
      return
    }
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      previewStatusHtml(
        {
          text,
          contentWarning: previewContentWarning
        },
        controller.signal
      )
        .then((html) => {
          if (!controller.signal.aborted) {
            setServerPreview({ html })
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setServerPreview(null)
          }
        })
    }, 300)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [showPreview, text, previewContentWarning])

  // Keep the last server render while a newer one is pending, so the preview
  // does not flash raw Markdown on every keystroke. The escaped plain-text
  // fallback shows only before the first render or after a failed request
  // (offline, server error), which clear serverPreview.
  const previewIsFallback = !serverPreview
  const previewHtml = serverPreview
    ? serverPreview.html
    : text
      ? escapeHtml(text)
      : ''
  const previewClassName = previewIsFallback
    ? 'markdown-content max-w-none whitespace-pre-wrap text-sm'
    : 'markdown-content max-w-none text-sm'
  // Media ids that belong to the status being edited. They are the status's own
  // media, so abandoning the composer must never delete them.
  const originalMediaIdsRef = useRef<Set<string>>(new Set())
  // Media the composer opened with (`initialMedia`): the owner's gallery
  // photos, which abandoning the composer must not delete either.
  const keptMediaIdsRef = useRef<Set<string>>(new Set())
  const initialMediaTakenRef = useRef(false)
  // The photos seeded from `initialMedia`, and whether they have been drawn.
  const seededMediaRef = useRef<PostBoxAttachment[]>([])
  const seededMediaShownRef = useRef(false)
  const isMountedRef = useRef(true)
  // Media details live beside the attachments, keyed by media id, rather than
  // on PostBoxAttachment: that type is the composer's attachment shape
  // (the composer sends only media ids, and on edit their descriptions), and
  // the details (subject, gear, place) are already saved on the media row by
  // the dialog.
  const [gallerySettings, setGallerySettings] =
    useState<GallerySettingsEntity | null>(null)
  const [detailsById, setDetailsById] = useState<
    Record<string, MediaDetailsEntity>
  >({})
  const [decorativeIds, setDecorativeIds] = useState<Record<string, true>>({})
  // Focal points: the one the server chose for each upload (read with its
  // details), replaced by what Media details saves, so the picker opens where
  // the photo actually crops.
  const [focusById, setFocusById] = useState<
    Record<string, MediaDetailsSavedItem['focus']>
  >({})
  const [fileNames, setFileNames] = useState<Record<string, string>>({})
  const [uploadErrors, setUploadErrors] = useState<Record<string, string>>({})
  // True once the lazy settings request has failed (and until a retry works).
  const [settingsFailed, setSettingsFailed] = useState(false)
  const [detailsPending, setDetailsPending] = useState<Record<string, true>>({})
  const [activeDetailsId, setActiveDetailsId] = useState<string | null>(null)
  // Ids whose subject suggestions are queued or being asked for. The tile says
  // "Reading details…" for them but stays openable.
  const [suggestionsPending, setSuggestionsPending] = useState<
    Record<string, true>
  >({})
  const uploadErrorsRef = useRef<Record<string, string>>({})
  // In-flight uploads by attachment id; submit waits on every one of them.
  const uploadsRef = useRef(new Map<string, Promise<void>>())
  const settingsPromiseRef = useRef<Promise<void> | null>(null)
  // The latest settings and decorative marks for the submit gate, which runs
  // after awaits and must not read the stale render closure.
  const gallerySettingsRef = useRef<GallerySettingsEntity | null>(null)
  const decorativeIdsRef = useRef<Record<string, true>>({})
  // Suggestion requests: ids already asked for (once each), the waiting line,
  // and how many are in flight (at most MAX_CONCURRENT_SUGGESTIONS).
  const suggestionRequestedRef = useRef<Set<string>>(new Set())
  const suggestionQueueRef = useRef<string[]>([])
  const suggestionsActiveRef = useRef(0)
  // Server media id -> the temporary id the tile was first rendered with, so
  // the tile's React key survives the id swap when its upload finishes (a new
  // key would remount the tile and drop focus from its Remove button).
  const [clientKeys, setClientKeys] = useState<Record<string, string>>({})
  // The author's Settings → Posting & reading defaults: what each new post
  // starts from, until the author picks otherwise.
  // "Posting privacy" and "Who can quote" are unset until they are read, and
  // for good when that fails. Never assume Public or "Anyone" for them: an
  // unset choice is left out of the request, and the server applies the
  // setting.
  const [postingDefaults, setPostingDefaults] = useState(
    getUnknownPostingDefaults
  )
  // The same, for a reset that runs after a send's awaits.
  const postingDefaultsRef = useRef(postingDefaults)
  // When they were last asked for, and which request is the latest.
  const defaultsReadAtRef = useRef(0)
  const defaultsReadRef = useRef(0)
  // The author picked who sees this post, or who can quote it.
  const audiencePickedRef = useRef<{
    visibility?: boolean
    quotePolicy?: boolean
  }>({})
  // A workout was attached to this post, if only for a while.
  const hadWorkoutRef = useRef(false)

  // On-device draft. The pre-fill a reply starts with is not the author's
  // text, so it alone never makes a draft.
  const initialTextRef = useRef('')
  // Server media id -> the local id the draft knows the attachment by (the
  // temporary id it was first drawn with), kept synchronously for the draft.
  const localIdByIdRef = useRef(new Map<string, string>())
  const fitnessLocalIdRef = useRef<string | null>(null)
  const draftSeededRef = useRef(false)
  // Bumped when a reopened draft is put back, so `allowPost` is worked out
  // again from what the composer then holds.
  const [draftSeedVersion, setDraftSeedVersion] = useState(0)

  // True while a reopened draft's attachment bytes are loading.
  const draftSeedingRef = useRef(false)

  // What the draft is written for: it follows the props only when the
  // composer is re-targeted, after the previous draft was let go of.
  const [draftTarget, setDraftTarget] = useState({
    replyTo: replyStatus,
    quoteOf: quotedStatus,
    editId: editStatus?.id
  })
  const getDraftContent = (force = false): DraftContent | null => {
    // The applied target (see draftTarget): an edit is never a draft.
    if (draftTarget.editId) return null
    const extension = postExtensionRef.current
    const value = textRef.current
    // Not owned: a gallery photo the composer opened with, or media a kept
    // post uses. Discarding the draft never deletes these.
    const owned = (id: string) =>
      !keptMediaIdsRef.current.has(id) && !postedMediaIdsRef.current.has(id)
    const attachments = extension.attachments.map((attachment) =>
      toDraftAttachment(attachment, {
        localIds: localIdByIdRef.current,
        isOwned: owned,
        fileName: fileNames[attachment.id],
        decorative: Boolean(decorativeIdsRef.current[attachment.id])
      })
    )
    const poll = extension.poll.showing
      ? {
          choices: extension.poll.choices.map((choice) => choice.text),
          durationInSeconds: extension.poll.durationInSeconds,
          pollType: extension.poll.pollType
        }
      : undefined
    const fitness = extension.fitnessFile
    if (fitness && !fitnessLocalIdRef.current) {
      fitnessLocalIdRef.current = generatePublicId()
    }
    const fitnessFile =
      fitness && fitnessLocalIdRef.current
        ? {
            localId: fitnessLocalIdRef.current,
            fileName: fitness.file.name,
            mimeType: fitness.file.type,
            size: fitness.file.size,
            fitnessFileId: fitness.uploadedId,
            owned: !(
              fitness.uploadedId &&
              keptFitnessFileIdsRef.current.has(fitness.uploadedId)
            )
          }
        : undefined
    const worthKeeping =
      (value.trim() !== '' && value !== initialTextRef.current) ||
      extension.contentWarning.trim() !== '' ||
      attachments.some((attachment) => attachment.owned) ||
      Boolean(poll?.choices.some((choice) => choice.trim() !== '')) ||
      Boolean(fitnessFile)
    // A locked draft stays until it is discarded, whatever it holds.
    if (!worthKeeping && !force && !draftLockedRef.current) return null
    return {
      text: value,
      contentWarning: extension.contentWarning,
      contentWarningVisible: extension.contentWarningVisible,
      visibility: getPostVisibility(extension),
      quoteApprovalPolicy: extension.quoteApprovalPolicy,
      // The explicit toggle, not the resolved default: the fingerprint must
      // not change when the linked account finishes loading.
      blueskyCrosspost: extension.blueskyCrosspost,
      // Likewise only the author's picks; unset follows Settings.
      language: extension.language,
      sensitive: extension.sensitive,
      poll,
      attachments,
      fitnessFile
    }
  }

  const composerDraft = useComposerDraft({
    composer: 'post-box',
    // The applied target, not the prop: an edit turning into a new post (Quote
    // on the same row mid-update) must not save the edit's text meanwhile.
    editing: Boolean(draftTarget.editId),
    replyTo: draftTarget.replyTo,
    quoteOf: draftTarget.quoteOf,
    draft,
    keepWhenEmpty,
    isSeeding: () => draftSeedingRef.current,
    getContent: getDraftContent,
    // The draft this composer let go of keeps its key; new content gets its own.
    onUnlock: () => {
      submitIdempotencyRef.current = null
      // The block belonged to the draft this composer let go of.
      setSubmitError(null)
    }
  })
  const drafts = useDrafts()

  useEffect(() => {
    postExtensionRef.current = postExtension
    if (
      postExtension.attachments.some((attachment) =>
        keptMediaIdsRef.current.has(attachment.id)
      )
    ) {
      seededMediaShownRef.current = true
    }
  }, [postExtension])

  const readPostingDefaults = () => {
    const read = ++defaultsReadRef.current
    defaultsReadAtRef.current = Date.now()
    const apply = (defaults: PostingDefaults) => {
      postingDefaultsRef.current = defaults
      setPostingDefaults(defaults)
    }
    // Who sees or quotes a post is unknown again until the answer: the old
    // values may be wider than what is saved now.
    const { language, sensitive } = postingDefaultsRef.current
    apply({ language, sensitive })
    void getPostingDefaults().then((defaults) => {
      if (read !== defaultsReadRef.current) return
      // A failed read says nothing about the others: keep what was known.
      apply(defaults.visibility ? defaults : { language, sensitive })
    })
  }

  useEffect(() => {
    // Another profile's defaults are not this one's.
    postingDefaultsRef.current = getUnknownPostingDefaults()
    readPostingDefaults()
    const unsubscribe = onPostingDefaultsChanged(readPostingDefaults)
    return () => {
      defaultsReadRef.current += 1
      unsubscribe()
    }
  }, [profile.id])

  // They may have changed on another device meanwhile.
  useEffect(() => {
    if (
      isVisible &&
      Date.now() - defaultsReadAtRef.current > POSTING_DEFAULTS_MAX_AGE_MS
    ) {
      readPostingDefaults()
    }
  }, [isVisible])

  // The content as a create sends it, which its Idempotency-Key belongs to.
  const getSubmitFingerprint = (
    extension: StatusExtension,
    attachments: Pick<PostBoxAttachment, 'id'>[] = extension.attachments,
    fitnessFileId = extension.fitnessFile?.uploadedId
  ) => {
    const shared = {
      message: text,
      contentWarning: extension.contentWarningVisible
        ? extension.contentWarning
        : '',
      replyStatusId: replyStatus?.id,
      visibility: getPostVisibility(extension),
      quoteApprovalPolicy: extension.quoteApprovalPolicy,
      // The explicit toggle: the server applies the account default, and the
      // fingerprint stays the same whether or not the account has loaded.
      blueskyCrosspost: extension.blueskyCrosspost,
      language: extension.language,
      sensitive: extension.sensitive
    }
    const { showing, choices, durationInSeconds, pollType } = extension.poll
    return showing
      ? postBoxPollFingerprint({
          ...shared,
          choices: choices.map((choice) => choice.text),
          durationInSeconds,
          pollType
        })
      : postBoxNoteFingerprint({
          ...shared,
          quotedStatusId: quotedStatus?.id,
          attachmentIds: attachments.map((attachment) => attachment.id),
          fitnessFileId
        })
  }

  // The audience the author did not pick follows the defaults as they change:
  // see `followDefaults`.
  const isEmpty =
    !isPosting &&
    !draft &&
    !replyStatus &&
    !quotedStatus &&
    !editStatus &&
    text === '' &&
    postExtension.contentWarning === '' &&
    postExtension.attachments.length === 0 &&
    !postExtension.poll.showing &&
    !postExtension.fitnessFile
  const followAudience = () => {
    const extension = postExtensionRef.current
    if (extension.fitnessFile) hadWorkoutRef.current = true
    // A post already tried must go out the same again: a change would give the
    // retry a new Idempotency-Key. Once its content differs, it is another post.
    if (
      submitInFlightRef.current ||
      draftLockedRef.current ||
      submitIdempotencyRef.current?.fingerprint ===
        getSubmitFingerprint(extension)
    ) {
      return
    }
    const { visibility, quoteApprovalPolicy } = followDefaults(
      extension,
      {
        visibility: postingDefaults.visibility,
        quoteApprovalPolicy: postingDefaults.quotePolicy
      },
      { isEmpty, hadWorkout: hadWorkoutRef.current }
    )
    const picked = audiencePickedRef.current
    const audience = {
      // A reply is for whoever sees the post it answers.
      visibility:
        extension.visibility &&
        (replyStatus || editStatus || isBlueskyOnly || picked.visibility)
          ? extension.visibility
          : visibility,
      quoteApprovalPolicy:
        extension.quoteApprovalPolicy && (editStatus || picked.quotePolicy)
          ? extension.quoteApprovalPolicy
          : quoteApprovalPolicy
    }
    if (
      audience.visibility !== extension.visibility ||
      audience.quoteApprovalPolicy !== extension.quoteApprovalPolicy
    ) {
      dispatch(setAudience(audience))
    }
  }
  useEffect(followAudience, [
    postingDefaults,
    isEmpty,
    text,
    postExtension,
    settledSends
  ])

  // Quote and poll are mutually exclusive (a quote post cannot carry a poll).
  // If a poll is open when a quote is started, close it so the poll create
  // branch can never run with a quote (which would drop the quote and leak the
  // quoted status onto the next post).
  useEffect(() => {
    if (quotedStatus && postExtensionRef.current.poll.showing) {
      dispatch(setPollVisibility(false))
    }
  }, [quotedStatus])

  useEffect(() => {
    textRef.current = text
  }, [text])

  // Autosave. Poll choices are uncontrolled inputs that write into their
  // Choice objects, so typing in one never renders: the form's onInput covers it.
  useEffect(() => {
    composerDraft.schedule()
    // schedule is stable and reads the composer through refs.
  }, [text, postExtension, decorativeIds, fileNames, lockedMessage])

  const [customEmojis, setCustomEmojis] = useState<CustomEmoji[]>([])
  useEffect(() => {
    let active = true
    getCustomEmojis().then((emojis) => {
      if (active) setCustomEmojis(emojis)
    })
    return () => {
      active = false
    }
  }, [])

  // Synthesizes emoji domain tags from the shortcodes present in the draft text
  // so the live preview renders custom emoji through the exact same
  // convertEmojisToImages pipeline the rendered Post uses. The synthetic ids are
  // preview-only and never persisted.
  const buildSyntheticEmojiTags = useCallback(
    (value: string | string[]): Tag[] => {
      const textToScan = Array.isArray(value) ? value.join(' ') : value
      return getEmojiTags(textToScan, customEmojis).map((emojiTag, index) => ({
        id: `preview-${index}`,
        statusId: 'preview',
        type: 'emoji' as const,
        name: emojiTag.name,
        value: emojiTag.value,
        createdAt: 0,
        updatedAt: 0
      }))
    },
    [customEmojis]
  )

  // Inserts text at the caret of the message textarea (used by the emoji/sticker
  // picker). Falls back to appending when the textarea ref is unavailable.
  const insertAtCaret = (snippet: string) => {
    const textarea = postBoxRef.current
    const current = textRef.current
    if (!textarea) {
      onTextChange(`${current}${snippet}`)
      return
    }
    const start = textarea.selectionStart ?? current.length
    const end = textarea.selectionEnd ?? current.length
    const next = current.slice(0, start) + snippet + current.slice(end)
    onTextChange(next)
    const caret = start + snippet.length
    requestAnimationFrame(() => {
      textarea.focus()
      textarea.setSelectionRange(caret, caret)
    })
  }

  const isEditSubmittable = (
    value = textRef.current,
    extension = postExtensionRef.current
  ) =>
    // A Bluesky post may change its alt text alone, as long as its text
    // would still go.
    (isBlueskyOwnEdit &&
      getChangedOwnAltTexts().length > 0 &&
      value.trim().length > 0 &&
      getBlueskyReplyLengthState(value, maxStatusCharacters).withinLimits) ||
    checkIsEditSubmittable({
      editStatus,
      value,
      contentWarning: extension.contentWarning,
      contentWarningVisible: extension.contentWarningVisible,
      attachments: extension.attachments,
      maxLength: maxStatusCharacters,
      host,
      language: extension.language,
      // Bluesky takes no sensitive change from here (the switch is hidden).
      sensitive: isBlueskyOwnEdit ? undefined : extension.sensitive
    })

  // `allowPost` is otherwise only recomputed by the handlers below, so a limit
  // that changes under an open draft (the layout re-renders on
  // router.refresh()) would leave a stale submit button — enabled for a draft
  // the server will now reject, whose click then hits the guard in `onPost` and
  // silently does nothing. Skipped while a submit is in flight so it can never
  // re-enable the button mid-post.
  useEffect(() => {
    if (isPosting) return
    if (editStatus) {
      setAllowPost(isEditSubmittable())
      return
    }
    // A locked draft is already saved on the server and replays before any
    // content-limit check, so a limit lowered since it locked must not block
    // its retry (the text is read-only; Discard would leave the post unsent).
    // A locked Bluesky reply was already posted on Bluesky and must not be
    // resent.
    setAllowPost(
      isBlueskyOnly && draftLocked
        ? false
        : draftLocked ||
            canSubmitNewPost(textRef.current, postExtensionRef.current)
    )
    // Deliberately keyed only on the limit, the in-flight flag, the edit target
    // (to pick the predicate) and the draft lock: the draft itself is read from
    // refs, and every draft edit already recomputes `allowPost` in its handler.
  }, [
    canSubmitNewPost,
    isBlueskyOnly,
    isPosting,
    editStatus,
    draftLocked,
    draftSeedVersion
  ])

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      // A saved draft owns its media: keeping it wins over deleting it.
      const draftOwnsMedia = composerDraft.hasDraft()
      void composerDraft.flush()
      // Uploads happen on attach, so media still in the composer when it goes
      // away was never posted: delete it (unless a submit is using it, or a
      // draft keeps it).
      if (!submitInFlightRef.current && !draftOwnsMedia) {
        discardUploadedMedia(postExtensionRef.current.attachments)
      }
      postExtensionRef.current.attachments.forEach((attachment) => {
        if (attachment.url.startsWith('blob:')) {
          URL.revokeObjectURL(attachment.url)
        }
        if (attachment.posterUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(attachment.posterUrl)
        }
      })
    }
  }, [])

  // Best-effort delete of media that was uploaded on attach but never posted.
  // Attachments still holding a file have no server copy yet, and the original
  // attachments of a status being edited are never deleted. The server refuses
  // (422) media a post uses, e.g. one another tab sent this draft as.
  function discardUploadedMedia(attachments: PostBoxAttachment[]) {
    attachments.forEach((attachment) => {
      if (attachment.file || attachment.isLoading) return
      if (originalMediaIdsRef.current.has(attachment.id)) return
      if (keptMediaIdsRef.current.has(attachment.id)) return
      if (postedMediaIdsRef.current.has(attachment.id)) return
      const del = () => deleteUnpostedMedia(attachment.id)
      // One the stored draft holds waits for the next save (useComposerDraft).
      if (composerDraft.deferServerDelete(attachment.id, del)) return
      del().catch(() => undefined)
    })
  }

  const markAttachmentsPosted = (attachments: PostBoxAttachment[]) => {
    attachments.forEach((attachment) =>
      postedMediaIdsRef.current.add(attachment.id)
    )
  }

  const revokeAttachmentUrls = (
    attachment: Pick<PostBoxAttachment, 'url' | 'posterUrl'>
  ) => {
    if (attachment.url.startsWith('blob:')) {
      URL.revokeObjectURL(attachment.url)
    }
    if (attachment.posterUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(attachment.posterUrl)
    }
  }

  const findAttachment = (id: string) =>
    postExtensionRef.current.attachments.find((item) => item.id === id)

  const replaceAttachment = (id: string, next: PostBoxAttachment) => {
    postExtensionRef.current = {
      ...postExtensionRef.current,
      attachments: postExtensionRef.current.attachments.map((item) =>
        item.id === id ? next : item
      )
    }
    dispatch(updateAttachment(id, next))
  }

  const setUploadError = (id: string, message: string | null) => {
    const { [id]: _removed, ...rest } = uploadErrorsRef.current
    uploadErrorsRef.current =
      message === null ? rest : { ...rest, [id]: message }
    setUploadErrors(uploadErrorsRef.current)
  }

  // The gallery settings are only needed once the composer holds media, so they
  // are requested lazily, once, the first time an attachment appears.
  const ensureGallerySettings = () => {
    if (!settingsPromiseRef.current) {
      settingsPromiseRef.current = getGallerySettings()
        .then((settings) => {
          setSettingsFailed(false)
          gallerySettingsRef.current = settings
          setGallerySettings(settings)
        })
        .catch(() => {
          // Without settings the composer fails open (no description
          // requirement, no Regenerate): the server does not enforce the
          // requirement, so a settings outage must not block posting. While
          // the request is still in flight Post is disabled instead (see
          // `settingsLoading`). Allow a later retry.
          setSettingsFailed(true)
          settingsPromiseRef.current = null
        })
    }
    return settingsPromiseRef.current
  }

  const hasAttachments = postExtension.attachments.length > 0
  useEffect(() => {
    if (hasAttachments) void ensureGallerySettings()
    // ensureGallerySettings only touches refs and a state setter.
  }, [hasAttachments])

  const applyMedia = (id: string, media: MediaStorageSaveFileOutput) => {
    const { details } = media
    if (details) setDetailsById((current) => ({ ...current, [id]: details }))
    const focus = media.meta?.focus ?? null
    setFocusById((current) =>
      id in current ? current : { ...current, [id]: focus }
    )
    // An attachment of the status being edited keeps its own name: the media
    // row's description may be empty while the attachment carries alt text, and
    // only an explicit save in the dialog may change it.
    if (originalMediaIdsRef.current.has(id)) return
    const current = findAttachment(id)
    if (current) {
      replaceAttachment(id, { ...current, name: media.description ?? '' })
    }
  }

  // Ids whose details were fetched successfully (the answer may legitimately
  // be "no details"), and fetches currently running. Neither is re-requested.
  const fetchedDetailsRef = useRef<Set<string>>(new Set())
  const detailsInFlightRef = useRef<Map<string, Promise<void>>>(new Map())
  // Bumped per id whenever the dialog saves it, so a details read that started
  // earlier cannot overwrite what the user just saved.
  const savedGenerationRef = useRef<Map<string, number>>(new Map())
  // The tile that opened the dialog, so focus can go back to it on close.
  const detailsOpenerIdRef = useRef<string | null>(null)

  // `silent` skips the tile's busy state: a details refetch triggered by
  // opening the dialog must not disable the tile that has focus.
  const loadDetails = (id: string, { silent = false } = {}) => {
    if (fetchedDetailsRef.current.has(id)) return Promise.resolve()
    const running = detailsInFlightRef.current.get(id)
    if (running) return running
    if (!silent) setDetailsPending((current) => ({ ...current, [id]: true }))
    const promise = (async () => {
      try {
        const generation = savedGenerationRef.current.get(id) ?? 0
        const media = await getMedia(id)
        // Saved (or edited) in the dialog while this read was in flight: the
        // read is stale, so keep what the user saved.
        if ((savedGenerationRef.current.get(id) ?? 0) === generation) {
          applyMedia(id, media)
        }
        fetchedDetailsRef.current.add(id)
      } catch {
        // The tile simply shows the state it has; opening the dialog retries.
      } finally {
        detailsInFlightRef.current.delete(id)
        if (!silent) {
          setDetailsPending((current) => {
            const { [id]: _done, ...rest } = current
            return rest
          })
        }
      }
    })()
    detailsInFlightRef.current.set(id, promise)
    return promise
  }

  const settleSuggestion = (id: string) => {
    if (!isMountedRef.current) return
    setSuggestionsPending((current) => {
      const { [id]: _done, ...rest } = current
      return rest
    })
  }

  const runSuggestion = async (id: string) => {
    try {
      if (!isMountedRef.current || !findAttachment(id)) return
      const suggestions = await suggestMediaSubjects(id)
      if (!isMountedRef.current) return
      // Only the suggestions: anything the author saved meanwhile stays.
      setDetailsById((current) =>
        current[id]
          ? {
              ...current,
              [id]: { ...current[id], subjectSuggestions: suggestions }
            }
          : current
      )
    } catch {
      // Suggestions are an aid: the tile simply has none, and the dialog can
      // ask again.
    } finally {
      settleSuggestion(id)
    }
  }

  const pumpSuggestions = () => {
    while (
      suggestionsActiveRef.current < MAX_CONCURRENT_SUGGESTIONS &&
      suggestionQueueRef.current.length > 0
    ) {
      const id = suggestionQueueRef.current.shift()
      if (!id) break
      suggestionsActiveRef.current += 1
      void runSuggestion(id).finally(() => {
        suggestionsActiveRef.current -= 1
        pumpSuggestions()
      })
    }
  }

  // After an upload finishes and its details are read: ask the instance's image
  // model for the subject, if the server and the author's setting allow it.
  // Never blocks posting; the media of a status being edited is left alone.
  const requestSuggestions = async (id: string) => {
    if (
      suggestionRequestedRef.current.has(id) ||
      originalMediaIdsRef.current.has(id)
    ) {
      return
    }
    await ensureGallerySettings()
    const settings = gallerySettingsRef.current
    if (
      !settings?.subjectSuggestionsAvailable ||
      settings.subjectSuggestionMode !== 'model' ||
      !isMountedRef.current ||
      !findAttachment(id) ||
      suggestionRequestedRef.current.has(id)
    ) {
      return
    }
    suggestionRequestedRef.current.add(id)
    setSuggestionsPending((current) => ({ ...current, [id]: true }))
    suggestionQueueRef.current.push(id)
    pumpSuggestions()
  }

  // Uploads when the file is attached rather than at Post: the tile shows the
  // progress, the server reads the file's details, and Post only has to wait
  // for whatever is still in flight.
  const startUpload = (attachment: PostBoxAttachment) => {
    const { file, posterFile } = attachment
    if (!file) return
    const tempId = attachment.id
    setFileNames((current) => ({ ...current, [tempId]: file.name }))
    setUploadError(tempId, null)
    // Offline: the bytes wait in the draft, and the upload runs once the
    // connection is back (or the queued post's sender uploads them).
    if (getConnectionSnapshot().state !== 'online') {
      deferredUploadsRef.current.add(tempId)
      replaceAttachment(tempId, { ...attachment, isLoading: false })
      return
    }
    void ensureGallerySettings()
    replaceAttachment(tempId, { ...attachment, isLoading: true })

    const run = async () => {
      try {
        const uploaded = posterFile
          ? await uploadAttachment(file, posterFile)
          : await uploadAttachment(file)
        if (!uploaded) throw new Error('The server rejected the upload')
        revokeAttachmentUrls(attachment)
        const current = findAttachment(tempId)
        // Removed (or the composer unmounted) while uploading: the server copy
        // is an orphan, so delete it (best effort) and leave no state behind.
        if (!current || !isMountedRef.current) {
          deleteUnpostedMedia(uploaded.id).catch(() => undefined)
          return
        }
        localIdByIdRef.current.set(
          uploaded.id,
          localIdByIdRef.current.get(tempId) ?? tempId
        )
        setClientKeys((keys) => ({
          ...keys,
          [uploaded.id]: keys[tempId] ?? tempId
        }))
        replaceAttachment(tempId, {
          ...current,
          ...uploaded,
          // Explicit: the revoked blob poster must not survive when the
          // server returns no poster.
          posterUrl: uploaded.posterUrl,
          isLoading: false,
          file: undefined,
          posterFile: undefined
        })
        setFileNames((names) => ({ ...names, [uploaded.id]: file.name }))
        await loadDetails(uploaded.id)
        void requestSuggestions(uploaded.id)
      } catch (error) {
        const current = findAttachment(tempId)
        // Removed while uploading: nothing to mark as failed.
        if (!current || !isMountedRef.current) return
        replaceAttachment(tempId, { ...current, isLoading: false })
        // Never store '': the tile treats a falsy error as "no error".
        setUploadError(
          tempId,
          error instanceof Error && error.message
            ? error.message
            : 'Upload failed'
        )
      }
    }
    const promise = run().finally(() => {
      if (uploadsRef.current.get(tempId) === promise) {
        uploadsRef.current.delete(tempId)
      }
    })
    uploadsRef.current.set(tempId, promise)
  }

  // Read through a ref: the listener outlives the render that registered it.
  const startUploadRef = useRef(startUpload)
  startUploadRef.current = startUpload
  useEffect(
    () =>
      onConnectionRestored(() => {
        const ids = [...deferredUploadsRef.current]
        deferredUploadsRef.current.clear()
        ids.forEach((id) => {
          const attachment = findAttachment(id)
          if (attachment?.file) startUploadRef.current(attachment)
        })
      }),
    // findAttachment only reads a ref.
    []
  )

  const uploadMediaAttachments = async () => {
    // Uploads start when media is attached; wait for the ones still running.
    await Promise.all(Array.from(uploadsRef.current.values()))

    const attachments = postExtensionRef.current.attachments
    attachments.forEach((attachment, index) => {
      if (!attachment.file) return
      const reason = uploadErrorsRef.current[attachment.id]
      throw new Error(
        `Fail to upload ${getAttachmentLabel(attachment, fileNames, index)}${reason ? `: ${reason}` : ''}`
      )
    })
    return attachments
  }

  const openDetails = async (id: string) => {
    // The post is about to use this media; nothing may change it mid-submit.
    if (isPosting || submitInFlightRef.current) return
    const missing = postExtensionRef.current.attachments.filter(
      (item) =>
        !item.file &&
        !item.isLoading &&
        !detailsById[item.id] &&
        !fetchedDetailsRef.current.has(item.id) &&
        !detailsInFlightRef.current.has(item.id)
    )
    await Promise.all([
      ensureGallerySettings(),
      ...missing.map((item) => loadDetails(item.id, { silent: true }))
    ])
    // The awaits above leave a window: a submit may have started, or the
    // attachment may have been removed or replaced (poll, fitness file).
    if (
      !isMountedRef.current ||
      submitInFlightRef.current ||
      !findAttachment(id)
    ) {
      return
    }
    detailsOpenerIdRef.current = id
    setActiveDetailsId(id)
  }

  const closeDetails = () => {
    const openerId = detailsOpenerIdRef.current
    setActiveDetailsId(null)
    if (!openerId) return
    // After the dialog has unmounted (and Radix has run its own focus return).
    setTimeout(() => {
      document
        .querySelector<HTMLElement>(
          `[data-attachment-tile="${CSS.escape(openerId)}"]`
        )
        ?.focus()
    }, 0)
  }

  // The photo editor saved or reverted an attachment: the composer takes over
  // its new file (url, size) and the details that came with it.
  const onMediaEdited = (
    id: string,
    media: MediaStorageSaveFileOutput,
    posts: { updated: string[] }
  ) => {
    const current = findAttachment(id)
    if (current && shouldTakeEditedMedia(editStatus, id, posts.updated)) {
      replaceAttachment(id, {
        ...current,
        url: media.url,
        mediaType: media.mime_type,
        width: media.meta.original.width,
        height: media.meta.original.height
      })
    }
    const edited = media.details
    if (edited) setDetailsById((all) => ({ ...all, [id]: edited }))
    // The new file comes with its own focal point.
    const focus = media.meta?.focus ?? null
    setFocusById((all) => ({ ...all, [id]: focus }))
  }

  const onDetailsSaved = (saved: MediaDetailsSavedItem[]) => {
    saved.forEach((item) => {
      savedGenerationRef.current.set(
        item.id,
        (savedGenerationRef.current.get(item.id) ?? 0) + 1
      )
    })
    setDetailsById((current) => {
      const next = { ...current }
      saved.forEach((item) => {
        if (item.details) next[item.id] = item.details
      })
      return next
    })
    setDecorativeIds((current) => {
      const next = { ...current }
      saved.forEach((item) => {
        if (item.decorative) next[item.id] = true
        else delete next[item.id]
      })
      return next
    })
    saved.forEach((item) => {
      const current = findAttachment(item.id)
      if (current) {
        replaceAttachment(item.id, { ...current, name: item.description })
      }
    })
    setFocusById((current) => {
      const next = { ...current }
      for (const item of saved) {
        if (item.focus !== undefined) next[item.id] = item.focus
      }
      return next
    })
    // In edit mode a description-only change makes the draft dirty (the
    // description is sent as media_attributes on Update).
    // Not mid-submit: that would re-enable Update while the request is in flight.
    if (editStatus && !submitInFlightRef.current) {
      setAllowPost(isEditSubmittable())
    }
  }

  const resetMediaState = () => {
    deferredUploadsRef.current.clear()
    suggestionRequestedRef.current.clear()
    suggestionQueueRef.current = []
    setSuggestionsPending({})
    uploadsRef.current.clear()
    fetchedDetailsRef.current.clear()
    detailsInFlightRef.current.clear()
    uploadErrorsRef.current = {}
    setUploadErrors({})
    setDetailsById({})
    setDecorativeIds({})
    setFocusById({})
    setClientKeys({})
    setFileNames({})
    setDetailsPending({})
    setActiveDetailsId(null)
    localIdByIdRef.current.clear()
    fitnessLocalIdRef.current = null
  }

  // Empties the composer for the next post, which opens with the audience of
  // the post it answers (Bluesky has only public ones), else with the author's
  // Settings defaults.
  const getOpeningVisibility = () => {
    if (isBlueskyOnly) return 'public'
    return replyStatus
      ? getStatusVisibility(replyStatus)
      : postingDefaultsRef.current.visibility
  }
  const resetPostExtension = () => {
    const opening = {
      visibility: getOpeningVisibility(),
      quoteApprovalPolicy: postingDefaultsRef.current.quotePolicy
    }
    audiencePickedRef.current = {}
    hadWorkoutRef.current = false
    postExtensionRef.current = { ...createDefaultState(), ...opening }
    dispatch(resetExtension(opening))
  }

  decorativeIdsRef.current = decorativeIds

  // Whether a settled attachment still lacks the description the instance
  // requires. Still uploading or failed items are skipped (the tile says so;
  // "add a description" would be misleading until there is a stored media to
  // describe), and so is media already on the status being edited: a legacy
  // item posted without a description must not block a typo fix.
  const isUndescribed = (
    item: PostBoxAttachment,
    decorative: Record<string, true>
  ) =>
    !item.file &&
    !item.isLoading &&
    !originalMediaIdsRef.current.has(item.id) &&
    !(item.name ?? '').trim() &&
    !decorative[item.id]

  // The submit gate. Unlike the tile prompt below (render state), this runs
  // after the uploads have settled: an upload still in flight when Post was
  // clicked has no description yet but may well need one.
  const hasMissingDescriptionAfterUploads = async (
    attachments: PostBoxAttachment[]
  ) => {
    await ensureGallerySettings()
    if (gallerySettingsRef.current?.allowEmptyDescription !== false) {
      return false
    }
    return attachments.some((item) =>
      isUndescribed(item, decorativeIdsRef.current)
    )
  }

  const descriptionRequired = gallerySettings?.allowEmptyDescription === false
  // Post waits for the settings so the description requirement cannot be
  // skipped by posting before they arrive; a failed load fails open.
  // Media already on the status being edited is not re-validated: a legacy
  // item posted without a description must not block a typo fix.
  const hasUndescribedAttachment = postExtension.attachments.some((item) =>
    isUndescribed(item, decorativeIds)
  )
  const settingsLoading =
    hasUndescribedAttachment && !gallerySettings && !settingsFailed
  const missingDescription = descriptionRequired && hasUndescribedAttachment

  // The key and the attempt are written to the draft before the POST. If that
  // write fails the post is NOT sent: a lost response plus a lost key would
  // send the same post again under a new key after a reload.
  const checkpointAttempt = async () => {
    const key = submitIdempotencyRef.current
    if (!key) return true
    if (await composerDraft.recordAttempt(key)) return true
    const conflicted = composerDraft.isConflicted()
    setSubmitError({
      title: "Couldn't send.",
      message: conflicted
        ? DRAFT_CONFLICT_SEND_NOTICE
        : DRAFT_NOT_SAVED_SEND_NOTICE,
      retryable: !conflicted
    })
    setIsPosting(false)
    setAllowPost(true)
    return false
  }

  // Ends a send or a hand-off: releases the submit guard, or hands it to a
  // re-target that arrived meanwhile. `sent` is true once the post left this
  // composer (posted, kept as a draft or queued).
  const settleSend = (sent: boolean) => {
    if (!retargetPendingRef.current) {
      submitInFlightRef.current = false
      setSettledSends((count) => count + 1)
      return
    }
    retargetPendingRef.current = false
    // Still this send's composer until it moves on: nothing can be sent
    // from it (under the new target's mode) while the draft is kept.
    const moveOn = () => {
      submitInFlightRef.current = false
      setRetargetAfterSend((count) => count + 1)
    }
    // Not sent: kept in Drafts (or offered in the note) first, as closing
    // a reply does, so moving on never drops it silently.
    // An edit of a published post is never a draft, whatever happens to it.
    if (sent || editStatus) moveOn()
    else void composerDraft.keep().then(moveOn, moveOn)
  }

  const { trackPreparing, holdSend, isHoldingSend, cancelHeldSend } =
    useSendAfterMedia({
      // Media replaces a poll: that is not the post its author sent.
      target: JSON.stringify([
        replyStatus?.id,
        quotedStatus?.id,
        editStatus?.id,
        profile.id,
        postExtension.poll.showing
      ]),
      isHeld: settingsLoading,
      run: (send) =>
        void (send === 'post' ? onPost() : onHandOff(send === 'queue'))
    })

  // Offline: keep the post as a draft, or queue it to send when back online.
  // Runs under the same guards as `onPost`.
  const onHandOff = async (queue: boolean) => {
    if (submitInFlightRef.current) return
    // New props not applied yet: the content belongs to the previous target.
    if (
      editStatus?.id !== draftTarget.editId ||
      replyStatus?.id !== draftTarget.replyTo?.id ||
      quotedStatus?.id !== draftTarget.quoteOf?.id
    ) {
      return
    }
    if (holdSend(queue ? 'queue' : 'save')) return
    // Nothing worth keeping (an untouched composer): no empty record.
    if (getDraftContent() === null) return
    if (queue) {
      if (isBlueskyOnly) return
      if (!allowPost) return
      if (!draftLocked && !isWithinPostLengthLimit(textRef.current)) {
        return
      }
      if (postExtension.poll.showing && postExtension.fitnessFile) {
        setWarningMsg(
          'You cannot create a poll while a fitness file is attached.'
        )
        return
      }
    }
    submitInFlightRef.current = true
    let handedOff = false
    setIsPosting(true)
    setWarningMsg(null)
    setSubmitError(null)
    try {
      handedOff = await composerDraft.handOff({ queue })
      if (handedOff) {
        // The draft owns the media now (uploaded ids and stored bytes): reset
        // without deleting any of it. An upload still running finds no
        // attachment when it ends and deletes its own orphan.
        submitIdempotencyRef.current = null
        setLockedMessage(null)
        resetPostExtension()
        resetMediaState()
        setText('')
        textRef.current = ''
        setAllowPost(false)
        onHandedOff?.()
      }
    } catch {
      handedOff = false
    } finally {
      if (!handedOff) {
        const conflicted = composerDraft.isConflicted()
        setSubmitError({
          title: queue ? "Couldn't queue." : "Couldn't save.",
          message: conflicted
            ? DRAFT_CONFLICT_SEND_NOTICE
            : DRAFT_NOT_SAVED_SEND_NOTICE,
          retryable: !conflicted,
          handOff: queue ? 'queue' : 'save'
        })
      }
      setIsPosting(false)
      settleSend(handedOff)
    }
  }

  // Undefined goes out as no `visibility`: the server applies the default.
  const postVisibility = getPostVisibility(postExtension)

  const onPost = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault()
    if (!allowPost) return
    if (isBlueskyOnly && draftLockedRef.current) return
    // A Bluesky reply carrying media other than images (say, restored from a
    // draft) must not upload or silently drop it: keep the draft and its
    // attachments until the user removes them.
    if (
      isBlueskyOnly &&
      [
        ...postExtension.attachments,
        ...postExtensionRef.current.attachments
      ].some((attachment) => !isBlueskyReplyAttachment(attachment))
    ) {
      return
    }
    if (missingDescription || settingsLoading) return
    if (!draftLocked && !isWithinPostLengthLimit(textRef.current)) return
    if (submitInFlightRef.current) return
    // New props not applied yet (the re-target effect runs after the render
    // that brought them): never send this composer's content under them.
    if (
      editStatus?.id !== draftTarget.editId ||
      replyStatus?.id !== draftTarget.replyTo?.id ||
      quotedStatus?.id !== draftTarget.quoteOf?.id
    ) {
      return
    }
    if (holdSend('post')) return
    submitInFlightRef.current = true
    // Set once the post went out: a re-target waiting for it then just moves on.
    let sent = false
    const retryingLockedDraft = draftLocked

    setAllowPost(false)
    setIsPosting(true)
    setWarningMsg(null)
    setSubmitError(null)
    const message = text
    const contentWarning = postExtension.contentWarningVisible
      ? postExtension.contentWarning
      : ''
    let createAttempt: PostBoxAttachment[] = []
    let createFitnessFileId: string | undefined
    try {
      if (postExtension.poll.showing && postExtension.fitnessFile) {
        setWarningMsg(
          'You cannot create a poll while a fitness file is attached.'
        )
        setIsPosting(false)
        setAllowPost(true)
        return
      }

      if (postExtension.poll.showing) {
        const poll = postExtension.poll
        const choices = poll.choices.map((item) => item.text)
        const pollFingerprint = getSubmitFingerprint(postExtension)
        if (submitIdempotencyRef.current?.fingerprint !== pollFingerprint) {
          submitIdempotencyRef.current = {
            fingerprint: pollFingerprint,
            key: generatePublicId()
          }
        }
        if (!(await checkpointAttempt())) return
        await createPoll({
          message,
          contentWarning,
          choices,
          durationInSeconds: poll.durationInSeconds,
          pollType: poll.pollType,
          replyStatus,
          visibility: postVisibility,
          quoteApprovalPolicy: postExtension.quoteApprovalPolicy,
          // The author's own picks only: an unset one is the Settings default,
          // which the server applies, so the key's fingerprint does not move
          // when the defaults finish loading.
          language: postExtension.language,
          sensitive: postExtension.sensitive,
          blueskyCrosspost: postExtension.blueskyCrosspost,
          idempotencyKey: submitIdempotencyRef.current.key
        })

        submitIdempotencyRef.current = null
        setLockedMessage(null)
        void composerDraft.release()
        resetPostExtension()
        resetMediaState()
        // Clear the draft like the note branch does. Leaving the question text
        // behind re-arms the (now poll-less) composer, so a second click posts
        // it again as a plain note.
        setText('')
        textRef.current = ''
        setIsPosting(false)
        sent = true
        return
      }

      if (editStatus) {
        const attachments = await uploadMediaAttachments()
        if (await hasMissingDescriptionAfterUploads(attachments)) {
          setIsPosting(false)
          setAllowPost(true)
          return
        }
        const baselineText = getEditableStatusText(editStatus, host)
        const baselineContentWarning = editStatus.summary ?? ''
        const currentContentWarning = postExtension.contentWarningVisible
          ? postExtension.contentWarning
          : ''
        const attachmentsChanged = !areAttachmentIdsEqualInOrder(
          attachments,
          getEditableStatusAttachments(editStatus)
        )
        const updateMessage = message !== baselineText ? message : undefined
        // A Bluesky post has no content warning the composer may change, so it
        // sends the post's own (empty for every post this can edit).
        const updateContentWarning = isBlueskyOwnEdit
          ? baselineContentWarning
            ? undefined
            : ''
          : currentContentWarning !== baselineContentWarning
            ? currentContentWarning
            : undefined
        // A Bluesky post's images stay as they are: only their alt text, from
        // the inline fields, goes.
        const updateAttachments =
          !isBlueskyOwnEdit && attachmentsChanged ? attachments : undefined
        const updateMediaAttributes = isBlueskyOwnEdit
          ? getChangedOwnAltTexts()
          : getChangedAttachmentDescriptions(
              attachments,
              getEditableStatusAttachments(editStatus)
            )
        // Language and sensitive go only when Post options changed them, so
        // an edit keeps the post's own.
        const updateLanguage =
          postExtension.language !== undefined &&
          postExtension.language !== (editStatus.language ?? undefined)
            ? postExtension.language
            : undefined
        const updateSensitive =
          !isBlueskyOwnEdit &&
          postExtension.sensitive !== undefined &&
          postExtension.sensitive !== (editStatus.sensitive ?? false)
            ? postExtension.sensitive
            : undefined

        if (
          updateMessage === undefined &&
          updateContentWarning === undefined &&
          updateAttachments === undefined &&
          updateMediaAttributes.length === 0 &&
          updateLanguage === undefined &&
          updateSensitive === undefined
        ) {
          setIsPosting(false)
          return
        }

        const updateResponse = await updateNote({
          statusId: editStatus.id,
          message: updateMessage,
          contentWarning: updateContentWarning,
          attachments: updateAttachments,
          mediaAttributes:
            updateMediaAttributes.length > 0
              ? updateMediaAttributes
              : undefined,
          language: updateLanguage,
          sensitive: updateSensitive
        })
        const responseStatus = updateResponse.status
        const responseCreatedAt = getTimestamp(
          responseStatus.createdAt,
          editStatus.createdAt
        )
        const responseUpdatedAt = getTimestamp(
          responseStatus.updatedAt,
          Date.now()
        )
        const responseStatusId = responseStatus.id || editStatus.id
        markAttachmentsPosted(attachments)
        const {
          linkPreview: _previousLinkPreview,
          sanitizedHtml: _previousSanitizedHtml,
          ...editStatusWithoutPreview
        } = editStatus
        const updatedStatus: EditableStatus = {
          ...editStatusWithoutPreview,
          id: responseStatusId,
          text: responseStatus.text ?? message,
          ...(typeof updateResponse.content === 'string'
            ? { sanitizedHtml: updateResponse.content }
            : {}),
          summary: updateResponse.spoilerText.trim() || null,
          language: updateResponse.language ?? editStatus.language,
          sensitive: updateResponse.sensitive ?? editStatus.sensitive,
          attachments: getStatusAttachmentsFromUpdateResponse({
            actorId: editStatus.actorId,
            existingAttachments: editStatus.attachments,
            mediaAttachments: updateResponse.mediaAttachments,
            uploadedAttachments: attachments,
            statusId: responseStatusId,
            updatedAt: responseUpdatedAt
          }),
          ...(updateResponse.linkPreview
            ? { linkPreview: updateResponse.linkPreview }
            : {}),
          createdAt: responseCreatedAt,
          updatedAt: responseUpdatedAt
        }
        if (updatedStatus.type === StatusType.enum.Note) {
          syncPendingLinkPreviewForStatus(updatedStatus)
        }
        updateListPlaces(
          responseStatusId,
          (target) =>
            withRefreshedStatusBody(target, updatedStatus) as EditableStatus
        )
        onPostUpdated(updatedStatus)
        resetPostExtension()
        resetMediaState()

        setText('')
        setIsPosting(false)
        return
      }

      let fitnessFileId: string | undefined
      if (postExtension.fitnessFile) {
        if (postExtension.fitnessFile.uploadedId) {
          fitnessFileId = postExtension.fitnessFile.uploadedId
        } else {
          dispatch(setFitnessFileUploading(true))
          try {
            const uploadedFitnessFile = await uploadFitnessFile(
              postExtension.fitnessFile.file
            )
            fitnessFileId = uploadedFitnessFile.id
            dispatch(setFitnessFileUploaded(uploadedFitnessFile.id))
            // The draft reads the ref, which only follows a render.
            if (postExtensionRef.current.fitnessFile) {
              postExtensionRef.current = {
                ...postExtensionRef.current,
                fitnessFile: {
                  ...postExtensionRef.current.fitnessFile,
                  uploadedId: uploadedFitnessFile.id
                }
              }
            }
          } catch (error) {
            dispatch(setFitnessFileUploading(false))
            const errorMessage =
              error instanceof Error && error.message
                ? error.message
                : `Fail to upload ${postExtension.fitnessFile.file.name}`
            setWarningMsg(errorMessage)
            setIsPosting(false)
            setAllowPost(true)
            return
          }
        }
      }

      const attachments = await uploadMediaAttachments()
      if (await hasMissingDescriptionAfterUploads(attachments)) {
        setIsPosting(false)
        setAllowPost(true)
        return
      }

      createAttempt = attachments
      createFitnessFileId = fitnessFileId
      const noteFingerprint = getSubmitFingerprint(
        postExtension,
        attachments,
        fitnessFileId
      )
      if (submitIdempotencyRef.current?.fingerprint !== noteFingerprint) {
        submitIdempotencyRef.current = {
          fingerprint: noteFingerprint,
          key: generatePublicId()
        }
      }

      if (!(await checkpointAttempt())) return
      const response = await createNote({
        message,
        contentWarning: isBlueskyOnly ? '' : contentWarning,
        replyStatus,
        quotedStatus,
        attachments,
        fitnessFileId: isBlueskyOnly ? undefined : fitnessFileId,
        visibility: isBlueskyOnly ? 'public' : postVisibility,
        quoteApprovalPolicy: postExtension.quoteApprovalPolicy,
        language: postExtension.language,
        sensitive: postExtension.sensitive,
        blueskyCrosspost: postExtension.blueskyCrosspost,
        idempotencyKey: submitIdempotencyRef.current.key
      })

      submitIdempotencyRef.current = null
      setLockedMessage(null)
      const { status, attachments: storedAttachments } = response
      markAttachmentsPosted(attachments)
      if (status.type === StatusType.enum.Note) {
        syncPendingLinkPreviewForStatus(status)
      }
      // The posted status owns the media now: drop the draft and its bytes only.
      void composerDraft.release()
      onPostCreated(status, storedAttachments)
      resetPostExtension()
      resetMediaState()

      setText('')
      setIsPosting(false)
      sent = true
    } catch (error) {
      setIsPosting(false)
      const heldPost = editStatus ? null : getHeldPost(error)
      if (heldPost) {
        // Kept back by a check. The server has the post and its media now, and
        // it is on the Drafts page: let go of it as of a posted one.
        submitIdempotencyRef.current = null
        setLockedMessage(null)
        markAttachmentsPosted(createAttempt)
        if (createFitnessFileId) {
          keptFitnessFileIdsRef.current.add(createFitnessFileId)
        }
        void composerDraft.release()
        resetPostExtension()
        resetMediaState()
        setText('')
        textRef.current = ''
        setAllowPost(false)
        sent = true
        drafts?.notifyHeldPost(heldPost)
        onHandedOff?.()
        return
      }
      reportRequestFailure(error)
      if (
        isBlueskyOnly &&
        error instanceof ApiRequestError &&
        error.status === 503 &&
        BLUESKY_REPLY_LOCKING_MESSAGES.includes(error.message)
      ) {
        // Saved or posted already: resending would post the reply twice.
        setLockedMessage(error.message)
        setAllowPost(false)
        void composerDraft.recordLock(
          error.message,
          submitIdempotencyRef.current
        )
        return
      }
      setAllowPost(true)
      const fallbackMessage = editStatus
        ? 'Fail to update the post'
        : 'Fail to create a post'
      // The server keeps the post (and the media it uses) only on create. A
      // Bluesky reply it kept answers with one of the locking messages above,
      // so any other Bluesky reply failure was not kept.
      const keptByServer =
        !editStatus && !isBlueskyOnly && isPostKeptByServer(error)
      if (keptByServer) {
        markAttachmentsPosted(createAttempt)
        if (createFitnessFileId) {
          keptFitnessFileIdsRef.current.add(createFitnessFileId)
        }
      }
      const { action, message: failureMessage } = classifyFailedPost(error, {
        retryingLocked: retryingLockedDraft,
        fallbackMessage,
        wayOut: 'discard the draft',
        kept: keptByServer
      })
      if (action === 'lock') {
        setLockedMessage(failureMessage)
        // Persist the key and the lock: a reopened draft must retry under the
        // same key, or it duplicates the post the server kept.
        void composerDraft.recordLock(
          failureMessage,
          submitIdempotencyRef.current
        )
      } else {
        if (action === 'unlock') {
          // Nothing is kept under this key any more: let the draft be edited
          // again under a new key instead of stranding it.
          setLockedMessage(null)
          submitIdempotencyRef.current = null
          void composerDraft.recordLock(null, null)
        }
        // A lock shows only its own status line.
        setSubmitError({
          title: editStatus ? "Couldn't update." : "Couldn't send.",
          message: failureMessage,
          retryable: true
        })
      }
    } finally {
      settleSend(sent)
    }
  }

  // The way out of a locked draft: clear it and its key. Its media and
  // fitness file belong to the kept post (marked kept when the server kept
  // it), so they are only dropped from the composer, never deleted.
  const onDiscardLockedDraft = () => {
    if (submitInFlightRef.current) return
    // Before the composer clears: the draft's media is the kept post's, so
    // this deletes only the local record.
    void composerDraft.discard()
    submitIdempotencyRef.current = null
    setLockedMessage(null)
    setWarningMsg(null)
    setSubmitError(null)
    setText('')
    textRef.current = ''
    resetPostExtension()
    resetMediaState()
    setAllowPost(false)
  }

  // Closing a reply or quote: text worth keeping stays in Drafts (and says
  // so); a locked or empty draft is dropped.
  const settleDraftOnClose = () => {
    if (editStatus) return
    if (!draftLocked && getDraftContent() !== null) void composerDraft.keep()
    else void composerDraft.discard()
  }

  const onCloseReply = () => {
    // A submit in flight owns the draft: closing now would lose its result.
    if (submitInFlightRef.current) return
    settleDraftOnClose()
    onDiscardReply()
    setText('')
  }

  const onCloseQuote = () => {
    if (submitInFlightRef.current) return
    settleDraftOnClose()
    onDiscardQuote?.()
  }

  const onRemoveAttachment = (attachmentId: string) => {
    // Removing deletes the uploaded media, which the in-flight post is using.
    if (isPosting || submitInFlightRef.current) return
    // Read the ref, not the render closure (an upload may have replaced the
    // list since), and resolve the target by id, not by position.
    const attachment = findAttachment(attachmentId)
    if (!attachment) return
    revokeAttachmentUrls(attachment)
    discardUploadedMedia([attachment])
    setUploadError(attachment.id, null)
    const prune = <T,>(record: Record<string, T>) => {
      const { [attachment.id]: _removed, ...rest } = record
      return rest
    }
    setFileNames(prune)
    setDetailsById(prune)
    setDecorativeIds(prune)
    setDetailsPending(prune)
    fetchedDetailsRef.current.delete(attachment.id)
    const nextAttachments = postExtensionRef.current.attachments.filter(
      (item) => item.id !== attachment.id
    )
    const nextExtension = {
      ...postExtensionRef.current,
      attachments: nextAttachments
    }
    postExtensionRef.current = nextExtension
    dispatch(setAttachments(nextAttachments))
    if (editStatus) {
      setAllowPost(isEditSubmittable(textRef.current, nextExtension))
      return
    }
    setAllowPost(canSubmitNewPost(textRef.current, nextExtension))
  }

  const onRemoveFitnessFile = useCallback(async () => {
    const fitnessFile = postExtensionRef.current.fitnessFile
    if (!fitnessFile) {
      return true
    }

    const clearFitnessFile = () => {
      dispatch(removeFitnessFile())
      const nextExtension = {
        ...postExtensionRef.current,
        fitnessFile: undefined
      }
      postExtensionRef.current = nextExtension
      setAllowPost(canSubmitNewPost(textRef.current, nextExtension))
    }

    const uploadedId = fitnessFile.uploadedId
    if (
      !uploadedId ||
      keptFitnessFileIdsRef.current.has(uploadedId) ||
      composerDraft.deferServerDelete(uploadedId, () =>
        deleteUnpostedFitnessFile(uploadedId)
      )
    ) {
      clearFitnessFile()
      return true
    }

    const inFlight = fitnessCleanupInFlightRef.current
    if (inFlight?.uploadedId === uploadedId) {
      return inFlight.promise
    }

    const cleanupPromise = (async () => {
      try {
        setWarningMsg(null)
        // False: a post uses it (another tab sent this draft), so it stays.
        await deleteUnpostedFitnessFile(uploadedId)
        clearFitnessFile()
        return true
      } catch (error) {
        const errorMessage =
          error instanceof Error && error.message
            ? error.message
            : 'Failed to delete uploaded fitness file'
        setWarningMsg(errorMessage)
        return false
      } finally {
        if (fitnessCleanupInFlightRef.current?.uploadedId === uploadedId) {
          fitnessCleanupInFlightRef.current = null
        }
      }
    })()

    fitnessCleanupInFlightRef.current = {
      uploadedId,
      promise: cleanupPromise
    }

    return cleanupPromise
  }, [canSubmitNewPost])

  const onQuickPost = async (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(event.metaKey || event.ctrlKey)) return
    if (event.code !== 'Enter') return
    if (!allowPost) return
    if (!formRef.current) return
    // Offline the shortcut follows the primary button, never a live send.
    if (offlineSplit) return void onHandOff(!queueDisabledReason)
    await onPost()
  }

  const fitnessFileInputRef = useRef<FitnessFileInputHandle>(null)

  const onTextChange = (value: string) => {
    setText(value)
    textRef.current = value
    if (editStatus) {
      setAllowPost(isEditSubmittable(value))
      return
    }
    setAllowPost(canSubmitNewPost(value, postExtensionRef.current))
  }

  const onContentWarningChange = (value: string) => {
    dispatch(setContentWarning(value))
    if (!editStatus) return

    const nextExtension = {
      ...postExtensionRef.current,
      contentWarning: value,
      contentWarningVisible:
        postExtensionRef.current.contentWarningVisible || value.length > 0
    }
    postExtensionRef.current = nextExtension
    setAllowPost(isEditSubmittable(textRef.current, nextExtension))
  }

  // Post options' language and sensitive media. While editing, a change to
  // either is an edit on its own.
  const onPostOptionChange = (
    change: Pick<StatusExtension, 'language' | 'sensitive'>
  ) => {
    if (change.language !== undefined) dispatch(setLanguage(change.language))
    if (change.sensitive !== undefined) {
      dispatch(setSensitive(change.sensitive))
    }
    if (!editStatus) return
    const nextExtension = { ...postExtensionRef.current, ...change }
    postExtensionRef.current = nextExtension
    setAllowPost(isEditSubmittable(textRef.current, nextExtension))
  }

  /** Returns what it told about media it had to remove, if anything. */
  const onFitnessFileSelected = (file: File): string | undefined => {
    let notice: string | undefined
    setWarningMsg(null)
    // A workout and media may share one post. The route map the fitness job
    // adds takes the last attachment slot, so keep at most
    // `maxMediaAttachments - 1` photos and drop the newest extras.
    const cap = getMediaAttachmentCap(maxMediaAttachments, true)
    const current = postExtensionRef.current.attachments
    if (current.length > cap) {
      const removed = current.slice(cap)
      // The same removal as the tile's Remove button: revoke, delete the
      // upload, and prune the per-id names, details and decorative marks.
      removed.forEach((attachment) => onRemoveAttachment(attachment.id))
      notice = `A workout leaves room for ${cap} ${cap === 1 ? 'attachment' : 'attachments'}; the extra ${removed.length} ${removed.length === 1 ? 'was' : 'were'} removed`
      setWarningMsg(notice)
    }
    const nextExtension = {
      ...postExtensionRef.current,
      fitnessFile: { file, uploading: false }
    }
    postExtensionRef.current = nextExtension
    dispatch(setFitnessFile(file))
    if (!editStatus) {
      fitnessLocalIdRef.current = generatePublicId()
      composerDraft.attachBlob(fitnessLocalIdRef.current, file)
    }
    setAllowPost(
      hasNewPostContent(textRef.current, nextExtension, maxStatusCharacters)
    )
    return notice
  }

  // Adds one prepared attachment to the composer. Shared by the media picker
  // and the Web Share Target seed so both take the same path (upload, draft
  // blob, cap).
  const addAttachmentToComposer = (attachment: PostBoxAttachment): boolean => {
    // A send waits for the batches being prepared (`useSendAfterMedia`), so
    // this is only a guard: a late one must not change what is being posted.
    if (
      (isBlueskyOnly && !isBlueskyReplyAttachment(attachment)) ||
      submitInFlightRef.current ||
      draftLockedRef.current
    ) {
      if (attachment.url.startsWith('blob:')) {
        URL.revokeObjectURL(attachment.url)
      }
      if (attachment.posterUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(attachment.posterUrl)
      }
      return false
    }
    // Bounds postExtensionRef, not postExtension: this callback writes the ref
    // synchronously below, before dispatch, so the reducer's own addAttachment
    // cap (which guards only the committed postExtension) never sees a ref that
    // already raced ahead of it. Two overlapping picker batches can each read a
    // stale, still-below-cap availableSlots before either resolves, so this
    // check is not redundant with the picker's availableSlots gate or the
    // reducer's cap — do not delete it as a "already checked twice"
    // simplification.
    const cap = isBlueskyOnly
      ? Math.min(maxMediaAttachments, BLUESKY_MAX_POST_IMAGES)
      : getMediaAttachmentCap(
          maxMediaAttachments,
          Boolean(postExtensionRef.current.fitnessFile)
        )
    if (postExtensionRef.current.attachments.length >= cap) {
      if (attachment.url.startsWith('blob:')) {
        URL.revokeObjectURL(attachment.url)
      }
      if (attachment.posterUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(attachment.posterUrl)
      }
      return false
    }
    // Pending from the start: the upload begins right below.
    const pendingAttachment = attachment.file
      ? { ...attachment, isLoading: true }
      : attachment
    const nextExtension = {
      ...postExtensionRef.current,
      attachments: [...postExtensionRef.current.attachments, pendingAttachment],
      poll: {
        ...createDefaultState().poll
      }
    }
    postExtensionRef.current = nextExtension
    dispatch(addAttachment(pendingAttachment, cap))
    startUpload(pendingAttachment)
    if (!editStatus && attachment.file) {
      composerDraft.attachBlob(
        pendingAttachment.id,
        attachment.file,
        attachment.posterFile
      )
    }
    if (editStatus) {
      setAllowPost(isEditSubmittable(textRef.current, nextExtension))
      return true
    }
    setAllowPost(
      hasNewPostContent(textRef.current, nextExtension, maxStatusCharacters)
    )
    return true
  }

  const isSending = isPosting || isHoldingSend

  // Pasted and dropped files go in through the same two entries as picked ones:
  // the media button and the Fitness file item, each only where it is offered.
  const uploadMediaRef = useRef<UploadMediaButtonHandle>(null)
  const isLocked = isPosting || draftLocked
  const mediaCap = isBlueskyOnly
    ? Math.min(maxMediaAttachments, BLUESKY_MAX_POST_IMAGES)
    : getMediaAttachmentCap(
        maxMediaAttachments,
        Boolean(postExtension.fitnessFile)
      )
  const takesFitnessFile = !replyStatus && !editStatus
  const addFiles = (files: File[]) => {
    if (isLocked) return
    const workout = takesFitnessFile ? files.find(isFitnessFile) : undefined
    let notice: string | undefined
    if (workout) {
      // Rendered at once: the media button then counts with the slot the
      // workout takes and without the photo it pushed out.
      flushSync(() => {
        notice = onFitnessFileSelected(workout)
      })
    }
    const media = files.filter((file) => file !== workout)
    if (media.length > 0) uploadMediaRef.current?.addFiles(media, notice)
  }
  const { isDragging, fileHandlers } = useComposerFiles({
    enabled:
      !isLocked &&
      (takesFitnessFile ||
        (Boolean(isMediaUploadEnabled) &&
          !isBlueskyOwnEdit &&
          postExtension.attachments.length < mediaCap)),
    onFiles: addFiles
  })

  // Hands the composer's workout file to the batch importer. The file is staged
  // in the share database, which `/fitness/files` reads and deletes.
  const onBatchImportFitnessFile = async () => {
    const fitness = postExtensionRef.current.fitnessFile
    if (!fitness) return
    const id = await stageShareFiles([fitness.file])
    if (!id) return
    window.location.assign(`/fitness/files?share=${encodeURIComponent(id)}`)
  }

  const onTogglePoll = () => {
    if (isBlueskyOnly) return
    // The poll replaces any attached media (the reducer drops it and revokes
    // the previews), so delete what was already uploaded for it instead of
    // orphaning it on the server.
    if (!submitInFlightRef.current) {
      discardUploadedMedia(postExtensionRef.current.attachments)
      resetMediaState()
    }
    dispatch(setPollVisibility(!postExtension.poll.showing))
  }

  const onToggleContentWarning = () => {
    if (isBlueskyOnly) return
    const nextVisible = !postExtension.contentWarningVisible
    dispatch(setContentWarningVisibility(nextVisible))
    if (!editStatus) return

    const nextExtension = {
      ...postExtensionRef.current,
      contentWarningVisible: nextVisible
    }
    postExtensionRef.current = nextExtension
    setAllowPost(isEditSubmittable(textRef.current, nextExtension))
  }

  /**
   * Handle default message in Postbox
   *
   * - If there is no reply, always return empty string
   * - If there is reply, but the reply is current actor, don't append current
   *   actor handle name.
   * - If there is reply, return reply status actor handle name with domain,
   *   followed by the other mention handles carried on the reply's tags
   *   (excluding the current actor).
   *
   * @param profile current actor profile
   * @param replyStatus status that user want to reply to
   * @returns default message that user will use to send out the status with start and end selection
   */
  const getDefaultMessage = (
    profile: ActorProfile,
    replyStatus?: StatusNote
  ): [string, number, number] | null => {
    if (!replyStatus) return null
    if (isBlueskyStatus(replyStatus)) return null
    if (replyStatus.actorId === profile.id) return null

    const message = replyStatus.actor
      ? `${getMention(replyStatus.actor, true)} `
      : `${getMentionFromActorID(replyStatus.actorId, true)} `
    const others = replyStatus.tags
      .filter((item) => item.type === 'mention')
      .filter((item) => item.name !== getMention(profile, true))
      .map((item) => {
        if (item.name.slice(1).includes('@')) return item.name
        try {
          const url = new URL(item.value)
          return `${item.name}@${url.host}`
        } catch {
          return item.name
        }
      })
      .join(' ')

    if (others.length > 0) {
      return [
        `${message} ${others} `,
        message.length + 1,
        message.length + others.length + 1
      ]
    }

    return [message, message.length, message.length]
  }

  useEffect(() => {
    if (!replyStatus) return
    if (!postExtension.fitnessFile) return
    void onRemoveFitnessFile()
  }, [replyStatus, postExtension.fitnessFile, onRemoveFitnessFile])

  // Puts a reopened draft back in the composer. The draft's own revision, key
  // and lock are already in the hook; this restores what the author sees.
  // Attachments the server already has are used as they are (never uploaded
  // again, so the submit fingerprint and its key stay the same); the ones that
  // never finished uploading are rebuilt from the kept bytes and uploaded.
  const seedFromDraft = (seed: DraftRecord) => {
    const apply = (files: Awaited<ReturnType<typeof loadDraftFiles>>) => {
      const pending: PostBoxAttachment[] = []
      const attachments: PostBoxAttachment[] = []
      const names: Record<string, string> = {}
      const decorative: Record<string, true> = {}
      const keys: Record<string, string> = {}
      for (const item of seed.attachments) {
        const restored = fromDraftAttachment(item, files)
        // The bytes are gone and the server never had it: nothing to restore.
        if (!restored) continue
        if (item.mediaId) {
          attachments.push(restored)
          names[item.mediaId] = item.fileName
          keys[item.mediaId] = item.localId
          localIdByIdRef.current.set(item.mediaId, item.localId)
          if (item.decorative) decorative[item.mediaId] = true
          // A locked draft's media belongs to the post the server kept.
          if (!item.owned) postedMediaIdsRef.current.add(item.mediaId)
          continue
        }
        // Media a Bluesky reply cannot carry stays in the draft unuploaded,
        // for its author to remove.
        const uploads = !isBlueskyOnly || isBlueskyReplyAttachment(restored)
        const attachment: PostBoxAttachment = {
          ...restored,
          isLoading: uploads
        }
        attachments.push(attachment)
        if (uploads) {
          pending.push(attachment)
        } else {
          names[attachment.id] = item.fileName
          keys[attachment.id] = item.localId
        }
      }

      let fitnessFile:
        { file: File; uploading: boolean; uploadedId?: string } | undefined
      const savedFitness = seed.fitnessFile
      if (savedFitness) {
        const stored = files.get(savedFitness.localId)
        if (stored || savedFitness.fitnessFileId) {
          fitnessFile = {
            file:
              stored?.file ??
              new File([], savedFitness.fileName, {
                type: savedFitness.mimeType
              }),
            uploading: false,
            uploadedId: savedFitness.fitnessFileId
          }
          fitnessLocalIdRef.current = savedFitness.localId
          // The file may be in use by a post the server kept or may have kept.
          if (
            savedFitness.fitnessFileId &&
            (!savedFitness.owned || seed.attemptedAt)
          ) {
            keptFitnessFileIdsRef.current.add(savedFitness.fitnessFileId)
          }
        }
      }

      const nextExtension = {
        ...createDefaultState(),
        attachments,
        contentWarning: seed.contentWarning,
        contentWarningVisible: seed.contentWarningVisible,
        // Unset: it was written before the defaults were known. One already
        // sent that way must go out the same again.
        visibility:
          seed.visibility ?? (seed.submit ? undefined : getOpeningVisibility()),
        quoteApprovalPolicy:
          seed.quoteApprovalPolicy ??
          (seed.submit ? undefined : postingDefaultsRef.current.quotePolicy),
        blueskyCrosspost: seed.blueskyCrosspost,
        language: seed.language,
        sensitive: seed.sensitive,
        fitnessFile,
        poll: seed.poll
          ? {
              showing: true,
              choices: createChoices(seed.poll.choices),
              durationInSeconds: seed.poll.durationInSeconds,
              pollType: seed.poll.pollType
            }
          : createDefaultState().poll
      }
      // What the draft names counts as picked.
      audiencePickedRef.current = {
        visibility: Boolean(seed.visibility),
        quotePolicy: Boolean(seed.quoteApprovalPolicy)
      }
      postExtensionRef.current = nextExtension
      dispatch(loadExtension(nextExtension))
      setFileNames(names)
      setDecorativeIds(decorative)
      decorativeIdsRef.current = decorative
      setClientKeys(keys)
      textRef.current = seed.text
      setText(seed.text)
      submitIdempotencyRef.current = seed.submit ?? null
      setLockedMessage(seed.lockedMessage ?? null)
      setDraftSeedVersion((version) => version + 1)
      pending.forEach((attachment) => startUpload(attachment))
      attachments
        .filter((attachment) => !attachment.file)
        .forEach((attachment) => void loadDetails(attachment.id))
    }

    const needsBytes =
      seed.attachments.some((item) => !item.mediaId) || seed.fitnessFile
    if (!needsBytes) {
      apply(new Map())
      return
    }
    draftSeedingRef.current = true
    void loadDraftFiles(seed).then((files) => {
      draftSeedingRef.current = false
      if (isMountedRef.current) apply(files)
    })
  }

  useEffect(() => {
    // A composer opened from a draft is that draft's composer: it is never
    // re-targeted, and React StrictMode's second run must not reset it.
    if (draft && draftSeededRef.current) return
    // A send in flight keeps its draft and this composer until it settles;
    // only a new target waits for it.
    if (submitInFlightRef.current) {
      // Back to the target it holds (A, B, then A again) waits for nothing.
      retargetPendingRef.current =
        replyStatus?.id !== draftTarget.replyTo?.id ||
        quotedStatus?.id !== draftTarget.quoteOf?.id ||
        editStatus?.id !== draftTarget.editId
      return
    }
    retargetPendingRef.current = false
    // The photos a "Post" action in Gallery handed over. They seed the first
    // time through. React StrictMode re-runs effects in development before the
    // seeded photos have been drawn, and the profile can change identity
    // later: while those photos are still the whole draft, seed them again
    // rather than lose them.
    const keptIds = keptMediaIdsRef.current
    const currentAttachments = postExtensionRef.current.attachments
    const seedStillWhole = seededMediaShownRef.current
      ? keptIds.size > 0 &&
        currentAttachments.length === keptIds.size &&
        currentAttachments.every((attachment) => keptIds.has(attachment.id))
      : currentAttachments.length === 0
    const seedAttachments = !initialMediaTakenRef.current
      ? (initialMedia ?? []).slice(0, maxMediaAttachments)
      : seedStillWhole
        ? seededMediaRef.current
        : []

    // The composer is being re-targeted (never while a send is in flight):
    // media uploaded for the previous draft and never posted is abandoned.
    // A saved draft keeps its media and is left behind as it is.
    // The first run for a reopened draft has nothing to leave behind: the draft
    // is this composer's own.
    const reopening = Boolean(draft) && !draftSeededRef.current
    const draftOwnsMedia = !reopening && composerDraft.hasDraft()
    if (draftOwnsMedia) void composerDraft.detach()
    setDraftTarget({
      replyTo: replyStatus,
      quoteOf: quotedStatus,
      editId: editStatus?.id
    })
    if (!draftOwnsMedia) {
      discardUploadedMedia(postExtensionRef.current.attachments)
    }
    setLockedMessage(null)
    setSubmitError(null)
    if (draft && !editStatus) {
      draftSeededRef.current = true
      originalMediaIdsRef.current = new Set()
      initialMediaTakenRef.current = true
      if (quotedStatus) {
        setTimeout(() => postBoxRef.current?.focus(), 0)
      }
      seedFromDraft(draft)
      return
    }
    if (editStatus) {
      const editText = getEditableStatusText(editStatus, host)
      const attachments = getEditableStatusAttachments(editStatus)
      originalMediaIdsRef.current = new Set(
        attachments.map((attachment) => attachment.id)
      )
      // The chip shows who can see the post being edited. An edit never
      // changes them (`updateNote` sends neither): the post menu's "Change
      // visibility" and "Change who can quote" do.
      const editVisibility = getStatusVisibility(editStatus)
      const editQuotePolicy = getEffectiveQuoteApprovalPolicy(editStatus)
      const nextExtension = {
        ...createDefaultState(),
        attachments,
        contentWarning: editStatus.summary ?? '',
        contentWarningVisible: Boolean(editStatus.summary),
        visibility: editVisibility,
        quoteApprovalPolicy: editQuotePolicy,
        // The edited post's own, so an edit keeps them unless changed.
        language: editStatus.language ?? undefined,
        sensitive: editStatus.sensitive ?? false
      }
      postExtensionRef.current = nextExtension
      resetMediaState()
      textRef.current = editText
      setText(editText)
      dispatch(setAttachments(attachments))
      dispatch(setContentWarning(editStatus.summary ?? ''))
      dispatch(setContentWarningVisibility(Boolean(editStatus.summary)))
      dispatch(setVisibility(editVisibility))
      dispatch(setQuoteApprovalPolicy(editQuotePolicy))
      dispatch(setLanguage(editStatus.language ?? undefined))
      dispatch(setSensitive(editStatus.sensitive ?? false))
      setAllowPost(false)
      // Edit opens where the post was, which may be off-screen: bring the
      // composer into view and put the cursor at the end of the text.
      setTimeout(() => {
        const box = postBoxRef.current
        if (!box) return
        box.focus({ preventScroll: true })
        box.setSelectionRange(editText.length, editText.length)
        box.scrollIntoView?.({
          block: 'center',
          behavior: scrollBehavior()
        })
      }, 0)
      return
    } else {
      originalMediaIdsRef.current = new Set()
      setText('')
      textRef.current = ''
      // Also back to the author's defaults after an edit seeded the post's own.
      resetPostExtension()
      resetMediaState()
      setAllowPost(false)
    }

    const seeded = !replyStatus && !quotedStatus ? seedAttachments : []
    initialMediaTakenRef.current = true
    seededMediaRef.current = seeded
    if (seeded.length === 0) seededMediaShownRef.current = false
    keptMediaIdsRef.current = new Set(seeded.map((attachment) => attachment.id))
    if (seeded.length > 0) {
      postExtensionRef.current = {
        ...postExtensionRef.current,
        attachments: seeded
      }
      dispatch(setAttachments(seeded))
      setAllowPost(true)
      seeded.forEach((attachment) => void loadDetails(attachment.id))
    }

    const defaultReplyMessage =
      replyStatus && replyStatus.type === StatusType.enum.Note
        ? getDefaultMessage(profile, replyStatus)
        : null

    initialTextRef.current = defaultReplyMessage?.[0] ?? ''
    if (defaultReplyMessage) {
      const [replyText, replyStart, replyEnd] = defaultReplyMessage
      setText(replyText)
      textRef.current = replyText
      setAllowPost(
        hasNewPostContent(
          replyText,
          postExtensionRef.current,
          maxStatusCharacters
        )
      )

      setTimeout(() => {
        if (postBoxRef.current) {
          postBoxRef.current.selectionStart = replyStart
          postBoxRef.current.selectionEnd = replyEnd
          postBoxRef.current.focus()
        }
      }, 0)
      return
    }

    if (quotedStatus || (replyStatus && isBlueskyStatus(replyStatus))) {
      setTimeout(() => {
        if (postBoxRef.current) {
          postBoxRef.current.focus()
        }
      }, 0)
    }
    // retargetAfterSend: run again with the latest props once a send settles.
    // profile.id, not profile: a refreshed bootstrap hands the same actor a new
    // object (OfflineAppShell's background refresh), which is not a new
    // target and must not discard what the author attached. A different
    // actor still re-targets.
  }, [profile.id, replyStatus, editStatus, quotedStatus, retargetAfterSend])

  // Seeds the files and text a Web Share Target handed over, once. They arrive only
  // after the reader pressed "Add to post" (ShareTargetIntake), never on the
  // share's arrival. Runs after the composer's own reset above so the seed is
  // not wiped by it, and takes the same path as the picker: resize, limits,
  // upload and the draft blob.
  const shareSeedTakenRef = useRef(false)
  useEffect(() => {
    if (shareSeedTakenRef.current) return
    if (!initialFitnessFile && !initialFiles?.length && !initialText) return
    shareSeedTakenRef.current = true
    if (initialText) {
      const current = textRef.current
      onTextChange(
        (current ? `${current}\n${initialText}` : initialText).slice(
          0,
          maxStatusCharacters
        )
      )
    }
    if (initialFitnessFile) onFitnessFileSelected(initialFitnessFile)
    // The intake already skips media (with a notice) when uploads are off;
    // this keeps the composer from ever uploading behind that setting.
    if (!initialFiles?.length || !isMediaUploadEnabled) return
    const seedFiles = async () => {
      const { attachments } = await prepareComposerMediaFiles(initialFiles, {
        maxMediaFileSize,
        maxAttachments: getMediaAttachmentCap(
          maxMediaAttachments,
          Boolean(postExtensionRef.current.fitnessFile)
        )
      })
      attachments.forEach(addAttachmentToComposer)
    }
    trackPreparing(seedFiles())
    // The seed is taken once; the handlers are recreated every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFiles, initialFitnessFile, initialText])

  const detailsDialogItems: MediaDetailsDialogItem[] = postExtension.attachments
    // Items still reading their details have nothing to edit yet.
    .filter((item) => !item.file && !item.isLoading && !detailsPending[item.id])
    .map((item) => ({
      id: item.id,
      mediaType: item.mediaType,
      url: item.url,
      posterUrl: item.posterUrl,
      width: item.width,
      height: item.height,
      pages: item.pages,
      description: item.name ?? '',
      decorative: Boolean(decorativeIds[item.id]),
      details: detailsById[item.id] ?? null,
      focus: focusById[item.id],
      // Update sends only alt text for a photo already in the post, so its
      // focal point is moved where it goes through the post: Gallery.
      ...(editStatus && originalMediaIdsRef.current.has(item.id)
        ? {
            focusUnavailable:
              'This photo is already in the post. Move its focal point from Edit details in Gallery, which updates the post too.'
          }
        : {})
    }))

  // Offline a post cannot go out: Post gives way to Save draft and Send when
  // online. Editing a published post has no draft, so it keeps Update.
  const offlineSplit =
    drafts !== null && !editStatus && connectionState !== 'online'
      ? connectionState
      : null
  const queueDisabledReason = getQueueDisabledReason(
    postExtension.attachments,
    { blueskyReply: isBlueskyOnly }
  )

  // Offline an implicit submit (Enter in a lone text field, such as the
  // content warning) follows the primary button too, never a live send.
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    if (!offlineSplit) return onPost(event)
    event.preventDefault()
    if (!allowPost) return
    void onHandOff(!queueDisabledReason)
  }

  const blueskyLengthState = isBlueskyLength
    ? getBlueskyReplyLengthState(text, maxStatusCharacters)
    : null
  // Media a Bluesky reply cannot carry: anything but images.
  const hasBlueskyAttachments =
    isBlueskyOnly &&
    postExtension.attachments.some(
      (attachment) => !isBlueskyReplyAttachment(attachment)
    )
  const remainingCharacters = blueskyLengthState
    ? blueskyLengthState.remaining
    : maxStatusCharacters - text.length
  const blueskyLengthMessage =
    blueskyLengthState && !draftLocked ? blueskyLengthState.errorMessage : null
  const isBlueskyLimitWarning =
    Boolean(blueskyLengthMessage) &&
    blueskyLengthMessage === BLUESKY_TOO_LONG_MESSAGE
  // A quote that replies to nothing is called a quote, as the server does.
  const blueskyLengthError =
    isBlueskyLimitWarning && isBlueskyQuote && !isBlueskyReply
      ? BLUESKY_QUOTE_TOO_LONG_MESSAGE
      : blueskyLengthMessage
  const isInstanceLimitError =
    Boolean(blueskyLengthError) && !isBlueskyLimitWarning
  const blueskyCrosspostOn = Boolean(
    crosspostAccount
      ? (postExtension.blueskyCrosspost ?? crosspostAccount.crosspostByDefault)
      : undefined
  )
  // While the default is not known the toggle stays usable: the server never
  // copies a post that turns out not to be public.
  const audienceForBluesky = postVisibility ?? 'public'
  const blueskyCrosspostApplies = audienceForBluesky === 'public'
  const blueskyCrosspostCut = isBlueskyCrosspostCut({
    enabled: blueskyCrosspostOn,
    visibility: audienceForBluesky,
    text,
    contentWarningVisible: postExtension.contentWarningVisible,
    contentWarning: postExtension.contentWarning,
    profile,
    isPoll: postExtension.poll.showing,
    quotedStatus
  })
  // What the edit note weighs: the post as stored against the composer's.
  const blueskyEditNoteSnapshots = editStatus
    ? {
        before: {
          isPoll: editStatus.type === StatusType.enum.Poll,
          summary: editStatus.summary ?? null,
          sensitive: editStatus.sensitive ?? false,
          attachments: getAttachmentIds(
            getEditableStatusAttachments(editStatus)
          )
        },
        after: {
          isPoll: editStatus.type === StatusType.enum.Poll,
          summary: postExtension.contentWarningVisible
            ? postExtension.contentWarning
            : null,
          sensitive: editStatus.sensitive ?? false,
          attachments: getAttachmentIds(postExtension.attachments)
        }
      }
    : null
  const ownBlueskyEditNote =
    editStatus && isBlueskyOwnEdit && ownBlueskyEdit
      ? { ...ownBlueskyEdit, editedHere: editStatus.edits.length > 0 }
      : null
  const isPastBlueskyEditWindow = Boolean(
    editStatus && Date.now() > editStatus.createdAt + BLUESKY_EDIT_WINDOW_MS
  )

  const form = (
    <>
      <form
        ref={formRef}
        className="relative"
        onSubmit={onSubmit}
        onInput={composerDraft.schedule}
        // Likewise for poll choices; after the choice took the new text.
        onChange={followAudience}
        {...fileHandlers}
      >
        <ComposerDropOverlay
          show={isDragging}
          label={
            isMediaUploadEnabled
              ? 'Drop to add to your post'
              : 'Drop a workout file to add it'
          }
        />
        <div className="flex items-start gap-3 mb-3">
          <Avatar className="size-12">
            <AvatarImage
              src={profile.iconUrl}
              alt={profile.name ?? profile.username}
            />
            <AvatarFallback>
              {(profile.name ?? profile.username).charAt(0).toUpperCase()}
            </AvatarFallback>
          </Avatar>

          <div className="flex-1 min-w-0 space-y-3">
            <ReplyPreview
              host={host}
              status={replyStatus}
              onClose={onCloseReply}
              disabled={draftLocked || isPosting}
            />
            <QuotedPreview
              host={host}
              status={quotedStatus}
              onClose={onCloseQuote}
              disabled={draftLocked || isPosting}
            />
            {postExtension.contentWarningVisible && !isBlueskyOwnEdit ? (
              <div>
                <Label htmlFor={contentWarningId} className="sr-only">
                  Content warning
                </Label>
                <Input
                  id={contentWarningId}
                  type="text"
                  name="contentWarning"
                  placeholder="Write your warning here"
                  value={postExtension.contentWarning}
                  readOnly={draftLocked}
                  onChange={(event) =>
                    onContentWarningChange(event.target.value)
                  }
                />
              </div>
            ) : null}

            <div>
              <div className="-m-1.5 rounded-md p-1.5 transition-[box-shadow] focus-within:shadow-[0_0_0_2px_var(--background),0_0_0_4px_var(--ring)] forced-colors:focus-within:[outline-style:solid] forced-colors:focus-within:outline-2 forced-colors:focus-within:outline-[CanvasText]">
                <Label htmlFor={messageId} className="sr-only">
                  Post message
                </Label>
                <Textarea
                  id={messageId}
                  ref={postBoxRef}
                  className="min-h-[72px] max-h-[min(320px,40dvh)] resize-none border-0 bg-transparent dark:bg-transparent p-0 leading-relaxed shadow-none focus-visible:shadow-none forced-colors:focus-visible:outline-0 overflow-y-auto"
                  rows={2}
                  onKeyDown={onQuickPost}
                  onChange={(e) => onTextChange(e.target.value)}
                  name="message"
                  placeholder="What is on your mind?"
                  value={text}
                  readOnly={draftLocked}
                />
                <LazyMentionSuggestions
                  textareaRef={postBoxRef}
                  authorDomain={profile.domain}
                  isVisible={isVisible}
                />
              </div>
            </div>

            {composerDraft.saveState !== 'idle' ||
            (showDraftsLink && (drafts?.count ?? 0) > 0) ? (
              <div className="flex items-center justify-between gap-3">
                <DraftSaveStatus
                  saveState={composerDraft.saveState}
                  text={text}
                />
                {showDraftsLink ? (
                  <div className="ml-auto">
                    <DraftsLink excludeId={composerDraft.draftId} />
                  </div>
                ) : null}
              </div>
            ) : null}

            {showPreview ? (
              <div className="rounded-lg border bg-background p-3">
                <div className="mb-2 flex items-center gap-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  <Eye className="size-3" /> Preview
                </div>
                {postExtension.contentWarningVisible &&
                postExtension.contentWarning ? (
                  <ContentWarning
                    summary={postExtension.contentWarning}
                    tags={buildSyntheticEmojiTags([
                      text,
                      postExtension.contentWarning
                    ])}
                    defaultOpen
                  >
                    <div className={previewClassName}>
                      {cleanClassName(previewHtml)}
                    </div>
                  </ContentWarning>
                ) : text ? (
                  <div className={previewClassName}>
                    {cleanClassName(previewHtml)}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Nothing to preview
                  </p>
                )}
              </div>
            ) : null}
          </div>
        </div>

        <PollChoices
          show={postExtension.poll.showing}
          choices={postExtension.poll.choices}
          durationInSeconds={postExtension.poll.durationInSeconds}
          pollType={postExtension.poll.pollType}
          disabled={draftLocked}
          onAddChoice={() => dispatch(addPollChoice(maxPollOptions))}
          onRemoveChoice={(index) => dispatch(removePollChoice(index))}
          onChooseDuration={(durationInSeconds: Duration) =>
            dispatch(setPollDurationInSeconds(durationInSeconds))
          }
          onPollTypeChange={(pollType) => dispatch(setPollType(pollType))}
          onRemove={() => dispatch(setPollVisibility(false))}
        />
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
          <div className="flex min-w-0 items-center gap-1">
            {isBlueskyOwnEdit ? null : (
              <UploadMediaButton
                ref={uploadMediaRef}
                isMediaUploadEnabled={isMediaUploadEnabled}
                attachments={postExtension.attachments}
                fileNames={fileNames}
                disabled={isLocked}
                imagesOnly={isBlueskyOnly}
                maxAttachments={mediaCap}
                onAddAttachment={addAttachmentToComposer}
                onDuplicateError={() =>
                  setWarningMsg('Some files are already selected')
                }
                onFilesRejected={(message) => {
                  cancelHeldSend()
                  setWarningMsg(message)
                }}
                onPreparing={trackPreparing}
                onUploadStart={() => setWarningMsg(null)}
              />
            )}
            <EmojiPickerButton
              customEmojis={customEmojis}
              onSelect={insertAtCaret}
              disabled={isPosting || draftLocked}
            />
            <PostOptionsMenu
              disabled={isPosting || draftLocked}
              showFitnessFile={!replyStatus && !editStatus}
              onChooseFitnessFile={() => fitnessFileInputRef.current?.open()}
              pollShowing={postExtension.poll.showing}
              quoting={Boolean(quotedStatus)}
              blueskyReply={isBlueskyOnly}
              blueskyOwnEdit={isBlueskyOwnEdit}
              onTogglePoll={onTogglePoll}
              contentWarningVisible={postExtension.contentWarningVisible}
              onToggleContentWarning={onToggleContentWarning}
              previewShowing={showPreview}
              onTogglePreview={() => setShowPreview((value) => !value)}
              language={postExtension.language ?? postingDefaults.language}
              defaultLanguage={postingDefaults.language}
              onLanguageChange={(language) => onPostOptionChange({ language })}
              sensitive={postExtension.sensitive ?? postingDefaults.sensitive}
              onToggleSensitive={() =>
                onPostOptionChange({
                  sensitive: !(
                    postExtension.sensitive ?? postingDefaults.sensitive
                  )
                })
              }
              mediaCount={postExtension.attachments.length}
              allMediaArePhotos={postExtension.attachments.every((attachment) =>
                attachment.mediaType.startsWith('image/')
              )}
            />
            {crosspostAccount ? (
              <BlueskyCrosspostToggle
                checked={blueskyCrosspostOn}
                disabled={isPosting || draftLocked}
                disabledReason={
                  blueskyCrosspostApplies
                    ? undefined
                    : BLUESKY_CROSSPOST_PUBLIC_ONLY_REASON
                }
                onToggle={() =>
                  dispatch(setBlueskyCrosspost(!blueskyCrosspostOn))
                }
              />
            ) : null}
            {takesFitnessFile ? (
              <FitnessFileInput
                ref={fitnessFileInputRef}
                onFileSelected={onFitnessFileSelected}
                onError={(message) => setWarningMsg(message)}
              />
            ) : null}
          </div>

          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            {isBlueskyOnly ? (
              <span className="text-xs text-muted-foreground">
                {`${isBlueskyReply ? 'Replying' : 'Quoting'} on Bluesky${
                  linkedBlueskyAccount?.handle
                    ? ` as ${linkedBlueskyAccount.handle}`
                    : ''
                } · public`}
              </span>
            ) : null}
            {blueskyLengthError ? (
              <span
                role="alert"
                className={cn(
                  'text-xs',
                  isBlueskyLimitWarning
                    ? 'text-warning-text'
                    : 'text-destructive-text'
                )}
              >
                {blueskyLengthError}
              </span>
            ) : null}
            <BlueskyCrosspostCutNotice show={blueskyCrosspostCut} />
            {blueskyEditNoteSnapshots && blueskyEditCrosspost ? (
              <BlueskyEditNote
                crosspost={blueskyEditCrosspost}
                {...blueskyEditNoteSnapshots}
              />
            ) : null}
            {blueskyEditNoteSnapshots && ownBlueskyEditNote ? (
              <BlueskyEditNote
                ownEdit={ownBlueskyEditNote}
                {...blueskyEditNoteSnapshots}
              />
            ) : null}
            {isBlueskyOwnEdit && !ownBlueskyEdit && isPastBlueskyEditWindow ? (
              // Bluesky takes no edit of a post this old, and the server no
              // longer says whether it still could.
              <span className="text-xs text-warning-text">
                Stays here: {BLUESKY_EDIT_REASONS.windowOver}
              </span>
            ) : null}
            <span
              className={cn(
                'font-mono text-xs tabular-nums',
                isBlueskyLimitWarning
                  ? 'text-warning-text'
                  : isInstanceLimitError ||
                      (!draftLocked && remainingCharacters < 0)
                    ? 'text-destructive-text'
                    : 'text-muted-foreground'
              )}
            >
              {remainingCharacters}
            </span>
            {isBlueskyOnly || isBlueskyOwnEdit ? null : (
              // Who will see the post, always in view beside Post (a Bluesky
              // reply is always public, said in the line above instead, and a
              // Bluesky post cannot change who sees it).
              // Read-only while editing: an edit does not send it.
              <VisibilitySelector
                align="end"
                disabled={isPosting || draftLocked}
                readOnlyReason={
                  editStatus
                    ? "Visibility can't change while editing. Use Change visibility in the post's menu."
                    : undefined
                }
                visibility={postVisibility}
                onVisibilityChange={(visibility) => {
                  audiencePickedRef.current.visibility = true
                  dispatch(setVisibility(visibility))
                }}
                quotePolicy={postExtension.quoteApprovalPolicy}
                onQuotePolicyChange={(policy) => {
                  audiencePickedRef.current.quotePolicy = true
                  dispatch(setQuoteApprovalPolicy(policy))
                }}
                className="max-md:h-10"
              />
            )}
            {editStatus ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onDiscardEdit}
                // Below md only an icon: with the three 40px buttons on the
                // left the toolbar must stay on one line at 320px.
                title="Cancel edit"
                className="max-md:size-8 max-md:has-[>svg]:px-0 md:has-[>svg]:px-3"
              >
                <X className="size-4 md:hidden" aria-hidden="true" />
                <span className="max-md:sr-only">Cancel</span>
              </Button>
            ) : null}
            {offlineSplit ? (
              <OfflineSubmitButtons
                disabled={
                  !allowPost || isSending || (isBlueskyOnly && draftLocked)
                }
                queueDisabledReason={queueDisabledReason}
                reasonId={reasonId}
                onSaveDraft={() => void onHandOff(false)}
                onQueue={() => void onHandOff(true)}
              />
            ) : (
              <Button
                disabled={
                  !allowPost ||
                  isSending ||
                  missingDescription ||
                  settingsLoading ||
                  hasBlueskyAttachments ||
                  (isBlueskyOnly && draftLocked)
                }
                type="submit"
                size="sm"
              >
                {editStatus
                  ? isSending
                    ? 'Updating…'
                    : 'Update'
                  : isSending
                    ? 'Posting…'
                    : 'Post'}
              </Button>
            )}
          </div>
        </div>
        {offlineSplit ? (
          <OfflineSubmitCaption
            state={offlineSplit}
            hasPoll={postExtension.poll.showing}
            queueDisabledReason={queueDisabledReason}
            reasonId={reasonId}
          />
        ) : null}
        {hasBlueskyAttachments ? (
          <div role="alert" className="mt-3 text-xs text-destructive-text">
            {BLUESKY_REPLY_ATTACHMENTS_BLOCKED_MESSAGE}
          </div>
        ) : null}
        {warningMsg ? (
          <div role="alert" className="mt-3 text-xs text-destructive-text">
            <StorageFullText>{warningMsg}</StorageFullText>
          </div>
        ) : null}
        {lockedMessage ? (
          <div className="mt-3 flex items-center justify-between gap-2">
            <div role="status" className="text-xs text-muted-foreground">
              {isBlueskyOnly
                ? lockedMessage
                : `${lockedMessage} ${DRAFT_LOCKED_NOTICE}`}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="shrink-0"
              disabled={isPosting}
              onClick={onDiscardLockedDraft}
            >
              Discard draft
            </Button>
          </div>
        ) : null}
        {missingDescription && !hasBlueskyAttachments ? (
          <div className="mt-3 text-xs text-destructive-text" role="status">
            Add a description to every item, or mark it decorative
          </div>
        ) : null}
        {!replyStatus && postExtension.fitnessFile ? (
          <div className="mt-3 flex items-center justify-between rounded-md border bg-muted/30 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <Activity className="size-4 shrink-0 text-muted-foreground" />
              <span className="shrink-0 text-muted-foreground">Fitness:</span>
              <span className="truncate font-medium">
                {postExtension.fitnessFile.file.name}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {formatFileSize(postExtension.fitnessFile.file.size)}
              </span>
              {postExtension.fitnessFile.uploading ? (
                <span className="shrink-0 text-xs text-muted-foreground">
                  Uploading…
                </span>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Remove selected fitness file"
              disabled={draftLocked}
              onClick={() => void onRemoveFitnessFile()}
            >
              <X className="size-4" />
            </Button>
          </div>
        ) : null}
        {!replyStatus && !editStatus && postExtension.fitnessFile ? (
          <Button
            type="button"
            variant="link"
            className="mt-1 h-auto px-0 text-xs"
            disabled={draftLocked}
            onClick={() => void onBatchImportFitnessFile()}
          >
            Batch import instead →
          </Button>
        ) : null}
        {ownBlueskyImages.length > 0 ? (
          <div className="mt-3 flex flex-col gap-2">
            {ownBlueskyImages.map((image, index) => {
              const fieldId = `${contentWarningId}-alt-${index}`
              return (
                <div key={image.id} className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="size-12 shrink-0 rounded-md border bg-border bg-cover bg-center"
                    style={{
                      backgroundImage: `url("${image.thumbnailUrl || image.url}")`
                    }}
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <Label htmlFor={fieldId} className="text-xs">
                      Image {index + 1} description
                    </Label>
                    <Input
                      id={fieldId}
                      value={ownAltTexts[image.id] ?? ''}
                      maxLength={MAX_MEDIA_DESCRIPTION_LENGTH}
                      disabled={isPosting || draftLocked}
                      onChange={(event) => {
                        const next = {
                          ...ownAltTextsRef.current,
                          [image.id]: event.target.value
                        }
                        ownAltTextsRef.current = next
                        setOwnAltTexts(next)
                        setAllowPost(isEditSubmittable())
                      }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        ) : null}
        <ComposerAttachmentTiles
          attachments={postExtension.attachments}
          fileNames={fileNames}
          detailsById={detailsById}
          clientKeys={clientKeys}
          decorativeIds={decorativeIds}
          uploadErrors={uploadErrors}
          detailsPending={detailsPending}
          suggestionsPending={suggestionsPending}
          confidenceThreshold={gallerySettings?.subjectConfidenceThreshold}
          suggestionsEnabled={
            Boolean(gallerySettings?.subjectSuggestionsAvailable) &&
            gallerySettings?.subjectSuggestionMode === 'model'
          }
          disabled={isPosting || draftLocked}
          onOpen={(id) => void openDetails(id)}
          onRemove={onRemoveAttachment}
          onRetry={(id) => {
            const attachment = findAttachment(id)
            if (attachment) startUpload(attachment)
          }}
        />
      </form>
      {activeDetailsId ? (
        <LazyChunkBoundary>
          <MediaDetailsDialog
            items={detailsDialogItems}
            initialId={activeDetailsId}
            settings={gallerySettings}
            onClose={closeDetails}
            onSaved={onDetailsSaved}
            onMediaEdited={onMediaEdited}
            onDetailsRefreshed={(id, patch, details) =>
              // Merged into the latest details, not replaced by the dialog's
              // copy, so two refreshes that finish out of order both land.
              setDetailsById((current) => ({
                ...current,
                [id]: current[id] ? { ...current[id], ...patch } : details
              }))
            }
            suggestionsPending={suggestionsPending}
            ownerId={profile.id}
          />
        </LazyChunkBoundary>
      ) : null}
    </>
  )

  return (
    // The home feed below is pulled up 24px on a phone so it meets the card's
    // divider; an Alert in between hands that gap back (padding, because a
    // margin here would collapse into the pull).
    <div className={cn(frameClassName && submitError && 'max-md:pb-6')}>
      {frameClassName ? (
        <section className={frameClassName}>{form}</section>
      ) : (
        form
      )}
      {/* After the card, never inside it. */}
      {submitError ? (
        <Alert
          title={submitError.title}
          onRetry={
            submitError.retryable
              ? () =>
                  void (submitError.handOff
                    ? onHandOff(submitError.handOff === 'queue')
                    : onPost())
              : undefined
          }
          className="mt-3"
        >
          {submitError.message}
          {!editStatus && composerDraft.saveState === 'saved'
            ? `${/[.!?]$/.test(submitError.message.trim()) ? '' : '.'} Your post is kept in Drafts.`
            : ''}
        </Alert>
      ) : null}
    </div>
  )
}
