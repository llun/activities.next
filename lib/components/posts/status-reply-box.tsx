'use client'

import { AlertTriangle, X } from 'lucide-react'
import dynamic from 'next/dynamic'
import {
  FC,
  FormEvent,
  KeyboardEvent,
  useEffect,
  useId,
  useReducer,
  useRef,
  useState
} from 'react'

import { createNote, deleteUnpostedMedia, uploadAttachment } from '@/lib/client'
import { reportRequestFailure } from '@/lib/client/connection'
import type { DraftRecord } from '@/lib/client/drafts'
import { replyBoxFingerprint } from '@/lib/client/drafts/submitRequest'
import {
  ApiRequestError,
  DRAFT_LOCKED_NOTICE,
  classifyFailedPost,
  getHeldPost
} from '@/lib/client/http'
import { syncPendingLinkPreviewForStatus } from '@/lib/client/pendingLinkPreviews'
import { StorageFullText } from '@/lib/components/billing/StorageFullText'
import {
  loadLinkedBlueskyAccount,
  useLinkedBlueskyAccount
} from '@/lib/components/bluesky/blueskyAccountStore'
import { useDrafts } from '@/lib/components/drafts/DraftsProvider'
import { useInstanceLimits } from '@/lib/components/instance-limits'
import type { MediaDetailsSavedItem } from '@/lib/components/media-details/media-details-dialog'
import { LazyMentionSuggestions } from '@/lib/components/mention-suggestions/LazyMentionSuggestions'
import { DraftSaveStatus } from '@/lib/components/post-box/DraftSaveStatus'
import {
  OfflineSubmitButtons,
  OfflineSubmitCaption,
  getQueueDisabledReason
} from '@/lib/components/post-box/OfflineSubmitButtons'
import {
  BLUESKY_CROSSPOST_PUBLIC_ONLY_REASON,
  BlueskyCrosspostCutNotice,
  BlueskyCrosspostToggle,
  isBlueskyCrosspostCut
} from '@/lib/components/post-box/bluesky-crosspost'
import {
  addAttachment,
  createDefaultState,
  loadExtension,
  resetExtension,
  setAttachments,
  setBlueskyCrosspost,
  setContentWarning,
  setContentWarningVisibility,
  statusExtensionReducer,
  updateAttachment
} from '@/lib/components/post-box/reducers'
import {
  UploadMediaButton,
  type UploadMediaButtonHandle
} from '@/lib/components/post-box/upload-media-button'
import {
  DRAFT_CONFLICT_SEND_NOTICE,
  DRAFT_NOT_SAVED_SEND_NOTICE,
  type DraftContent,
  fromDraftAttachment,
  loadDraftFiles,
  toDraftAttachment,
  useComposerDraft
} from '@/lib/components/post-box/useComposerDraft'
import {
  ComposerDropOverlay,
  useComposerFiles
} from '@/lib/components/post-box/useComposerFiles'
import { useSendAfterMedia } from '@/lib/components/post-box/useSendAfterMedia'
import { ActorInfo } from '@/lib/components/posts/actor'
import { ReplyTargetContent } from '@/lib/components/posts/reply-target-content'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import { Button } from '@/lib/components/ui/button'
import { useAutoResizeTextarea } from '@/lib/hooks/useAutoResizeTextarea'
import { useConnectionStatus } from '@/lib/hooks/useConnectionStatus'
import { isStorageFullMessage } from '@/lib/services/medias/storageFull'
import type { MediaStorageSaveFileOutput } from '@/lib/services/medias/types'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type {
  Attachment,
  PostBoxAttachment
} from '@/lib/types/domain/attachment'
import { BLUESKY_VIDEO_MEDIA_TYPE } from '@/lib/types/domain/attachmentHelpers'
import type { Status } from '@/lib/types/domain/status'
import {
  StatusType,
  getOriginalStatus,
  isBlueskyStatus
} from '@/lib/types/domain/statusHelpers'
import { cn } from '@/lib/utils'
import {
  BLUESKY_MAX_POST_IMAGES,
  BLUESKY_REPLY_ATTACHMENTS_BLOCKED_MESSAGE,
  BLUESKY_REPLY_LOCKING_MESSAGES,
  BLUESKY_TOO_LONG_MESSAGE,
  getBlueskyReplyLengthState,
  isBlueskyReplyAttachment
} from '@/lib/utils/blueskyText'
import {
  MastodonVisibility,
  getStatusVisibility
} from '@/lib/utils/getVisibility'
import { generatePublicId } from '@/lib/utils/publicId'

import {
  PreparedReplyDraft,
  ReplyMentionMode,
  ReplyTargetPreview,
  prepareReplyDraft
} from './replyDraft'

// Only shown once a description is asked for, like the composer's own.
const ReplyMediaDetails = dynamic(
  () => import('./reply-media-details').then((m) => m.ReplyMediaDetails),
  { ssr: false }
)

// What a tile holds, for its "Remove … N" name.
const attachmentKind = (mediaType: string): string => {
  if (mediaType.startsWith('image/')) return 'photo'
  if (
    mediaType.startsWith('video/') ||
    mediaType === BLUESKY_VIDEO_MEDIA_TYPE
  ) {
    return 'video'
  }
  if (mediaType.startsWith('audio/')) return 'audio'
  return 'file'
}

interface Props {
  profile: ActorProfile
  replyStatus: Status
  isMediaUploadEnabled?: boolean
  onCancel: () => void
  onPostCreated: (status: Status, attachments: Attachment[]) => void
  /** A saved draft to reopen: seeds the reply box on its first run. */
  draft?: DraftRecord
  /** Drafts page only: an emptied draft stays saved until the editor closes. */
  keepWhenEmpty?: boolean
  /**
   * Leave out the "Replying to" card: the box sits right under the post it
   * answers (a post's own page), so the card would quote the post under
   * itself. The placeholder still names who the reply is to.
   */
  hideTarget?: boolean
}

