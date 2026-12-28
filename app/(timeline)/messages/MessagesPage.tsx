'use client'

import {
  Archive,
  ArrowDown,
  ArrowLeft,
  Loader2,
  MessageSquare,
  Plus,
  Search,
  Send,
  X
} from 'lucide-react'
import {
  FC,
  FormEvent,
  KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'

import {
  createDirectMessage,
  getConversationStatuses,
  getConversations,
  hideConversation,
  markConversationRead,
  searchAccounts
} from '@/lib/client'
import type {
  DirectConversationView,
  GetConversationStatusesResult
} from '@/lib/client'
import {
  ApiRequestError,
  getHeldPost,
  isActorMismatchError
} from '@/lib/client/http'
import { AccountHandle } from '@/lib/components/actors/AccountHandle'
import { MediasModal } from '@/lib/components/medias-modal/medias-modal'
import { PageHeader } from '@/lib/components/page-header'
import { useIsDesktop } from '@/lib/components/photo-editor/useIsDesktop'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Frame } from '@/lib/components/surface/Frame'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { SkeletonRows } from '@/lib/components/surface/Skeleton'
import { Avatar, AvatarFallback, AvatarImage } from '@/lib/components/ui/avatar'
import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'
import { Input } from '@/lib/components/ui/input'
import { Textarea } from '@/lib/components/ui/textarea'
import { useConnectionStatus } from '@/lib/hooks/useConnectionStatus'
import { useIsTouchOnly } from '@/lib/hooks/useIsTouchOnly'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Attachment } from '@/lib/types/domain/attachment'
import type { Status } from '@/lib/types/domain/status'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'
import { cn } from '@/lib/utils'
import { isImeKeyDown } from '@/lib/utils/isImeKeyDown'
import { generatePublicId } from '@/lib/utils/publicId'
import { scrollBehavior } from '@/lib/utils/scrollBehavior'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'

import { MessageBubble } from './MessageBubble'
import { MessageThreadSkeleton } from './MessageThreadSkeleton'
import { INITIAL_CONVERSATIONS_LIMIT } from './constants'
import { getArrivedStatuses, mergeNewestPage } from './threadUpdate'
import { useMessageTimeFormat } from './useMessageTimeFormat'
import { useOpenConversationRefresh } from './useOpenConversationRefresh'

interface MessagesPageProps {
  host: string
  visitedHost: string
  conversations: DirectConversationView[]
  initialConversationId: string | null
  initialStatuses: Status[]
  initialNextMaxStatusId: string | null
  currentActor: ActorProfile
  initialHasMoreConversations?: boolean
}

// `unconfirmed`: the server may have the message; only its own key can tell.
type SendFailure = 'failed' | 'unconfirmed' | 'profile-changed'

interface SendAttempt {
  key: string
  /** What the key stands for: the text, who it goes to and what it answers. */
  content: string
  isUnconfirmed: boolean
}

interface ConversationPreviewCacheEntry {
  key: string
  preview: string
}

// Failures the page can offer Retry for. The message names the failure, so the
// alert maps it back to the request to run again.
const LOAD_THREAD_ERROR = 'Could not load messages'
const LOAD_OLDER_MESSAGES_ERROR = 'Could not load more messages'
const LOAD_MORE_CONVERSATIONS_ERROR = 'Could not load more conversations'
const MARK_READ_ERROR = 'Could not mark conversation as read'
const SEARCH_ERROR = 'Could not search for account'
const HIDE_ERROR = 'Could not hide conversation'
const PROFILE_CHANGED_ERROR =
  "You switched profile in another tab. Switch back there, or reload to see that profile's messages."
const SENT_NOT_REFRESHED_ERROR =
  'Message sent, but could not load your conversations'

// The draft of a message to someone new, beside one draft per conversation id.
const NEW_MESSAGE_DRAFT = 'new'

// No answer, a 5xx or "still being processed" leaves open whether the message
// was kept. After one of those only a 410 (it was kept, then deleted) settles
// it; every other refusal says nothing about the first try.
const getSendFailure = (
  error: unknown,
  wasUnconfirmed: boolean
): SendFailure => {
  if (isActorMismatchError(error)) return 'profile-changed'
  if (!(error instanceof ApiRequestError)) return 'unconfirmed'
  if (error.status === 410) return 'failed'
  return wasUnconfirmed || error.status >= 500 || error.status === 409
    ? 'unconfirmed'
    : 'failed'
}
// How far the end of the thread may be off screen and still count as read to
// the end.
const THREAD_END_SLACK_PX = 48
const ANNOUNCED_TEXT_LENGTH = 200

const THREAD_PAGE_LIMIT = 40
const READ_RETRY_COOLDOWN_MS = 30_000
const LOAD_MORE_CONVERSATIONS_LIMIT = 20
const RECIPIENT_SEARCH_DEBOUNCE_MS = 300

const accountLabel = (account: MastodonAccount) =>
  account.display_name || account.acct || account.username

const accountHandle = (account: MastodonAccount) =>
  account.acct.startsWith('@') ? account.acct : `@${account.acct}`

const getInitial = (value: string) => {
  const trimmed = value.trim()
  // Spread to a code-point array so a leading emoji/surrogate pair isn't split.
  return trimmed ? [...trimmed][0].toUpperCase() : '?'
}

const conversationTitle = (conversation: DirectConversationView) => {
  if (conversation.accounts.length === 0) return 'You'
  return conversation.accounts.map(accountLabel).join(', ')
}

const messageText = (status: Status) =>
  status.type === 'Note' || status.type === 'Poll'
    ? htmlToPlainText(status.text) || 'Message'
    : 'Message'

const conversationSubtitle = (conversation: DirectConversationView) =>
  messageText(conversation.lastStatus)

// What a screen reader hears when messages arrive in the open conversation:
// the newest one, with the count when there are more.
const arrivalAnnouncement = (arrived: Status[]) => {
  const [newest] = arrived
  const name = newest.actor?.name || newest.actor?.username
  const text = messageText(newest).slice(0, ANNOUNCED_TEXT_LENGTH)
  const message = name ? `${name}: ${text}` : text
  return arrived.length === 1
    ? `New message. ${message}`
    : `${arrived.length} new messages. Latest, ${message}`
}

// Whether the reader has the end of the thread in view, whichever of the thread
// and the page scrolls.
const isEndOnScreen = (threadContainer: HTMLElement) =>
  threadContainer.scrollHeight -
    threadContainer.scrollTop -
    threadContainer.clientHeight <=
    THREAD_END_SLACK_PX &&
  threadContainer.getBoundingClientRect().bottom <=
    window.innerHeight + THREAD_END_SLACK_PX

// The thread's and the page's together: only a scroll up makes it smaller.
const getScrollPosition = (threadContainer: HTMLElement) =>
  threadContainer.scrollTop + (document.scrollingElement?.scrollTop ?? 0)

// Whether a message names someone the conversation does not list yet.
const hasNewParticipant = (
  conversation: DirectConversationView,
  status: Status
) => {
  const known = new Set([
    conversation.actorId,
    ...conversation.participantActorIds
  ])
  return [status.actorId, ...status.to, ...status.cc].some(
    (actorId) => !known.has(actorId)
  )
}

// The conversation with what its thread now shows: the last message (the one a
// reply answers) and, when someone else's message arrived, unread, which the
// page marks read once the reader reaches it.
const withThread = (
  conversation: DirectConversationView,
  loaded: Status[],
  { statuses }: GetConversationStatusesResult,
  hasArrived: boolean
): DirectConversationView => {
  const newest = statuses[0]
  if (!newest) return conversation
  const isNewer = newest.createdAt > conversation.lastStatusCreatedAt
  const isLastStatusDeleted =
    loaded.some((status) => status.id === conversation.lastStatus.id) &&
    !statuses.some((status) => status.id === conversation.lastStatus.id)
  if (
    (!isNewer &&
      !isLastStatusDeleted &&
      newest.id !== conversation.lastStatus.id) ||
    // Answering it would reach someone the header does not name; the list
    // brings both together.
    hasNewParticipant(conversation, newest)
  ) {
    return hasArrived ? { ...conversation, unread: true } : conversation
  }
  return {
    ...conversation,
    lastStatus: newest,
    lastStatusId: newest.id,
    lastStatusCreatedAt: newest.createdAt,
    unread:
      conversation.unread ||
      hasArrived ||
      (isNewer && newest.actorId !== conversation.actorId)
  }
}