export const StatusReplyBox: FC<Props> = ({
  profile,
  replyStatus,
  isMediaUploadEnabled,
  onCancel,
  onPostCreated,
  draft,
  keepWhenEmpty,
  hideTarget = false
}) => {
  // The instance's configured status length (admin setting posts.maxCharacters).
  // The reply endpoint enforces it too, so without this the reply box would let
  // a draft grow past the limit and only fail on submit.
  const { maxStatusCharacters, maxMediaAttachments } = useInstanceLimits()
  const actualReplyStatus = getOriginalStatus(replyStatus)
  const isBlueskyReply = isBlueskyStatus(actualReplyStatus)
  // A reply to one's own non-Bluesky post may also go to Bluesky, but only when
  // the server would continue the thread: the parent must have a cross-post row
  // that is posted or still on its way. A parent with no row (null) or a failed
  // one is not cross-posted, so the toggle would promise nothing. `undefined`
  // means this caller did not hydrate the parent's row; keep offering it.
  // Hydration reports an active 'posting' attempt as 'pending'.
  const parentCrosspost = actualReplyStatus.blueskyCrosspost
  const parentCrosspostContinues =
    parentCrosspost === undefined ||
    parentCrosspost?.state === 'posted' ||
    parentCrosspost?.state === 'pending'
  const canCrosspost =
    !isBlueskyReply &&
    actualReplyStatus.actorId === profile.id &&
    parentCrosspostContinues
  const needsBlueskyAccount = isBlueskyReply || canCrosspost
  const linkedBlueskyAccount = useLinkedBlueskyAccount(
    needsBlueskyAccount ? profile.id : undefined
  )
  useEffect(() => {
    if (needsBlueskyAccount && profile.id) {
      void loadLinkedBlueskyAccount(profile.id)
    }
  }, [needsBlueskyAccount, profile.id])
  const crosspostAccount = canCrosspost ? linkedBlueskyAccount : null
  const [isPosting, setIsPosting] = useState<boolean>(false)
  const [text, setText] = useState<string>('')
  const [warningMsg, setWarningMsg] = useState<string | null>(null)
  // Set once the server kept the reply (503/409): the draft is locked so Post
  // retries the same payload under the same Idempotency-Key. Any edit would
  // mint a new key and strand the kept reply (or duplicate it).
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
  // settles, so the send and its draft always stay this box's own.
  const retargetPendingRef = useRef(false)
  const [retargetAfterSend, setRetargetAfterSend] = useState(0)
  const [mentionMode, setMentionMode] = useState<ReplyMentionMode>('all')
  const [targetPreview, setTargetPreview] = useState<ReplyTargetPreview | null>(
    null
  )
  const [inheritedVisibility, setInheritedVisibility] =
    useState<MastodonVisibility>(
      () =>
        draft?.visibility ??
        (isBlueskyReply ? 'public' : getStatusVisibility(actualReplyStatus))
    )
  const [inheritedLanguage, setInheritedLanguage] = useState<
    string | undefined
  >(undefined)
  const [mentionsSummary, setMentionsSummary] = useState<
    PreparedReplyDraft['mentions']
  >({
    author: null,
    others: [],
    all: []
  })

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const tilesRef = useRef<HTMLDivElement>(null)
  // The index of a removed tile that held focus, for the tile that takes it.
  const focusTileAfterRemoveRef = useRef<number | null>(null)
  const tileDescriptionId = useId()
  useAutoResizeTextarea(textareaRef, text)
  const formRef = useRef<HTMLFormElement>(null)
  const isSubmittingRef = useRef<boolean>(false)
  const submitIdempotencyRef = useRef<{
    fingerprint: string
    key: string
  } | null>(null)
  const initializedStatusIdRef = useRef<string | null>(null)
  const userHasEditedTextRef = useRef<boolean>(false)

  const [postExtension, dispatch] = useReducer(
    statusExtensionReducer,
    undefined,
    createDefaultState
  )
  const postExtensionRef = useRef(postExtension)
  // Media is uploaded when it is described, else when the reply is sent. Both
  // share an upload already on its way, so no file goes up twice.
  const uploadsRef = useRef(new Map<string, Promise<PostBoxAttachment>>())
  // Uploaded media id -> the id its tile was first drawn with: the tile's key,
  // so an upload does not redraw it and lose focus.
  const [clientKeys, setClientKeys] = useState<Record<string, string>>({})
  const [decorativeIds, setDecorativeIds] = useState<Record<string, boolean>>(
    {}
  )
  // An uploaded file keeps only its description as its name: these still tell
  // when the same file is added twice.
  const [fileNames, setFileNames] = useState<Record<string, string>>({})
  const [describingId, setDescribingId] = useState<string | null>(null)

  // On-device draft. The mention pre-fill is not the author's text, so it
  // alone never makes a draft.
  const textRef = useRef(text)
  textRef.current = text
  const initialTextRef = useRef('')
  const draftSeededRef = useRef(false)
  // Uploaded media id -> the local id the draft knows the attachment by.
  const localIdByIdRef = useRef(new Map<string, string>())
  // Media the server kept with a post: a draft never owns (or deletes) it.
  const keptIdsRef = useRef(new Set<string>())
  const inheritedRef = useRef<{
    visibility: MastodonVisibility
    language?: string
  }>({ visibility: 'public' })
  inheritedRef.current = {
    visibility: inheritedVisibility,
    language: inheritedLanguage
  }

  // True while a reopened draft's attachment bytes are loading.
  const draftSeedingRef = useRef(false)

  const getDraftContent = (force = false): DraftContent | null => {
    const extension = postExtensionRef.current
    const value = textRef.current
    const attachments = extension.attachments.map((attachment) =>
      toDraftAttachment(attachment, {
        localIds: localIdByIdRef.current,
        isOwned: (mediaId) => !keptIdsRef.current.has(mediaId),
        fileName: fileNames[attachment.id],
        decorative: decorativeIds[attachment.id]
      })
    )
    const worthKeeping =
      (value.trim() !== '' && value !== initialTextRef.current) ||
      attachments.some((attachment) => attachment.owned)
    // A locked draft stays until it is discarded, whatever it holds.
    if (!worthKeeping && !force && !draftLockedRef.current) return null
    return {
      text: value,
      contentWarning: extension.contentWarning,
      contentWarningVisible: extension.contentWarningVisible,
      visibility: inheritedRef.current.visibility,
      quoteApprovalPolicy: extension.quoteApprovalPolicy,
      language: inheritedRef.current.language,
      // The explicit toggle, not the resolved default: the fingerprint must
      // not change when the linked account finishes loading.
      blueskyCrosspost: extension.blueskyCrosspost,
      attachments
    }
  }

  // What the draft is written for: it follows the prop only when the box is
  // re-targeted, after the previous draft was let go of.
  const [draftReplyTo, setDraftReplyTo] = useState(replyStatus)
  const composerDraft = useComposerDraft({
    composer: 'reply-box',
    replyTo: draftReplyTo,
    draft,
    keepWhenEmpty,
    isSeeding: () => draftSeedingRef.current,
    getContent: getDraftContent,
    // The draft this composer let go of keeps its key; new content gets its own.
    onUnlock: () => {
      submitIdempotencyRef.current = null
      // The block belonged to the draft this composer let go of.
      setWarningMsg(null)
    }
  })

  useEffect(() => {
    postExtensionRef.current = postExtension
  }, [postExtension])

  useEffect(() => {
    composerDraft.schedule()
    // schedule is stable and reads the composer through refs.
  }, [text, postExtension, decorativeIds, lockedMessage])

  // Allow posting if text has content OR if there are media attachments
  // (permitting valid attachment-only replies per repository guidelines).
  const blueskyLengthState = isBlueskyReply
    ? getBlueskyReplyLengthState(text, maxStatusCharacters)
    : null
  const remainingCharacters = blueskyLengthState
    ? blueskyLengthState.remaining
    : maxStatusCharacters - text.length
  const blueskyLengthError =
    blueskyLengthState && !draftLocked ? blueskyLengthState.errorMessage : null
  const isBlueskyLimitWarning =
    Boolean(blueskyLengthError) &&
    blueskyLengthError === BLUESKY_TOO_LONG_MESSAGE
  const isInstanceLimitError =
    Boolean(blueskyLengthError) && !isBlueskyLimitWarning
  const hasContent =
    text.trim().length > 0 || postExtension.attachments.length > 0
  // Media a Bluesky reply cannot carry: anything but images.
  const hasBlueskyAttachments =
    isBlueskyReply &&
    postExtension.attachments.some(
      (attachment) => !isBlueskyReplyAttachment(attachment)
    )
  const mediaCap = isBlueskyReply
    ? Math.min(maxMediaAttachments, BLUESKY_MAX_POST_IMAGES)
    : maxMediaAttachments
  const withinLengthLimits = blueskyLengthState
    ? blueskyLengthState.withinLimits
    : text.length <= maxStatusCharacters
  // A locked draft replays server-side before any content-limit check, so a
  // lowered limit must not block its retry. A locked Bluesky reply was already
  // posted on Bluesky and must not be resent.
  const allowPost =
    hasContent &&
    !(isBlueskyReply && draftLocked) &&
    (draftLocked || withinLengthLimits)

  const drafts = useDrafts()
  const connectionState = useConnectionStatus().state
  const reasonId = useId()
  // Offline a reply cannot go out: Post gives way to Save draft and Send when
  // online.
  const offlineSplit =
    drafts !== null && connectionState !== 'online' ? connectionState : null
  const queueDisabledReason = getQueueDisabledReason(
    postExtension.attachments,
    { blueskyReply: isBlueskyReply }
  )

  // Offline an implicit submit (Enter in a lone text field, such as the
  // content warning) follows the primary button too, never a live send.
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    if (!offlineSplit) return onPost(event)
    event.preventDefault()
    if (!allowPost) return
    void onHandOff(!queueDisabledReason)
  }

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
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

  // Puts a reopened draft back in the box. Uploaded attachments are used as
  // they are (the submit fingerprint, and so its key, stay the same); the ones
  // that never uploaded are rebuilt from the kept bytes and upload on Post.
  const seedFromDraft = (seed: DraftRecord) => {
    const apply = (files: Awaited<ReturnType<typeof loadDraftFiles>>) => {
      const attachments: PostBoxAttachment[] = []
      const decorative: Record<string, boolean> = {}
      const names: Record<string, string> = {}
      for (const item of seed.attachments) {
        const restored = fromDraftAttachment(item, files)
        // Neither the server nor the device has it: nothing to restore.
        if (!restored) continue
        attachments.push(restored)
        if (item.mediaId) {
          localIdByIdRef.current.set(item.mediaId, item.localId)
          if (!item.owned) keptIdsRef.current.add(item.mediaId)
          if (item.decorative) decorative[item.mediaId] = true
          if (item.fileName) names[item.mediaId] = item.fileName
        }
      }
      const nextExtension = {
        ...createDefaultState(),
        attachments,
        contentWarning: seed.contentWarning,
        contentWarningVisible: seed.contentWarningVisible,
        quoteApprovalPolicy: seed.quoteApprovalPolicy,
        blueskyCrosspost: seed.blueskyCrosspost
      }
      postExtensionRef.current = nextExtension
      dispatch(loadExtension(nextExtension))
      setDecorativeIds(decorative)
      setFileNames(names)
      userHasEditedTextRef.current = true
      if (seed.visibility) setInheritedVisibility(seed.visibility)
      setInheritedLanguage(seed.language)
      textRef.current = seed.text
      setText(seed.text)
      submitIdempotencyRef.current = seed.submit ?? null
      setLockedMessage(seed.lockedMessage ?? null)
    }
    if (!seed.attachments.some((item) => !item.mediaId)) {
      apply(new Map())
      return
    }
    draftSeedingRef.current = true
    void loadDraftFiles(seed).then((files) => {
      draftSeedingRef.current = false
      if (mountedRef.current) apply(files)
    })
  }

  // Initialize draft helper: compute mentions, CW, visibility, declared language,
  // and target preview. Do NOT overwrite an edited draft when unrelated status props refresh.
  useEffect(() => {
    if (initializedStatusIdRef.current === replyStatus.id) {
      // Back to the target it holds (A, B, then A again) waits for nothing.
      retargetPendingRef.current = false
      return
    }
    // A send in flight keeps its draft and this box until it settles.
    if (isSubmittingRef.current) {
      retargetPendingRef.current = true
      return
    }
    retargetPendingRef.current = false

    const seeded = Boolean(draft) && !draftSeededRef.current
    // Re-targeted: the previous target's draft stays where it was saved, with
    // its attachments; the new target starts without them.
    if (!seeded) {
      if (composerDraft.hasDraft()) void composerDraft.detach()
      dispatch(resetExtension())
    }
    setDraftReplyTo(replyStatus)
    // A failure banner belongs to the reply it was about, and so does an open
    // description.
    setWarningMsg(null)
    setDescribingId(null)
    initializedStatusIdRef.current = replyStatus.id
    userHasEditedTextRef.current = false
    setLockedMessage(null)

    const prepared = prepareReplyDraft({
      targetStatus: replyStatus,
      currentViewer: profile,
      mentionMode
    })

    setTargetPreview(prepared.targetPreview)
    setInheritedVisibility(prepared.visibility)
    setInheritedLanguage(prepared.language)
    setMentionsSummary(prepared.mentions)
    initialTextRef.current = prepared.initialText

    setText(prepared.initialText)
    if (prepared.isSpoilerVisible) {
      dispatch(setContentWarningVisibility(true))
      dispatch(setContentWarning(prepared.spoilerText))
    } else {
      dispatch(setContentWarningVisibility(false))
      dispatch(setContentWarning(''))
    }

    if (seeded && draft) {
      draftSeededRef.current = true
      seedFromDraft(draft)
    }

    const cursor = seeded && draft ? draft.text.length : prepared.cursorPosition
    setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.selectionStart = cursor
        textareaRef.current.selectionEnd = cursor
        textareaRef.current.focus()
      }
    }, 0)
    // retargetAfterSend: run again with the latest props once a send settles.
  }, [profile, replyStatus, mentionMode, retargetAfterSend])

  const handleMentionModeChange = (mode: ReplyMentionMode) => {
    setMentionMode(mode)
    if (!userHasEditedTextRef.current) {
      const prepared = prepareReplyDraft({
        targetStatus: replyStatus,
        currentViewer: profile,
        mentionMode: mode
      })
      initialTextRef.current = prepared.initialText
      setText(prepared.initialText)
      setTimeout(() => {
        if (textareaRef.current) {
          textareaRef.current.selectionStart = prepared.cursorPosition
          textareaRef.current.selectionEnd = prepared.cursorPosition
          textareaRef.current.focus()
        }
      }, 0)
    }
  }

  // Ends a send or a hand-off (the guard is already released): a re-target
  // that arrived meanwhile is applied now. `sent` is true once the reply left
  // this box (posted, kept as a draft or queued).
  const settleSend = (sent: boolean) => {
    if (!retargetPendingRef.current) return
    retargetPendingRef.current = false
    // Still this send's box until it moves on: nothing can be sent from
    // it while the draft is kept.
    isSubmittingRef.current = true
    const moveOn = () => {
      isSubmittingRef.current = false
      setRetargetAfterSend((count) => count + 1)
    }
    // Not sent: kept in Drafts (or offered in the note) first, as Cancel
    // does, so moving on never drops it silently.
    if (sent) moveOn()
    else void composerDraft.keep().then(moveOn, moveOn)
  }

  const { trackPreparing, holdSend, isHoldingSend, cancelHeldSend } =
    useSendAfterMedia({
      target: replyStatus.id,
      run: (send) =>
        void (send === 'post' ? onPost() : onHandOff(send === 'queue'))
    })
  const isSending = isPosting || isHoldingSend

  // Offline: keep the reply as a draft, or queue it to send when back online.
  // Runs under the same guards as `onPost`.
  const onHandOff = async (queue: boolean) => {
    if (isSubmittingRef.current || isPosting) return
    // A new target not applied yet: the content belongs to the previous one.
    if (
      initializedStatusIdRef.current !== replyStatus.id ||
      draftReplyTo.id !== replyStatus.id
    ) {
      return
    }
    if (holdSend(queue ? 'queue' : 'save')) return
    // Nothing worth keeping (only the mention pre-fill): no empty record.
    if (getDraftContent() === null) return
    if (queue && (!allowPost || isBlueskyReply)) return
    isSubmittingRef.current = true
    let handedOff = false
    setIsPosting(true)
    setWarningMsg(null)
    try {
      handedOff = await composerDraft.handOff({ queue })
      if (handedOff) {
        // The draft owns the media now: reset without deleting any of it.
        submitIdempotencyRef.current = null
        setLockedMessage(null)
        postExtensionRef.current = createDefaultState()
        dispatch(resetExtension())
        setText('')
        textRef.current = ''
        onCancel()
      }
    } catch {
      handedOff = false
    } finally {
      if (!handedOff) {
        setWarningMsg(
          composerDraft.isConflicted()
            ? DRAFT_CONFLICT_SEND_NOTICE
            : DRAFT_NOT_SAVED_SEND_NOTICE
        )
      }
      isSubmittingRef.current = false
      setIsPosting(false)
      settleSend(handedOff)
    }
  }

  const replaceAttachment = (id: string, next: PostBoxAttachment) => {
    // The ref too: a send or a description that follows reads it at once.
    postExtensionRef.current = {
      ...postExtensionRef.current,
      attachments: postExtensionRef.current.attachments.map((item) =>
        item.id === id ? next : item
      )
    }
    dispatch(updateAttachment(id, next))
  }

  const holdsAttachment = (id: string) =>
    postExtensionRef.current.attachments.some((item) => item.id === id)

  /** The attachment as the server has it, uploading its file if it must. */
  const uploadMedia = (
    attachment: PostBoxAttachment
  ): Promise<PostBoxAttachment> => {
    const { id, file, posterFile } = attachment
    if (!file) return Promise.resolve(attachment)
    const running = uploadsRef.current.get(id)
    if (running) return running

    const upload = (async () => {
      replaceAttachment(id, { ...attachment, isLoading: true })
      try {
        const uploaded = posterFile
          ? await uploadAttachment(file, posterFile)
          : await uploadAttachment(file)
        if (!uploaded) throw new Error()

        if (attachment.url.startsWith('blob:')) {
          URL.revokeObjectURL(attachment.url)
        }
        if (attachment.posterUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(attachment.posterUrl)
        }
        // Removed, or the reply was closed: nothing uses this upload. One that
        // is being sent goes out all the same.
        if (
          !holdsAttachment(id) ||
          (!mountedRef.current && !isSubmittingRef.current)
        ) {
          deleteUnpostedMedia(uploaded.id).catch(() => undefined)
          return { ...attachment, ...uploaded, file: undefined }
        }

        localIdByIdRef.current.set(
          uploaded.id,
          localIdByIdRef.current.get(id) ?? id
        )
        setClientKeys((keys) => ({ ...keys, [uploaded.id]: id }))
        setFileNames((names) => ({ ...names, [uploaded.id]: file.name }))
        const next = {
          ...attachment,
          ...uploaded,
          isLoading: false,
          file: undefined,
          posterFile: undefined
        }
        replaceAttachment(id, next)
        return next
      } catch (error) {
        replaceAttachment(id, { ...attachment, isLoading: false })
        const reason =
          error instanceof Error && isStorageFullMessage(error.message)
            ? `: ${error.message}`
            : ''
        throw new Error(
          `Fail to upload ${file.name || attachment.name || 'file'}${reason}`,
          { cause: error }
        )
      } finally {
        uploadsRef.current.delete(id)
      }
    })()
    uploadsRef.current.set(id, upload)
    return upload
  }

  const onDescribe = async (attachment: PostBoxAttachment) => {
    const busy = () => isSubmittingRef.current || draftLockedRef.current
    if (busy() || attachment.isLoading) return
    setWarningMsg(null)
    let media: PostBoxAttachment
    try {
      // A description is saved on the media itself, so the server needs it now.
      media = await uploadMedia(attachment)
    } catch (error) {
      if (error instanceof Error) {
        reportRequestFailure(error.cause)
        if (mountedRef.current && holdsAttachment(attachment.id)) {
          setWarningMsg(error.message)
        }
      }
      return
    }
    // Sent meanwhile (the reply has it, described or not), removed or closed.
    if (busy() || !mountedRef.current || !holdsAttachment(media.id)) return
    // Not over the one open for another photo: its text may not be saved yet.
    setDescribingId((open) => open ?? media.id)
  }

  // The description is already saved on the media: this is what the tile, the
  // draft and a reopened dialog show.
  const onDescribed = (saved: MediaDetailsSavedItem[]) => {
    for (const { id, description } of saved) {
      const current = postExtensionRef.current.attachments.find(
        (item) => item.id === id
      )
      if (current) replaceAttachment(id, { ...current, name: description })
    }
    setDecorativeIds((ids) => ({
      ...ids,
      ...Object.fromEntries(saved.map((item) => [item.id, item.decorative]))
    }))
  }

  const onMediaEdited = (id: string, media: MediaStorageSaveFileOutput) => {
    const current = postExtensionRef.current.attachments.find(
      (item) => item.id === id
    )
    if (!current) return
    replaceAttachment(id, {
      ...current,
      url: media.url,
      mediaType: media.mime_type,
      width: media.meta.original.width,
      height: media.meta.original.height
    })
  }

  const onPost = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault()

    // Double-submit prevention: synchronously reject if already submitting
    if (isSubmittingRef.current || isPosting) {
      return
    }
    if (!allowPost || (isBlueskyReply && draftLockedRef.current)) {
      return
    }
    // A Bluesky reply carrying media other than images (say, restored from a
    // draft) must not upload or silently drop it: keep the draft and its
    // attachments until the user removes them.
    if (
      isBlueskyReply &&
      [
        ...postExtension.attachments,
        ...postExtensionRef.current.attachments
      ].some((attachment) => !isBlueskyReplyAttachment(attachment))
    ) {
      return
    }
    // A new target not applied yet (the re-target effect runs after the render
    // that brought it, and its state lands a render later still): never send
    // this box's reply to it.
    if (
      initializedStatusIdRef.current !== replyStatus.id ||
      draftReplyTo.id !== replyStatus.id
    ) {
      return
    }
    if (holdSend('post')) return
    isSubmittingRef.current = true
    // Set once the reply went out: a re-target waiting for it then just moves on.
    let sent = false
    const retryingLockedDraft = draftLocked
    setIsPosting(true)
    setWarningMsg(null)

    const message = text
    const contentWarning = postExtension.contentWarningVisible
      ? postExtension.contentWarning
      : undefined

    try {
      // Nothing is added, removed or described while the reply is being sent.
      const attachments = await Promise.all(
        postExtensionRef.current.attachments.map(uploadMedia)
      )

      // The draft reads the ref, which only follows a render.
      postExtensionRef.current = {
        ...postExtensionRef.current,
        attachments
      }

      // The explicit toggle: the server applies the account default, and the
      // fingerprint stays the same whether or not the account has loaded.
      const blueskyCrosspost = canCrosspost
        ? postExtension.blueskyCrosspost
        : undefined
      const replyFingerprint = replyBoxFingerprint({
        message,
        contentWarning,
        inReplyToId: replyStatus.id,
        visibility: inheritedVisibility,
        language: inheritedLanguage,
        attachmentIds: attachments.map((attachment) => attachment.id),
        blueskyCrosspost
      })
      if (submitIdempotencyRef.current?.fingerprint !== replyFingerprint) {
        submitIdempotencyRef.current = {
          fingerprint: replyFingerprint,
          key: generatePublicId()
        }
      }

      // The key and the attempt are written to the draft before the POST. If
      // that write fails nothing is sent: a lost response plus a lost key would
      // send the same reply again under a new key after a reload.
      if (!(await composerDraft.recordAttempt(submitIdempotencyRef.current))) {
        setWarningMsg(
          composerDraft.isConflicted()
            ? DRAFT_CONFLICT_SEND_NOTICE
            : DRAFT_NOT_SAVED_SEND_NOTICE
        )
        isSubmittingRef.current = false
        setIsPosting(false)
        return
      }

      const response = await createNote({
        message,
        contentWarning: isBlueskyReply ? undefined : contentWarning,
        replyStatus,
        inReplyToId: replyStatus.id,
        visibility: isBlueskyReply ? 'public' : inheritedVisibility,
        language: inheritedLanguage,
        attachments,
        blueskyCrosspost,
        idempotencyKey: submitIdempotencyRef.current.key
      })

      submitIdempotencyRef.current = null
      setLockedMessage(null)
      const { status, attachments: storedAttachments } = response
      if (status.type === StatusType.enum.Note) {
        syncPendingLinkPreviewForStatus(status)
      }
      // The posted reply owns the media now: drop the draft and its bytes only.
      void composerDraft.release()
      onPostCreated(status, storedAttachments)
      dispatch(resetExtension())
      setText('')
      isSubmittingRef.current = false
      setIsPosting(false)
      sent = true
    } catch (error) {
      isSubmittingRef.current = false
      setIsPosting(false)
      const heldPost = getHeldPost(error)
      if (heldPost) {
        // Kept back by a check. The server has the reply and its media now,
        // and it is on the Drafts page: let go of it as of a posted one.
        submitIdempotencyRef.current = null
        setLockedMessage(null)
        void composerDraft.release()
        postExtensionRef.current = createDefaultState()
        dispatch(resetExtension())
        setText('')
        textRef.current = ''
        sent = true
        drafts?.notifyHeldPost(heldPost)
        onCancel()
        return
      }
      reportRequestFailure(error)
      if (
        isBlueskyReply &&
        error instanceof ApiRequestError &&
        error.status === 503 &&
        BLUESKY_REPLY_LOCKING_MESSAGES.includes(error.message)
      ) {
        // Saved or posted already: resending would post the reply twice.
        setLockedMessage(error.message)
        setWarningMsg(null)
        void composerDraft.recordLock(
          error.message,
          submitIdempotencyRef.current
        )
        return
      }
      // Surface the server's message without wiping user draft, CW, or attachments.
      const { action, message: failureMessage } = classifyFailedPost(error, {
        retryingLocked: retryingLockedDraft,
        fallbackMessage: 'Fail to create a reply',
        wayOut: 'cancel the reply',
        ...(isBlueskyReply ? { kept: false } : {})
      })
      if (action === 'lock') {
        setLockedMessage(failureMessage)
        // The server keeps the reply and the media it uses.
        postExtensionRef.current.attachments.forEach((attachment) => {
          if (!attachment.file) keptIdsRef.current.add(attachment.id)
        })
        // Persist the key and the lock: a reopened draft must retry under the
        // same key, or it duplicates the reply the server kept.
        void composerDraft.recordLock(
          failureMessage,
          submitIdempotencyRef.current
        )
      } else {
        setWarningMsg(failureMessage)
        if (action === 'unlock') {
          // Nothing is kept under this key any more: let the draft be edited
          // again under a new key instead of stranding it.
          setLockedMessage(null)
          submitIdempotencyRef.current = null
          void composerDraft.recordLock(null, null)
        }
      }
    } finally {
      settleSend(sent)
    }
  }

  // Cancel on a locked draft discards it and its key. Its
  // uploaded media is never deleted: the reply the server kept uses it.
  const onCancelReply = () => {
    // A submit in flight owns the key: closing now would lose its result.
    if (isSubmittingRef.current) return
    cancelHeldSend()
    // Text worth keeping stays in Drafts (and says so); a locked or empty
    // reply is dropped.
    if (!draftLocked && getDraftContent() !== null) {
      const { attachments } = postExtensionRef.current
      void composerDraft.keep().then((kept) => {
        // No draft owns the uploads, and the box that did is closing.
        if (!kept) discardUploadedMedia(attachments)
      })
    } else void composerDraft.discard()
    if (draftLocked) {
      submitIdempotencyRef.current = null
      setLockedMessage(null)
      setWarningMsg(null)
      setText('')
      postExtensionRef.current = createDefaultState()
      dispatch(resetExtension())
    }
    onCancel()
  }

  useEffect(() => {
    const index = focusTileAfterRemoveRef.current
    if (index === null) return
    focusTileAfterRemoveRef.current = null
    const tiles = Array.from(
      tilesRef.current?.querySelectorAll<HTMLButtonElement>(
        '[data-attachment-tile]'
      ) ?? []
    )
    const target = tiles[index] ?? tiles[index - 1] ?? textareaRef.current
    target?.focus()
  }, [postExtension.attachments])

  // Best-effort delete of media uploaded to be described, or for a send that
  // failed, which no post uses.
  const discardUploadedMedia = (attachments: PostBoxAttachment[]) => {
    for (const { id, file } of attachments) {
      if (file || keptIdsRef.current.has(id)) continue
      const del = () => deleteUnpostedMedia(id)
      // One the stored draft holds waits for the next save (useComposerDraft).
      if (composerDraft.deferServerDelete(id, del)) continue
      del().catch(() => undefined)
    }
  }

  const onRemoveAttachment = (attachmentIndex: number) => {
    // Removing deletes the uploaded media, which the in-flight reply is using.
    if (isPosting || isSubmittingRef.current || draftLocked) return
    const attachment = postExtension.attachments[attachmentIndex]
    if (!attachment) return

    discardUploadedMedia([attachment])

    if (attachment.url.startsWith('blob:')) {
      URL.revokeObjectURL(attachment.url)
    }
    if (attachment.posterUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(attachment.posterUrl)
    }

    const nextAttachments = [
      ...postExtension.attachments.slice(0, attachmentIndex),
      ...postExtension.attachments.slice(attachmentIndex + 1)
    ]

    postExtensionRef.current = {
      ...postExtensionRef.current,
      attachments: nextAttachments
    }

    dispatch(setAttachments(nextAttachments))
  }

  const onAddAttachment = (attachment: PostBoxAttachment): boolean => {
    // Another batch may have filled the reply meanwhile. A send waits for the
    // batches being prepared (`useSendAfterMedia`), so the rest is only a
    // guard: a late one would change the retried payload, and its key.
    if (
      (isBlueskyReply && !isBlueskyReplyAttachment(attachment)) ||
      isSubmittingRef.current ||
      draftLockedRef.current ||
      postExtensionRef.current.attachments.length >= mediaCap
    ) {
      if (attachment.url.startsWith('blob:')) {
        URL.revokeObjectURL(attachment.url)
      }
      if (attachment.posterUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(attachment.posterUrl)
      }
      return false
    }
    postExtensionRef.current = {
      ...postExtensionRef.current,
      attachments: [...postExtensionRef.current.attachments, attachment]
    }
    dispatch(addAttachment(attachment, mediaCap))
    if (attachment.file) {
      composerDraft.attachBlob(
        attachment.id,
        attachment.file,
        attachment.posterFile
      )
    }
    return true
  }

  const uploadMediaRef = useRef<UploadMediaButtonHandle>(null)
  const { isDragging, fileHandlers } = useComposerFiles({
    enabled:
      Boolean(isMediaUploadEnabled) &&
      !isPosting &&
      !draftLocked &&
      postExtension.attachments.length < mediaCap,
    onFiles: (files) => uploadMediaRef.current?.addFiles(files)
  })

  const onQuickPost = async (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(event.metaKey || event.ctrlKey)) return
    if (event.code !== 'Enter') return
    if (!allowPost || isSubmittingRef.current || isPosting) return
    if (!formRef.current) return
    event.preventDefault()
    // Offline the shortcut follows the primary button, never a live send.
    if (offlineSplit) return void onHandOff(!queueDisabledReason)
    if (hasBlueskyAttachments) return
    await onPost()
  }

  const onTextChange = (value: string) => {
    userHasEditedTextRef.current = true
    setText(value)
  }

  const blueskyCrosspostOn = Boolean(
    crosspostAccount
      ? (postExtension.blueskyCrosspost ?? crosspostAccount.crosspostByDefault)
      : undefined
  )
  const blueskyCrosspostApplies = inheritedVisibility === 'public'
  const blueskyCrosspostCut = isBlueskyCrosspostCut({
    enabled: blueskyCrosspostOn,
    visibility: inheritedVisibility,
    text,
    contentWarningVisible: postExtension.contentWarningVisible,
    contentWarning: postExtension.contentWarning,
    profile
  })

  const getPlaceholder = () => {
    if (targetPreview) {
      return `Reply to ${targetPreview.authorName}...`
    }
    return 'Reply...'
  }

  return (
    <div className="mt-4 pt-4 border-t border-border/40">
      {targetPreview && !hideTarget ? (
        <div
          data-testid="reply-target-preview"
          className="mb-3 rounded-lg border border-border/60 bg-muted/30 p-2.5 text-xs"
        >
          <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
            <span className="shrink-0 font-medium">Replying to</span>
            <div className="min-w-0 flex-1 text-sm text-foreground">
              <ActorInfo
                actor={actualReplyStatus.actor}
                actorId={actualReplyStatus.actorId || ''}
              />
            </div>
            {targetPreview.isPoll ? (
              <span className="rounded-sm bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-primary-text">
                Poll
              </span>
            ) : null}
          </div>
          {targetPreview.spoilerText ? (
            <div className="mt-1 font-medium text-warning-text">
              CW: {targetPreview.spoilerText}
            </div>
          ) : null}
          <ReplyTargetContent
            host={profile.domain}
            status={replyStatus}
            className="mt-1"
          />
        </div>
      ) : null}

      {mentionsSummary.others.length > 0 ? (
        <div className="flex items-center gap-1.5 mb-2.5 text-xs text-muted-foreground">
          <span className="text-[11px] font-medium mr-1">Mentions:</span>
          <button
            type="button"
            onClick={() => handleMentionModeChange('all')}
            disabled={draftLocked}
            className={cn(
              'rounded-sm px-2.5 py-0.5 text-xs transition-colors',
              mentionMode === 'all'
                ? 'bg-primary-fill text-primary-foreground font-medium'
                : 'bg-muted hover:bg-muted/80 text-foreground'
            )}
          >
            All ({mentionsSummary.all.length})
          </button>
          <button
            type="button"
            onClick={() => handleMentionModeChange('author-first')}
            disabled={draftLocked}
            className={cn(
              'rounded-sm px-2.5 py-0.5 text-xs transition-colors',
              mentionMode === 'author-first'
                ? 'bg-primary-fill text-primary-foreground font-medium'
                : 'bg-muted hover:bg-muted/80 text-foreground'
            )}
          >
            Author first
          </button>
          <button
            type="button"
            onClick={() => handleMentionModeChange('author-only')}
            disabled={draftLocked}
            className={cn(
              'rounded-sm px-2.5 py-0.5 text-xs transition-colors',
              mentionMode === 'author-only'
                ? 'bg-primary-fill text-primary-foreground font-medium'
                : 'bg-muted hover:bg-muted/80 text-foreground'
            )}
          >
            Author only
          </button>
        </div>
      ) : null}

      <form
        ref={formRef}
        className="relative"
        onSubmit={onSubmit}
        {...fileHandlers}
      >
        <ComposerDropOverlay
          show={isDragging}
          label="Drop to add to your reply"
        />
        <div className="flex items-start gap-3">
          <Avatar className="size-8 shrink-0">
            <AvatarImage
              src={profile.iconUrl}
              alt={profile.name ?? profile.username}
            />
            <AvatarFallback className="text-xs">
              {(profile.name ?? profile.username).charAt(0).toUpperCase()}
            </AvatarFallback>
          </Avatar>

          <div className="flex-1 min-w-0">
            <textarea
              ref={textareaRef}
              className="flex min-h-[60px] max-h-[min(320px,40dvh)] w-full resize-none bg-transparent text-base placeholder:text-muted-foreground focus-visible:outline-none field-sizing-content overflow-y-auto md:text-sm"
              rows={2}
              onKeyDown={onQuickPost}
              onChange={(e) => onTextChange(e.target.value)}
              name="message"
              aria-label="Your reply"
              placeholder={getPlaceholder()}
              value={text}
              readOnly={draftLocked}
            />
            <LazyMentionSuggestions
              textareaRef={textareaRef}
              authorDomain={profile.domain}
            />

            {postExtension.contentWarningVisible ? (
              <input
                type="text"
                className="mt-2 flex h-8 w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                aria-label="Content warning"
                name="contentWarning"
                placeholder="Write your warning here"
                value={postExtension.contentWarning}
                readOnly={draftLocked}
                onChange={(event) =>
                  dispatch(setContentWarning(event.target.value))
                }
              />
            ) : null}

            {postExtension.attachments.length > 0 && (
              <div
                ref={tilesRef}
                className="grid gap-2 grid-cols-4 mt-2 sm:grid-cols-8"
              >
                {postExtension.attachments.map((item, index) => {
                  const kind = `${attachmentKind(item.mediaType)} ${index + 1}`
                  const described = Boolean(item.name || decorativeIds[item.id])
                  // The description (alt text), which can be long, is said
                  // after each button's short, numbered name.
                  const descriptionId = item.name
                    ? `${tileDescriptionId}-${index}`
                    : undefined
                  return (
                    <div
                      key={clientKeys[item.id] ?? item.id}
                      className="relative"
                    >
                      <button
                        type="button"
                        className={cn(
                          'relative block aspect-square w-full rounded-none bg-border bg-cover bg-center outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                          draftLocked ? 'cursor-default' : 'cursor-pointer'
                        )}
                        disabled={isPosting || draftLocked}
                        // Still focusable while its file goes up, so focus
                        // comes back here from the dialog.
                        aria-disabled={item.isLoading || undefined}
                        aria-label={`${described ? 'Edit' : 'Add'} alt text ${described ? 'of' : 'to'} ${kind}`}
                        aria-describedby={descriptionId}
                        style={{
                          backgroundImage: `url("${item.posterUrl || item.url}")`
                        }}
                        onClick={() => void onDescribe(item)}
                      >
                        {item.isLoading ? (
                          <span
                            aria-hidden="true"
                            className="absolute inset-0 overflow-hidden rounded-none opacity-70"
                          >
                            <SkeletonBar className="h-full rounded-none" />
                          </span>
                        ) : null}
                        <span
                          aria-hidden="true"
                          className="absolute bottom-0.5 left-0.5 bg-background/90 px-1 font-mono text-[10px] leading-4 font-semibold text-foreground"
                        >
                          {described ? 'ALT' : '+ ALT'}
                        </span>
                      </button>
                      {item.name ? (
                        <span id={descriptionId} className="sr-only">
                          {item.name}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        data-attachment-tile
                        disabled={isPosting || draftLocked}
                        aria-label={`Remove ${kind}`}
                        aria-describedby={descriptionId}
                        title="Remove"
                        onClick={(event) => {
                          // Focus would fall to the page with the removed tile:
                          // keep it on the tiles, or the text box once none is
                          // left.
                          if (document.activeElement === event.currentTarget) {
                            focusTileAfterRemoveRef.current = index
                          }
                          onRemoveAttachment(index)
                        }}
                        className={cn(
                          'absolute top-0 right-0 flex size-6 items-center justify-center bg-background/90 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-8',
                          draftLocked
                            ? 'hidden'
                            : 'cursor-pointer disabled:cursor-default disabled:opacity-50'
                        )}
                      >
                        <X aria-hidden="true" className="size-3.5" />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}

            <div className="mt-2 empty:hidden">
              <DraftSaveStatus
                saveState={composerDraft.saveState}
                text={text}
              />
            </div>

            {hasBlueskyAttachments ? (
              <div role="alert" className="text-xs text-destructive-text mt-2">
                {BLUESKY_REPLY_ATTACHMENTS_BLOCKED_MESSAGE}
              </div>
            ) : null}

            {warningMsg ? (
              <div role="alert" className="text-xs text-destructive-text mt-2">
                <StorageFullText>{warningMsg}</StorageFullText>
              </div>
            ) : null}

            {lockedMessage ? (
              <div role="status" className="text-xs text-muted-foreground mt-2">
                {isBlueskyReply
                  ? lockedMessage
                  : `${lockedMessage} ${DRAFT_LOCKED_NOTICE}`}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 mt-2">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                // Quiet at rest like the other composer tools; tinted only
                // while the warning is on.
                aria-pressed={
                  !isBlueskyReply && postExtension.contentWarningVisible
                }
                className={cn(
                  'size-10 md:size-8',
                  !isBlueskyReply && postExtension.contentWarningVisible
                    ? 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                aria-label={
                  isBlueskyReply
                    ? 'Content warnings are not supported on Bluesky replies'
                    : postExtension.contentWarningVisible
                      ? 'Remove content warning'
                      : 'Add content warning'
                }
                title={
                  isBlueskyReply
                    ? 'Content warnings are not supported on Bluesky replies'
                    : 'Content warning'
                }
                disabled={draftLocked || isBlueskyReply}
                onClick={() => {
                  if (isBlueskyReply) return
                  dispatch(
                    setContentWarningVisibility(
                      !postExtension.contentWarningVisible
                    )
                  )
                }}
              >
                <AlertTriangle className="size-4" />
              </Button>
              <UploadMediaButton
                ref={uploadMediaRef}
                isMediaUploadEnabled={isMediaUploadEnabled}
                attachments={postExtension.attachments}
                fileNames={fileNames}
                disabled={isPosting || draftLocked}
                imagesOnly={isBlueskyReply}
                maxAttachments={mediaCap}
                onAddAttachment={onAddAttachment}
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
              {crosspostAccount ? (
                <BlueskyCrosspostToggle
                  checked={blueskyCrosspostOn}
                  disabled={isPosting || draftLocked}
                  disabledReason={
                    blueskyCrosspostApplies
                      ? undefined
                      : BLUESKY_CROSSPOST_PUBLIC_ONLY_REASON
                  }
                  onToggle={() => {
                    if (isPosting || draftLocked || !blueskyCrosspostApplies) {
                      return
                    }
                    dispatch(setBlueskyCrosspost(!blueskyCrosspostOn))
                  }}
                />
              ) : null}
              <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
                {isBlueskyReply ? (
                  <span className="text-xs text-muted-foreground">
                    {linkedBlueskyAccount?.handle
                      ? `Replying on Bluesky as ${linkedBlueskyAccount.handle} · public`
                      : 'Replying on Bluesky · public'}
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
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isPosting}
                  onClick={onCancelReply}
                >
                  Cancel
                </Button>
                {offlineSplit ? (
                  <OfflineSubmitButtons
                    disabled={!allowPost || isSending}
                    queueDisabledReason={queueDisabledReason}
                    reasonId={reasonId}
                    onSaveDraft={() => void onHandOff(false)}
                    onQueue={() => void onHandOff(true)}
                  />
                ) : (
                  <Button
                    disabled={!allowPost || isSending || hasBlueskyAttachments}
                    type="submit"
                    size="sm"
                  >
                    {isSending ? 'Posting…' : 'Post'}
                  </Button>
                )}
              </div>
            </div>
            {offlineSplit ? (
              <OfflineSubmitCaption
                state={offlineSplit}
                hasPoll={false}
                queueDisabledReason={queueDisabledReason}
                reasonId={reasonId}
              />
            ) : null}
          </div>
        </div>
      </form>
      {describingId ? (
        <ReplyMediaDetails
          key={describingId}
          initialId={describingId}
          attachments={postExtension.attachments.filter((item) => !item.file)}
          decorativeIds={decorativeIds}
          ownerId={profile.id}
          onClose={() => setDescribingId(null)}
          onSaved={onDescribed}
          onMediaEdited={onMediaEdited}
        />
      ) : null}
    </div>
  )
}