const conversationSubtitleCacheKey = (conversation: DirectConversationView) => {
  if (
    conversation.lastStatus.type === 'Note' ||
    conversation.lastStatus.type === 'Poll'
  ) {
    return [
      conversation.lastStatus.type,
      conversation.lastStatus.id,
      conversation.lastStatus.text ?? ''
    ].join('\u0000')
  }

  return [conversation.lastStatus.type, conversation.lastStatus.id].join(
    '\u0000'
  )
}

// Keep the date-fns pattern and the Intl options naming the same fields;
// order and separators follow the reader's locale by design.
const TIMESTAMP_PATTERN = 'MMM d, h:mm a'
const TIMESTAMP_FORMAT: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
}

export const MessagesPage: FC<MessagesPageProps> = ({
  host,
  visitedHost,
  conversations,
  initialConversationId,
  initialStatuses,
  initialNextMaxStatusId,
  currentActor,
  initialHasMoreConversations = false
}) => {
  const formatTimestamp = useMessageTimeFormat(
    TIMESTAMP_PATTERN,
    TIMESTAMP_FORMAT
  )
  const [currentConversations, setCurrentConversations] =
    useState<DirectConversationView[]>(conversations)
  const [selectedConversationId, setSelectedConversationId] = useState<
    string | null
  >(initialConversationId)
  const [threadStatuses, setThreadStatuses] =
    useState<Status[]>(initialStatuses)
  const [nextMaxStatusId, setNextMaxStatusId] = useState<string | null>(
    initialNextMaxStatusId
  )
  const [selectedRecipients, setSelectedRecipients] = useState<
    MastodonAccount[]
  >([])
  const [recipientQuery, setRecipientQuery] = useState('')
  const [recipientSearchResults, setRecipientSearchResults] = useState<
    MastodonAccount[]
  >([])
  // Unsent text by conversation id, or NEW_MESSAGE_DRAFT, whose recipients are
  // `selectedRecipients`. In memory only, so it goes when the page does.
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  // Who a reply goes to and what it answers, by conversation id, held from the
  // first character typed: a message that arrives meanwhile changes neither.
  const [replyTargets, setReplyTargets] = useState<
    Record<string, Pick<DirectConversationView, 'accounts' | 'lastStatus'>>
  >({})
  const [sendingDraftKeys, setSendingDraftKeys] = useState<string[]>([])
  const [sendFailures, setSendFailures] = useState<Record<string, SendFailure>>(
    {}
  )
  const [isResolvingRecipient, setResolvingRecipient] = useState(false)
  const [isThreadLoading, setThreadLoading] = useState(false)
  const [isLoadingMoreStatuses, setLoadingMoreStatuses] = useState(false)
  const [isLoadingMoreConversations, setLoadingMoreConversations] =
    useState(false)
  const [hasMoreConversations, setHasMoreConversations] = useState(
    initialHasMoreConversations
  )
  const [showConversationListOnMobile, setShowConversationListOnMobile] =
    useState(!initialConversationId)
  // New message was chosen: with no conversations yet the page is one empty
  // state until then, and the composer after.
  const [isComposing, setComposing] = useState(false)
  // The conversation Hide is asking about, until the person answers.
  const [confirmingHideId, setConfirmingHideId] = useState<string | null>(null)
  const [readRetryNonce, setReadRetryNonce] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [modalMedias, setModalMedias] = useState<{
    medias: Attachment[]
    initialSelection: number
  } | null>(null)
  // Messages arrived below what the reader has on screen. They stay unread until
  // the end of the thread is reached.
  const [hasNewBelow, setHasNewBelow] = useState(false)
  // Messages that arrived while the thread was open, for screen readers. The id
  // keys the line, so two equal messages are both read out.
  const [announcement, setAnnouncement] = useState<{
    id: string
    text: string
  } | null>(null)
  const isTouchOnly = useIsTouchOnly()
  const isDesktop = useIsDesktop()
  const isOnline = useConnectionStatus().state === 'online'
  const latestThreadRequestIdRef = useRef(0)
  // The thread load or Load more in flight: a refresh waits for it.
  const pendingThreadRequestIdRef = useRef<number | null>(null)
  const latestConversationsRequestIdRef = useRef(0)
  // The last message that sent the list to look for new participants.
  const checkedParticipantsStatusIdRef = useRef<string | null>(null)
  const sendAttemptsRef = useRef(new Map<string, SendAttempt>())
  const sendingDraftKeysRef = useRef(new Set<string>())
  const messageInputRef = useRef<HTMLTextAreaElement | null>(null)
  const refocusMessageInputRef = useRef(false)
  // Where the end of the thread was on screen when an update that should stay
  // pinned to it was applied.
  const pinnedThreadEndRef = useRef<number | null>(null)
  // A thread just opened (or shown again on a phone) starts at its newest
  // message, once it is on screen.
  const shouldLandAtEndRef = useRef(true)
  const messageFormRef = useRef<HTMLFormElement | null>(null)
  // From reaching the end of the thread until scrolling up, the end stays on
  // screen while the thread grows (a photo that has loaded).
  const isFollowingEndRef = useRef(false)
  const lastScrollPositionRef = useRef(0)
  const threadMessagesRef = useRef<HTMLDivElement | null>(null)
  // The conversation whose messages the thread holds; null until they loaded.
  const loadedConversationIdRef = useRef<string | null>(null)
  const selectedConversationIdRef = useRef(selectedConversationId)
  const threadContainerRef = useRef<HTMLDivElement | null>(null)
  const lastFailedReadAtRef = useRef(new Map<string, number>())
  const pendingReadConversationIdsRef = useRef(new Set<string>())
  const readAgainConversationIdsRef = useRef(new Set<string>())
  const latestReadRequestIdRef = useRef(new Map<string, number>())
  const latestRecipientSearchRequestIdRef = useRef(0)
  const recipientSearchTimeoutRef = useRef<number | null>(null)
  const recipientSearchAbortControllerRef = useRef<AbortController | null>(null)
  const lastAutoScrolledStatusIdRef = useRef<string | null>(null)
  const pendingOlderScrollAnchorRef = useRef<{
    requestId: number
    scrollHeight: number
    scrollTop: number
  } | null>(null)
  const conversationPreviewCacheRef = useRef(
    new Map<string, ConversationPreviewCacheEntry>()
  )

  const selectedConversation = useMemo(() => {
    const conversation = currentConversations.find(
      (conversation) => conversation.id === selectedConversationId
    )
    if (!conversation) return null
    return { ...conversation, ...replyTargets[conversation.id] }
  }, [currentConversations, replyTargets, selectedConversationId])
  const displayStatuses = useMemo(
    () => [...threadStatuses].reverse(),
    [threadStatuses]
  )
  // Read by requests that finish after a render they did not start from.
  const latestRef = useRef({
    threadStatuses,
    nextMaxStatusId,
    currentConversations,
    showConversationListOnMobile
  })
  useLayoutEffect(() => {
    latestRef.current = {
      threadStatuses,
      nextMaxStatusId,
      currentConversations,
      showConversationListOnMobile
    }
  })
  const conversationPreviewData = useMemo(() => {
    const previousCache = conversationPreviewCacheRef.current
    const nextCache = new Map<string, ConversationPreviewCacheEntry>()
    const previews = new Map<string, string>()

    currentConversations.forEach((conversation) => {
      const cacheKey = conversationSubtitleCacheKey(conversation)
      const cachedPreview = previousCache.get(conversation.id)
      const preview =
        cachedPreview?.key === cacheKey
          ? cachedPreview.preview
          : conversationSubtitle(conversation)

      nextCache.set(conversation.id, { key: cacheKey, preview })
      previews.set(conversation.id, preview)
    })

    return { cache: nextCache, previews }
  }, [currentConversations])
  const conversationPreviews = conversationPreviewData.previews
  const newestDisplayedStatusId =
    displayStatuses[displayStatuses.length - 1]?.id ?? null
  const composerRecipients = selectedConversation
    ? selectedConversation.accounts
    : selectedRecipients
  const draftKey = selectedConversation?.id ?? NEW_MESSAGE_DRAFT
  const message = drafts[draftKey] ?? ''
  const isSending = sendingDraftKeys.includes(draftKey)
  const headerAccount = composerRecipients[0] ?? null
  const headerTitle = selectedConversation
    ? conversationTitle(selectedConversation)
    : 'New message'

  const clearRecipientSearchTimeout = useCallback(() => {
    if (recipientSearchTimeoutRef.current === null) return
    window.clearTimeout(recipientSearchTimeoutRef.current)
    recipientSearchTimeoutRef.current = null
  }, [])

  const abortRecipientSearch = useCallback(() => {
    recipientSearchAbortControllerRef.current?.abort()
    recipientSearchAbortControllerRef.current = null
  }, [])

  const selectConversation = useCallback(
    (conversationId: string | null) => {
      if (conversationId) {
        setShowConversationListOnMobile(false)
      }
      if (conversationId) {
        const hadFailed = lastFailedReadAtRef.current.delete(conversationId)
        if (hadFailed) setReadRetryNonce((nonce) => nonce + 1)
      }
      if (conversationId === selectedConversationIdRef.current) return
      if (conversationId) {
        clearRecipientSearchTimeout()
        abortRecipientSearch()
        latestRecipientSearchRequestIdRef.current += 1
        setResolvingRecipient(false)
        setRecipientSearchResults([])
        setRecipientQuery('')
      }
      // Seen in the conversation being left; its text stays there.
      const leftDraftKey = selectedConversationIdRef.current
      setSendFailures(
        ({ [leftDraftKey ?? NEW_MESSAGE_DRAFT]: _seen, ...others }) => others
      )
      latestThreadRequestIdRef.current += 1
      loadedConversationIdRef.current = null
      pinnedThreadEndRef.current = null
      shouldLandAtEndRef.current = true
      isFollowingEndRef.current = false
      setHasNewBelow(false)
      // Never one person's messages under another's name, not even when the
      // next thread fails to load.
      setThreadStatuses([])
      setNextMaxStatusId(null)
      setThreadLoading(conversationId !== null)
      setAnnouncement(null)
      selectedConversationIdRef.current = conversationId
      lastAutoScrolledStatusIdRef.current = null
      pendingOlderScrollAnchorRef.current = null
      setSelectedConversationId(conversationId)
    },
    [abortRecipientSearch, clearRecipientSearchTimeout]
  )

  // Loads the newest conversations over the list. Older ones already loaded
  // stay, and so does the open one: without it the composer under the reader's
  // text would turn into a new message.
  const refreshConversations = useCallback(async () => {
    const requestId = latestConversationsRequestIdRef.current + 1
    latestConversationsRequestIdRef.current = requestId
    const result = await getConversations({
      limit: INITIAL_CONVERSATIONS_LIMIT + 1,
      expectedActorId: currentActor.id
    })
    const newest = result.conversations.slice(0, INITIAL_CONVERSATIONS_LIMIT)
    if (latestConversationsRequestIdRef.current !== requestId) return newest

    const hasOlder = result.conversations.length > INITIAL_CONVERSATIONS_LIMIT
    const newestIds = new Set(newest.map((conversation) => conversation.id))
    const kept = latestRef.current.currentConversations.filter(
      (conversation) =>
        !newestIds.has(conversation.id) &&
        (hasOlder || conversation.id === selectedConversationIdRef.current)
    )
    setCurrentConversations([...newest, ...kept])
    setHasMoreConversations(
      (hadMore) => hasOlder && (kept.length === 0 || hadMore)
    )
    return newest
  }, [currentActor.id])

  // Puts the newest page of a conversation on screen without moving the reader:
  // the thread follows new messages only when its end is already on screen.
  const applyNewestPage = useCallback(
    (
      conversationId: string,
      page: GetConversationStatusesResult,
      { stayAtEnd = false }: { stayAtEnd?: boolean } = {}
    ) => {
      const loaded = {
        statuses: latestRef.current.threadStatuses,
        nextMaxStatusId: latestRef.current.nextMaxStatusId
      }
      // A thread that had not loaded yet has no old messages to tell the new
      // ones from.
      const isUpdate = loadedConversationIdRef.current === conversationId
      const arrived = isUpdate
        ? getArrivedStatuses(loaded.statuses, page.statuses, currentActor.id)
        : []
      // Nothing to show is never a reason to take a thread away while it is
      // being read.
      if (isUpdate && !page.statuses.length && loaded.statuses.length) return
      const next = isUpdate ? mergeNewestPage(loaded, page) : page
      loadedConversationIdRef.current = conversationId
      // The messages are there now, so the conversation can be marked read.
      if (!isUpdate) setReadRetryNonce((nonce) => nonce + 1)

      const threadContainer = threadContainerRef.current
      if (isUpdate && threadContainer) {
        if (stayAtEnd || isEndOnScreen(threadContainer)) {
          pinnedThreadEndRef.current =
            threadContainer.getBoundingClientRect().bottom
          setHasNewBelow(false)
        } else {
          lastAutoScrolledStatusIdRef.current = next.statuses[0]?.id ?? null
          if (arrived.length > 0) setHasNewBelow(true)
        }
      }

      setThreadStatuses(next.statuses)
      setNextMaxStatusId(next.nextMaxStatusId)
      const conversation = latestRef.current.currentConversations.find(
        ({ id }) => id === conversationId
      )
      const newest = page.statuses[0]
      if (
        conversation &&
        newest &&
        hasNewParticipant(conversation, newest) &&
        checkedParticipantsStatusIdRef.current !== newest.id
      ) {
        checkedParticipantsStatusIdRef.current = newest.id
        refreshConversations().catch(() => undefined)
      }
      setCurrentConversations((previousConversations) =>
        previousConversations
          .map((conversation) =>
            conversation.id === conversationId
              ? withThread(
                  conversation,
                  isUpdate ? loaded.statuses : [],
                  page,
                  arrived.length > 0
                )
              : conversation
          )
          .sort((a, b) => b.lastStatusCreatedAt - a.lastStatusCreatedAt)
      )
      if (arrived.length > 0) {
        setAnnouncement({
          id: arrived[0].id,
          text: arrivalAnnouncement(arrived)
        })
        // An earlier read that failed left it unread: try again.
        setReadRetryNonce((nonce) => nonce + 1)
      }
    },
    [currentActor.id, refreshConversations]
  )

  const loadThread = useCallback(
    async (conversationId: string, options: { silent?: boolean } = {}) => {
      const requestId = latestThreadRequestIdRef.current + 1
      latestThreadRequestIdRef.current = requestId
      pendingThreadRequestIdRef.current = requestId
      if (!options.silent) {
        loadedConversationIdRef.current = null
        setThreadLoading(true)
      }
      setLoadingMoreStatuses(false)
      try {
        const result = await getConversationStatuses({
          conversationId,
          limit: THREAD_PAGE_LIMIT,
          expectedActorId: currentActor.id
        })
        if (latestThreadRequestIdRef.current !== requestId) return
        applyNewestPage(conversationId, result, { stayAtEnd: options.silent })
      } catch (error) {
        if (latestThreadRequestIdRef.current === requestId) {
          setError(
            isActorMismatchError(error)
              ? PROFILE_CHANGED_ERROR
              : LOAD_THREAD_ERROR
          )
        }
      } finally {
        if (pendingThreadRequestIdRef.current === requestId) {
          pendingThreadRequestIdRef.current = null
        }
        if (latestThreadRequestIdRef.current === requestId) {
          setThreadLoading(false)
        }
      }
    },
    [applyNewestPage, currentActor.id]
  )

  const refreshThread = useCallback(
    async (conversationId: string, signal: AbortSignal) => {
      // Checked by id, since choosing another conversation drops the request.
      const requestId = latestThreadRequestIdRef.current
      if (pendingThreadRequestIdRef.current === requestId) return
      const result = await getConversationStatuses({
        conversationId,
        limit: THREAD_PAGE_LIMIT,
        signal,
        expectedActorId: currentActor.id
      }).catch((error: unknown) => {
        if (!signal.aborted && isActorMismatchError(error)) {
          setError(PROFILE_CHANGED_ERROR)
        }
        throw error
      })
      // Dropped when the thread was changed, loaded or paged meanwhile.
      if (signal.aborted || latestThreadRequestIdRef.current !== requestId) {
        return
      }
      applyNewestPage(conversationId, result)
      setError((current) =>
        current === LOAD_THREAD_ERROR || current === PROFILE_CHANGED_ERROR
          ? null
          : current
      )
    },
    [applyNewestPage, currentActor.id]
  )

  useEffect(() => {
    const threadContainer = threadContainerRef.current
    if (!threadContainer) return

    const pendingOlderScrollAnchor = pendingOlderScrollAnchorRef.current
    if (
      pendingOlderScrollAnchor &&
      pendingOlderScrollAnchor.requestId === latestThreadRequestIdRef.current
    ) {
      pendingOlderScrollAnchorRef.current = null
      threadContainer.scrollTop =
        pendingOlderScrollAnchor.scrollTop +
        (threadContainer.scrollHeight - pendingOlderScrollAnchor.scrollHeight)
      return
    }

    if (!newestDisplayedStatusId) {
      lastAutoScrolledStatusIdRef.current = null
      return
    }

    if (lastAutoScrolledStatusIdRef.current === newestDisplayedStatusId) return
    lastAutoScrolledStatusIdRef.current = newestDisplayedStatusId
    threadContainer.scrollTop = threadContainer.scrollHeight
  }, [displayStatuses.length, newestDisplayedStatusId])

  // The page, not the thread, scrolls when the thread is as tall as its
  // messages. Moving it by what the thread grew keeps the composer in place.
  useLayoutEffect(() => {
    const threadEnd = pinnedThreadEndRef.current
    pinnedThreadEndRef.current = null
    const threadContainer = threadContainerRef.current
    const page = document.scrollingElement
    if (threadEnd === null || !threadContainer || !page) return
    page.scrollTop += threadContainer.getBoundingClientRect().bottom - threadEnd
  }, [threadStatuses])

  // On a phone the thread is off screen while the conversation list shows, and
  // a message nobody can see must not be marked read.
  const isThreadOnScreen =
    isDesktop ||
    !showConversationListOnMobile ||
    (currentConversations.length === 0 && !hasMoreConversations)

  const scrollToThreadEnd = useCallback((behavior?: ScrollBehavior) => {
    const threadContainer = threadContainerRef.current
    if (!threadContainer) return
    threadContainer.scrollTop = threadContainer.scrollHeight
    messageFormRef.current?.scrollIntoView?.({ block: 'nearest', behavior })
    isFollowingEndRef.current = true
    lastScrollPositionRef.current = getScrollPosition(threadContainer)
  }, [])

  // The browser would leave a long conversation at its oldest loaded message.
  useLayoutEffect(() => {
    if (!shouldLandAtEndRef.current || !isThreadOnScreen) return
    if (isThreadLoading || threadStatuses.length === 0) return
    // The messages the page came with are still being loaded again.
    if (loadedConversationIdRef.current === null) return
    shouldLandAtEndRef.current = false
    scrollToThreadEnd()
    setHasNewBelow(false)
  }, [isThreadLoading, isThreadOnScreen, scrollToThreadEnd, threadStatuses])

  useEffect(() => {
    if (!isThreadOnScreen) return
    const check = () => {
      const threadContainer = threadContainerRef.current
      if (!threadContainer) return
      const position = getScrollPosition(threadContainer)
      if (isEndOnScreen(threadContainer)) {
        isFollowingEndRef.current = true
        setHasNewBelow(false)
      } else if (position < lastScrollPositionRef.current) {
        isFollowingEndRef.current = false
      }
      lastScrollPositionRef.current = position
    }
    // Captured, since a scroll inside the thread does not bubble.
    const options = { capture: true, passive: true }
    window.addEventListener('scroll', check, options)
    window.addEventListener('resize', check)
    return () => {
      window.removeEventListener('scroll', check, options)
      window.removeEventListener('resize', check)
    }
  }, [isThreadOnScreen])

  const hasThreadMessages = !isThreadLoading && displayStatuses.length > 0
  useEffect(() => {
    const threadContainer = threadContainerRef.current
    const messages = threadMessagesRef.current
    if (!hasThreadMessages || !threadContainer || !messages) return
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (isFollowingEndRef.current) scrollToThreadEnd()
    })
    // The messages grow; the thread itself shrinks as the message box grows.
    observer.observe(messages)
    observer.observe(threadContainer)
    return () => observer.disconnect()
  }, [hasThreadMessages, scrollToThreadEnd])

  // The message box is a new element for each conversation; sending the first
  // message of one must not take the keyboard away.
  useLayoutEffect(() => {
    if (!refocusMessageInputRef.current) return
    refocusMessageInputRef.current = false
    messageInputRef.current?.focus()
  }, [draftKey])

  const handleMessageKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key !== 'Enter' || event.shiftKey) return
      if (isImeKeyDown(event.nativeEvent)) return
      // Return adds a line on a touch keyboard, which has no Shift+Enter.
      // Ctrl or Cmd with it still sends, for a keyboard joined to a tablet.
      if (isTouchOnly && !event.metaKey && !event.ctrlKey) return

      event.preventDefault()
      // A key held down is one press: it must not send what is typed next.
      if (event.repeat) return
      event.currentTarget.form?.requestSubmit()
    },
    [isTouchOnly]
  )

  const loadMoreStatuses = useCallback(async () => {
    if (!selectedConversationId || !nextMaxStatusId) return

    setError(null)
    const requestId = latestThreadRequestIdRef.current + 1
    latestThreadRequestIdRef.current = requestId
    pendingThreadRequestIdRef.current = requestId
    const threadContainer = threadContainerRef.current
    pendingOlderScrollAnchorRef.current = threadContainer
      ? {
          requestId,
          scrollHeight: threadContainer.scrollHeight,
          scrollTop: threadContainer.scrollTop
        }
      : null
    setLoadingMoreStatuses(true)
    let shouldPreserveScroll = false
    try {
      const result = await getConversationStatuses({
        conversationId: selectedConversationId,
        maxStatusId: nextMaxStatusId,
        limit: THREAD_PAGE_LIMIT,
        expectedActorId: currentActor.id
      })
      if (latestThreadRequestIdRef.current !== requestId) {
        if (pendingOlderScrollAnchorRef.current?.requestId === requestId) {
          pendingOlderScrollAnchorRef.current = null
        }
        return
      }
      const existingStatusIds = new Set(
        threadStatuses.map((status) => status.id)
      )
      shouldPreserveScroll = result.statuses.some(
        (status) => !existingStatusIds.has(status.id)
      )
      // Older messages go in above: what is on screen stays where it is.
      pinnedThreadEndRef.current =
        threadContainer?.getBoundingClientRect().bottom ?? null
      setThreadStatuses((previousStatuses) => {
        const seenIds = new Set(previousStatuses.map((status) => status.id))
        const newStatuses = result.statuses.filter(
          (status) => !seenIds.has(status.id)
        )
        return [...previousStatuses, ...newStatuses]
      })
      setNextMaxStatusId(result.nextMaxStatusId)
    } catch (_error) {
      if (latestThreadRequestIdRef.current === requestId) {
        setError(LOAD_OLDER_MESSAGES_ERROR)
      }
    } finally {
      if (
        !shouldPreserveScroll &&
        pendingOlderScrollAnchorRef.current?.requestId === requestId
      ) {
        pendingOlderScrollAnchorRef.current = null
      }
      if (pendingThreadRequestIdRef.current === requestId) {
        pendingThreadRequestIdRef.current = null
      }
      if (latestThreadRequestIdRef.current === requestId) {
        setLoadingMoreStatuses(false)
      }
    }
  }, [currentActor.id, nextMaxStatusId, selectedConversationId, threadStatuses])

  useEffect(() => {
    selectedConversationIdRef.current = selectedConversationId
  }, [selectedConversationId])

  useEffect(() => {
    conversationPreviewCacheRef.current = conversationPreviewData.cache
  }, [conversationPreviewData])

  useEffect(() => {
    if (!selectedConversationId) {
      latestThreadRequestIdRef.current += 1
      setThreadLoading(false)
      setThreadStatuses([])
      setNextMaxStatusId(null)
      return
    }

    void loadThread(selectedConversationId)
  }, [loadThread, selectedConversationId])

  // After the effect that loads the thread, so its first run finds that load
  // in flight and does not ask twice.
  useOpenConversationRefresh({
    conversationId:
      isOnline && isThreadOnScreen && selectedConversation
        ? selectedConversation.id
        : null,
    refresh: refreshThread
  })

  useEffect(() => {
    if (!selectedConversationId || !selectedConversation?.unread) return
    if (!isThreadOnScreen || hasNewBelow) return
    if (loadedConversationIdRef.current !== selectedConversationId) return
    if (pendingReadConversationIdsRef.current.has(selectedConversationId)) {
      // A message arrived while the last read was being sent.
      readAgainConversationIdsRef.current.add(selectedConversationId)
      return
    }
    const lastFailedAt =
      lastFailedReadAtRef.current.get(selectedConversationId) ?? 0
    if (Date.now() - lastFailedAt < READ_RETRY_COOLDOWN_MS) {
      return
    }

    const conversationId = selectedConversationId
    const requestId =
      (latestReadRequestIdRef.current.get(conversationId) ?? 0) + 1
    latestReadRequestIdRef.current.set(conversationId, requestId)
    pendingReadConversationIdsRef.current.add(conversationId)
    setCurrentConversations((previousConversations) =>
      previousConversations.map((conversation) =>
        conversation.id === conversationId
          ? { ...conversation, unread: false }
          : conversation
      )
    )

    const isLatestRequest = () =>
      latestReadRequestIdRef.current.get(conversationId) === requestId

    const restoreUnreadState = () => {
      if (!isLatestRequest()) return
      lastFailedReadAtRef.current.set(conversationId, Date.now())
      // Retry reopens the conversation on screen, so only offer it for that
      // one; the unread dot below is restored either way.
      if (selectedConversationIdRef.current === conversationId) {
        setError(MARK_READ_ERROR)
      }
      setCurrentConversations((previousConversations) =>
        previousConversations.map((conversation) =>
          conversation.id === conversationId
            ? { ...conversation, unread: true }
            : conversation
        )
      )
    }

    void markConversationRead({
      conversationId,
      expectedActorId: currentActor.id
    })
      .then((markedRead) => {
        if (!isLatestRequest()) return
        if (markedRead) {
          lastFailedReadAtRef.current.delete(conversationId)
          setError((current) => (current === MARK_READ_ERROR ? null : current))
          return
        }
        restoreUnreadState()
      })
      .catch(restoreUnreadState)
      .finally(() => {
        pendingReadConversationIdsRef.current.delete(conversationId)
        if (readAgainConversationIdsRef.current.delete(conversationId)) {
          setReadRetryNonce((nonce) => nonce + 1)
        }
      })
  }, [
    currentActor.id,
    hasNewBelow,
    isThreadOnScreen,
    selectedConversation?.unread,
    selectedConversationId,
    readRetryNonce
  ])

  const loadMoreConversations = useCallback(async () => {
    const oldestConversation =
      currentConversations[currentConversations.length - 1]
    if (!oldestConversation) return

    setLoadingMoreConversations(true)
    try {
      const result = await getConversations({
        limit: LOAD_MORE_CONVERSATIONS_LIMIT + 1,
        maxId: oldestConversation.id,
        expectedActorId: currentActor.id
      })
      const fetchedConversations = result.conversations.slice(
        0,
        LOAD_MORE_CONVERSATIONS_LIMIT
      )
      setCurrentConversations((previousConversations) => {
        const seenIds = new Set(
          previousConversations.map((conversation) => conversation.id)
        )
        const newConversations = fetchedConversations.filter(
          (conversation) => !seenIds.has(conversation.id)
        )
        return [...previousConversations, ...newConversations]
      })
      setHasMoreConversations(
        result.conversations.length > LOAD_MORE_CONVERSATIONS_LIMIT
      )
    } catch (_error) {
      setError(LOAD_MORE_CONVERSATIONS_ERROR)
    } finally {
      setLoadingMoreConversations(false)
    }
  }, [currentActor.id, currentConversations])

  const runRecipientSearch = useCallback(
    async (value: string, options: { showNotFoundError?: boolean } = {}) => {
      const query = value.trim()
      if (!query) {
        latestRecipientSearchRequestIdRef.current += 1
        abortRecipientSearch()
        setRecipientSearchResults([])
        setResolvingRecipient(false)
        setError(null)
        return
      }

      const requestId = latestRecipientSearchRequestIdRef.current + 1
      latestRecipientSearchRequestIdRef.current = requestId
      abortRecipientSearch()
      const abortController = new AbortController()
      recipientSearchAbortControllerRef.current = abortController

      setResolvingRecipient(true)
      setError(null)
      try {
        const results = await searchAccounts({
          q: query,
          resolve: true,
          limit: 5,
          signal: abortController.signal
        })
        if (latestRecipientSearchRequestIdRef.current !== requestId) return
        setRecipientSearchResults(results)
        if (results.length === 0 && options.showNotFoundError) {
          setError('Account not found')
        }
      } catch (_error) {
        if (abortController.signal.aborted) return
        if (latestRecipientSearchRequestIdRef.current === requestId) {
          setError(SEARCH_ERROR)
        }
      } finally {
        if (recipientSearchAbortControllerRef.current === abortController) {
          recipientSearchAbortControllerRef.current = null
        }
        if (latestRecipientSearchRequestIdRef.current === requestId) {
          setResolvingRecipient(false)
        }
      }
    },
    [abortRecipientSearch]
  )

  const searchForRecipients = useCallback(() => {
    const query = recipientQuery.trim()
    clearRecipientSearchTimeout()
    void runRecipientSearch(query, { showNotFoundError: true })
  }, [clearRecipientSearchTimeout, recipientQuery, runRecipientSearch])

  useEffect(() => {
    const query = recipientQuery.trim()
    latestRecipientSearchRequestIdRef.current += 1
    setRecipientSearchResults([])
    setResolvingRecipient(false)
    setError(null)
    clearRecipientSearchTimeout()
    abortRecipientSearch()

    if (!query) return

    recipientSearchTimeoutRef.current = window.setTimeout(() => {
      recipientSearchTimeoutRef.current = null
      void runRecipientSearch(query, { showNotFoundError: true })
    }, RECIPIENT_SEARCH_DEBOUNCE_MS)

    return () => {
      clearRecipientSearchTimeout()
      abortRecipientSearch()
    }
  }, [
    abortRecipientSearch,
    clearRecipientSearchTimeout,
    recipientQuery,
    runRecipientSearch
  ])

  // A failure is about the message as it was; changed, it is another one.
  const clearNewMessageFailure = useCallback(
    () =>
      setSendFailures(({ [NEW_MESSAGE_DRAFT]: _failure, ...others }) => others),
    []
  )

  const selectRecipient = useCallback(
    (account: MastodonAccount) => {
      clearNewMessageFailure()
      latestRecipientSearchRequestIdRef.current += 1
      setResolvingRecipient(false)
      setSelectedRecipients((previousRecipients) => {
        if (previousRecipients.some((item) => item.id === account.id)) {
          return previousRecipients
        }
        return [...previousRecipients, account]
      })
      setRecipientSearchResults([])
      setRecipientQuery('')
    },
    [clearNewMessageFailure]
  )

  const removeRecipient = useCallback(
    (accountId: string) => {
      clearNewMessageFailure()
      setSelectedRecipients((previousRecipients) =>
        previousRecipients.filter((account) => account.id !== accountId)
      )
    },
    [clearNewMessageFailure]
  )

  const startNewConversation = useCallback(() => {
    setComposing(true)
    setShowConversationListOnMobile(false)
    selectConversation(null)
    setRecipientSearchResults([])
    setRecipientQuery('')
    latestRecipientSearchRequestIdRef.current += 1
    setResolvingRecipient(false)
    setError(null)
  }, [selectConversation])

  const hideSelectedConversation = useCallback(
    async (conversationId: string) => {
      const hidden = await hideConversation({
        conversationId,
        expectedActorId: currentActor.id
      })
      if (!hidden) {
        setError(HIDE_ERROR)
        return
      }

      setCurrentConversations((previousConversations) => {
        const nextConversations = previousConversations.filter(
          (conversation) => conversation.id !== conversationId
        )
        if (selectedConversationIdRef.current === conversationId) {
          selectConversation(nextConversations[0]?.id ?? null)
        }
        if (nextConversations.length === 0) setComposing(false)
        return nextConversations
      })
    },
    [currentActor.id, selectConversation]
  )

  const releaseReplyTarget = (conversationId: string) =>
    setReplyTargets(({ [conversationId]: _released, ...others }) => others)

  const clearSendFailure = () =>
    setSendFailures(({ [draftKey]: _failure, ...others }) => others)

  const changeMessage = (text: string) => {
    setDrafts((previous) => ({ ...previous, [draftKey]: text }))
    clearSendFailure()
    if (!selectedConversation) return
    if (!text) {
      releaseReplyTarget(selectedConversation.id)
      return
    }
    const { id, accounts, lastStatus } = selectedConversation
    setReplyTargets((targets) =>
      targets[id] ? targets : { ...targets, [id]: { accounts, lastStatus } }
    )
  }

  // Everything after the request goes by the draft it was sent from: the reader
  // may have another conversation open by then, whose text and place stay as
  // they are.
  const sendMessage = async (event: FormEvent) => {
    event.preventDefault()
    // Enter submits without the Send button, which is off in these two cases.
    if (sendingDraftKeysRef.current.has(draftKey) || !message.trim()) return
    setError(null)

    if (composerRecipients.length === 0 && !selectedConversation) {
      setError('Choose at least one recipient')
      return
    }

    sendingDraftKeysRef.current.add(draftKey)
    setSendingDraftKeys((keys) => [...keys, draftKey])
    clearSendFailure()
    const finishSending = () => {
      sendingDraftKeysRef.current.delete(draftKey)
      setSendingDraftKeys((keys) => keys.filter((key) => key !== draftKey))
    }
    const clearDraft = () => {
      sendAttemptsRef.current.delete(draftKey)
      setDrafts(({ [draftKey]: _sent, ...others }) => others)
      releaseReplyTarget(draftKey)
    }

    const replyStatus = selectedConversation?.lastStatus
    const content = JSON.stringify([
      // As it is sent: a space at the end makes no other message.
      message.trim(),
      composerRecipients.map(({ id }) => id),
      replyStatus?.id
    ])
    const previousAttempt = sendAttemptsRef.current.get(draftKey)
    const attempt: SendAttempt =
      previousAttempt?.content === content
        ? previousAttempt
        : { key: generatePublicId(), content, isUnconfirmed: false }
    sendAttemptsRef.current.set(draftKey, attempt)

    let sentStatus: Awaited<ReturnType<typeof createDirectMessage>>
    try {
      sentStatus = await createDirectMessage({
        message,
        recipients: composerRecipients,
        bareAcctHost: selectedConversation ? host : visitedHost,
        replyStatus,
        currentActorId: currentActor.id,
        idempotencyKey: attempt.key
      })
    } catch (error) {
      finishSending()
      // Kept back by a check: the server has it now, so sending it again would
      // make a second one.
      if (error instanceof ApiRequestError && getHeldPost(error)) {
        clearDraft()
        if (!selectedConversation) setSelectedRecipients([])
        setError(error.message)
        return
      }
      const failure = getSendFailure(error, attempt.isUnconfirmed)
      if (failure === 'unconfirmed') attempt.isUnconfirmed = true
      if (error instanceof ApiRequestError) {
        // The kept message was deleted, and its key with it.
        if (error.status === 410) sendAttemptsRef.current.delete(draftKey)
        // What it answers may be gone: the next try answers the latest message.
        if (error.status === 404) releaseReplyTarget(draftKey)
      }
      setSendFailures((failures) => ({ ...failures, [draftKey]: failure }))
      return
    }

    if (selectedConversation) {
      clearDraft()
      finishSending()
      // The thread load below reports its own failure and updates this row.
      await refreshConversations().catch(() => undefined)
      if (selectedConversationIdRef.current === selectedConversation.id) {
        await loadThread(selectedConversation.id, { silent: true })
      }
      return
    }

    let refreshedConversations: DirectConversationView[] = []
    try {
      refreshedConversations = await refreshConversations()
    } catch (_error) {
      setError(SENT_NOT_REFRESHED_ERROR)
    }
    const isStillOpen =
      selectedConversationIdRef.current === null &&
      !latestRef.current.showConversationListOnMobile
    clearDraft()
    finishSending()
    setSelectedRecipients([])
    // The conversation the message went to. Never merely the newest one: the
    // next thing typed would go to someone else.
    const recipientIds = new Set(
      composerRecipients.map((recipient) => recipient.id)
    )
    const sentConversation =
      refreshedConversations.find(
        (conversation) =>
          Boolean(sentStatus.uri) &&
          conversation.lastStatus.id === sentStatus.uri
      ) ??
      refreshedConversations.find(
        (conversation) =>
          conversation.accounts.length === recipientIds.size &&
          conversation.accounts.every((account) => recipientIds.has(account.id))
      )
    if (sentConversation && isStillOpen) {
      refocusMessageInputRef.current =
        document.activeElement === messageInputRef.current
      selectConversation(sentConversation.id)
    }
  }

  // What Retry runs for the failures that can be tried again. A failure not
  // listed here (a message that did not send, an account that was not found)
  // keeps the plain alert: the form still holds what was typed.
  const retryError = (): (() => void) | undefined => {
    switch (error) {
      case LOAD_THREAD_ERROR:
        return selectedConversationId
          ? () => {
              setError(null)
              void loadThread(selectedConversationId)
            }
          : undefined
      case LOAD_OLDER_MESSAGES_ERROR:
        return () => void loadMoreStatuses()
      case LOAD_MORE_CONVERSATIONS_ERROR:
        return () => {
          setError(null)
          void loadMoreConversations()
        }
      case SENT_NOT_REFRESHED_ERROR:
        return () => {
          setError(null)
          refreshConversations().catch(() => setError(SENT_NOT_REFRESHED_ERROR))
        }
      case MARK_READ_ERROR:
        // Choosing the open conversation again lifts the read cooldown and
        // sends the request again, as clicking its row does.
        return selectedConversationId
          ? () => {
              selectConversation(selectedConversationId)
              setError(null)
            }
          : undefined
      case SEARCH_ERROR:
        return () => searchForRecipients()
      case HIDE_ERROR:
        return selectedConversation
          ? () => {
              setError(null)
              void hideSelectedConversation(selectedConversation.id)
            }
          : undefined
      default:
        return undefined
    }
  }

  const hasConversations =
    currentConversations.length > 0 || hasMoreConversations
  // No conversations and nothing being written: one empty state with the one
  // New message action, in place of the two panes.
  const isEmptyInbox = !hasConversations && !isComposing
  const confirmingHide = confirmingHideId
    ? (currentConversations.find(
        (conversation) => conversation.id === confirmingHideId
      ) ?? null)
    : null

  // A message that did not send is named by who it was for, wherever the reader
  // is now; in its own conversation the text beside it says the rest.
  const failedDraftKey = sendFailures[draftKey]
    ? draftKey
    : Object.keys(sendFailures)[0]
  const sendFailure = failedDraftKey ? sendFailures[failedDraftKey] : undefined
  const getFailedMessageName = () => {
    if (failedDraftKey === NEW_MESSAGE_DRAFT) return 'Your new message'
    const conversation = currentConversations.find(
      ({ id }) => id === failedDraftKey
    )
    return conversation
      ? `Your message to ${conversationTitle(conversation)}`
      : 'Your message in a conversation that is no longer in your list'
  }
  const failedElsewhereTitle =
    sendFailure === 'unconfirmed'
      ? `${getFailedMessageName()} may not have been sent. We could not confirm it. Trying again there will not send it twice.`
      : `${getFailedMessageName()} was not sent. The text is still there.`
  const failedHereTitles: Record<SendFailure, string> = {
    failed: 'Could not send message',
    unconfirmed:
      'We could not confirm that your message was sent. Trying again will not send it twice.',
    'profile-changed': `You switched profile in another tab, so your message was not sent. Switch back to @${currentActor.username} there, then send it again.`
  }
  const failedSendTitle =
    sendFailure && failedDraftKey === draftKey
      ? failedHereTitles[sendFailure]
      : failedElsewhereTitle

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 md:gap-6">
      <PageHeader
        // The column's flex gap would open between the mobile bar and this
        // row, which continues it; cancel it below `md`.
        className="max-md:-mt-5"
        title="Messages"
        description="Direct conversations with people here and on other servers."
        actions={
          isEmptyInbox ? undefined : (
            <Button variant="outline" size="sm" onClick={startNewConversation}>
              <Plus className="mr-2 size-4" />
              New
            </Button>
          )
        }
      />

      {isEmptyInbox ? (
        <EmptyState
          icon={MessageSquare}
          title="No messages"
          action={
            <Button type="button" onClick={startNewConversation}>
              <Plus className="size-4" />
              New message
            </Button>
          }
        >
          Your conversations show up here. You can write to people on this
          server and on others, whether or not you follow them.
        </EmptyState>
      ) : (
        <section
          aria-label="Direct messages"
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <Frame
            className={cn(
              // From `md` the panes scroll, not the page, so its messages must not
              // size it; below, the page does. `clip`, not `hidden`: that would
              // hold the sticky New messages button.
              'grid min-w-0 flex-1 overflow-clip md:min-h-96 md:contain-size',
              hasConversations &&
                'md:grid-cols-[minmax(260px,34%)_minmax(0,1fr)] lg:grid-cols-[minmax(320px,30%)_minmax(0,1fr)] 2xl:grid-cols-[380px_minmax(0,1fr)]'
            )}
          >
            {hasConversations ? (
              <aside
                aria-label="Conversation list"
                className={cn(
                  'min-w-0 border-b md:min-h-0 md:border-b-0 md:border-r',
                  !showConversationListOnMobile && 'max-md:hidden'
                )}
              >
                <div className="md:h-full md:overflow-y-auto">
                  {currentConversations.length > 0 ? (
                    // The two-pane frame is the list's frame, so the rows are the
                    // kit's list rows without a second outline around them.
                    <ul className="divide-y">
                      {currentConversations.map((conversation) => {
                        const isSelected =
                          conversation.id === selectedConversationId
                        const title = conversationTitle(conversation)
                        const avatarAccount = conversation.accounts[0]
                        const preview = conversationPreviews.get(
                          conversation.id
                        )
                        const isOwnLastStatus =
                          conversation.lastStatus.actorId === currentActor.id
                        return (
                          <FramedListItem key={conversation.id} className="p-0">
                            <button
                              type="button"
                              onClick={() => {
                                selectConversation(conversation.id)
                                setError(null)
                              }}
                              className={cn(
                                'flex w-full items-start gap-3 px-3 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 md:px-4 md:py-4',
                                isSelected ? 'bg-muted' : 'hover:bg-muted/60'
                              )}
                            >
                              <Avatar className="mt-0.5 size-9 shrink-0 md:size-11">
                                {avatarAccount?.avatar && (
                                  <AvatarImage src={avatarAccount.avatar} />
                                )}
                                <AvatarFallback>
                                  {getInitial(title)}
                                </AvatarFallback>
                              </Avatar>
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-2">
                                  <span
                                    className={cn(
                                      'truncate text-sm',
                                      conversation.unread
                                        ? 'font-semibold'
                                        : 'font-medium'
                                    )}
                                  >
                                    {title}
                                  </span>
                                  {conversation.unread && (
                                    <>
                                      <span
                                        aria-hidden="true"
                                        className="size-2 shrink-0 rounded-full bg-primary"
                                      />
                                      <span className="sr-only">Unread</span>
                                    </>
                                  )}
                                </span>
                                <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                                  {isOwnLastStatus && preview
                                    ? `You: ${preview}`
                                    : preview}
                                </span>
                                <span className="block text-xs text-muted-foreground md:mt-1">
                                  {formatTimestamp(
                                    conversation.lastStatusCreatedAt
                                  )}
                                </span>
                              </span>
                            </button>
                          </FramedListItem>
                        )
                      })}
                    </ul>
                  ) : null}
                  {failedDraftKey && showConversationListOnMobile && (
                    <div className="border-t p-3 md:hidden">
                      <Alert title={failedElsewhereTitle} />
                    </div>
                  )}
                  {error === LOAD_MORE_CONVERSATIONS_ERROR && (
                    <div className="border-t p-3">
                      <Alert title={error} onRetry={retryError()} />
                    </div>
                  )}
                  {hasMoreConversations && currentConversations.length > 0 && (
                    <div className="flex justify-center border-t p-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={loadMoreConversations}
                        disabled={isLoadingMoreConversations}
                      >
                        {isLoadingMoreConversations && (
                          <Loader2 className="mr-2 size-4 animate-spin" />
                        )}
                        Load more
                      </Button>
                    </div>
                  )}
                </div>
              </aside>
            ) : null}

            <div
              aria-label="Conversation thread"
              className={cn(
                // Scrolls itself only when a long recipient list outgrows it.
                'flex min-h-[60svh] min-w-0 flex-col md:min-h-0 md:overflow-y-auto',
                showConversationListOnMobile &&
                  hasConversations &&
                  'max-md:hidden'
              )}
            >
              <div className="flex min-h-14 items-center justify-between gap-3 border-b px-4 md:min-h-16 md:px-5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  title="Back to conversations"
                  aria-label="Back to conversations"
                  className={hasConversations ? 'md:hidden' : 'hidden'}
                  onClick={() => {
                    shouldLandAtEndRef.current = true
                    isFollowingEndRef.current = false
                    setShowConversationListOnMobile(true)
                  }}
                >
                  <ArrowLeft className="size-4" />
                </Button>
                {headerAccount && (
                  <Avatar className="size-9 shrink-0">
                    {headerAccount.avatar && (
                      <AvatarImage src={headerAccount.avatar} alt="" />
                    )}
                    <AvatarFallback>
                      {getInitial(accountLabel(headerAccount))}
                    </AvatarFallback>
                  </Avatar>
                )}
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-base font-semibold">
                    {headerTitle}
                  </h2>
                  {composerRecipients.length > 0 && (
                    <p className="truncate text-xs text-muted-foreground">
                      {composerRecipients.map(accountHandle).join(', ')}
                    </p>
                  )}
                </div>
                {selectedConversation && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    title="Hide conversation"
                    aria-label="Hide conversation"
                    onClick={() => setConfirmingHideId(selectedConversation.id)}
                  >
                    <Archive className="size-4" />
                  </Button>
                )}
              </div>

              {!selectedConversation && (
                // The recipients come first, right under the header, as the
                // To line of a new message.
                <div className="space-y-2 border-b px-4 py-3 md:px-5">
                  {selectedRecipients.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {selectedRecipients.map((account) => (
                        <span
                          key={account.id}
                          className="inline-flex max-w-full items-center gap-2 rounded-md bg-muted px-2 py-1 text-sm"
                        >
                          <span className="truncate">
                            {accountLabel(account)}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeRecipient(account.id)}
                            disabled={isSending}
                            aria-label={`Remove ${accountLabel(account)}`}
                            className="text-muted-foreground hover:text-foreground"
                          >
                            <X className="size-3.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center gap-3">
                    <label
                      htmlFor="message-recipient"
                      className="shrink-0 text-sm font-medium text-muted-foreground"
                    >
                      To
                    </label>
                    <div className="relative min-w-0 flex-1">
                      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        value={recipientQuery}
                        onChange={(event) =>
                          setRecipientQuery(event.target.value)
                        }
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            if (isImeKeyDown(event.nativeEvent)) return
                            event.preventDefault()
                            void searchForRecipients()
                          }
                        }}
                        id="message-recipient"
                        disabled={isSending}
                        name="recipient"
                        autoComplete="off"
                        placeholder="Search name or @user@example.com"
                        className="pl-9"
                      />
                    </div>
                  </div>
                  {isResolvingRecipient ? (
                    <SkeletonRows
                      rows={2}
                      rowClassName="h-12"
                      label="Searching for accounts"
                    />
                  ) : recipientSearchResults.length > 0 ? (
                    <FramedList aria-label="Recipient search results">
                      {recipientSearchResults.map((account) => (
                        <FramedListItem key={account.id} className="p-0">
                          <button
                            type="button"
                            onClick={() => selectRecipient(account)}
                            className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
                          >
                            <Avatar className="size-8 shrink-0">
                              {account.avatar && (
                                <AvatarImage src={account.avatar} />
                              )}
                              <AvatarFallback>
                                {getInitial(accountLabel(account))}
                              </AvatarFallback>
                            </Avatar>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium">
                                {accountLabel(account)}
                              </span>
                              <AccountHandle
                                handle={account.acct}
                                className="text-xs"
                              />
                            </span>
                          </button>
                        </FramedListItem>
                      ))}
                    </FramedList>
                  ) : null}
                </div>
              )}

              <p role="status" aria-live="polite" className="sr-only">
                {announcement && (
                  <span key={announcement.id}>{announcement.text}</span>
                )}
              </p>

              <div
                ref={threadContainerRef}
                role="region"
                aria-label="Message thread"
                // Scrolls, so the keyboard must reach it.
                tabIndex={0}
                className="min-h-0 min-w-0 flex-1 overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
              >
                {isThreadLoading ? (
                  <MessageThreadSkeleton />
                ) : displayStatuses.length > 0 ? (
                  <>
                    {nextMaxStatusId && (
                      <div className="flex justify-center border-b p-3">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={loadMoreStatuses}
                          disabled={isLoadingMoreStatuses}
                        >
                          {isLoadingMoreStatuses && (
                            <Loader2 className="mr-2 size-4 animate-spin" />
                          )}
                          Load more
                        </Button>
                      </div>
                    )}
                    <div
                      ref={threadMessagesRef}
                      className="space-y-3 px-4 py-4 md:px-6"
                    >
                      {displayStatuses.map((status) => (
                        <MessageBubble
                          key={status.id}
                          host={host}
                          status={status}
                          isOwn={status.actorId === currentActor.id}
                          onShowAttachment={(medias, index) =>
                            setModalMedias({
                              medias,
                              initialSelection: index
                            })
                          }
                        />
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="flex h-full items-center justify-center p-6">
                    <EmptyState
                      icon={MessageSquare}
                      title={
                        selectedConversationId
                          ? 'No messages yet'
                          : 'Start a conversation'
                      }
                      className="max-w-sm"
                    >
                      {selectedConversationId
                        ? 'Write the first message below.'
                        : currentConversations.length > 0
                          ? 'Search for someone to message below, or choose a conversation.'
                          : 'Search for someone to message below.'}
                    </EmptyState>
                  </div>
                )}
              </div>

              {hasNewBelow && (
                <div className="pointer-events-none sticky bottom-4 z-10 flex h-0 items-end justify-center">
                  <Button
                    type="button"
                    variant="pill"
                    onClick={() => {
                      scrollToThreadEnd(scrollBehavior())
                      // The button goes away; a touch keyboard must not open.
                      if (!isTouchOnly) {
                        messageInputRef.current?.focus({ preventScroll: true })
                      }
                    }}
                    className="pointer-events-auto mb-3 h-9 gap-2 bg-popover pl-3 pr-4 text-popover-foreground shadow-lg dark:bg-popover dark:hover:bg-accent animate-in fade-in-0 slide-in-from-bottom-1 duration-200"
                  >
                    <ArrowDown
                      className="text-muted-foreground"
                      aria-hidden="true"
                    />
                    New messages
                  </Button>
                </div>
              )}

              <form
                ref={messageFormRef}
                onSubmit={sendMessage}
                className="scroll-mb-4 space-y-3 border-t p-4 md:p-5"
              >
                <div className="flex items-end gap-2">
                  <Textarea
                    // Its own element, so undo and a half-typed word stay with
                    // the conversation they were typed in.
                    key={draftKey}
                    ref={messageInputRef}
                    value={message}
                    onChange={(event) => changeMessage(event.target.value)}
                    onKeyDown={handleMessageKeyDown}
                    readOnly={isSending}
                    enterKeyHint={isTouchOnly ? 'enter' : 'send'}
                    name="message"
                    aria-label="Message text"
                    autoComplete="off"
                    placeholder="Write a message"
                    className="max-h-40 min-h-10 flex-1 resize-none"
                  />
                  <Button
                    type="submit"
                    // A new message needs someone to go to first.
                    disabled={
                      isSending ||
                      !message.trim() ||
                      // A reply goes to the conversation even when it lists
                      // nobody else (the "You" conversation).
                      (!selectedConversation && composerRecipients.length === 0)
                    }
                    aria-label="Send message"
                    title="Send message"
                    // 16px of side padding as the design draws it; the default
                    // size drops to 12px for a button whose icon is a direct child.
                    className="shrink-0 has-[>svg]:px-4"
                  >
                    {isSending ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Send className="size-4" />
                    )}
                    <span>Send</span>
                  </Button>
                </div>
                {error && error !== LOAD_MORE_CONVERSATIONS_ERROR ? (
                  <Alert title={error} onRetry={retryError()} />
                ) : failedDraftKey ? (
                  <Alert title={failedSendTitle} />
                ) : null}
              </form>
            </div>
          </Frame>
        </section>
      )}

      {confirmingHide ? (
        <ConfirmDialog
          open
          title={`Hide the conversation with ${conversationTitle(confirmingHide)}?`}
          description="It leaves your list until a new message arrives."
          confirmLabel="Hide conversation"
          onCancel={() => setConfirmingHideId(null)}
          onConfirm={async () => {
            setConfirmingHideId(null)
            await hideSelectedConversation(confirmingHide.id)
          }}
        />
      ) : null}

      {modalMedias && (
        <MediasModal
          medias={modalMedias.medias}
          initialSelection={modalMedias.initialSelection}
          onClosed={() => setModalMedias(null)}
        />
      )}
    </div>
  )
}
